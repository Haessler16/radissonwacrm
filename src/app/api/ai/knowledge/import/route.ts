import { NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { buildAuditEvent } from '@/lib/hotel/audit'
import {
  KNOWLEDGE_IMPORT_MAX_BYTES,
  parseKnowledgeImportText,
  prepareKnowledgeImport,
  toRpcPayload,
} from '@/lib/hotel/knowledge-import'

/**
 * POST /api/ai/knowledge/import
 * Body: { content: string (JSON), dry_run?: boolean }
 *   - dry_run === true (boolean, explicit) -> validation/duplicate preview
 *     only; saves nothing and returns `dry_run: true`.
 *   - Any other value (false, missing, non-boolean) -> creates the valid
 *     non-duplicate rows as `draft` and returns `dry_run: false` with the
 *     creation summary. Never returns the preview shape after saving.
 *
 * Account, actor, status and permissions always come from the session.
 * Fields such as account_id/created_by/approved_by/status in the file are
 * ignored. Nothing is ever auto-approved.
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireCapability('knowledge.create')
    const limit = checkRateLimit(`ai-kb-import:${userId}`, RATE_LIMITS.adminAction)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const content = typeof body?.content === 'string' ? body.content : ''
    if (!content.trim()) {
      return NextResponse.json({ error: 'Envie o conteúdo do arquivo JSON.' }, { status: 400 })
    }
    if (Buffer.byteLength(content, 'utf8') > KNOWLEDGE_IMPORT_MAX_BYTES) {
      return NextResponse.json(
        { error: 'Arquivo muito grande (limite de 1 MB).' },
        { status: 400 },
      )
    }

    let parsed: ReturnType<typeof parseKnowledgeImportText>
    try {
      parsed = parseKnowledgeImportText(content)
    } catch (err) {
      return NextResponse.json(
        { error: err instanceof Error ? err.message : 'Arquivo inválido.' },
        { status: 400 },
      )
    }

    const { data: existingRows, error: existingErr } = await supabase
      .from('ai_knowledge_documents')
      .select('id, title, question, content, category, status')
      .eq('account_id', accountId)
    if (existingErr) {
      console.error('[ai/knowledge/import] existing lookup error:', existingErr)
      return NextResponse.json(
        { error: 'Não foi possível verificar duplicados.' },
        { status: 500 },
      )
    }

    const existing = (existingRows ?? []).map((row) => ({
      id: row.id as string,
      title: row.title as string,
      question: (row.question as string | null) ?? null,
      content: row.content as string,
      category: row.category as string,
      status: row.status as never,
    }))
    const preview = prepareKnowledgeImport(parsed.rows, existing, parsed.rawRows)

    if (body?.dry_run === true) {
      return NextResponse.json({
        dry_run: true,
        ...preview,
        items: preview.items.map((item) => ({
          index: item.index,
          status: item.status,
          title: item.input?.title ?? null,
          errors: item.errors,
          duplicateOf: item.duplicateOf ?? null,
        })),
      })
    }

    let created = 0
    let failed = 0
    const createdIds: string[] = []
    const failureDetails: { index: number; error: string }[] = []

    for (const item of preview.items) {
      if (item.status !== 'valid' || !item.input) continue
      const { data: id, error } = await supabase.rpc(
        'knowledge_create_document',
        toRpcPayload(item.input),
      )
      if (error || !id) {
        failed += 1
        failureDetails.push({
          index: item.index,
          error: error?.message ?? 'Falha ao salvar o rascunho.',
        })
        continue
      }
      created += 1
      createdIds.push(id as string)
    }

    // Import summary audit (actor/account from the session, never the file).
    try {
      const audit = buildAuditEvent({
        accountId,
        actorUserId: userId,
        action: 'knowledge.imported',
        entityType: 'knowledge',
        entityId: createdIds[0] ?? null,
        metadata: {
          total: preview.summary.total,
          created,
          duplicates_skipped: preview.summary.duplicates,
          invalid: preview.summary.invalid,
          failed,
        },
      })
      const { error: auditErr } = await supabaseAdmin()
        .from('hotel_audit_events')
        .insert(audit)
      if (auditErr) console.warn('[ai/knowledge/import] audit skipped:', auditErr.message)
    } catch (err) {
      console.warn('[ai/knowledge/import] audit skipped:', err)
    }

    return NextResponse.json({
      dry_run: false,
      summary: {
        total: preview.summary.total,
        created,
        skipped_duplicates: preview.summary.duplicates,
        rejected: preview.summary.invalid,
        failed,
      },
      created_ids: createdIds,
      failures: failureDetails,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
