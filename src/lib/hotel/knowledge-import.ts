import {
  findDuplicateKnowledge,
  normalizeValidFrom,
  normalizeValidTo,
  validateKnowledgeInput,
  type ExistingKnowledgeEntry,
  type KnowledgeFormInput,
} from './knowledge'

// ============================================================
// Controlled FAQ import (Ficha 04B §6). Primary format: JSON.
//
// Accepted shapes:
//   [ { title, question?, content, category, department, audience,
//       language, source, valid_from?, valid_to?, next_review_at? }, ... ]
//   { "items": [ ...same objects... ] }
//
// Server-controlled fields are NEVER read from the file:
// account_id, created_by, approved_by, approved_at, status, permissions.
// Every imported row is created as `draft` by the lifecycle RPC.
// ============================================================

export const KNOWLEDGE_IMPORT_MAX_ROWS = 500
export const KNOWLEDGE_IMPORT_MAX_BYTES = 1_000_000

const ALLOWED_FIELDS = [
  'title',
  'question',
  'content',
  'category',
  'department',
  'audience',
  'language',
  'source',
  'internal_notes',
  'valid_from',
  'valid_to',
  'next_review_at',
] as const

const IGNORED_SERVER_FIELDS = [
  'account_id',
  'created_by',
  'approved_by',
  'approved_at',
  'status',
  'permissions',
  'role',
] as const

export interface KnowledgeImportInput extends KnowledgeFormInput {
  validFrom: string | null
  validTo: string | null
  nextReviewAt: string | null
}

export interface KnowledgeImportItem {
  index: number
  status: 'valid' | 'invalid' | 'duplicate'
  input?: KnowledgeImportInput
  errors: string[]
  values?: Record<string, unknown>
  duplicateOf?: { id?: string; title?: string; where: 'file' | 'existing' }
}

export interface KnowledgeImportPreview {
  format: 'json'
  summary: {
    total: number
    valid: number
    invalid: number
    duplicates: number
    ignoredServerFields: string[]
  }
  items: KnowledgeImportItem[]
}

type JsonRecord = Record<string, unknown>

function asString(value: unknown): string | null {
  if (value === null || value === undefined) return null
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function normalizeRow(raw: JsonRecord): KnowledgeImportInput {
  return {
    title: asString(raw.title) ?? '',
    question: asString(raw.question),
    content: asString(raw.content) ?? '',
    category: asString(raw.category) ?? '',
    department: asString(raw.department) ?? '',
    audience: asString(raw.audience) ?? '',
    language: asString(raw.language) ?? 'pt-BR',
    source: asString(raw.source),
    internalNotes: asString(raw.internal_notes),
    validFrom: asString(raw.valid_from),
    validTo: asString(raw.valid_to),
    nextReviewAt: asString(raw.next_review_at),
  }
}

/**
 * Parse raw JSON text into normalised, validated rows. Never throws for
 * invalid rows — they are reported in the preview. Throws only when the
 * file itself is not JSON or has the wrong top-level shape.
 */
export function parseKnowledgeImportText(text: string): {
  rows: KnowledgeImportInput[]
  rawRows: JsonRecord[]
} {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Arquivo JSON inválido.')
  }

  let list: unknown
  if (Array.isArray(parsed)) {
    list = parsed
  } else if (parsed && typeof parsed === 'object' && Array.isArray((parsed as JsonRecord).items)) {
    list = (parsed as JsonRecord).items
  } else {
    throw new Error('O JSON deve ser uma lista de artigos ou um objeto com a chave "items".')
  }

  const arr = list as unknown[]
  if (arr.length > KNOWLEDGE_IMPORT_MAX_ROWS) {
    throw new Error(`Limite de ${KNOWLEDGE_IMPORT_MAX_ROWS} artigos por importação excedido.`)
  }
  if (arr.length === 0) {
    throw new Error('O arquivo não contém artigos.')
  }

  const rawRows: JsonRecord[] = []
  const rows: KnowledgeImportInput[] = []
  for (const entry of arr) {
    const raw: JsonRecord =
      entry && typeof entry === 'object' && !Array.isArray(entry)
        ? (entry as JsonRecord)
        : {}
    rawRows.push(raw)
    rows.push(normalizeRow(raw))
  }
  return { rows, rawRows }
}

