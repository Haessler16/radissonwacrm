import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Lazy, shared service-role client for the WhatsApp server paths.
// Mirrors src/lib/ai/admin-client.ts, src/lib/flows/admin-client.ts and
// src/lib/automations/admin-client.ts.
//
// Needed since migration 071 (SEC-04): `access_token` is no longer in the
// column-level SELECT grant for `authenticated`, so any code that has to
// *use* the Meta credential reads the row with the service role. RLS does
// not apply to these reads — every call site must keep its own
// `.eq('account_id', …)` filter.
let _adminClient: SupabaseClient | null = null

export function supabaseAdmin(): SupabaseClient {
  if (!_adminClient) {
    _adminClient = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
    )
  }
  return _adminClient
}
