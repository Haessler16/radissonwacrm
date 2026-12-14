// ============================================================
// One place that reads the account's Meta credential.
//
// SEC-04 (migration 071) removed `access_token` from the column-level
// SELECT grant for `authenticated`, so every reader has to use the
// service-role client and keep its own `account_id` filter. That read was
// copy-pasted into a dozen files during the fix — this module is the
// single copy. RLS does not apply to the service-role read, so the filter
// below is the isolation boundary.
//
// Callers get a discriminated result instead of a thrown error because
// they answer differently: a 400 JSON, a 200 diagnostic payload, or a
// typed domain error. Keeping the mapping at each call site keeps the
// existing response shapes intact.
// ============================================================

import { decrypt } from '@/lib/whatsapp/encryption'
import { supabaseAdmin } from '@/lib/whatsapp/admin-client'

export interface MetaCredentials {
  /** whatsapp_config.id — needed by the legacy-ciphertext self-heal. */
  id: string
  phoneNumberId: string
  wabaId: string | null
  status: string
  registeredAt: string | null
  subscribedAppsAt: string | null
  lastRegistrationError: string | null
  /** Decrypted Meta access token. */
  accessToken: string
  /** Ciphertext as stored, for the one caller that upgrades legacy rows. */
  storedAccessToken: string
}

export type MetaCredentialsFailure =
  /** No row, or a row with no phone number. */
  | 'not_configured'
  /** Row present, but `ENCRYPTION_KEY` cannot open the stored token. */
  | 'token_corrupted'
  /** The read itself failed (connection, missing column grant, …). */
  | 'read_failed'

export type MetaCredentialsResult =
  | { ok: true; credentials: MetaCredentials }
  | { ok: false; reason: MetaCredentialsFailure }

const CREDENTIAL_COLUMNS =
  'id, phone_number_id, waba_id, access_token, status, registered_at, subscribed_apps_at, last_registration_error'

export async function loadMetaCredentials(
  accountId: string,
): Promise<MetaCredentialsResult> {
  const { data, error } = await supabaseAdmin()
    .from('whatsapp_config')
    .select(CREDENTIAL_COLUMNS)
    .eq('account_id', accountId)
    .maybeSingle()

  if (error) {
    // A grant mistake (42501) lands here. Log it so the two cases are
    // distinguishable, then let the caller answer with its own shape instead
    // of turning every send into a 500.
    console.error(
      `[whatsapp/credentials] config read failed for account ${accountId}:`,
      error.message,
    )
    return { ok: false, reason: 'read_failed' }
  }

  if (!data || !data.phone_number_id) {
    return { ok: false, reason: 'not_configured' }
  }

  let accessToken: string
  try {
    accessToken = decrypt(data.access_token)
  } catch {
    return { ok: false, reason: 'token_corrupted' }
  }

  return {
    ok: true,
    credentials: {
      id: data.id,
      phoneNumberId: data.phone_number_id,
      wabaId: data.waba_id ?? null,
      status: data.status,
      registeredAt: data.registered_at ?? null,
      subscribedAppsAt: data.subscribed_apps_at ?? null,
      lastRegistrationError: data.last_registration_error ?? null,
      accessToken,
      storedAccessToken: data.access_token,
    },
  }
}
