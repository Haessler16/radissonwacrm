import { MetaCloudProvider } from './meta-provider'
import { MockWhatsAppProvider, type MockProviderOptions } from './mock-provider'
import type { WhatsAppProvider, WhatsAppProviderKind } from './types'

export * from './types'
export { MetaCloudProvider } from './meta-provider'
export { MockWhatsAppProvider } from './mock-provider'
export type { MockProviderOptions, SentRecord } from './mock-provider'
export { normalizeMetaWebhook } from './normalize'

export const WHATSAPP_PROVIDER_KINDS: readonly WhatsAppProviderKind[] = [
  'mock',
  'meta',
] as const

export class ProviderConfigurationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProviderConfigurationError'
  }
}

/**
 * Read `WHATSAPP_PROVIDER`. Empty or unset means `meta`, so an existing
 * deployment keeps its current behaviour after the upgrade.
 */
export function resolveProviderKind(
  raw: string | undefined = process.env.WHATSAPP_PROVIDER,
): WhatsAppProviderKind {
  const value = (raw ?? '').trim().toLowerCase()
  if (!value) return 'meta'
  if (value === 'mock' || value === 'meta') return value
  throw new ProviderConfigurationError(
    `WHATSAPP_PROVIDER must be "mock" or "meta", got "${raw}"`,
  )
}

export function isMockProviderAllowed(
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  return nodeEnv !== 'production'
}

export interface CreateProviderOptions {
  kind?: WhatsAppProviderKind
  mock?: MockProviderOptions
}

/**
 * Build a provider. Server-side only: it reads env vars and, for `meta`,
 * wraps a module that uses the service role.
 *
 * The mock is refused in production here as well as in its constructor —
 * two independent guards, because risk RP-03 is a data-integrity issue,
 * not a cosmetic one.
 */
export function createWhatsAppProvider(
  options: CreateProviderOptions = {},
): WhatsAppProvider {
  const kind = options.kind ?? resolveProviderKind()
  if (kind === 'mock') {
    if (!isMockProviderAllowed()) {
      throw new ProviderConfigurationError(
        'WHATSAPP_PROVIDER=mock is not allowed in production',
      )
    }
    return new MockWhatsAppProvider(options.mock)
  }
  return new MetaCloudProvider()
}

let singleton: WhatsAppProvider | null = null

/** Process-wide provider. Tests should call `createWhatsAppProvider` instead. */
export function getWhatsAppProvider(): WhatsAppProvider {
  if (!singleton) singleton = createWhatsAppProvider()
  return singleton
}

/** Test helper: drop the cached provider after changing env. */
export function resetWhatsAppProviderForTests(): void {
  singleton = null
}
