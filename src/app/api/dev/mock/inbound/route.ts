import { NextResponse } from 'next/server'

import { resolveProviderKind, isMockProviderAllowed } from '@/lib/whatsapp/providers'
import { MockWhatsAppProvider } from '@/lib/whatsapp/providers/mock-provider'
import { processWebhook } from '@/app/api/whatsapp/webhook/route'
import { supabaseAdmin } from '@/lib/whatsapp/admin-client'
import { encrypt } from '@/lib/whatsapp/encryption'
import { requireCapability } from '@/lib/auth/account'

// This route only exists to feed the inbox from the mock provider. It must
// never be reachable in production: the mock itself refuses to run there,
// and the route returns 404 outside development as a second, independent
// guard (risk RP-03).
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

  let accountId: string
  let userId: string
  try {
    const resolved = await requireCapability('conversation.read')
    accountId = resolved.accountId
    userId = resolved.userId
  } catch {
    // Dev convenience: allow a caller without a session to target an
    // account explicitly. Only reachable when NODE_ENV !== 'production'.
    const body = await request.clone().json().catch(() => ({}))
    if (typeof body?.accountId === 'string' && body.accountId) {
      accountId = body.accountId
      userId = body.accountId
    } else {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
  }

  const body = await request.json().catch(() => ({}))
  const from = typeof body?.from === 'string' && body.from ? body.from : '5511999999999'
  const text = typeof body?.text === 'string' ? body.text : 'Mensagem de teste'
  const name = typeof body?.name === 'string' ? body.name : 'Hóspede de teste'
  const wamid = typeof body?.wamid === 'string' ? body.wamid : undefined
  const timestamp = typeof body?.timestamp === 'number' ? body.timestamp : undefined

  // Make sure there is a whatsapp_config row carrying the mock phone
  // number id, so the webhook pipeline can resolve the account. Dev only.
  const { data: configs } = await supabaseAdmin()
    .from('whatsapp_config')
    .select('phone_number_id')
    .eq('account_id', accountId)
    .limit(1)

  let phoneNumberId = 'mock-phone-number'
  if (configs && configs.length > 0 && configs[0].phone_number_id) {
    phoneNumberId = configs[0].phone_number_id
  } else {
    await supabaseAdmin()
      .from('whatsapp_config')
      .insert({
        account_id: accountId,
        user_id: userId,
        phone_number_id: phoneNumberId,
        access_token: encrypt('mock'),
        status: 'connected',
      })
  }

  const payload = MockWhatsAppProvider.inboundPayload({
    from,
    text,
    wamid,
    name,
    timestamp,
    phoneNumberId,
  })

  // The mock provider never signs; a signer with no other apps makes
  // isSignedByAccountApp return true without contacting Meta.
  const signer = { secret: '', hasOtherApps: false }
  await processWebhook(payload as never, signer as never)

  return NextResponse.json({ ok: true, from, text })
}