import { normalizeMetaWebhook } from './normalize'
import {
  WhatsAppProviderError,
  type NormalizedEvent,
  type SendResult,
  type SendTextInput,
  type WebhookVerificationInput,
  type WhatsAppProvider,
} from './types'

export interface SentRecord {
  messageId: string
  to: string
  text: string
  at: string
  idempotencyKey?: string
}

export interface MockProviderOptions {
  /** Injectable clock for deterministic tests. */
  now?: () => number
  /**
   * When set, every send fails with this code/message. Lets the send path
   * be exercised without editing code (`MOCK_FAIL_CODE`).
   */
  failWith?: { code: string; message: string } | null
}

/**
 * Development provider (Ficha 02 §9.3). No network, no credential, no
 * WhatsApp Web. It records what would have been sent so the inbox, the
 * flows engine and the tests can run offline.
 *
 * Safety: constructing it under `NODE_ENV=production` throws. That is the
 * guard that keeps a forgotten `WHATSAPP_PROVIDER=mock` from turning a
 * real hotel into a fake inbox (risk RP-03 in `adaptation-plan.md`).
 */
export class MockWhatsAppProvider implements WhatsAppProvider {
  readonly kind = 'mock' as const

  private readonly now: () => number
  private readonly failWith: { code: string; message: string } | null
  private readonly sent: SentRecord[] = []
  private readonly byIdempotencyKey = new Map<string, SentRecord>()
  private sequence = 0

  constructor(options: MockProviderOptions = {}) {
    if (process.env.NODE_ENV === 'production') {
      throw new Error(
        'MockWhatsAppProvider refuses to run in production — set WHATSAPP_PROVIDER=meta',
      )
    }
    this.now = options.now ?? (() => Date.now())
    this.failWith = options.failWith ?? null
  }

  async sendText(input: SendTextInput): Promise<SendResult> {
    if (!input.to?.trim()) {
      throw new WhatsAppProviderError('invalid_recipient', 'Recipient is required')
    }
    if (!input.text?.trim()) {
      throw new WhatsAppProviderError('empty_message', 'Text is required')
    }

    if (this.failWith) {
      throw new WhatsAppProviderError(this.failWith.code, this.failWith.message)
    }

    if (input.idempotencyKey) {
      const existing = this.byIdempotencyKey.get(input.idempotencyKey)
      if (existing) {
        // Same key → same message, no second record. Mirrors Meta's
        // "this already exists" behaviour that the webhook dedupe relies on.
        return { messageId: existing.messageId, provider: 'mock', simulated: true }
      }
    }

    this.sequence += 1
    const record: SentRecord = {
      messageId: `wamid.mock.${this.sequence}`,
      to: input.to,
      text: input.text,
      at: new Date(this.now()).toISOString(),
      idempotencyKey: input.idempotencyKey,
    }
    this.sent.push(record)
    if (input.idempotencyKey) {
      this.byIdempotencyKey.set(input.idempotencyKey, record)
    }
    return { messageId: record.messageId, provider: 'mock', simulated: true }
  }

  /**
   * No signature exists for a simulated webhook. In development the
   * endpoint is reachable only from localhost; returning true keeps the
   * mock flow usable without inventing a fake secret.
   */
  verifyWebhookSignature(): boolean {
    return true
  }

  normalizeWebhook(payload: unknown): NormalizedEvent[] {
    return normalizeMetaWebhook(payload)
  }

  // ------------------------------------------------------------
  // Test / development helpers — not part of WhatsAppProvider.
  // ------------------------------------------------------------

  /** Everything the mock "sent", in order. */
  sentMessages(): readonly SentRecord[] {
    return [...this.sent]
  }

  /** Delivery states a real provider would report for one message. */
  deliveryTimeline(_messageId: string): Array<{
    status: 'sent' | 'delivered' | 'read'
    at: string
  }> {
    const base = this.now()
    return (['sent', 'delivered', 'read'] as const).map((status, index) => ({
      status,
      at: new Date(base + index * 1000).toISOString(),
    }))
  }

  /** Build a Meta-shaped inbound payload so the normalizer can be reused. */
  static inboundPayload(input: {
    from: string
    text: string
    wamid?: string
    name?: string
    timestamp?: number
    phoneNumberId?: string
  }): unknown {
    return {
      object: 'whatsapp_business_account',
      entry: [
        {
          id: 'mock-waba',
          changes: [
            {
              field: 'messages',
              value: {
                messaging_product: 'whatsapp',
                metadata: { phone_number_id: input.phoneNumberId ?? 'mock-phone-number' },
                contacts: [
                  {
                    profile: { name: input.name ?? 'Hóspede de teste' },
                    wa_id: input.from,
                  },
                ],
                messages: [
                  {
                    from: input.from,
                    id: input.wamid ?? 'wamid.mock.inbound',
                    timestamp: String(
                      input.timestamp ?? Math.floor(Date.now() / 1000),
                    ),
                    type: 'text',
                    text: { body: input.text },
                  },
                ],
              },
            },
          ],
        },
      ],
    }
  }
}
