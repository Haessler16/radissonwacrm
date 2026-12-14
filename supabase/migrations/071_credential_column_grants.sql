-- ============================================================
-- 071 — Column-level SELECT grants for credential tables (SEC-04)
-- ============================================================
--
-- Problem: `whatsapp_config_select` and `ai_configs_select` (017, 029)
-- are row-level policies. Any member of the account — `viewer`
-- included — could read the *ciphertext* of the Meta access token and
-- of the BYO AI keys through PostgREST:
--
--   await supabase.from('whatsapp_config').select('*')   // access_token
--   await supabase.from('ai_configs').select('*')        // api_key
--
-- A row-level policy cannot hide a column, and a column-level REVOKE
-- cannot subtract from a table-level GRANT (Postgres privileges are
-- additive). So the fix is the reverse: drop the table-wide SELECT and
-- grant only the columns the UI and the RLS-scoped routes need.
--
-- Anything that must *use* a secret now reads it with the service-role
-- client, which keeps its full grants (064) and bypasses RLS. Those
-- server paths filter by `account_id` themselves — that filter is the
-- isolation boundary once RLS no longer applies.
--
-- Deliberately NOT granted to `authenticated`:
--   whatsapp_config.access_token          — Meta credential
--   whatsapp_config.app_secret_binding    — webhook signer binding (070)
--   ai_configs.api_key                    — chat provider key
--   ai_configs.embeddings_api_key         — embeddings provider key
--
-- Deliberately still granted:
--   whatsapp_config.verify_token — not a Meta API credential (it is the
--   webhook handshake value we choose), and the settings form needs to
--   know whether one is saved. Same as before this migration.
--
-- Fail-closed by construction: a column added later is NOT readable by
-- `authenticated` until this list is extended on purpose. `select('*')`
-- under the user client now fails with 42501 instead of silently
-- returning secrets — which is what we want.

BEGIN;

-- whatsapp_config ------------------------------------------------
REVOKE SELECT ON TABLE public.whatsapp_config FROM anon, authenticated;

GRANT SELECT (
  id,
  user_id,
  account_id,
  phone_number_id,
  waba_id,
  verify_token,
  status,
  connected_at,
  created_at,
  updated_at,
  registered_at,
  subscribed_apps_at,
  last_registration_error,
  mirror_inbound_media
) ON TABLE public.whatsapp_config TO authenticated;

-- ai_configs -----------------------------------------------------
REVOKE SELECT ON TABLE public.ai_configs FROM anon, authenticated;

GRANT SELECT (
  id,
  account_id,
  created_by,
  provider,
  model,
  base_url,
  system_prompt,
  is_active,
  auto_reply_enabled,
  auto_reply_max_per_conversation,
  handoff_agent_id,
  created_at,
  updated_at
) ON TABLE public.ai_configs TO authenticated;

COMMIT;

-- Verify after applying:
--   -- as a viewer JWT:
--   SELECT access_token FROM whatsapp_config;  -- 42501 permission denied
--   SELECT api_key FROM ai_configs;            -- 42501 permission denied
--   SELECT phone_number_id, status FROM whatsapp_config;  -- rows, per RLS
