import { describe, expect, it } from 'vitest'
import { parseKnowledgeImportText, prepareKnowledgeImport } from './knowledge-import'

const row = (overrides: Record<string, unknown> = {}) => ({
  title: 'Café da manhã',
  content: 'Aos sábados até 10h30.',
  category: 'breakfast',
  department: 'reception',
  audience: 'guest',
  language: 'pt-BR',
  source: 'Documento oficial do hotel',
  ...overrides,
})

describe('controlled FAQ import (JSON)', () => {
  it('accepts a valid list and a { items } envelope', () => {
    const a = parseKnowledgeImportText(JSON.stringify([row()]))
    expect(a.rows).toHaveLength(1)
    const b = parseKnowledgeImportText(JSON.stringify({ items: [row()] }))
    expect(b.rows).toHaveLength(1)
  })

  it('rejects malformed JSON and wrong top-level shape', () => {
    expect(() => parseKnowledgeImportText('{not json')).toThrow(/inválido/i)
    expect(() => parseKnowledgeImportText(JSON.stringify({ foo: [] }))).toThrow(/items/i)
    expect(() => parseKnowledgeImportText('[]')).toThrow(/não contém/i)
  })

  it('reports missing required fields, invalid category/audience and missing source', () => {
    const bad = [
      row({ title: '' }),
      row({ title: 'B', content: '' }),
      row({ title: 'C', category: 'unknown' }),
      row({ title: 'D', audience: '' }),
      row({ title: 'E', source: '' }),
      row({ title: 'F', language: 'portugues' }),
    ]
    const { rows } = parseKnowledgeImportText(JSON.stringify(bad))
    const preview = prepareKnowledgeImport(rows, [])
    expect(preview.summary).toMatchObject({ total: 6, valid: 0, invalid: 6 })
    expect(preview.items.every((i) => i.status === 'invalid' && i.errors.length > 0)).toBe(true)
  })

  it('detects duplicates inside the file and against existing documents', () => {
    const rows = parseKnowledgeImportText(
      JSON.stringify([
        row(),
        row({ question: 'Outra?' }),
        row({ title: 'Estacionamento', category: 'parking' }),
      ]),
    ).rows
    const preview = prepareKnowledgeImport(rows, [
      { id: 'existing-1', title: 'Estacionamento', question: null, content: 'x', category: 'parking', status: 'approved' },
    ])
    expect(preview.summary).toMatchObject({ total: 3, valid: 1, invalid: 0, duplicates: 2 })
    expect(preview.items[1].duplicateOf?.where).toBe('file')
    expect(preview.items[2].duplicateOf?.where).toBe('existing')
    expect(preview.items[2].duplicateOf?.id).toBe('existing-1')
  })

  it('supports partial import preview and never trusts server fields from the file', () => {
    const raw = [
      row({
        account_id: 'other-account',
        created_by: 'spoofed-user',
        approved_by: 'spoofed-approver',
        status: 'approved',
        permissions: ['admin'],
        title: 'Válido',
      }),
      row({ title: '' }),
    ]
    const parsed = parseKnowledgeImportText(JSON.stringify(raw))
    const preview = prepareKnowledgeImport(parsed.rows, [], parsed.rawRows)
    expect(preview.summary).toMatchObject({ total: 2, valid: 1, invalid: 1 })
    expect(preview.summary.ignoredServerFields.sort()).toEqual(
      ['account_id', 'approved_by', 'created_by', 'permissions', 'status'].sort(),
    )
    const values = preview.items[0].values ?? {}
    expect(values).not.toHaveProperty('account_id')
    expect(values).not.toHaveProperty('created_by')
    expect(values).not.toHaveProperty('approved_by')
    expect(values).not.toHaveProperty('status')
    expect(values).not.toHaveProperty('permissions')
    expect(preview.items[0].input?.audience).toBe('guest')
  })
})
