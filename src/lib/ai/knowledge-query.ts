import type { SupabaseClient } from '@supabase/supabase-js'
import type { KnowledgeConsumer } from '@/lib/hotel/types'

export interface KnowledgeHit {
  chunkId: string
  documentId: string | null
  content: string
  title: string | null
  version: number | null
  score: number | null
}

export interface RetrieveKnowledgeOptions {
  /** Defaults to `guest` — the safe choice for guest-facing replies. */
  audience?: KnowledgeConsumer
  /** Conversation language (`pt-BR`, `es`, `en`...). Empty = no filter. */
  language?: string | null
  /** Only applied for staff context; guests never filter by department. */
  department?: string | null
}

export interface RecordKnowledgeUseArgs {
  accountId: string
  conversationId?: string | null
  messageId?: string | null
  hits: readonly KnowledgeHit[]
  audience: KnowledgeConsumer
  language: string | null
  handoff?: boolean
}

/** Deterministic pt-BR holding reply when there is no approved evidence. */
export const NO_EVIDENCE_REPLY =
  'No momento não tenho essa informação confirmada. Vou encaminhar sua mensagem para a nossa equipe, que confirmará os detalhes em breve.'

/**
 * Detect a supported language from the guest message. Conservative:
 * defaults to pt-BR, only switches on strong Spanish/English markers.
 */
export function detectKnowledgeLanguage(text: string): 'pt-BR' | 'es' | 'en' {
  const value = ` ${text.toLowerCase()} `
  if (
    /[ñ¿¡]/.test(value) ||
    /\b(hola|buenos dias|buenas tardes|gracias|quiero|necesito|desayuno|estacionamiento|habitaci[oó]n|cu[aá]nto|d[oó]nde|puedo)\b/.test(value)
  ) {
    return 'es'
  }
  if (
    /\b(hello|good morning|good afternoon|thanks|thank you|i need|can i|how much|where is|parking|breakfast|check-?in|check-?out)\b/.test(value)
  ) {
    return 'en'
  }
  return 'pt-BR'
}

/**
 * Persist which approved chunks/version backed an answer, or a handoff
 * row when there was no evidence. Never stores message/knowledge body.
 * Best-effort: traceability must not break the customer reply path.
 */
export async function recordKnowledgeUses(
  db: SupabaseClient,
  args: RecordKnowledgeUseArgs,
): Promise<void> {
  try {
    interface KnowledgeUseRow {
      account_id: string
      conversation_id: string | null
      message_id: string | null
      document_id: string | null
      chunk_id: string | null
      document_version: number | null
      score: number | null
      audience: KnowledgeConsumer
      language: string | null
      handoff: boolean
    }
    const rows: KnowledgeUseRow[] =
      args.hits.length > 0
        ? args.hits.map((hit) => ({
            account_id: args.accountId,
            conversation_id: args.conversationId ?? null,
            message_id: args.messageId ?? null,
            document_id: hit.documentId,
            chunk_id: hit.chunkId,
            document_version: hit.version,
            score: hit.score,
            audience: args.audience,
            language: args.language,
            handoff: args.handoff === true,
          }))
        : args.handoff
          ? [
              {
                account_id: args.accountId,
                conversation_id: args.conversationId ?? null,
                message_id: args.messageId ?? null,
                document_id: null,
                chunk_id: null,
                document_version: null,
                score: null,
                audience: args.audience,
                language: args.language,
                handoff: true,
              },
            ]
          : []
    if (rows.length === 0) return
    const { error } = await db.from('ai_knowledge_uses').insert(rows)
    if (error) console.warn('[ai knowledge] usage trace skipped:', error.message)
  } catch (err) {
    console.warn('[ai knowledge] usage trace skipped:', err)
  }
}
