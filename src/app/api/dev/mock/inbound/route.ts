import { NextResponse } from 'next/server'

import {
  normalizeMetaWebhook,
  resolveProviderKind,
  isMockProviderAllowed,
} from '@/lib/whatsapp/providers'
import { MockWhatsAppProvider } from '@/lib/whatsapp/providers/mock-provider'
import { processWebhook } from '@/app/api/whatsapp/webhook/route'
import { supabaseAdmin } from '@/lib/whatsapp/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import type { WebhookSigner } from '@/lib/whatsapp/webhook-signature'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

/**
 * Development-only route that feeds the real inbox pipeline with a
 * Meta-shaped inbound payload from the mock provider.
 *
 * Security guards:
 *  1. 404 when NODE_ENV=production or the mock is not allowed.
 *  2. 404 unless WHATSAPP_PROVIDER=mock.
 *  3. Authentication + `conversation.read` capability required — there is
 *     no anonymous fallback and no arbitrary account_id from the body.
 *  4. The payload is validated and normalized through the same provider
 *     normalizer before `processWebhook` persists it.
 *  5. `processWebhook` keeps the existing idempotency boundary.
 */
export async function POST(request: Request) {
  if (process.env.NODE_ENV === 'production' || !isMockProviderAllowed()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (resolveProviderKind() !== 'mock') {
    return NextResponse.json(
      { error: 'Mock provider is not active (set WHATSAPP_PROVIDER=mock)' },
      { status: 404 },
    )
  }

  try {
    const { accountId, userId } = await requireCapability('conversation.read')

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 })
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 })
    }
    const input = body as Record<string, unknown>

    // Never let the body pick a different account.
    if (
      input.account_id !== undefined &&
      input.account_id !== accountId
    ) {
      return NextResponse.json({ error: 'Forbidden account' }, { status: 403 })
    }

    const from =
      input.from === undefined ? '5511999999999' : input.from
    if (
      typeof from !== 'string' ||
      !/^[0-9+]{5,20}$/.test(from)
    ) {
      return NextResponse.json({ error: 'Invalid from' }, { status: 400 })
    }

    const text = input.text === undefined ? 'Mensagem de teste' : input.text
    if (typeof text !== 'string' || !text.trim() || text.length > 4096) {
      return NextResponse.json({ error: 'Invalid text' }, { status: 400 })
    }

    const name = input.name === undefined ? 'Hóspede de teste' : input.name
    if (typeof name !== 'string' || name.length > 120) {
      return NextResponse.json({ error: 'Invalid name' }, { status: 400 })
    }

    if (
      input.wamid !== undefined &&
      (typeof input.wamid !== 'string' || input.wamid.length > 200 || !input.wamid)
    ) {
      return NextResponse.json({ error: 'Invalid wamid' }, { status: 400 })
    }
    const wamid =
      typeof input.wamid === 'string'
        ? input.wamid
        : `wamid.mock.inbound.${crypto.randomUUID()}`

    if (
      input.timestamp !== undefined &&
      (typeof input.timestamp !== 'number' || !Number.isFinite(input.timestamp))
    ) {
      return NextResponse.json({ error: 'Invalid timestamp' }, { status: 400 })
    }
    const timestamp =
      typeof input.timestamp === 'number' ? input.timestamp : undefined

    const admin = supabaseAdmin()
    const { data: configs, error: configError } = await admin
      .from('whatsapp_config')
      .select('phone_number_id')
      .eq('account_id', accountId)
      .limit(1)

    if (configError) {
      console.error('[dev/mock/inbound] config lookup failed:', configError.message)
      return NextResponse.json({ error: 'Failed to load config' }, { status: 500 })
    }

    let phoneNumberId = 'mock-phone-number'
    if (configs && configs.length > 0 && configs[0].phone_number_id) {
      phoneNumberId = configs[0].phone_number_id
    } else {
      const { error: insertError } = await admin
        .from('whatsapp_config')
        .insert({
          account_id: accountId,
          user_id: userId,
          phone_number_id: phoneNumberId,
          access_token: encrypt('mock'),
          status: 'connected',
        })
      if (insertError) {
        console.error('[dev/mock/inbound] failed to create mock config:', insertError.message)
        return NextResponse.json({ error: 'Failed to prepare mock config' }, { status: 500 })
      }
    }

    const payload = MockWhatsAppProvider.inboundPayload({
      from,
      text,
      wamid,
      name,
      timestamp,
      phoneNumberId,
    })

    // Reuse the provider normalizer as a payload validator and to prove
    // the envelope contains at least one inbound message event.
    const normalized = normalizeMetaWebhook(payload)
    if (
      normalized.length === 0 ||
      !normalized.some((event) => event.kind === 'message')
    ) {
      return NextResponse.json({ error: 'Invalid payload' }, { status: 400 })
    }

    // processWebhook expects the Meta app signer shape. In mock mode the
    // account has only the mock app, so `hasOtherApps: false` makes
    // isSignedByAccountApp accept it without calling Meta; the secret is
    // not read on that path.
    const signer: WebhookSigner = { secret: '', hasOtherApps: false }
    type WebhookPayload = Parameters<typeof processWebhook>[0]
    await processWebhook(payload as WebhookPayload, signer)

    return NextResponse.json({ ok: true, from, text, wamid })
  } catch (error) {
    return toErrorResponse(error)
  }
}
