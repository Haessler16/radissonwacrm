import type { SupabaseClient } from '@supabase/supabase-js'
import type { AiConfig } from './types'
import type { KnowledgeConsumer } from '@/lib/hotel/types'
import { chunkText } from './chunk'
import { embedTexts, toVectorLiteral } from './embeddings'
import type {
  KnowledgeHit,
  RetrieveKnowledgeOptions,
} from './knowledge-query'

export {
  NO_EVIDENCE_REPLY,
  detectKnowledgeLanguage,
  recordKnowledgeUses,
} from './knowledge-query'
export type {
  KnowledgeHit,
  RetrieveKnowledgeOptions,
  RecordKnowledgeUseArgs,
} from './knowledge-query'

// ============================================================
// Knowledge base: ingest (chunk + optionally embed) and hybrid
// retrieve (semantic when an embeddings key is present, topped up with
// lexical full-text search).
//
// Safety lives in the SQL RPCs (migration 077): account, status =
// approved, validity, audience (guest/both vs staff/both), language and
// department are filtered BEFORE content reaches the prompt.
// ============================================================

export interface IngestResult {
  keywordOnly: boolean
  embedError: unknown
}

const CHUNK_DELETE_BATCH = 100

interface MatchRow {
  id: string
  document_id?: string | null
  content: string
  title?: string | null
  version?: number | null
  score?: number | null
}

/**
 * (Re)build the chunks for one document. Re-chunks the content and —
 * when the account has an embeddings key — embeds each chunk. Runs under
 * whatever client the caller passes (service-role for the approval path).
 */
export async function ingestDocument(
  db: SupabaseClient,
  accountId: string,
  config: Pick<AiConfig, 'embeddingsApiKey'>,
  documentId: string,
  content: string,
): Promise<IngestResult> {
  const chunks = chunkText(content)

  // Embed if a key is set, but DON'T let an embedding failure stop the
  // chunks from being stored: a failed embed must still leave the
  // document searchable lexically.
  let embeddings: number[][] | null = null
  let embedError: unknown = null
  if (config.embeddingsApiKey && chunks.length > 0) {
    try {
      embeddings = await embedTexts(config.embeddingsApiKey, chunks)
    } catch (err) {
      embedError = err
    }
  }

  const { data: previousChunks, error: listErr } = await db
    .from('ai_knowledge_chunks')
    .select('id')
    .eq('document_id', documentId)
  if (listErr) throw listErr

  if (chunks.length > 0) {
    const rows = chunks.map((content, i) => ({
      document_id: documentId,
      account_id: accountId,
      chunk_index: i,
      content,
      embedding: embeddings ? toVectorLiteral(embeddings[i]) : null,
    }))
    const { error: insErr } = await db.from('ai_knowledge_chunks').insert(rows)
    if (insErr) throw insErr
  }

  const previousIds = (previousChunks ?? []).map((row: { id: string }) => row.id)
  for (let i = 0; i < previousIds.length; i += CHUNK_DELETE_BATCH) {
    const { error: delErr } = await db
      .from('ai_knowledge_chunks')
      .delete()
      .in('id', previousIds.slice(i, i + CHUNK_DELETE_BATCH))
    if (delErr) throw delErr
  }

  return { keywordOnly: embedError !== null, embedError }
}

/**
 * Retrieve up to `k` approved, in-force, audience/language compatible
 * knowledge excerpts relevant to `queryText`.
 *
 * Best-effort: any failure (no KB, embedding error, RPC error) degrades
 * to fewer or zero results and never throws into the draft / auto-reply
 * path.
 */
export async function retrieveKnowledge(
  db: SupabaseClient,
  accountId: string,
  config: Pick<AiConfig, 'embeddingsApiKey'>,
  queryText: string,
  k = 5,
  options: RetrieveKnowledgeOptions = {},
): Promise<KnowledgeHit[]> {
  const query = queryText.trim()
  if (!query || k <= 0) return []

  const audience: KnowledgeConsumer = options.audience === 'staff' ? 'staff' : 'guest'
  const language = options.language?.trim() || null
  // Guests never scope by department: the hotel answers for every area.
  const department =
    audience === 'staff' ? options.department?.trim() || null : null

  // Skip everything when the account has no knowledge base — otherwise
  // every draft / auto-reply would pay for a query embedding + two RPCs.
  try {
    const { count, error } = await db
      .from('ai_knowledge_chunks')
      .select('id', { count: 'exact', head: true })
      .eq('account_id', accountId)
    if (error || !count) return []
  } catch {
    return []
  }

  const picked = new Map<string, KnowledgeHit>()

  const toHit = (row: MatchRow): KnowledgeHit => ({
    chunkId: row.id,
    documentId: row.document_id ?? null,
    content: row.content,
    title: row.title ?? null,
    version: typeof row.version === 'number' ? row.version : null,
    score: typeof row.score === 'number' ? row.score : null,
  })

  const rpcArgs = {
    p_account_id: accountId,
    p_match_count: k,
    p_audience: audience,
    p_language: language,
    p_department: department,
  }

  // Semantic path.
  if (config.embeddingsApiKey) {
    try {
      const [queryEmbedding] = await embedTexts(config.embeddingsApiKey, [query])
      if (queryEmbedding) {
        const { data, error } = await db.rpc('match_ai_knowledge_semantic', {
          ...rpcArgs,
          p_query_embedding: toVectorLiteral(queryEmbedding),
        })
        if (!error && Array.isArray(data)) {
          for (const row of data as MatchRow[]) picked.set(row.id, toHit(row))
        }
      }
    } catch (err) {
      console.error('[ai knowledge] semantic retrieval failed, falling back to FTS:', err)
    }
  }

  // Lexical top-up (also the sole path when there's no embeddings key).
  if (picked.size < k) {
    try {
      const { data, error } = await db.rpc('match_ai_knowledge_fts', {
        ...rpcArgs,
        p_query: query,
      })
      if (!error && Array.isArray(data)) {
        for (const row of data as MatchRow[]) {
          if (picked.size >= k) break
          if (!picked.has(row.id)) picked.set(row.id, toHit(row))
        }
      }
    } catch (err) {
      console.error('[ai knowledge] lexical retrieval failed:', err)
    }
  }

  return Array.from(picked.values()).slice(0, k)
}

