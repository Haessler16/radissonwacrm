import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import {
  normalizeValidFrom,
  normalizeValidTo,
  validateKnowledgeInput,
} from '@/lib/hotel/knowledge'

const DOCUMENT_SELECT =
  'id, question, title, content, category, department, audience, language, source, internal_notes, status, valid_from, valid_to, next_review_at, version, root_id, created_by, approved_by, approved_at, last_reviewed_at, rejection_reason, archived_at, created_at, updated_at'

/**
 * GET /api/ai/knowledge
 * List the account's knowledge documents. RLS limits `staff` content to
 * callers with knowledge.read_internal. Expired-by-date rows are moved to
 * `expired` (audited) before listing; the RAG filter never depends on it.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireCapability('knowledge.read')
    try {
      await supabaseAdmin().rpc('expire_ai_knowledge_documents', {
        p_account_id: accountId,
      })
    } catch (err) {
      console.warn('[ai/knowledge GET] expiry sweep skipped:', err)
    }

    const { data, error } = await supabase
      .from('ai_knowledge_documents')
      .select(DOCUMENT_SELECT)
      .eq('account_id', accountId)
      .order('updated_at', { ascending: false })
    if (error) {
      console.error('[ai/knowledge GET] error:', error)
      return NextResponse.json({ error: 'Não foi possível carregar a base de conhecimento.' }, { status: 500 })
    }
    return NextResponse.json({ documents: data ?? [] })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/knowledge
 * Create a draft. account_id, created_by, status and approved_by are
 * always derived on the server/RPC — never read from the body.
 */
export async function POST(request: Request) {
  try {
    const { supabase, userId } = await requireCapability('knowledge.create')
    const limit = checkRateLimit(`ai-kb:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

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

    const { data: id, error } = await supabase.rpc('knowledge_create_document', {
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
      console.error('[ai/knowledge POST] rpc error:', error)
      return NextResponse.json(
        { error: error.message || 'Não foi possível salvar o artigo.' },
        { status: 400 },
      )
    }
    return NextResponse.json({ success: true, id, status: 'draft' }, { status: 201 })
  } catch (err) {
    return toErrorResponse(err)
  }
}
