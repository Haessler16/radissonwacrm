import { describe, expect, it } from 'vitest'
import {
  HOTEL_CONVERSATION_STATUSES,
  HOTEL_TO_LEGACY_STATUS,
  LEGACY_TO_HOTEL_STATUS,
  buildAssignmentUpdate,
  canAssignToDepartment,
  canTransitionConversation,
  isConversationPriority,
  isHotelConversationStatus,
  isOpenStatus,
  priorityLabel,
  statusLabel,
  toHotelStatus,
  toLegacyStatus,
} from './conversations'

describe('hotel conversation statuses', () => {
  it('defines the five operational states', () => {
    expect(HOTEL_CONVERSATION_STATUSES.map((s) => s.key)).toEqual([
      'new',
      'in_progress',
      'waiting_guest',
      'waiting_team',
      'resolved',
    ])
    expect(isHotelConversationStatus('waiting_team')).toBe(true)
    expect(isHotelConversationStatus('open')).toBe(false)
  })

  it('uses the pt-BR labels from the ficha', () => {
    expect(statusLabel('new')).toBe('Nova conversa')
    expect(statusLabel('in_progress')).toBe('Em atendimento')
    expect(statusLabel('waiting_guest')).toBe('Aguardando hóspede')
    expect(statusLabel('waiting_team')).toBe('Aguardando equipe')
    expect(statusLabel('resolved')).toBe('Resolvida')
  })

  it('maps both directions without losing the legacy column', () => {
    expect(toHotelStatus('open')).toBe(LEGACY_TO_HOTEL_STATUS.open)
    expect(toHotelStatus('pending')).toBe('waiting_team')
    expect(toHotelStatus('closed')).toBe('resolved')
    expect(toLegacyStatus('new')).toBe('open')
    expect(toLegacyStatus('in_progress')).toBe('open')
    expect(toLegacyStatus('waiting_guest')).toBe('pending')
    expect(toLegacyStatus('resolved')).toBe('closed')
    for (const status of HOTEL_CONVERSATION_STATUSES) {
      expect(HOTEL_TO_LEGACY_STATUS[status.key]).toBe(status.legacy)
    }
  })

  it('knows which states still need attention', () => {
    expect(isOpenStatus('new')).toBe(true)
    expect(isOpenStatus('waiting_team')).toBe(true)
    expect(isOpenStatus('resolved')).toBe(false)
  })
})

describe('conversation transitions', () => {
  const allowed = { canReopen: true, canResolve: true }
  const readOnly = { canReopen: false, canResolve: false }

  it('allows the normal flow', () => {
    expect(canTransitionConversation('new', 'in_progress', allowed)).toBe(true)
    expect(canTransitionConversation('in_progress', 'waiting_guest', allowed)).toBe(true)
    expect(canTransitionConversation('waiting_team', 'resolved', allowed)).toBe(true)
  })

  it('requires conversation.resolve to resolve and reopen to reopen', () => {
    expect(canTransitionConversation('in_progress', 'resolved', readOnly)).toBe(false)
    expect(canTransitionConversation('resolved', 'in_progress', readOnly)).toBe(false)
    expect(canTransitionConversation('resolved', 'in_progress', allowed)).toBe(true)
  })

  it('does not allow reopening into an arbitrary working state', () => {
    expect(canTransitionConversation('resolved', 'waiting_team', allowed)).toBe(false)
  })

  it('treats a same-state write as a no-op', () => {
    expect(canTransitionConversation('resolved', 'resolved', readOnly)).toBe(true)
  })
})

describe('assignment rules', () => {
  it('only assigns to the department that owns the thread, or management', () => {
    expect(canAssignToDepartment(['events'], 'events')).toBe(true)
    expect(canAssignToDepartment(['reception'], 'events')).toBe(false)
    expect(canAssignToDepartment(['management'], 'events')).toBe(true)
  })

  it('carries the version it read, so a race cannot overwrite silently', () => {
    expect(buildAssignmentUpdate('user-2', '2026-01-01T00:00:00Z')).toEqual({
      assigned_agent_id: 'user-2',
      expectedUpdatedAt: '2026-01-01T00:00:00Z',
    })
    expect(buildAssignmentUpdate(null, null)).toEqual({
      assigned_agent_id: null,
      expectedUpdatedAt: undefined,
    })
  })
})

describe('conversation priorities (Ficha 03)', () => {
  it('validates and labels the explicit priority values', () => {
    expect(isConversationPriority('normal')).toBe(true)
    expect(isConversationPriority('high')).toBe(true)
    expect(isConversationPriority('urgent')).toBe(true)
    expect(isConversationPriority('automatic')).toBe(false)
    expect(priorityLabel('normal')).toBe('Normal')
    expect(priorityLabel('high')).toBe('Alta')
    expect(priorityLabel('urgent')).toBe('Urgente')
  })
})
