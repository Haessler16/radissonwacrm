import type {
  ConversationPriority,
  ConversationStatus,
  HotelConversationStatus,
} from './types'

export interface HotelStatusDefinition {
  readonly key: HotelConversationStatus
  readonly label: string
  /** Legacy column value this state is stored as. */
  readonly legacy: ConversationStatus
  /** True while the thread still needs attention. */
  readonly open: boolean
}

export const HOTEL_CONVERSATION_STATUSES: readonly HotelStatusDefinition[] = [
  { key: 'new', label: 'Nova conversa', legacy: 'open', open: true },
  { key: 'in_progress', label: 'Em atendimento', legacy: 'open', open: true },
  { key: 'waiting_guest', label: 'Aguardando hóspede', legacy: 'pending', open: true },
  { key: 'waiting_team', label: 'Aguardando equipe', legacy: 'pending', open: true },
  { key: 'resolved', label: 'Resolvida', legacy: 'closed', open: false },
] as const

const BY_KEY = new Map(HOTEL_CONVERSATION_STATUSES.map((s) => [s.key, s]))

/** Backfill used by migration 072. `open` cannot distinguish new/in_progress. */
export const LEGACY_TO_HOTEL_STATUS: Record<
  ConversationStatus,
  HotelConversationStatus
> = {
  open: 'in_progress',
  pending: 'waiting_team',
  closed: 'resolved',
}

/**
 * Hotel state → legacy column. Two hotel states can share one legacy
 * value (`new` and `in_progress` are both `open`), which is why the
 * legacy column cannot be the source of truth for the new UI.
 */
export const HOTEL_TO_LEGACY_STATUS: Record<
  HotelConversationStatus,
  ConversationStatus
> = {
  new: 'open',
  in_progress: 'open',
  waiting_guest: 'pending',
  waiting_team: 'pending',
  resolved: 'closed',
}

export function isHotelConversationStatus(
  value: unknown,
): value is HotelConversationStatus {
  return typeof value === 'string' && BY_KEY.has(value as HotelConversationStatus)
}

export function statusLabel(status: HotelConversationStatus): string {
  return BY_KEY.get(status)?.label ?? status
}

export const CONVERSATION_PRIORITIES: readonly ConversationPriority[] = [
  'normal',
  'high',
  'urgent',
] as const

export const PRIORITY_LABELS: Record<ConversationPriority, string> = {
  normal: 'Normal',
  high: 'Alta',
  urgent: 'Urgente',
}

export function isConversationPriority(value: unknown): value is ConversationPriority {
  return (
    typeof value === 'string' &&
    (CONVERSATION_PRIORITIES as readonly string[]).includes(value)
  )
}

export function priorityLabel(priority: ConversationPriority): string {
  return PRIORITY_LABELS[priority] ?? priority
}

export function isOpenStatus(status: HotelConversationStatus): boolean {
  return BY_KEY.get(status)?.open ?? false
}

export function toHotelStatus(status: ConversationStatus): HotelConversationStatus {
  return LEGACY_TO_HOTEL_STATUS[status]
}

export function toLegacyStatus(status: HotelConversationStatus): ConversationStatus {
  return HOTEL_TO_LEGACY_STATUS[status]
}

export interface TransitionContext {
  /** Caller holds `conversation.reopen`. */
  canReopen: boolean
  /**
   * Caller holds `conversation.resolve`. A resolution can only be undone
   * by reopening, never by jumping straight to a working state.
   */
  canResolve: boolean
}

const ALLOWED: Record<HotelConversationStatus, HotelConversationStatus[]> = {
  new: ['in_progress', 'waiting_guest', 'waiting_team', 'resolved'],
  in_progress: ['new', 'waiting_guest', 'waiting_team', 'resolved'],
  waiting_guest: ['in_progress', 'waiting_team', 'resolved'],
  waiting_team: ['in_progress', 'waiting_guest', 'resolved'],
  resolved: ['new', 'in_progress'],
}

/**
 * Whether a state change is legal. Rules from Ficha 02 §8.2:
 * resolving requires `conversation.resolve`; reopening requires
 * `conversation.reopen`. Same-state writes are a no-op, not an error.
 */
export function canTransitionConversation(
  from: HotelConversationStatus,
  to: HotelConversationStatus,
  ctx: TransitionContext,
): boolean {
  if (from === to) return true
  if (!ALLOWED[from].includes(to)) return false
  if (to === 'resolved') return ctx.canResolve
  if (from === 'resolved') return ctx.canReopen
  return true
}

/**
 * A conversation may only be assigned to someone who works in the
 * department that owns the thread. Managers are the exception: the
 * `management` department can supervise any queue.
 */
export function canAssignToDepartment(
  assigneeDepartments: readonly string[],
  conversationDepartment: string,
): boolean {
  return (
    assigneeDepartments.includes(conversationDepartment) ||
    assigneeDepartments.includes('management')
  )
}

export interface AssignmentUpdate {
  assigned_agent_id: string | null
  /** `updated_at` value the client saw — used for optimistic concurrency. */
  expectedUpdatedAt?: string
}

/**
 * Build the conditional UPDATE payload for taking a conversation.
 *
 * Ficha 02 §8.3: two receptionists may open the same thread. The caller
 * must pass the `updated_at` it read; the server applies the update with
 * `.eq('updated_at', expectedUpdatedAt)` so the loser of the race gets
 * zero rows instead of silently overwriting the winner. Kept pure so
 * the condition can be unit-tested.
 */
export function buildAssignmentUpdate(
  assigneeUserId: string | null,
  expectedUpdatedAt: string | null,
): AssignmentUpdate {
  return {
    assigned_agent_id: assigneeUserId,
    expectedUpdatedAt: expectedUpdatedAt ?? undefined,
  }
}
