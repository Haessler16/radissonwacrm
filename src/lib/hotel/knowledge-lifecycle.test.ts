import { describe, expect, it } from 'vitest'
import {
  canApproveKnowledge,
  effectiveKnowledgeStatus,
  findDuplicateKnowledge,
  findRelatedApproved,
  isKnowledgeRetrievable,
  normalizeValidTo,
  validateKnowledgeInput,
} from './knowledge'

const NOW = new Date('2026-06-15T12:00:00.000Z')

describe('knowledge lifecycle domain (Ficha 04B)', () => {
  it('rejects every non-approved status for retrieval', () => {
    const base = { audience: 'guest' as const, validFrom: null, validTo: null }
    expect(isKnowledgeRetrievable({ ...base, status: 'approved' }, { audience: 'guest', now: NOW })).toBe(true)
    for (const status of ['draft', 'pending', 'rejected', 'expired', 'archived'] as const) {
      expect(
        isKnowledgeRetrievable({ ...base, status }, { audience: 'guest', now: NOW }),
      ).toBe(false)
    }
  })

  it('handles the `both` audience and keeps staff away from guests', () => {
    const both = { status: 'approved' as const, audience: 'both' as const }
    const staff = { status: 'approved' as const, audience: 'staff' as const }
    const guest = { status: 'approved' as const, audience: 'guest' as const }
    expect(isKnowledgeRetrievable(both, { audience: 'guest', now: NOW })).toBe(true)
    expect(isKnowledgeRetrievable(both, { audience: 'staff', now: NOW })).toBe(true)
    expect(isKnowledgeRetrievable(staff, { audience: 'guest', now: NOW })).toBe(false)
    expect(isKnowledgeRetrievable(staff, { audience: 'staff', now: NOW })).toBe(true)
    expect(isKnowledgeRetrievable(guest, { audience: 'staff', now: NOW })).toBe(true)
  })

  it('normalises date-only valid_to to the end of the UTC day', () => {
    expect(normalizeValidTo('2026-06-15')).toBe('2026-06-15T23:59:59.999Z')
    expect(normalizeValidTo(null)).toBeNull()
  })

  it('reports approved past valid_to as expired even without a job', () => {
    expect(effectiveKnowledgeStatus({ status: 'approved', validTo: '2026-01-01' }, NOW)).toBe('expired')
    expect(effectiveKnowledgeStatus({ status: 'archived', validTo: '2026-01-01' }, NOW)).toBe('archived')
  })

  it('separates author and approver and requires pending state', () => {
    expect(canApproveKnowledge({ status: 'pending', createdBy: 'author' }, 'author')).toBe(false)
    expect(canApproveKnowledge({ status: 'pending', createdBy: 'author' }, 'reviewer')).toBe(true)
    expect(canApproveKnowledge({ status: 'draft', createdBy: 'author' }, 'reviewer')).toBe(false)
    expect(canApproveKnowledge({ status: 'pending', createdBy: 'author' }, '')).toBe(false)
  })

  it('validates required fields, audience, source for policies and dates', () => {
    const valid = {
      title: 'Café',
      content: 'Até 10h30 aos sábados.',
      category: 'breakfast',
      department: 'reception',
      audience: 'guest',
      language: 'pt-BR',
      source: 'Documento oficial do hotel',
      validFrom: '2026-01-01',
      validTo: '2026-12-31',
    }
    expect(validateKnowledgeInput(valid)).toEqual([])
    expect(validateKnowledgeInput({ ...valid, audience: '' }).join(' ')).toContain('audiência')
    expect(validateKnowledgeInput({ ...valid, source: '' }).join(' ')).toContain('fonte')
    expect(validateKnowledgeInput({ ...valid, title: '', content: '' }).length).toBeGreaterThanOrEqual(2)
    expect(
      validateKnowledgeInput({ ...valid, validFrom: '2026-12-31', validTo: '2026-01-01' }).join(' '),
    ).toContain('data final')
  })

  it('flags obvious duplicates and lists approved articles in the same category', () => {
    const existing = [
      { id: '1', title: 'Café da manhã', question: 'Que horas é o café?', content: 'x', category: 'breakfast', status: 'approved' as const, department: 'reception' },
      { id: '2', title: 'Estacionamento', question: null, content: 'y', category: 'parking', status: 'approved' as const, department: 'reception' },
    ]
    expect(findDuplicateKnowledge({ title: 'café da manhã', question: '' }, existing)?.id).toBe('1')
    expect(findDuplicateKnowledge({ title: 'Outro', question: 'que horas é o cafe?' }, existing)?.id).toBe('1')
    expect(findDuplicateKnowledge({ title: 'Novo', question: null }, existing)).toBeNull()
    expect(
      findRelatedApproved({ category: 'breakfast', title: 'Café', department: 'reception' }, existing).map((e) => e.id),
    ).toEqual(['1'])
  })
})
