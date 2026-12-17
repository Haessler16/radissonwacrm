import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Mock mode must never call Meta, for any message type. This test stubs
 * the Meta sender module and asserts it stays untouched while the mock
 * provider records one simulated send.
 */
vi.mock('@/lib/whatsapp/meta-api', () => ({
  sendTextMessage: vi.fn(async () => {
    throw new Error('Meta must not be called in mock mode')
  }),
  sendTemplateMessage: vi.fn(async () => {
    throw new Error('Meta must not be called in mock mode')
  }),
  sendMediaMessage: vi.fn(async () => {
    throw new Error('Meta must not be called in mock mode')
  }),
  sendInteractiveButtons: vi.fn(async () => {
    throw new Error('Meta must not be called in mock mode')
  }),
  sendInteractiveList: vi.fn(async () => {
    throw new Error('Meta must not be called in mock mode')
  }),
}))

vi.mock('@/lib/whatsapp/credentials', () => ({
  loadMetaCredentials: vi.fn(async () => ({
    ok: false,
    reason: 'not_configured',
  })),
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  decrypt: (v: string) => v,
  encrypt: (v: string) => v,
  isLegacyFormat: () => false,
}))

vi.mock('@/lib/flows/admin-client', () => ({
  supabaseAdmin: () => {
    const builder: Record<string, unknown> = {
      select: () => builder,
      update: () => builder,
      eq: () => builder,
      in: () => builder,
      maybeSingle: async () => ({ data: null, error: null }),
      then: (resolve: (r: { data: unknown[]; error: null }) => unknown) =>
        resolve({ data: [], error: null }),
    }
    return { from: () => builder }
  },
}))

vi.mock('@/lib/whatsapp/message-status-sync', () => ({
  applyPendingMessageStatuses: vi.fn(async () => []),
}))

function sendDb(captured: { message?: Record<string, unknown> }): SupabaseClient {
  const builder: Record<string, unknown> = {
    select: () => builder,
    eq: () => builder,
    insert: (row: Record<string, unknown>) => {
      captured.message = row
      return builder
    },
    update: () => builder,
    maybeSingle: async () => ({ data: null, error: null }),
    single: async () => {
      const table = builder.__table
      if (table === 'conversations') {
        return {
          data: { id: 'cv-1', contact: { id: 'ct-1', phone: '+15551234567' } },
          error: null,
        }
      }
      if (table === 'messages') return { data: { id: 'msg-1' }, error: null }
      return { data: null, error: null }
    },
    then: (resolve: (r: { data: unknown[]; error: null }) => unknown) =>
      resolve({ data: [], error: null }),
  }
  return {
    from(table: string) {
      builder.__table = table
      return builder
    },
  } as unknown as SupabaseClient
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('sendMessageToConversation — mock provider integration', () => {
  it('stores the message and returns a simulated id for text, template and media', async () => {
    vi.stubEnv('WHATSAPP_PROVIDER', 'mock')
    vi.stubEnv('NODE_ENV', 'test')
    vi.resetModules()

    const { sendMessageToConversation } = await import('./send-message')
    const { resetWhatsAppProviderForTests } = await import('./providers')
    resetWhatsAppProviderForTests()

    const capturedText: { message?: Record<string, unknown> } = {}
    const textResult = await sendMessageToConversation(
      sendDb(capturedText),
      'acct-1',
      { conversationId: 'cv-1', messageType: 'text', contentText: 'Olá' },
    )
    expect(textResult.simulated).toBe(true)
    expect(textResult.whatsappMessageId).toMatch(/^wamid\.mock\./)
    expect(capturedText.message?.content_text).toBe('Olá')

    const capturedMedia: { message?: Record<string, unknown> } = {}
    const mediaResult = await sendMessageToConversation(
      sendDb(capturedMedia),
      'acct-1',
      {
        conversationId: 'cv-1',
        messageType: 'image',
        mediaUrl: 'https://example.com/photo.jpg',
        contentText: 'foto',
      },
    )
    expect(mediaResult.simulated).toBe(true)
    expect(capturedMedia.message?.content_text).toBe('foto')

    const capturedTemplate: { message?: Record<string, unknown> } = {}
    const templateResult = await sendMessageToConversation(
      sendDb(capturedTemplate),
      'acct-1',
      {
        conversationId: 'cv-1',
        messageType: 'template',
        templateName: 'checkin',
        contentText: 'Bem-vindo',
      },
    )
    expect(templateResult.simulated).toBe(true)
    expect(capturedTemplate.message?.content_text).toBe('Bem-vindo')

    const { getWhatsAppProvider } = await import('./providers')
    const provider = getWhatsAppProvider() as unknown as {
      sentMessages(): readonly unknown[]
    }
    expect(provider.sentMessages()).toHaveLength(3)
  })
})
