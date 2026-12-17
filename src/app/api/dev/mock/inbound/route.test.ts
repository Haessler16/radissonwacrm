import { afterEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

afterEach(() => {
  vi.unstubAllEnvs()
})

function request(body: unknown = {}) {
  return new Request('http://127.0.0.1/api/dev/mock/inbound', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/dev/mock/inbound — environment guards', () => {
  it('always answers 404 in production, even with WHATSAPP_PROVIDER=mock', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('WHATSAPP_PROVIDER', 'mock')
    const res = await POST(request({ from: '5511999999999', text: 'oi' }))
    expect(res.status).toBe(404)
  })

  it('answers 404 when the mock provider is not active', async () => {
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('WHATSAPP_PROVIDER', 'meta')
    const res = await POST(request({ from: '5511999999999', text: 'oi' }))
    expect(res.status).toBe(404)
  })
})
