import { verifyMetaWebhookSignature } from '@/lib/whatsapp/webhook-signature'
import { sendTextMessage } from '@/lib/whatsapp/meta-api'
import { normalizeMetaWebhook } from './normalize'
import type {
  NormalizedEvent,
  SendResult,
  SendTextInput,
  WebhookVerificationInput,
  WhatsAppProvider,
} from './types'

/**
 * Production provider. A thin wrapper — every network call still lives in
 * `meta-api.ts`, which keeps its 30+ tested functions untouched
 * (`adaptation-plan.md` §6.2).
 *
 * No real number is configured or contacted by this module at import
 * time; credentials arrive per call from `whatsapp_config`.
 */
export class MetaCloudProvider implements WhatsAppProvider {
  readonly kind = 'meta' as const

  async sendText(input: SendTextInput): Promise<SendResult> {
    const { messageId } = await sendTextMessage({
      phoneNumberId: input.phoneNumberId,
      accessToken: input.accessToken,
      to: input.to,
      text: input.text,
      contextMessageId: input.contextMessageId,
    })
    return { messageId, provider: 'meta', simulated: false }
  }

  verifyWebhookSignature(input: WebhookVerificationInput): boolean {
    return verifyMetaWebhookSignature(input.rawBody, input.signatureHeader) !== null
  }

  normalizeWebhook(payload: unknown): NormalizedEvent[] {
    return normalizeMetaWebhook(payload)
  }
}
