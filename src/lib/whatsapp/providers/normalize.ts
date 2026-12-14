import { resolveInboundIdentity, isBusinessScopedUserId } from '@/lib/whatsapp/wa-identity'
import type {
  NormalizedContent,
  NormalizedEvent,
} from './types'

// ============================================================
// Meta webhook envelope → domain events.
//
// The inbound webhook route still has its own proven parser (it also
// handles idempotency, ordering and media mirroring). This module is the
// provider-level normalizer: the same payload in, a small event list out.
// It never throws on an unknown shape — a malformed payload yields `[]`
// so the caller answers 200 and stops Meta from retrying forever.
// ============================================================

interface MetaMessage {
  id?: string
  from?: string
  from_user_id?: string
  from_parent_user_id?: string
  timestamp?: string
  type?: string
  context?: { id?: string }
  text?: { body?: string }
  image?: { id?: string; caption?: string }
  video?: { id?: string; caption?: string }
  audio?: { id?: string }
  document?: { id?: string; caption?: string; filename?: string }
  sticker?: { id?: string }
  button?: { payload?: string; text?: string }
  interactive?: {
    button_reply?: { id?: string; title?: string }
    list_reply?: { id?: string; title?: string }
  }
  errors?: { code?: number; title?: string }[]
}

interface MetaStatus {
  id?: string
  status?: string
  timestamp?: string
  recipient_id?: string
}

interface MetaContact {
  wa_id?: string
  user_id?: string
  parent_user_id?: string
  profile?: { name?: string; username?: string }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function atFrom(timestamp: string | undefined): string {
  const seconds = Number(timestamp)
  if (Number.isFinite(seconds) && seconds > 0) {
    return new Date(seconds * 1000).toISOString()
  }
  return new Date(0).toISOString()
}

function normalizeContent(message: MetaMessage): NormalizedContent {
  switch (message.type) {
    case 'text':
      return { kind: 'text', text: message.text?.body ?? '' }
    case 'image':
      return {
        kind: 'media',
        mediaType: 'image',
        mediaId: message.image?.id ?? null,
        caption: message.image?.caption ?? null,
        filename: null,
      }
    case 'video':
      return {
        kind: 'media',
        mediaType: 'video',
        mediaId: message.video?.id ?? null,
        caption: message.video?.caption ?? null,
        filename: null,
      }
    case 'audio':
      return {
        kind: 'media',
        mediaType: 'audio',
        mediaId: message.audio?.id ?? null,
        caption: null,
        filename: null,
      }
    case 'document':
      return {
        kind: 'media',
        mediaType: 'document',
        mediaId: message.document?.id ?? null,
        caption: message.document?.caption ?? null,
        filename: message.document?.filename ?? null,
      }
    case 'sticker':
      return {
        kind: 'media',
        mediaType: 'sticker',
        mediaId: message.sticker?.id ?? null,
        caption: null,
        filename: null,
      }
    case 'button': {
      const replyId = message.button?.payload
      return replyId
        ? { kind: 'interactive', replyId, title: message.button?.text ?? null }
        : { kind: 'unsupported', reason: 'button without payload' }
    }
    case 'interactive': {
      const reply =
        message.interactive?.button_reply ?? message.interactive?.list_reply
      return reply?.id
        ? { kind: 'interactive', replyId: reply.id, title: reply.title ?? null }
        : { kind: 'unsupported', reason: 'interactive without reply id' }
    }
    default:
      return { kind: 'unsupported', reason: `type ${message.type ?? 'unknown'}` }
  }
}

const KNOWN_STATUSES = new Set(['sent', 'delivered', 'read', 'failed'])

/** True when a send target is a BSUID instead of a phone. */
export function isBsuidTarget(target: string): boolean {
  return isBusinessScopedUserId(target)
}

export function normalizeMetaWebhook(payload: unknown): NormalizedEvent[] {
  const root = asRecord(payload)
  if (!root) return []

  const events: NormalizedEvent[] = []

  for (const entry of asArray(root.entry)) {
    const entryRecord = asRecord(entry)
    if (!entryRecord) continue

    for (const change of asArray(entryRecord.changes)) {
      const changeRecord = asRecord(change)
      const value = asRecord(changeRecord?.value)
      if (!value) continue

      const contacts = asArray(value.contacts)
        .map(asRecord)
        .filter((c): c is Record<string, unknown> => c !== null)
      const contact = contacts[0] as MetaContact | undefined

      for (const raw of asArray(value.messages)) {
        const message = asRecord(raw) as MetaMessage | null
        if (!message?.id) continue
        events.push({
          kind: 'message',
          direction: 'inbound',
          wamid: message.id,
          from: resolveInboundIdentity(message, contact),
          at: atFrom(message.timestamp),
          content: normalizeContent(message),
          replyTo: message.context?.id ?? null,
        })
      }

      for (const raw of asArray(value.statuses)) {
        const status = asRecord(raw) as MetaStatus | null
        if (!status?.id || !status.status) continue
        if (!KNOWN_STATUSES.has(status.status)) continue
        events.push({
          kind: 'status',
          wamid: status.id,
          status: status.status as 'sent' | 'delivered' | 'read' | 'failed',
          at: atFrom(status.timestamp),
          recipient: status.recipient_id ?? null,
        })
      }

      for (const raw of asArray(value.reactions)) {
        const reaction = asRecord(raw)
        if (!reaction) continue
        const target = typeof reaction.message_id === 'string' ? reaction.message_id : null
        if (!target) continue
        events.push({
          kind: 'reaction',
          wamid: `${target}:reaction`,
          targetWamid: target,
          from: resolveInboundIdentity({}, contact),
          emoji: typeof reaction.emoji === 'string' ? reaction.emoji : null,
          at: atFrom(
            typeof reaction.timestamp === 'string' ? reaction.timestamp : undefined,
          ),
        })
      }
    }
  }

  return events
}
