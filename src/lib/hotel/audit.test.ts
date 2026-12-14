import { describe, expect, it } from 'vitest'
import { AUDITED_ACTIONS, buildAuditEvent, sanitizeMetadata } from './audit'

describe('hotel audit events', () => {
  it('builds the row from server-side identity only', () => {
    const row = buildAuditEvent({
      accountId: 'acct-1',
      actorUserId: 'user-1',
      action: 'conversation.transferred',
      entityType: 'conversation',
      entityId: 'cv-1',
      metadata: { from: 'reception', to: 'events' },
    })
    expect(row).toEqual({
      account_id: 'acct-1',
      actor_user_id: 'user-1',
      action: 'conversation.transferred',
      entity_type: 'conversation',
      entity_id: 'cv-1',
      metadata: { from: 'reception', to: 'events' },
    })
  })

  it('refuses to write without an account or an actor', () => {
    expect(() =>
      buildAuditEvent({
        accountId: '',
        actorUserId: 'user-1',
        action: 'conversation.assigned',
        entityType: 'conversation',
        entityId: null,
      }),
    ).toThrow(/account_id/)
    expect(() =>
      buildAuditEvent({
        accountId: 'acct-1',
        actorUserId: '',
        action: 'conversation.assigned',
        entityType: 'conversation',
        entityId: null,
      }),
    ).toThrow(/actor/)
  })

  it('drops secret keys and truncates long values', () => {
    const clean = sanitizeMetadata({
      to: 'events',
      access_token: 'abc',
      apiKey: 'abc',
      message_text: 'conteúdo do hóspede',
      reason: 'x'.repeat(900),
      empty: undefined,
    })
    expect(clean).not.toHaveProperty('access_token')
    expect(clean).not.toHaveProperty('apiKey')
    expect(clean).not.toHaveProperty('message_text')
    expect(clean).not.toHaveProperty('empty')
    expect(String(clean.reason)).toHaveLength(500)
  })

  it('covers the actions the ficha lists', () => {
    expect(AUDITED_ACTIONS).toEqual(
      expect.arrayContaining([
        'conversation.assigned',
        'conversation.transferred',
        'conversation.status_changed',
        'conversation.ai_disabled',
        'conversation.ai_enabled',
        'document.uploaded',
        'document.deleted',
        'knowledge.approved',
        'knowledge.rejected',
        'permissions.changed',
      ]),
    )
  })
})
