import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  requireCapability: vi.fn(),
  processWebhook: vi.fn(),
  configLookup: vi.fn(),
  configInsert: vi.fn(),
  encrypt: vi.fn((value: string) => `enc:${value}`),
}))

vi.mock('@/lib/auth/account', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/account')>()
  return { ...actual, requireCapability: mocks.requireCapability }
})

vi.mock('@/app/api/whatsapp/webhook/route', () => ({
  processWebhook: mocks.processWebhook,
}))

vi.mock('@/lib/whatsapp/encryption', () => ({
  encrypt: mocks.encrypt,
}))

vi.mock('@/lib/whatsapp/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          limit: () => mocks.configLookup(table),
        }),
      }),
      insert: (row: unknown) => mocks.configInsert(table, row),
    }),
  }),
}))

import { POST } from './route'
import { UnauthorizedError } from '@/lib/auth/account'

afterEach(() => {
  vi.unstubAllEnvs()
})

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('WHATSAPP_PROVIDER', 'mock')
  mocks.requireCapability.mockResolvedValue({
    accountId: 'account-a',
    userId: 'user-a',
  })
  mocks.configLookup.mockResolvedValue({
    data: [{ phone_number_id: 'mock-phone-number' }],
    error: null,
  })
  mocks.configInsert.mockResolvedValue({ error: null })
  mocks.processWebhook.mockResolvedValue(undefined)
})

function request(body: unknown = {}) {
  return new Request('http://127.0.0.1/api/dev/mock/inbound', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
}

describe('POST /api/dev/mock/inbound — environment guards', () => {
  it('always answers 404 in production, even with WHATSAPP_PROVIDER=mock', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('WHATSAPP_PROVIDER', 'mock')
    const res = await POST(request({ from: '5511999999999', text: 'oi' }))
    expect(res.status).toBe(404)
    expect(mocks.processWebhook).not.toHaveBeenCalled()
  })

  it('answers 404 when the mock provider is not active', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('WHATSAPP_PROVIDER', 'meta')
    const res = await POST(request({ from: '5511999999999', text: 'oi' }))
    expect(res.status).toBe(404)
    expect(mocks.processWebhook).not.toHaveBeenCalled()
  })
})

describe('POST /api/dev/mock/inbound — auth and account scope', () => {
  it('answers 401 without a session', async () => {
    mocks.requireCapability.mockRejectedValue(new UnauthorizedError())
    const res = await POST(request({ from: '5511999999999', text: 'oi' }))
    expect(res.status).toBe(401)
    expect(mocks.processWebhook).not.toHaveBeenCalled()
  })

  it('rejects a body account_id that belongs to another account', async () => {
    const res = await POST(
      request({ account_id: 'account-b', from: '5511999999999', text: 'oi' }),
    )
    expect(res.status).toBe(403)
    expect(mocks.processWebhook).not.toHaveBeenCalled()
    expect(mocks.configLookup).not.toHaveBeenCalled()
  })

  it('accepts the caller account_id and forwards the inbound payload', async () => {
    const res = await POST(
      request({
        account_id: 'account-a',
        from: '+5511988887777',
        name: 'Hóspede Teste',
        text: 'Olá, recepção',
        wamid: 'wamid.test.valid',
      }),
    )
    expect(res.status).toBe(200)
    await expect(res.json()).resolves.toMatchObject({
      ok: true,
      from: '+5511988887777',
      text: 'Olá, recepção',
      wamid: 'wamid.test.valid',
    })
    expect(mocks.processWebhook).toHaveBeenCalledTimes(1)
    const [payload, signer] = mocks.processWebhook.mock.calls[0]
    expect(signer).toEqual({ secret: '', hasOtherApps: false })
    expect(JSON.stringify(payload)).toContain('wamid.test.valid')
    expect(JSON.stringify(payload)).toContain('Olá, recepção')
  })
})

describe('POST /api/dev/mock/inbound — invalid payloads', () => {
  const invalidBodies: Array<[string, unknown]> = [
    ['malformed JSON', '{'],
    ['null body', 'null'],
    ['array body', '[]'],
    ['invalid from', { from: 'abc' }],
    ['non-string from', { from: 5511999999999 }],
    ['empty text', { text: '   ' }],
    ['non-string text', { text: 42 }],
    ['oversized text', { text: 'x'.repeat(4097) }],
    ['non-string name', { name: 123 }],
    ['oversized name', { name: 'n'.repeat(121) }],
    ['empty wamid', { wamid: '' }],
    ['non-string wamid', { wamid: 123 }],
    ['non-number timestamp', { timestamp: '1700000000' }],
    ['non-finite timestamp', { timestamp: null }],
  ]

  it.each(invalidBodies)('answers 400 for %s', async (_label, body) => {
    const res = await POST(request(body))
    expect(res.status).toBe(400)
    expect(mocks.processWebhook).not.toHaveBeenCalled()
  })
})

describe('POST /api/dev/mock/inbound — idempotency boundary', () => {
  it('forwards the same wamid unchanged on a replay so processWebhook deduplicates it', async () => {
    const body = {
      from: '5511999999999',
      text: 'repetida',
      wamid: 'wamid.test.replay',
    }
    const first = await POST(request(body))
    const second = await POST(request(body))
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    expect(mocks.processWebhook).toHaveBeenCalledTimes(2)
    const firstPayload = mocks.processWebhook.mock.calls[0][0]
    const secondPayload = mocks.processWebhook.mock.calls[1][0]
    expect(firstPayload).toEqual(secondPayload)
    expect(JSON.stringify(firstPayload)).toContain('wamid.test.replay')
  })
})
