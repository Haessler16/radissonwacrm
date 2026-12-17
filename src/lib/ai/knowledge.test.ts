import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

const h = vi.hoisted(() => ({ embedTexts: vi.fn() }))
vi.mock('./embeddings', () => ({
  embedTexts: h.embedTexts,
  toVectorLiteral: (v: number[]) => `[${v.join(',')}]`,
}))

import { retrieveKnowledge, ingestDocument } from './knowledge'
import { detectKnowledgeLanguage } from './knowledge-query'

interface FakeState {
  semantic: {
    id: string
    document_id?: string | null
    content: string
    title?: string | null
    version?: number | null
    score?: number | null
  }[]
  fts: FakeState['semantic']
  chunkCount: number
  rpcCalls: { name: string; args?: Record<string, unknown> }[]
  inserted: Record<string, unknown>[] | null
  deletedIds: string[] | null
  existingChunkIds: string[]
  events: string[]
  insertError: unknown
}

function makeDb() {
  const state: FakeState = {
    semantic: [],
    fts: [],
    chunkCount: 5, // account has a non-empty KB by default
    rpcCalls: [],
    inserted: null,
    deletedIds: null,
    existingChunkIds: ['old-1', 'old-2'],
    events: [],
    insertError: null,
  }
  const db = {
    rpc: (name: string, args?: Record<string, unknown>) => {
      state.rpcCalls.push({ name, args })
      if (name === 'match_ai_knowledge_semantic')
        return Promise.resolve({ data: state.semantic, error: null })
      if (name === 'match_ai_knowledge_fts')
        return Promise.resolve({ data: state.fts, error: null })
      return Promise.resolve({ data: null, error: null })
    },
    from: () => ({
      // retrieveKnowledge's empty-KB count guard.
      select: () => ({
        eq: () => {
          state.events.push('list')
          return Promise.resolve({
            count: state.chunkCount,
            data: state.existingChunkIds.map((id) => ({ id })),
            error: null,
          })
        },
      }),
      delete: () => ({
        in: (_col: string, ids: string[]) => {
          state.events.push('delete')
          state.deletedIds = [...(state.deletedIds ?? []), ...ids]
          return Promise.resolve({ error: null })
        },
      }),
      insert: (rows: Record<string, unknown>[]) => {
        state.events.push('insert')
        if (state.insertError) return Promise.resolve({ error: state.insertError })
        state.inserted = rows
        return Promise.resolve({ error: null })
      },
    }),
  }
  return { db: db as unknown as SupabaseClient, state }
}

function hit(id: string, content: string) {
  return {
    id,
    document_id: `doc-${id}`,
    content,
    title: `Title ${id}`,
    version: 2,
    score: 0.9,
  }
}

beforeEach(() => {
  h.embedTexts.mockReset()
  h.embedTexts.mockImplementation(async (_key: string, inputs: string[]) =>
    inputs.map((_, i) => [i, i]),
  )
})

describe('retrieveKnowledge', () => {
  it('returns [] for an empty query without touching the DB', async () => {
    const { db, state } = makeDb()
    expect(await retrieveKnowledge(db, 'acct', { embeddingsApiKey: null }, '  ')).toEqual([])
    expect(state.rpcCalls).toEqual([])
  })

  it('short-circuits (no embed, no RPC) when the KB is empty', async () => {
    const { db, state } = makeDb()
    state.chunkCount = 0
    const out = await retrieveKnowledge(db, 'acct', { embeddingsApiKey: 'sk-x' }, 'q')
    expect(out).toEqual([])
    expect(h.embedTexts).not.toHaveBeenCalled()
    expect(state.rpcCalls).toEqual([])
  })

  it('uses lexical FTS only when there is no embeddings key and passes safe filters', async () => {
    const { db, state } = makeDb()
    state.fts = [hit('f1', 'F1')]
    const out = await retrieveKnowledge(db, 'acct', { embeddingsApiKey: null }, 'q')
    expect(out).toEqual([
      { chunkId: 'f1', documentId: 'doc-f1', content: 'F1', title: 'Title f1', version: 2, score: 0.9 },
    ])
    expect(state.rpcCalls.map((c) => c.name)).toEqual(['match_ai_knowledge_fts'])
    expect(state.rpcCalls[0].args).toMatchObject({
      p_account_id: 'acct',
      p_audience: 'guest',
      p_language: null,
      p_department: null,
    })
    expect(h.embedTexts).not.toHaveBeenCalled()
  })

  it('passes audience, language and department for staff retrieval', async () => {
    const { db, state } = makeDb()
    state.fts = [hit('f1', 'F1')]
    await retrieveKnowledge(db, 'acct', { embeddingsApiKey: null }, 'q', 3, {
      audience: 'staff',
      language: 'es',
      department: 'events',
    })
    expect(state.rpcCalls[0].args).toMatchObject({
      p_audience: 'staff',
      p_language: 'es',
      p_department: 'events',
    })
  })

  it('ignores department for guest retrieval', async () => {
    const { db, state } = makeDb()
    state.fts = [hit('f1', 'F1')]
    await retrieveKnowledge(db, 'acct', { embeddingsApiKey: null }, 'q', 3, {
      audience: 'guest',
      language: 'pt-BR',
      department: 'events',
    })
    expect(state.rpcCalls[0].args).toMatchObject({
      p_audience: 'guest',
      p_language: 'pt-BR',
      p_department: null,
    })
  })

  it('uses semantic search when an embeddings key is present', async () => {
    const { db, state } = makeDb()
    state.semantic = [hit('s1', 'S1'), hit('s2', 'S2'), hit('s3', 'S3')]
    const out = await retrieveKnowledge(db, 'acct', { embeddingsApiKey: 'sk-x' }, 'q', 3)
    expect(out.map((x) => x.content)).toEqual(['S1', 'S2', 'S3'])
    expect(h.embedTexts).toHaveBeenCalledTimes(1)
    expect(state.rpcCalls.map((c) => c.name)).toEqual(['match_ai_knowledge_semantic'])
  })

  it('tops up with FTS and dedupes when semantic is short', async () => {
    const { db, state } = makeDb()
    state.semantic = [hit('s1', 'S1'), hit('s2', 'S2')]
    state.fts = [hit('s2', 'S2-dup'), hit('f1', 'F1')]
    const out = await retrieveKnowledge(db, 'acct', { embeddingsApiKey: 'sk-x' }, 'q', 3)
    expect(out.map((x) => x.content)).toEqual(['S1', 'S2', 'F1'])
    expect(state.rpcCalls.map((c) => c.name)).toEqual([
      'match_ai_knowledge_semantic',
      'match_ai_knowledge_fts',
    ])
  })
})

