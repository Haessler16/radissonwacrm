import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MockWhatsAppProvider,
  ProviderConfigurationError,
  createWhatsAppProvider,
  isMockProviderAllowed,
  resolveProviderKind,
} from './index'
import { normalizeMetaWebhook } from './normalize'
import { WhatsAppProviderError } from './types'

afterEach(() => {
  vi.unstubAllEnvs()
})

const creds = { phoneNumberId: 'pn-1', accessToken: 'token-1' }

describe('provider configuration', () => {
  it('defaults to meta and accepts the two documented values', () => {
    expect(resolveProviderKind(undefined)).toBe('meta')
    expect(resolveProviderKind('')).toBe('meta')
    expect(resolveProviderKind('meta')).toBe('meta')
    expect(resolveProviderKind('MOCK')).toBe('mock')
  })

  it('rejects any other value instead of guessing', () => {
    expect(() => resolveProviderKind('waha')).toThrow(ProviderConfigurationError)
    expect(() => resolveProviderKind('whatsapp-web')).toThrow(/mock.*meta/)
  })

  it('forbids the mock in production', () => {
    expect(isMockProviderAllowed('production')).toBe(false)
    expect(isMockProviderAllowed('development')).toBe(true)
    vi.stubEnv('NODE_ENV', 'production')
    expect(() => createWhatsAppProvider({ kind: 'mock' })).toThrow(
      /not allowed in production/,
    )
    expect(() => new MockWhatsAppProvider()).toThrow(/production/)
  })

  it('builds the mock outside production', () => {
    const provider = createWhatsAppProvider({ kind: 'mock' })
    expect(provider.kind).toBe('mock')
  })
})

describe('mock provider', () => {
  it('sends text in memory and returns a simulated id', async () => {
    const provider = new MockWhatsAppProvider({ now: () => 1000 })
    const result = await provider.sendText({ ...creds, to: '5511999999999', text: 'Olá' })

    expect(result).toEqual({
      messageId: 'wamid.mock.1',
      provider: 'mock',
      simulated: true,
    })
    expect(provider.sentMessages()).toHaveLength(1)
    expect(provider.sentMessages()[0]).toMatchObject({
      to: '5511999999999',
      text: 'Olá',
      at: new Date(1000).toISOString(),
    })
  })

  it('simulates a duplicate: same idempotency key, one record', async () => {
    const provider = new MockWhatsAppProvider()
    const input = {
      ...creds,
      to: '5511999999999',
      text: 'Olá',
      idempotencyKey: 'retry-1',
    }
    const first = await provider.sendText(input)
    const second = await provider.sendText(input)

    expect(second.messageId).toBe(first.messageId)
    expect(provider.sentMessages()).toHaveLength(1)
  })

  it('rejects an empty recipient or text as a typed error', async () => {
    const provider = new MockWhatsAppProvider()
    await expect(
      provider.sendText({ ...creds, to: '', text: 'oi' }),
    ).rejects.toBeInstanceOf(WhatsAppProviderError)
    await expect(
      provider.sendText({ ...creds, to: '5511', text: '  ' }),
    ).rejects.toThrow(/Text is required/)
  })

  it('simulates a failure with the configured code', async () => {
    const provider = new MockWhatsAppProvider({
      failWith: { code: '131047', message: 'Re-engagement window expired' },
    })
    await expect(
      provider.sendText({ ...creds, to: '5511', text: 'oi' }),
    ).rejects.toMatchObject({ code: '131047' })
    expect(provider.sentMessages()).toHaveLength(0)
  })

  it('emits the sent → delivered → read timeline', () => {
    const provider = new MockWhatsAppProvider({ now: () => 5000 })
    expect(provider.deliveryTimeline('wamid.mock.1').map((s) => s.status)).toEqual([
      'sent',
      'delivered',
      'read',
    ])
  })

  it('accepts a simulated webhook and normalizes it', () => {
    const provider = new MockWhatsAppProvider()
    const events = provider.normalizeWebhook(
      MockWhatsAppProvider.inboundPayload({
        from: '5511999999999',
        text: 'Preciso de estacionamento',
        wamid: 'wamid.in.1',
        timestamp: 1700000000,
      }),
    )
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      kind: 'message',
      wamid: 'wamid.in.1',
      content: { kind: 'text', text: 'Preciso de estacionamento' },
    })
  })

  it('defaults the inbound payload timestamp to now, not the Unix epoch', () => {
    const before = Math.floor(Date.now() / 1000)
    const payload = MockWhatsAppProvider.inboundPayload({
      from: '5511999999999',
      text: 'Olá',
    }) as {
      entry: {
        changes: {
          value: { messages: { timestamp: string }[] }
        }[]
      }[]
    }
    const timestamp = Number(
      payload.entry[0].changes[0].value.messages[0].timestamp,
    )
    expect(timestamp).toBeGreaterThanOrEqual(before)
    expect(timestamp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000))
  })
})

describe('webhook normalization', () => {
  it('reads text, media, interactive replies and statuses', () => {
    const payload = {
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: '5511', profile: { name: 'Ana' } }],
                messages: [
                  {
                    from: '5511',
                    id: 'wamid.1',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'Café da manhã?' },
                  },
                  {
                    from: '5511',
                    id: 'wamid.2',
                    timestamp: '1700000001',
                    type: 'image',
                    image: { id: 'media-1', caption: 'quarto' },
                  },
                  {
                    from: '5511',
                    id: 'wamid.3',
                    timestamp: '1700000002',
                    type: 'interactive',
                    interactive: {
                      button_reply: { id: 'yes', title: 'Sim' },
                    },
                  },
                ],
                statuses: [
                  { id: 'wamid.out', status: 'delivered', timestamp: '1700000003' },
                  { id: 'wamid.out2', status: 'deleted', timestamp: '1700000003' },
                ],
              },
            },
          ],
        },
      ],
    }

    const events = normalizeMetaWebhook(payload)
    expect(events).toHaveLength(4)
    expect(events[0]).toMatchObject({ kind: 'message', content: { kind: 'text' } })
    expect(events[1]).toMatchObject({
      kind: 'message',
      content: { kind: 'media', mediaType: 'image', mediaId: 'media-1' },
    })
    expect(events[2]).toMatchObject({
      kind: 'message',
      content: { kind: 'interactive', replyId: 'yes' },
    })
    expect(events[3]).toMatchObject({ kind: 'status', status: 'delivered' })
  })

  it('answers an empty list for a malformed payload instead of throwing', () => {
    expect(normalizeMetaWebhook(null)).toEqual([])
    expect(normalizeMetaWebhook({ entry: 'nope' })).toEqual([])
    expect(normalizeMetaWebhook({})).toEqual([])
  })
})
