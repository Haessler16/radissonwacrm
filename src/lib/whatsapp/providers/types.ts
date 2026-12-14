// ============================================================
// WhatsApp provider contract.
//
// The goal (Ficha 02 §9) is that business code never speaks the Meta
// envelope. Meta stays a thin wrapper around the tested `meta-api.ts`;
// the mock lets the whole inbox run with no credential and no network.
//
// What is intentionally narrow here: sends, webhook signature check and
// webhook normalization. Templates, media upload and broadcasts still
// call `meta-api.ts` directly — wrapping them without a consumer would
// be an artificial interface, which the ficha forbids. They are listed
// in `docs/radisson/whatsapp-provider.md` as the remaining work.
// ============================================================

import type { WaIdentity } from '@/lib/whatsapp/wa-identity'

export type WhatsAppProviderKind = 'mock' | 'meta'

/** Per-account credentials resolved by the caller from `whatsapp_config`. */
export interface ProviderCredentials {
  phoneNumberId: string
  accessToken: string
}

export interface SendTextInput extends ProviderCredentials {
  /** Phone digits or a BSUID. */
  to: string
  text: string
  contextMessageId?: string
  /**
   * Optional idempotency key. The mock uses it to simulate Meta's
   * duplicate delivery; the Meta provider ignores it (Meta has no
   * idempotency header for messages).
   */
  idempotencyKey?: string
}

export interface SendResult {
  messageId: string
  provider: WhatsAppProviderKind
  /** True only for the mock — never rendered to a guest. */
  simulated: boolean
}

export type NormalizedContent =
  | { kind: 'text'; text: string }
  | {
      kind: 'media'
      mediaType: 'image' | 'video' | 'audio' | 'document' | 'sticker'
      mediaId: string | null
      caption: string | null
      filename: string | null
    }
  | { kind: 'interactive'; replyId: string; title: string | null }
  | { kind: 'unsupported'; reason: string }

export type NormalizedEvent =
  | {
      kind: 'message'
      direction: 'inbound'
      wamid: string
      from: WaIdentity
      at: string
      content: NormalizedContent
      replyTo: string | null
    }
  | {
      kind: 'status'
      wamid: string
      status: 'sent' | 'delivered' | 'read' | 'failed'
      at: string
      recipient: string | null
    }
  | {
      kind: 'reaction'
      wamid: string
      targetWamid: string
      from: WaIdentity
      emoji: string | null
      at: string
    }

export interface WebhookVerificationInput {
  rawBody: string
  signatureHeader: string | null
}

export interface WhatsAppProvider {
  readonly kind: WhatsAppProviderKind

  sendText(input: SendTextInput): Promise<SendResult>

  /** True when the request really came from the provider. */
  verifyWebhookSignature(input: WebhookVerificationInput): boolean

  /** Provider payload → domain events. Never throws on unknown shapes. */
  normalizeWebhook(payload: unknown): NormalizedEvent[]
}

/** Typed send failure — callers map it to their own HTTP shape. */
export class WhatsAppProviderError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'WhatsAppProviderError'
    this.code = code
  }
}
