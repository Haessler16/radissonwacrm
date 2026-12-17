import { NextResponse } from 'next/server'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  normalizeValidFrom,
  normalizeValidTo,
  validateKnowledgeInput,
} from '@/lib/hotel/knowledge'

type Params = { params: Promise<{ id: string }> }

const DOCUMENT_SELECT =
  'id, question, title, content, category, department, audience, language, source, internal_notes, status, valid_from, valid_to, next_review_at, version, root_id, created_by, approved_by, approved_at, last_reviewed_at, rejection_reason, archived_at, created_at, updated_at'

/** GET /api/ai/knowledge/[id] — full document within RLS scope. */
export async function GET(_request: Request, { params }: Params) {
  try {
    const { supabase, accountId } = await requireCapability('knowledge.read')
    const { id } = await params
    const { data, error } = await supabase
      .from('ai_knowledge_documents')
      .select(DOCUMENT_SELECT)
      .eq('account_id', accountId)
      .eq('id', id)
      .maybeSingle()
    if (error) {
      console.error('[ai/knowledge/[id] GET] error:', error)
      return NextResponse.json({ error: 'Não foi possível carregar o artigo.' }, { status: 500 })
    }
    if (!data) return NextResponse.json({ error: 'Artigo não encontrado.' }, { status: 404 })
    return NextResponse.json(data)
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * PATCH /api/ai/knowledge/[id]
 * Edit through the lifecycle RPC. Editing an approved version returns a
 * NEW draft id (`new_version: true`); the published row stays untouched.
 */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const { supabase, userId } = await requireCapability('knowledge.update')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const { id } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object') {
      return NextResponse.json({ error: 'Corpo JSON inválido.' }, { status: 400 })
    }

    const input = {
      title: typeof body.title === 'string' ? body.title : '',
      question: typeof body.question === 'string' ? body.question : null,
      content: typeof body.content === 'string' ? body.content : '',
      category: typeof body.category === 'string' ? body.category : 'other',
      department: typeof body.department === 'string' ? body.department : 'reception',
      audience: typeof body.audience === 'string' ? body.audience : '',
      language: typeof body.language === 'string' ? body.language : 'pt-BR',
      source: typeof body.source === 'string' ? body.source : null,
      internalNotes: typeof body.internal_notes === 'string' ? body.internal_notes : null,
      validFrom: typeof body.valid_from === 'string' ? body.valid_from : null,
      validTo: typeof body.valid_to === 'string' ? body.valid_to : null,
      nextReviewAt: typeof body.next_review_at === 'string' ? body.next_review_at : null,
    }
    const errors = validateKnowledgeInput(input)
    if (errors.length > 0) {
      return NextResponse.json({ error: errors[0], errors }, { status: 400 })
    }

    const { data: targetId, error } = await supabase.rpc('knowledge_update_document', {
      p_id: id,
      p_title: input.title.trim(),
      p_question: input.question?.trim() || null,
      p_content: input.content.trim(),
      p_category: input.category,
      p_department: input.department,
      p_audience: input.audience,
      p_language: input.language.trim(),
      p_source: input.source?.trim() || null,
      p_internal_notes: input.internalNotes?.trim() || null,
      p_valid_from: normalizeValidFrom(input.validFrom),
      p_valid_to: normalizeValidTo(input.validTo),
      p_next_review_at: input.nextReviewAt || null,
    })
    if (error) {
      console.error('[ai/knowledge/[id] PATCH] rpc error:', error)
      return NextResponse.json(
        { error: error.message || 'Não foi possível atualizar o artigo.' },
        { status: 400 },
      )
    }

    return NextResponse.json({
      success: true,
      id: targetId,
      new_version: targetId !== id,
      status: targetId !== id ? 'draft' : 'updated',
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * DELETE /api/ai/knowledge/[id]
 * Legacy endpoint kept for compatibility: it archives (never hard-deletes)
 * through the audited RPC.
 */
export async function DELETE(_request: Request, { params }: Params) {
  try {
    const { supabase } = await requireCapability('knowledge.archive')
    const { id } = await params
    const { error } = await supabase.rpc('knowledge_archive_document', { p_id: id })
    if (error) {
      console.error('[ai/knowledge/[id] DELETE] rpc error:', error)
      return NextResponse.json(
        { error: error.message || 'Não foi possível arquivar o artigo.' },
        { status: 400 },
      )
    }
    return NextResponse.json({ success: true, archived: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
