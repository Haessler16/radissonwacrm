import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadEmbeddingsKey } from '@/lib/ai/config'
import { ingestDocument } from '@/lib/ai/knowledge'
import { AiError } from '@/lib/ai/types'

type Params = { params: Promise<{ id: string }> }

const ACTION_CAPABILITY = {
  submit: 'knowledge.submit',
  approve: 'knowledge.approve',
  reject: 'knowledge.approve',
  archive: 'knowledge.archive',
} as const

/**
 * POST /api/ai/knowledge/[id]/transition
 * Body: { action: 'submit' | 'approve' | 'reject' | 'archive', reason? }
 * Every transition is validated and audited inside the SQL RPC. Approval
 * then indexes only the newly approved version.
 */
export async function POST(request: Request, { params }: Params) {
  try {
    const { accountId, userId } = await requireCapability('knowledge.read')
    const limit = checkRateLimit(`ai-kb-action:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const body = await request.json().catch(() => null)
    const action = body?.action
    if (typeof action !== 'string' || !(action in ACTION_CAPABILITY)) {
      return NextResponse.json({ error: 'Ação inválida.' }, { status: 400 })
    }
    const reason = typeof body?.reason === 'string' ? body.reason.trim() : ''

    // Route-level capability check (the RPC re-checks with the real scope).
    const capability = ACTION_CAPABILITY[action as keyof typeof ACTION_CAPABILITY]
    const ctx = await requireCapability(capability)
    const userDb = ctx.supabase

    let rpcError: { message?: string } | null = null
    if (action === 'submit') {
      const { error } = await userDb.rpc('knowledge_submit_document', { p_id: id })
      rpcError = error
    } else if (action === 'approve' || action === 'reject') {
      const { error } = await userDb.rpc('knowledge_review_document', {
        p_id: id,
        p_decision: action,
        p_reason: reason || null,
      })
      rpcError = error
    } else {
      const { error } = await userDb.rpc('knowledge_archive_document', { p_id: id })
      rpcError = error
    }

    if (rpcError) {
      console.error('[ai/knowledge transition] rpc error:', rpcError)
      return NextResponse.json(
        { error: rpcError.message || 'Não foi possível concluir a ação.' },
        { status: 400 },
      )
    }

    if (action === 'approve') {
      // Index the approved version with the service role (chunk writes are
      // server-only). A failure is reported but does not undo approval.
      try {
        const admin = supabaseAdmin()
        const { data: doc, error: docErr } = await userDb
          .from('ai_knowledge_documents')
          .select('id, content, status')
          .eq('id', id)
          .eq('account_id', accountId)
          .maybeSingle()
        if (docErr || !doc) throw docErr ?? new Error('document not found after approval')
        if (doc.status === 'approved') {
          const { key: embeddingsApiKey } = await loadEmbeddingsKey(admin, accountId)
          const ingest = await ingestDocument(
            admin,
            accountId,
            { embeddingsApiKey },
            id,
            doc.content as string,
          )
          if (ingest.keywordOnly) {
            const message =
              ingest.embedError instanceof AiError
                ? ingest.embedError.message
                : 'indexação semântica indisponível'
            return NextResponse.json({
              success: true,
              status: 'approved',
              keyword_only: true,
              warning: `Aprovado e indexado para busca por palavras-chave. ${message}`,
            })
          }
        }
      } catch (err) {
        console.error('[ai/knowledge transition] ingest error:', err)
        return NextResponse.json({
          success: true,
          status: 'approved',
          warning:
            'Artigo aprovado, mas a indexação falhou. Use "Reindexar" para tentar novamente.',
        })
      }
    }

    const status =
      action === 'submit'
        ? 'pending'
        : action === 'approve'
          ? 'approved'
          : action === 'reject'
            ? 'rejected'
            : 'archived'
    return NextResponse.json({ success: true, status, id })
  } catch (err) {
    return toErrorResponse(err)
  }
}