/**
 * Validate rows and detect duplicates (inside the file and against the
 * account's existing documents). Pure so it is directly testable.
 */
export function prepareKnowledgeImport(
  rows: readonly KnowledgeImportInput[],
  existing: readonly ExistingKnowledgeEntry[],
  rawRows?: readonly JsonRecord[],
): KnowledgeImportPreview {
  const ignored = new Set<string>()
  const seen: ExistingKnowledgeEntry[] = []
  const items: KnowledgeImportItem[] = []

  rows.forEach((input, index) => {
    const raw = rawRows?.[index]
    if (raw) {
      for (const field of IGNORED_SERVER_FIELDS) {
        if (field in raw) ignored.add(field)
      }
    }
    // Only allowed fields survive into the persisted payload.
    const values: Record<string, unknown> = {}
    if (raw) {
      for (const field of ALLOWED_FIELDS) {
        if (field in raw) values[field] = raw[field]
      }
    }

    const errors = validateKnowledgeInput(input)
    if (input.category && !isCategory(input.category)) {
      errors.push('Categoria inválida.')
    }
    if (input.audience && !['guest', 'staff', 'both'].includes(input.audience)) {
      errors.push('Audiência inválida.')
    }
    if (input.validFrom && Number.isNaN(Date.parse(input.validFrom))) {
      errors.push('Data inicial inválida.')
    }
    if (input.validTo && Number.isNaN(Date.parse(input.validTo))) {
      errors.push('Data final inválida.')
    }
    if (input.language && !/^[a-zA-Z]{2}(-[a-zA-Z]{2})?$/.test(input.language.trim())) {
      errors.push('Idioma inválido (use pt-BR, es ou en).')
    }

    if (errors.length > 0) {
      items.push({ index, status: 'invalid', errors, values })
      return
    }

    const inFile = findDuplicateKnowledge(input, seen)
    if (inFile) {
      items.push({
        index,
        status: 'duplicate',
        errors: [],
        input,
        values,
        duplicateOf: { id: inFile.id, title: inFile.title, where: 'file' },
      })
      return
    }
    const inDb = findDuplicateKnowledge(input, existing)
    if (inDb) {
      items.push({
        index,
        status: 'duplicate',
        errors: [],
        input,
        values,
        duplicateOf: { id: inDb.id, title: inDb.title, where: 'existing' },
      })
      seen.push({ ...input, id: inDb.id, status: inDb.status })
      return
    }

    seen.push({ ...input, id: `import-${index}`, status: 'draft' })
    items.push({ index, status: 'valid', errors: [], input, values })
  })

  return {
    format: 'json',
    summary: {
      total: items.length,
      valid: items.filter((i) => i.status === 'valid').length,
      invalid: items.filter((i) => i.status === 'invalid').length,
      duplicates: items.filter((i) => i.status === 'duplicate').length,
      ignoredServerFields: Array.from(ignored),
    },
    items,
  }
}

export function toRpcPayload(input: KnowledgeImportInput) {
  return {
    p_title: input.title.trim(),
    p_question: input.question?.trim() || null,
    p_content: input.content.trim(),
    p_category: input.category,
    p_department: input.department,
    p_audience: input.audience,
    p_language: input.language.trim(),
    p_source: input.source?.trim() || null,
    p_internal_notes: input.internalNotes?.trim() || null,
    p_valid_from: normalizeValidFrom(input.validFrom),
    p_valid_to: normalizeValidTo(input.validTo),
    p_next_review_at: input.nextReviewAt || null,
  }
}

const VALID_CATEGORIES = new Set([
  'reservations',
  'availability',
  'rates',
  'breakfast',
  'invoice',
  'location',
  'parking',
  'hotel_services',
  'modifications',
  'cancellations',
  'events',
  'documents',
  'complaints',
  'human_support',
  'other',
])

function isCategory(value: string): boolean {
  return VALID_CATEGORIES.has(value)
}
