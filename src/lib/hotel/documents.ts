import type {
  HotelDocumentClass,
  HotelDocumentFileType,
  HotelDocumentStatus,
} from './types'

/** 25 MB — a hotel contract or event proposal, not a 100 MB video. */
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024

/** Accepted types (Ficha 02 §11). SVG is deliberately absent: it can script. */
export const DOCUMENT_MIME_TYPES: Record<HotelDocumentFileType, string> = {
  pdf: 'application/pdf',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

export type DocumentValidationFailure =
  | 'empty'
  | 'too_large'
  | 'unsupported_type'
  | 'content_mismatch'

export type DocumentValidationResult =
  | { ok: true; type: HotelDocumentFileType; mime: string }
  | { ok: false; reason: DocumentValidationFailure }

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  if (bytes.length < signature.length) return false
  return signature.every((b, i) => bytes[i] === b)
}

/**
 * Detect the real type from the first bytes. `Content-Type` and the file
 * extension are attacker-controlled, so neither is trusted (Ficha 02 §11,
 * `adaptation-plan.md` §8.3).
 */
export function detectDocumentType(
  bytes: Uint8Array,
): HotelDocumentFileType | null {
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46])) return 'pdf' // %PDF
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'png'
  // RIFF....WEBP
  if (
    startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) &&
    bytes.length >= 12 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'webp'
  }
  return null
}

export interface DocumentCandidate {
  /** Declared MIME type from the browser. Informational only. */
  mime: string
  sizeBytes: number
  bytes: Uint8Array
}

/**
 * Validate an upload. The declared MIME must match both the allow-list
 * and the real bytes, so `invoice.pdf` that is really an executable is
 * rejected.
 */
export function validateDocumentFile(
  file: DocumentCandidate,
): DocumentValidationResult {
  if (file.sizeBytes <= 0 || file.bytes.length === 0) {
    return { ok: false, reason: 'empty' }
  }
  if (file.sizeBytes > MAX_DOCUMENT_BYTES) {
    return { ok: false, reason: 'too_large' }
  }

  const declared = (Object.entries(DOCUMENT_MIME_TYPES) as [
    HotelDocumentFileType,
    string,
  ][]).find(([, mime]) => mime === file.mime.toLowerCase())
  if (!declared) return { ok: false, reason: 'unsupported_type' }

  const detected = detectDocumentType(file.bytes)
  if (detected !== declared[0]) return { ok: false, reason: 'content_mismatch' }

  return { ok: true, type: detected, mime: DOCUMENT_MIME_TYPES[detected] }
}

/**
 * Only approved knowledge documents may be indexed for RAG. Guest
 * personal files (passport scans, invoices with a name) are never
 * indexed, whatever their status (Ficha 02 §11 and §10.1).
 */
export function isIndexableInKnowledgeBase(doc: {
  documentClass: HotelDocumentClass
  status: HotelDocumentStatus
}): boolean {
  return doc.documentClass === 'knowledge' && doc.status === 'approved'
}

const SAFE_NAME = /[^a-zA-Z0-9_-]+/g

/**
 * Account-scoped storage path for a document:
 *   account-<id>/documents/<stamp>-<name>.<ext>
 *
 * The first segment is what the bucket policy matches (same convention
 * as `buildMediaPath`), so this helper is the only allowed way to build
 * a path.
 */
export function buildDocumentPath(
  accountId: string,
  fileName: string,
  type: HotelDocumentFileType,
  now: number = Date.now(),
): string {
  const base =
    fileName
      .replace(/\.[^.]+$/, '')
      .replace(SAFE_NAME, '_')
      .slice(0, 60) || 'documento'
  return `account-${accountId}/documents/${now}-${base}.${type}`
}

/** Response headers for serving a stored document — no inline script, no sniffing. */
export const DOCUMENT_RESPONSE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Disposition': 'inline',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cache-Control': 'private, max-age=0, must-revalidate',
} as const
