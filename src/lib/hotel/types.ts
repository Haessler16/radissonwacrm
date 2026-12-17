// ============================================================
// Hotel domain types — Radisson Smart Reception.
//
// These are the vocabulary the rest of the app is allowed to use
// when it talks about the hotel. They deliberately do NOT mirror
// the CRM tables one-to-one: `ConversationStatus` below is the
// legacy WACRM enum, while `HotelConversationStatus` is the
// operational state the reception talks about. See
// `conversations.ts` for the mapping in both directions.
//
// Nothing in this file performs I/O, so it is safe to import from
// client components, server components and tests.
// ============================================================

/** The five hotel roles (Ficha 02 §7). */
export type HotelRole =
  | 'admin'
  | 'supervisor'
  | 'events'
  | 'receptionist'
  | 'viewer'

/** Organisational dimension — NOT a substitute for a role. */
export type HotelDepartment = 'reception' | 'events' | 'management'

/**
 * How far a capability reaches.
 *
 * - `all`        — every resource of the account.
 * - `department` — resources whose department is one of the caller's.
 * - `assigned`   — resources assigned to the caller.
 * - `own`        — resources the caller created.
 * - `none`       — explicitly denied. Seeded so the matrix is readable.
 */
export type PermissionScope =
  | 'all'
  | 'department'
  | 'assigned'
  | 'own'
  | 'none'

/** Typed capability catalogue (Ficha 02 §7.2). */
export type HotelPermission =
  | 'conversation.read'
  | 'conversation.reply'
  | 'conversation.assign'
  | 'conversation.transfer'
  | 'conversation.resolve'
  | 'conversation.reopen'
  | 'conversation.supervise'
  | 'events.manage'
  | 'knowledge.read'
  | 'knowledge.read_internal'
  | 'knowledge.create'
  | 'knowledge.update'
  | 'knowledge.submit'
  | 'knowledge.approve'
  | 'knowledge.archive'
  | 'documents.read'
  | 'documents.upload'
  | 'documents.delete'
  | 'team.read'
  | 'team.manage'
  | 'dashboard.read'
  | 'settings.read'
  | 'settings.manage'

/** Guest-request categories (Ficha 02 §6.2). */
export type ConversationCategory =
  | 'reservations'
  | 'availability'
  | 'rates'
  | 'breakfast'
  | 'invoice'
  | 'location'
  | 'parking'
  | 'hotel_services'
  | 'modifications'
  | 'cancellations'
  | 'events'
  | 'documents'
  | 'complaints'
  | 'human_support'
  | 'other'

/** Operational conversation state (Ficha 02 §8.1). */
export type HotelConversationStatus =
  | 'new'
  | 'in_progress'
  | 'waiting_guest'
  | 'waiting_team'
  | 'resolved'

/** Legacy WACRM conversation status, kept as the physical column. */
export type ConversationStatus = 'open' | 'pending' | 'closed'

/** Explicit operational priority. Never inferred from guest wording. */
export type ConversationPriority = 'normal' | 'high' | 'urgent'

/** Knowledge lifecycle (Ficha 02 §10 + Ficha 04B). */
export type KnowledgeStatus =
  | 'draft'
  | 'pending'
  | 'approved'
  | 'rejected'
  | 'expired'
  | 'archived'

/** Who a knowledge document may be shown to. */
export type KnowledgeAudience = 'guest' | 'staff' | 'both'

/** Who is consuming the content during retrieval. */
export type KnowledgeConsumer = 'guest' | 'staff'

/** Document lifecycle (Ficha 02 §11). */
export type HotelDocumentStatus =
  | 'draft'
  | 'pending'
  | 'approved'
  | 'expired'
  | 'rejected'

/** Who may open a stored document. */
export type HotelDocumentVisibility = 'guest' | 'staff' | 'internal'

/**
 * Why a document exists. `guest_personal` covers passports,
 * invoices and reservation attachments: those must never reach the
 * knowledge base or an AI answer.
 */
export type HotelDocumentClass = 'knowledge' | 'operational' | 'guest_personal'

/** Detected file type of an uploaded document. */
export type HotelDocumentFileType = 'pdf' | 'jpeg' | 'png' | 'webp'

/** Actions recorded in `hotel_audit_events` (Ficha 02 §12). */
export type HotelAuditAction =
  | 'conversation.assigned'
  | 'conversation.transferred'
  | 'conversation.department_changed'
  | 'conversation.category_changed'
  | 'conversation.priority_changed'
  | 'conversation.note_created'
  | 'conversation.status_changed'
  | 'conversation.resolved'
  | 'conversation.reopened'
  | 'conversation.ai_disabled'
  | 'conversation.ai_enabled'
  | 'document.uploaded'
  | 'document.deleted'
  | 'document.approved'
  | 'knowledge.created'
  | 'knowledge.updated'
  | 'knowledge.submitted'
  | 'knowledge.version_created'
  | 'knowledge.approved'
  | 'knowledge.rejected'
  | 'knowledge.archived'
  | 'knowledge.expired'
  | 'knowledge.imported'
  | 'permissions.changed'
  | 'member.department_changed'

export interface HotelAuditEventInput {
  accountId: string
  /** auth.uid() of the person who acted. Never taken from a request body. */
  actorUserId: string
  action: HotelAuditAction
  entityType: 'conversation' | 'document' | 'knowledge' | 'member'
  entityId: string | null
  metadata?: Record<string, unknown>
}
