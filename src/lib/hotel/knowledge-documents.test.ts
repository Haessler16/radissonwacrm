import { describe, expect, it } from 'vitest'
import {
  approveKnowledge,
  effectiveKnowledgeStatus,
  isKnowledgeRetrievable,
  isWithinValidity,
} from './knowledge'
import {
  DOCUMENT_RESPONSE_HEADERS,
  MAX_DOCUMENT_BYTES,
  buildDocumentPath,
  detectDocumentType,
  isIndexableInKnowledgeBase,
  validateDocumentFile,
} from './documents'

const NOW = new Date('2026-06-15T12:00:00.000Z')
const approvedGuest = {
  status: 'approved' as const,
  audience: 'guest' as const,
  validFrom: '2026-01-01',
  validTo: null,
}

describe('knowledge retrieval', () => {
  it('answers only from approved documents', () => {
    expect(
      isKnowledgeRetrievable(approvedGuest, { audience: 'guest', now: NOW }),
    ).toBe(true)
    for (const status of ['draft', 'pending', 'expired'] as const) {
      expect(
        isKnowledgeRetrievable(
          { ...approvedGuest, status },
          { audience: 'guest', now: NOW },
        ),
      ).toBe(false)
    }
  })

  it('keeps staff content away from guests but allows it for staff', () => {
    const staffDoc = { ...approvedGuest, audience: 'staff' as const }
    expect(isKnowledgeRetrievable(staffDoc, { audience: 'guest', now: NOW })).toBe(false)
    expect(isKnowledgeRetrievable(staffDoc, { audience: 'staff', now: NOW })).toBe(true)
  })

  it('excludes documents outside their validity window', () => {
    expect(
      isKnowledgeRetrievable(
        { ...approvedGuest, validFrom: '2026-07-01' },
        { audience: 'guest', now: NOW },
      ),
    ).toBe(false)
    expect(
      isKnowledgeRetrievable(
        { ...approvedGuest, validTo: '2026-05-31' },
        { audience: 'guest', now: NOW },
      ),
    ).toBe(false)
  })

  it('treats a date-only validTo as the end of that day', () => {
    expect(isWithinValidity(null, '2026-06-15', new Date('2026-06-15T23:59:00Z'))).toBe(true)
    expect(isWithinValidity(null, '2026-06-15', new Date('2026-06-16T00:00:00Z'))).toBe(false)
  })

  it('reports an approved document past validTo as expired', () => {
    expect(
      effectiveKnowledgeStatus({ status: 'approved', validTo: '2026-01-01' }, NOW),
    ).toBe('expired')
    expect(effectiveKnowledgeStatus({ status: 'draft', validTo: null }, NOW)).toBe('draft')
  })

  it('records who approved and when, and refuses an expired document', () => {
    const approved = approveKnowledge(approvedGuest, 'user-1', NOW)
    expect(approved).toMatchObject({
      status: 'approved',
      approved_by: 'user-1',
      approved_at: NOW.toISOString(),
      last_reviewed_at: NOW.toISOString(),
    })
    expect(() =>
      approveKnowledge({ ...approvedGuest, status: 'expired' }, 'user-1', NOW),
    ).toThrow(/expired/)
    expect(() => approveKnowledge(approvedGuest, '', NOW)).toThrow(/approver/)
  })
})

describe('document validation', () => {
  const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31])
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a])
  const webpBytes = new Uint8Array([
    0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
  ])

  it('detects the real type from the magic number', () => {
    expect(detectDocumentType(pdfBytes)).toBe('pdf')
    expect(detectDocumentType(jpegBytes)).toBe('jpeg')
    expect(detectDocumentType(pngBytes)).toBe('png')
    expect(detectDocumentType(webpBytes)).toBe('webp')
    expect(detectDocumentType(new Uint8Array([0x4d, 0x5a]))).toBeNull() // MZ / exe
  })

  it('accepts a matching PDF', () => {
    expect(
      validateDocumentFile({
        mime: 'application/pdf',
        sizeBytes: pdfBytes.length,
        bytes: pdfBytes,
      }),
    ).toEqual({ ok: true, type: 'pdf', mime: 'application/pdf' })
  })

  it('rejects an executable renamed to .pdf', () => {
    expect(
      validateDocumentFile({
        mime: 'application/pdf',
        sizeBytes: 4,
        bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00]),
      }),
    ).toEqual({ ok: false, reason: 'content_mismatch' })
  })

  it('rejects unsupported, empty and oversized files', () => {
    expect(
      validateDocumentFile({ mime: 'image/svg+xml', sizeBytes: 10, bytes: pngBytes }),
    ).toEqual({ ok: false, reason: 'unsupported_type' })
    expect(
      validateDocumentFile({ mime: 'application/pdf', sizeBytes: 0, bytes: new Uint8Array() }),
    ).toEqual({ ok: false, reason: 'empty' })
    expect(
      validateDocumentFile({
        mime: 'application/pdf',
        sizeBytes: MAX_DOCUMENT_BYTES + 1,
        bytes: pdfBytes,
      }),
    ).toEqual({ ok: false, reason: 'too_large' })
  })

  it('never indexes a guest personal document', () => {
    expect(
      isIndexableInKnowledgeBase({ documentClass: 'guest_personal', status: 'approved' }),
    ).toBe(false)
    expect(
      isIndexableInKnowledgeBase({ documentClass: 'knowledge', status: 'draft' }),
    ).toBe(false)
    expect(
      isIndexableInKnowledgeBase({ documentClass: 'knowledge', status: 'approved' }),
    ).toBe(true)
  })

  it('builds an account-scoped path', () => {
    expect(buildDocumentPath('acct-1', 'Contrato Evento.pdf', 'pdf', 1000)).toBe(
      'account-acct-1/documents/1000-Contrato_Evento.pdf',
    )
  })

  it('serves documents with restrictive headers', () => {
    expect(DOCUMENT_RESPONSE_HEADERS['X-Content-Type-Options']).toBe('nosniff')
    expect(DOCUMENT_RESPONSE_HEADERS['Content-Security-Policy']).toContain('sandbox')
  })
})
