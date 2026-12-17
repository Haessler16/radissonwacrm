import type {
  KnowledgeAudience,
  KnowledgeConsumer,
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
  /** Who is asking. A guest may only receive `guest`/`both` content. */
  audience: KnowledgeConsumer
  now?: Date
}

export interface KnowledgeLifecycleDoc {
  status: KnowledgeStatus
  createdBy?: string | null
  version?: number
}

/**
 * True when a document may feed an answer (Ficha 02 §10 + Ficha 04B).
 *
 * Rules, all mandatory:
 * 1. `approved` only — draft/pending/rejected/expired/archived never answer.
 * 2. Inside the validity window (inclusive bounds; a bare date covers
 *    through the end of that day in UTC).
 * 3. Guest consumers get `guest` or `both`; staff get `staff` or `both`.
 */
export function isKnowledgeRetrievable(
  doc: KnowledgeValidity,
  options: RetrievalOptions,
): boolean {
  if (doc.status !== 'approved') return false
  if (!audienceAllows(doc.audience, options.audience)) return false
  return isWithinValidity(doc.validFrom, doc.validTo, options.now ?? new Date())
}

export function audienceAllows(
  docAudience: KnowledgeAudience,
  consumer: KnowledgeConsumer,
): boolean {
  if (consumer === 'guest') return docAudience === 'guest' || docAudience === 'both'
  // Staff context can use internal procedures, shared content and guest FAQs.
  return true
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

/**
 * Normalise a date-only `validTo` before persisting so the SQL
 * `valid_to >= NOW()` check also covers the whole day.
 */
export function normalizeValidTo(
  validTo: string | null | undefined,
): string | null {
  if (!validTo || !validTo.trim()) return null
  const value = validTo.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return `${value}T23:59:59.999Z`
  }
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? value : new Date(parsed).toISOString()
}

export function normalizeValidFrom(
  validFrom: string | null | undefined,
): string | null {
  if (!validFrom || !validFrom.trim()) return null
  const value = validFrom.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return `${value}T00:00:00.000Z`
  }
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? value : new Date(parsed).toISOString()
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
  if (doc.status === 'archived') {
    throw new Error('An archived document cannot be approved')
  }
  const iso = now.toISOString()
  return {
    status: 'approved',
    approved_by: approverUserId,
    approved_at: iso,
    last_reviewed_at: iso,
  }
}

/** Author and approver must be different people (Ficha 04B §5.3). */
export function canApproveKnowledge(
  doc: Pick<KnowledgeLifecycleDoc, 'status' | 'createdBy'>,
  approverUserId: string,
): boolean {
  if (!approverUserId) return false
  if (doc.status !== 'pending') return false
  if (doc.createdBy && doc.createdBy === approverUserId) return false
  return true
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

export const KNOWLEDGE_STATUS_LABELS: Record<KnowledgeStatus, string> = {
  draft: 'Rascunho',
  pending: 'Aguardando aprovação',
  approved: 'Aprovado',
  rejected: 'Rejeitado',
  expired: 'Expirado',
  archived: 'Arquivado',
}

export const KNOWLEDGE_AUDIENCE_LABELS: Record<KnowledgeAudience, string> = {
  guest: 'Hóspedes',
  staff: 'Equipe interna',
  both: 'Hóspedes e equipe',
}

/** Categories whose content states rates, schedules or policies. */
export const SOURCE_REQUIRED_CATEGORIES = [
  'reservations',
  'availability',
  'rates',
  'breakfast',
  'invoice',
  'parking',
  'hotel_services',
  'modifications',
  'cancellations',
  'events',
  'documents',
] as const

export function requiresSource(category: string): boolean {
  return (SOURCE_REQUIRED_CATEGORIES as readonly string[]).includes(category)
}

export interface KnowledgeFormInput {
  title: string
  question?: string | null
  content: string
  category: string
  department: string
  audience: string
  language: string
  source?: string | null
  internalNotes?: string | null
  validFrom?: string | null
  validTo?: string | null
  nextReviewAt?: string | null
}

/** Pure validation shared by the editor and the import preview. */
export function validateKnowledgeInput(
  input: Partial<KnowledgeFormInput>,
): string[] {
  const errors: string[] = []
  const title = typeof input.title === 'string' ? input.title.trim() : ''
  const content = typeof input.content === 'string' ? input.content.trim() : ''
  if (!title) errors.push('Título é obrigatório.')
  if (!content) errors.push('Conteúdo obrigatório.')
  if (!input.audience || !['guest', 'staff', 'both'].includes(input.audience)) {
    errors.push('Selecione a audiência (hóspedes, equipe ou ambos).')
  }
  if (
    !input.department ||
    !['reception', 'events', 'management'].includes(input.department)
  ) {
    errors.push('Selecione um departamento válido.')
  }
  if (!input.category) errors.push('Selecione uma categoria.')
  if (!input.language || !input.language.trim()) {
    errors.push('Informe o idioma.')
  }
  if (input.category && requiresSource(input.category) && !input.source?.trim()) {
    errors.push('A fonte é obrigatória para tarifas, horários e políticas.')
  }
  if (input.validFrom && input.validTo) {
    const from = Date.parse(input.validFrom)
    const to = Date.parse(normalizeValidTo(input.validTo) ?? input.validTo)
    if (!Number.isNaN(from) && !Number.isNaN(to) && to < from) {
      errors.push('A data final deve ser posterior à data inicial.')
    }
  }
  if (input.nextReviewAt && Number.isNaN(Date.parse(input.nextReviewAt))) {
    errors.push('A data de próxima revisão é inválida.')
  }
  return errors
}

export interface ExistingKnowledgeEntry {
  id: string
  title: string
  question?: string | null
  content: string
  category: string
  status: KnowledgeStatus
}

/** Obvious duplicate: same normalised title or question/content match. */
export function findDuplicateKnowledge(
  candidate: Pick<KnowledgeFormInput, 'title' | 'question'>,
  existing: readonly ExistingKnowledgeEntry[],
  ignoreId?: string,
): ExistingKnowledgeEntry | null {
  const title = normalizeText(candidate.title)
  const question = normalizeText(candidate.question ?? '')
  for (const entry of existing) {
    if (ignoreId && entry.id === ignoreId) continue
    if (title && normalizeText(entry.title) === title) return entry
    if (question && normalizeText(entry.question ?? '') === question) return entry
  }
  return null
}

/** Approved documents in the same category worth reviewing for contradictions. */
export function findRelatedApproved(
  candidate: Pick<KnowledgeFormInput, 'category' | 'title' | 'department'>,
  existing: readonly (ExistingKnowledgeEntry & { department?: string | null })[],
  ignoreId?: string,
): ExistingKnowledgeEntry[] {
  return existing.filter(
    (entry) =>
      entry.id !== ignoreId &&
      entry.status === 'approved' &&
      entry.category === candidate.category &&
      (!candidate.department || !entry.department || entry.department === candidate.department),
  )
}

function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}
