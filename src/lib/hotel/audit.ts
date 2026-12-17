import type {
  HotelAuditAction,
  HotelAuditEventInput,
} from './types'

export interface HotelAuditEventRow {
  account_id: string
  actor_user_id: string
  action: HotelAuditAction
  entity_type: HotelAuditEventInput['entityType']
  entity_id: string | null
  metadata: Record<string, unknown>
  created_at: string
}

/** Keys a caller may never put in metadata — secrets and free text. */
const FORBIDDEN_METADATA_KEYS = [
  'token',
  'secret',
  'password',
  'authorization',
  'api_key',
  'apikey',
  'access_token',
  'content',
  'message_text',
]

/**
 * Build the row written to `hotel_audit_events` (migration 072).
 *
 * Ficha 02 §12: the backend generates identity, date and context. This
 * function takes the actor from the server-side session — callers must
 * pass `ctx.userId`, never a request body field. `created_at` is set by
 * the database default; the builder only validates.
 */
export function buildAuditEvent(
  input: HotelAuditEventInput,
): Omit<HotelAuditEventRow, 'created_at'> {
  if (!input.accountId) throw new Error('audit event needs an account_id')
  if (!input.actorUserId) throw new Error('audit event needs an actor')

  return {
    account_id: input.accountId,
    actor_user_id: input.actorUserId,
    action: input.action,
    entity_type: input.entityType,
    entity_id: input.entityId,
    metadata: sanitizeMetadata(input.metadata ?? {}),
  }
}

/**
 * Drop sensitive or oversized metadata. A refused key is removed rather
 * than throwing: losing one metadata field must not lose the audit row.
 */
export function sanitizeMetadata(
  metadata: Record<string, unknown>,
): Record<string, unknown> {
  const clean: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(metadata)) {
    const lower = key.toLowerCase()
    if (FORBIDDEN_METADATA_KEYS.some((bad) => lower.includes(bad))) continue
    if (value === undefined) continue
    // Keep the column small and JSON-safe.
    const text = typeof value === 'string' ? value.slice(0, 500) : value
    clean[key.slice(0, 64)] = text
  }
  return clean
}

/** Actions that must be logged. Kept next to the builder so a new action is one diff. */
export const AUDITED_ACTIONS: readonly HotelAuditAction[] = [
  'conversation.assigned',
  'conversation.transferred',
  'conversation.department_changed',
  'conversation.category_changed',
  'conversation.priority_changed',
  'conversation.note_created',
  'conversation.status_changed',
  'conversation.resolved',
  'conversation.reopened',
  'conversation.ai_disabled',
  'conversation.ai_enabled',
  'document.uploaded',
  'document.deleted',
  'document.approved',
  'knowledge.created',
  'knowledge.updated',
  'knowledge.submitted',
  'knowledge.version_created',
  'knowledge.approved',
  'knowledge.rejected',
  'knowledge.archived',
  'knowledge.expired',
  'knowledge.imported',
  'permissions.changed',
  'member.department_changed',
] as const
