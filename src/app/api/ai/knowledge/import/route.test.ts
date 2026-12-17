import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  rpcCalls: [] as { name: string; args: Record<string, unknown> }[],
  auditInserts: [] as Record<string, unknown>[],
}))

vi.mock('next/server', () => ({
  NextResponse: {
    json: (body: unknown, init?: { status?: number }) => ({
      body,
      status: init?.status ?? 200,
    }),
  },
}))

vi.mock('@/lib/auth/account', () => ({
  requireCapability: async () => ({
    accountId: 'acc-1',
    userId: 'user-1',
    role: 'admin',
    supabase: {
      from: () => ({
        select: () => ({
          eq: async () => ({ data: [], error: null }),
        }),
      }),
      rpc: async (name: string, args: Record<string, unknown>) => {
        h.rpcCalls.push({ name, args })
        return { data: `doc-${h.rpcCalls.length}`, error: null }
      },
    },
  }),
  toErrorResponse: (err: unknown) => ({
    body: { error: err instanceof Error ? err.message : 'error' },
    status: 500,
  }),
}))

vi.mock('@/lib/ai/admin-client', () => ({
  supabaseAdmin: () => ({
    from: () => ({
      insert: async (row: Record<string, unknown>) => {
        h.auditInserts.push(row)
        return { error: null }
      },
    }),
  }),
}))

import { POST } from './route'
import { __resetRateLimitForTests } from '@/lib/rate-limit'

const VALID_ROW = {
  title: 'Café da manhã',
  content: 'Aos sábados até 10h30.',
  category: 'breakfast',
  department: 'reception',
  audience: 'guest',
  language: 'pt-BR',
  source: 'Documento oficial do hotel',
  account_id: 'other-account',
  created_by: 'spoofed-user',
  status: 'approved',
}

function callImport(body: Record<string, unknown>) {
  const request = {
    json: async () => body,
  } as unknown as Request
  return POST(request) as unknown as Promise<{
    status: number
    body: Record<string, unknown>
  }>
}

beforeEach(() => {
  __resetRateLimitForTests()
  h.rpcCalls = []
  h.auditInserts = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('POST /api/ai/knowledge/import — dry_run contract', () => {
  it('previews only when dry_run is explicitly boolean true', async () => {
    const res = await callImport({
      content: JSON.stringify([VALID_ROW]),
      dry_run: true,
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      dry_run: true,
      summary: { total: 1, valid: 1, invalid: 0, duplicates: 0 },
    })
    expect(h.rpcCalls).toHaveLength(0)
  })

  it('regression: missing dry_run creates drafts and never returns the preview shape', async () => {
    const res = await callImport({
      content: JSON.stringify([VALID_ROW]),
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      dry_run: false,
      summary: { total: 1, created: 1, skipped_duplicates: 0, rejected: 0, failed: 0 },
    })
    expect(res.body).not.toHaveProperty('items')
    expect(h.rpcCalls).toHaveLength(1)
    expect(h.rpcCalls[0].name).toBe('knowledge_create_document')
    // Server-controlled fields from the file never reach the RPC.
    expect(h.rpcCalls[0].args).not.toHaveProperty('account_id')
    expect(h.rpcCalls[0].args).not.toHaveProperty('created_by')
    expect(h.rpcCalls[0].args).not.toHaveProperty('status')
    expect(h.rpcCalls[0].args).toMatchObject({
      p_title: 'Café da manhã',
      p_audience: 'guest',
    })
  })

  it('treats non-boolean dry_run values as a real import, not a preview', async () => {
    const res = await callImport({
      content: JSON.stringify([VALID_ROW, VALID_ROW]),
      dry_run: 'true',
    })
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      dry_run: false,
      summary: { total: 2, created: 1, skipped_duplicates: 1, rejected: 0, failed: 0 },
    })
    expect(res.body).not.toHaveProperty('items')
    expect(h.rpcCalls).toHaveLength(1)
  })

  it('explicit dry_run false creates drafts', async () => {
    const res = await callImport({
      content: JSON.stringify([VALID_ROW]),
      dry_run: false,
    })
    expect(res.body).toMatchObject({
      dry_run: false,
      summary: { created: 1 },
    })
    expect(h.rpcCalls).toHaveLength(1)
  })
})
