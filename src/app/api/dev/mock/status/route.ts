import { NextResponse } from 'next/server'

import { resolveProviderKind, isMockProviderAllowed } from '@/lib/whatsapp/providers'
import { requireCapability, toErrorResponse } from '@/lib/auth/account'

/**
 * GET /api/dev/mock/status — lets the Inbox show a discreet
 * "AMBIENTE DE TESTE" indicator only when the mock provider is active in
 * a non-production environment. Returns 404 everywhere else.
 */
export async function GET() {
  if (process.env.NODE_ENV === 'production' || !isMockProviderAllowed()) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  if (resolveProviderKind() !== 'mock') {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }
  try {
    await requireCapability('conversation.read')
    return NextResponse.json({ provider: 'mock', simulated: true })
  } catch (error) {
    return toErrorResponse(error)
  }
}
