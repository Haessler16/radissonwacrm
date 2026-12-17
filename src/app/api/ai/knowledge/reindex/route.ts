import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadEmbeddingsKey } from '@/lib/ai/config'
import { ingestDocument } from '@/lib/ai/knowledge'
import { AiError } from '@/lib/ai/types'

/**
 * POST /api/ai/knowledge/reindex
 * Re-chunk/re-embed ONLY approved documents in the caller's account.
 * Drafts/pending/rejected/expired/archived are never indexed.
 */
export async function POST() {
  try {
    const { supabase, accountId, userId } = await requireCapability('knowledge.update')
    const limit = checkRateLimit(`ai-kb-reindex:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const admin = supabaseAdmin()
    try {
      await admin.rpc('expire_ai_knowledge_documents', { p_account_id: accountId })
    } catch (err) {
      console.warn('[ai/knowledge/reindex] expiry sweep skipped:', err)
    }

    const { data: docs, error } = await supabase
      .from('ai_knowledge_documents')
      .select('id, content')
      .eq('account_id', accountId)
      .eq('status', 'approved')
    if (error) {
      console.error('[ai/knowledge/reindex] fetch error:', error)
      return NextResponse.json(
        { error: 'Não foi possível carregar os artigos aprovados.' },
        { status: 500 },
      )
    }

    const { key: embeddingsApiKey, corrupt } = await loadEmbeddingsKey(admin, accountId)
    if (corrupt) {
      return NextResponse.json(
        {
          success: false,
          reindexed: 0,
          error: 'A chave de embeddings está corrompida. Salve novamente a configuração de IA.',
        },
        { status: 200 },
      )
    }

    const total = (docs ?? []).length
    let reindexed = 0
    const failed: string[] = []
    const keywordOnly: string[] = []
    for (const doc of docs ?? []) {
      try {
        const result = await ingestDocument(
          admin,
          accountId,
          { embeddingsApiKey },
          doc.id,
          doc.content,
        )
        reindexed += 1
        if (result.keywordOnly) {
          keywordOnly.push(doc.id)
          console.error(
            `[ai/knowledge/reindex] doc ${doc.id} keyword-only:`,
            result.embedError instanceof AiError
              ? result.embedError.message
              : String(result.embedError),
          )
        }
      } catch (err) {
        failed.push(doc.id)
        console.error(
          `[ai/knowledge/reindex] doc ${doc.id} failed:`,
          err instanceof AiError ? err.message : String(err),
        )
      }
    }

    return NextResponse.json({
      success: failed.length === 0,
      reindexed,
      total,
      failed,
      keyword_only: keywordOnly,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
