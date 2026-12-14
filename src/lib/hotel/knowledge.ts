import type {
  KnowledgeAudience,
  KnowledgeStatus,
} from './types'

export interface KnowledgeValidity {
  status: KnowledgeStatus
  audience: KnowledgeAudience
  /** ISO date or null when the document has no start date. */
  validFrom?: string | null
  /** ISO date or null when the document never expires. */
  validTo?: string | null
}

export interface RetrievalOptions {
  /** Who is asking. A guest may only receive `guest` content. */
  audience: KnowledgeAudience
  now?: Date
}

/**
 * True when a document may feed an answer (Ficha 02 §10.1).
 *
 * Rules, all mandatory:
 * 1. `approved` only — draft/pending/expired never answer.
 * 2. Inside the validity window (inclusive bounds; a bare date means
 *    start of that day in UTC, so `validTo: '2026-12-31'` still covers
 *    the last day).
 * 3. `staff` content never reaches a guest.
 */
export function isKnowledgeRetrievable(
  doc: KnowledgeValidity,
  options: RetrievalOptions,
): boolean {
  if (doc.status !== 'approved') return false
  if (options.audience === 'guest' && doc.audience !== 'guest') return false
  return isWithinValidity(doc.validFrom, doc.validTo, options.now ?? new Date())
}

export function isWithinValidity(
  validFrom: string | null | undefined,
  validTo: string | null | undefined,
  now: Date,
): boolean {
  const from = validFrom ? Date.parse(validFrom) : null
  if (from !== null && !Number.isNaN(from) && now.getTime() < from) return false

  const to = validTo ? Date.parse(validTo) : null
  if (to !== null && !Number.isNaN(to)) {
    // A date-only `validTo` means "through the end of that day".
    const end = /^\d{4}-\d{2}-\d{2}$/.test(validTo as string)
      ? to + 24 * 60 * 60 * 1000
      : to
    if (now.getTime() >= end) return false
  }
  return true
}

/** A document can only be approved when it has an owner of the approval. */
export function approveKnowledge(
  doc: KnowledgeValidity,
  approverUserId: string,
  now: Date = new Date(),
): {
  status: 'approved'
  approved_by: string
  approved_at: string
  last_reviewed_at: string
} {
  if (!approverUserId) throw new Error('approveKnowledge needs an approver')
  if (doc.status === 'expired') {
    throw new Error('An expired document must be edited before approval')
  }
  const iso = now.toISOString()
  return {
    status: 'approved',
    approved_by: approverUserId,
    approved_at: iso,
    last_reviewed_at: iso,
  }
}

/**
 * A document whose `validTo` has passed is expired even if nobody ran a
 * job. Used by the UI badge and by the retrieval filter.
 */
export function effectiveKnowledgeStatus(
  doc: Pick<KnowledgeValidity, 'status' | 'validTo'>,
  now: Date = new Date(),
): KnowledgeStatus {
  if (
    doc.status === 'approved' &&
    doc.validTo &&
    !isWithinValidity(null, doc.validTo, now)
  ) {
    return 'expired'
  }
  return doc.status
}