describe('detectKnowledgeLanguage', () => {
  it('detects pt-BR by default, Spanish and English markers', () => {
    expect(detectKnowledgeLanguage('Qual o horário do café da manhã?')).toBe('pt-BR')
    expect(detectKnowledgeLanguage('¿Cuál es el horario del desayuno?')).toBe('es')
    expect(detectKnowledgeLanguage('What time is breakfast?')).toBe('en')
  })
})

describe('ingestDocument', () => {
  it('embeds chunks when a key is present', async () => {
    const { db, state } = makeDb()
    const result = await ingestDocument(db, 'acct', { embeddingsApiKey: 'sk-x' }, 'doc-1', 'hello world')
    expect(result).toEqual({ keywordOnly: false, embedError: null })
    expect(h.embedTexts).toHaveBeenCalledTimes(1)
    expect(state.deletedIds).toEqual(['old-1', 'old-2'])
    expect(state.inserted).toHaveLength(1)
    expect(state.inserted![0].embedding).toBe('[0,0]')
    expect(state.inserted![0].account_id).toBe('acct')
  })

  it('stores chunks without embeddings when there is no key', async () => {
    const { db, state } = makeDb()
    await ingestDocument(db, 'acct', { embeddingsApiKey: null }, 'doc-1', 'hello world')
    expect(h.embedTexts).not.toHaveBeenCalled()
    expect(state.inserted![0].embedding).toBeNull()
  })

  it('deletes existing chunks and inserts nothing for empty content', async () => {
    const { db, state } = makeDb()
    await ingestDocument(db, 'acct', { embeddingsApiKey: 'sk-x' }, 'doc-1', '   ')
    expect(state.deletedIds).toEqual(['old-1', 'old-2'])
    expect(state.inserted).toBeNull()
    expect(h.embedTexts).not.toHaveBeenCalled()
  })

  it('reports keyword-only success when embedding fails', async () => {
    const { db, state } = makeDb()
    const embedError = new Error('rate limited')
    h.embedTexts.mockRejectedValueOnce(embedError)
    const result = await ingestDocument(db, 'acct', { embeddingsApiKey: 'sk-x' }, 'doc-1', 'hello world')
    expect(result).toEqual({ keywordOnly: true, embedError })
    expect(state.inserted).toHaveLength(1)
    expect(state.inserted![0].embedding).toBeNull()
  })

  it('keeps the existing chunks until the embed has finished', async () => {
    const { db, state } = makeDb()
    h.embedTexts.mockImplementationOnce(async () => {
      expect(state.events).toEqual([])
      throw new Error('timeout')
    })
    await ingestDocument(db, 'acct', { embeddingsApiKey: 'sk-x' }, 'doc-1', 'hello world')
    expect(state.events).toEqual(['list', 'insert', 'delete'])
  })

  it('keeps the existing chunks when the insert fails', async () => {
    const { db, state } = makeDb()
    state.insertError = new Error('insert failed')
    await expect(
      ingestDocument(db, 'acct', { embeddingsApiKey: null }, 'doc-1', 'hello world'),
    ).rejects.toThrow('insert failed')
    expect(state.deletedIds).toBeNull()
  })

  it('deletes previous chunks in batches', async () => {
    const { db, state } = makeDb()
    state.existingChunkIds = Array.from({ length: 250 }, (_, i) => `old-${i}`)
    await ingestDocument(db, 'acct', { embeddingsApiKey: null }, 'doc-1', 'hello world')
    expect(state.events.filter((e) => e === 'delete')).toHaveLength(3)
    expect(state.deletedIds).toHaveLength(250)
  })
})
