import { beforeEach, describe, expect, it, vi } from 'vitest'

// The shared reader is the isolation boundary for the WhatsApp credential
// (SEC-04 / migration 071): it reads with the service role, so the caller
// account filter below is what keeps tenants apart. These tests use the real
// `encrypt`/`decrypt` with the test `ENCRYPTION_KEY` — only the Supabase
// client is stubbed — so the three failure reasons come from real code paths.
const state = vi.hoisted(() => ({
  row: null as Record<string, unknown> | null,
  error: null as { message: string } | null,
  scopes: [] as [string, unknown][],
  columns: '',
}))

const fromSpy = vi.fn()

vi.mock('@/lib/whatsapp/admin-client', () => ({
  supabaseAdmin: () => ({
    from: (table: string) => {
      fromSpy(table)
      const builder: Record<string, unknown> = {}
      builder.select = (columns: string) => {
        state.columns = columns
        return builder
      }
      builder.eq = (column: string, value: unknown) => {
        state.scopes.push([column, value])
        return builder
      }
      builder.maybeSingle = async () => ({
        data: state.row,
        error: state.error,
      })
      return builder
    },
  }),
}))

import { loadMetaCredentials } from './credentials'
import { encrypt } from './encryption'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cfg-1',
    phone_number_id: '111222333',
    waba_id: '444555666',
    access_token: encrypt('plaintext-token'),
    status: 'connected',
    registered_at: '2026-01-01T00:00:00.000Z',
    subscribed_apps_at: null,
    last_registration_error: null,
    ...overrides,
  }
}

beforeEach(() => {
  state.row = null
  state.error = null
  state.scopes.length = 0
  state.columns = ''
  fromSpy.mockClear()
})

describe('loadMetaCredentials — success', () => {
  it('decrypts the token and maps the row', async () => {
    state.row = row()

    const result = await loadMetaCredentials('acct-1')

    expect(result).toEqual({
      ok: true,
      credentials: {
        id: 'cfg-1',
        phoneNumberId: '111222333',
        wabaId: '444555666',
        status: 'connected',
        registeredAt: '2026-01-01T00:00:00.000Z',
        subscribedAppsAt: null,
        lastRegistrationError: null,
        accessToken: 'plaintext-token',
        storedAccessToken: state.row?.access_token,
      },
    })
  })

  it('reads whatsapp_config, keeps the account filter and selects the token', async () => {
    state.row = row()

    await loadMetaCredentials('acct-1')

    expect(fromSpy).toHaveBeenCalledWith('whatsapp_config')
    // RLS does not apply to the service-role read — this filter is the
    // tenancy boundary.
    expect(state.scopes).toEqual([['account_id', 'acct-1']])
    expect(state.columns).toContain('access_token')
    // Never `select('*')`: that is the shape SEC-04 revoked for `authenticated`.
    expect(state.columns).not.toContain('*')
  })

  it('turns missing optional columns into null', async () => {
    state.row = row({ waba_id: null, registered_at: null })

    const result = await loadMetaCredentials('acct-1')

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.credentials.wabaId).toBeNull()
    expect(result.credentials.registeredAt).toBeNull()
  })
})

describe('loadMetaCredentials — failure branches', () => {
  it('reports not_configured when the account has no row', async () => {
    state.row = null

    const result = await loadMetaCredentials('acct-1')

    expect(result).toEqual({ ok: false, reason: 'not_configured' })
  })

  it('reports not_configured for a row without a phone number', async () => {
    state.row = row({ phone_number_id: null })

    const result = await loadMetaCredentials('acct-1')

    expect(result).toEqual({ ok: false, reason: 'not_configured' })
  })

  it('reports token_corrupted when the stored token cannot be decrypted', async () => {
    // Well-formed envelope, wrong key material: AES-GCM authentication fails.
    state.row = row({
      access_token:
        '000000000000000000000000:11111111111111111111111111111111:22222222222222222222222222222222',
    })

    const result = await loadMetaCredentials('acct-1')

    expect(result).toEqual({ ok: false, reason: 'token_corrupted' })
  })

  it('reports token_corrupted for an unrecognised ciphertext format', async () => {
    state.row = row({ access_token: 'not-a-ciphertext' })

    const result = await loadMetaCredentials('acct-1')

    expect(result).toEqual({ ok: false, reason: 'token_corrupted' })
  })

  it('reports read_failed and logs when the query itself fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.error = { message: 'permission denied for table whatsapp_config' }

    const result = await loadMetaCredentials('acct-1')

    expect(result).toEqual({ ok: false, reason: 'read_failed' })
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining('acct-1'),
      'permission denied for table whatsapp_config',
    )
    consoleError.mockRestore()
  })

  it('does not decrypt anything when the read failed', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    state.error = { message: 'boom' }
    state.row = row()

    const result = await loadMetaCredentials('acct-1')

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.reason).toBe('read_failed')
    consoleError.mockRestore()
  })
})
