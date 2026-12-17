import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

type Params = { params: Promise<{ id: string }> }

/**
 * GET /api/ai/knowledge/[id]/history
 * Version family (one row per version) plus audit events when the caller
 * can read them (supervision). Never exposes other accounts' rows.
 */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireCapability('knowledge.read')
    const { id } = await params
    const { data: current, error } = await supabase
      .from('ai_knowledge_documents')
      .select('id, root_id')
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle()
    if (error) {
      console.error('[ai/knowledge history] lookup error:', error)
      return NextResponse.json({ error: 'Não foi possível carregar o histórico.' }, { status: 500 })
    }
    if (!current) return NextResponse.json({ error: 'Artigo não encontrado.' }, { status: 404 })

    const rootId = (current.root_id as string | null) ?? id
    const { data: versions, error: versionsErr } = await supabase
      .from('ai_knowledge_documents')
      .select(
        'id, title, question, content, category, department, audience, language, source, status, version, root_id, created_by, approved_by, approved_at, last_reviewed_at, rejection_reason, archived_at, valid_from, valid_to, next_review_at, created_at, updated_at',
      )
      .eq('account_id', accountId)
      .eq('root_id', rootId)
      .order('version', { ascending: false })
    if (versionsErr) {
      console.error('[ai/knowledge history] versions error:', versionsErr)
      return NextResponse.json({ error: 'Não foi possível carregar o histórico.' }, { status: 500 })
    }

    const ids = (versions ?? []).map((v) => v.id as string)
    const { data: events } = await supabase
      .from('hotel_audit_events')
      .select('id, action, entity_id, actor_user_id, metadata, created_at')
      .eq('account_id', accountId)
      .eq('entity_type', 'knowledge')
      .in('entity_id', ids)
      .order('created_at', { ascending: false })

    return NextResponse.json({ versions: versions ?? [], events: events ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}
