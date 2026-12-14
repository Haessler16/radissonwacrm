-- ============================================================
-- 072 — Hotel domain foundation (Radisson Smart Reception, Ficha 02)
-- ============================================================
--
-- Adds the hotel vocabulary to the existing schema WITHOUT replacing
-- it. Nothing is dropped: WACRM keeps working during the rollout
-- ("migrate in parallel", ADR-001 §10).
--
-- What this migration does
--   1. `role_capabilities` — the capability catalogue with scope.
--   2. `has_capability(...)` — the single authorization source, and
--      `my_capabilities()` for the UI.
--   3. `profiles.hotel_role` + `profiles.departments`, backfilled from
--      `account_role`; the self-promotion trigger is extended to them.
--   4. `conversations.department`, `.category`, `.hotel_status`,
--      backfilled and kept in sync with the legacy `status` column.
--   5. Knowledge metadata (`status`, `audience`, validity, approval)
--      and RLS that only lets approved, in-force, guest content reach
--      a guest answer.
--   6. `hotel_audit_events` — insert-only trail written by the server.
--
-- What this migration does NOT do
--   - It does not remove `account_role`, `account_role_enum` or the
--     legacy `conversations.status`. Removal is a later migration.
--   - It does not migrate the five roles onto real users; owners and
--     admins both map to `admin`, agents to `receptionist`.
--   - It does not build queues, SLA, transfers or resolutions (Fase 3).
--   - It does not create document tables (migration 073).
--
-- Idempotent: every object is created with IF NOT EXISTS or dropped
-- before recreate, and seeds are UPSERTs.
-- ============================================================

BEGIN;

-- ============================================================
-- 1. CAPABILITY CATALOGUE
-- ============================================================

CREATE TABLE IF NOT EXISTS public.role_capabilities (
  role       TEXT NOT NULL
             CHECK (role IN ('admin', 'supervisor', 'events', 'receptionist', 'viewer')),
  capability TEXT NOT NULL,
  -- `all` / `department` / `assigned` / `own` / `none` (Ficha 02 §7.3).
  scope_kind TEXT NOT NULL
             CHECK (scope_kind IN ('all', 'department', 'assigned', 'own', 'none')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (role, capability)
);

COMMENT ON TABLE public.role_capabilities IS
  'Hotel capability matrix. Changing a role is an UPDATE here, not a policy migration.';

ALTER TABLE public.role_capabilities ENABLE ROW LEVEL SECURITY;

-- The catalogue is readable (it is not secret and the UI shows it).
-- Writing it stays with migrations / service role.
DROP POLICY IF EXISTS role_capabilities_select ON public.role_capabilities;
CREATE POLICY role_capabilities_select ON public.role_capabilities
  FOR SELECT TO authenticated USING (TRUE);

REVOKE INSERT, UPDATE, DELETE ON public.role_capabilities FROM anon, authenticated;
GRANT SELECT ON public.role_capabilities TO authenticated;

-- Seed: every role gets every capability, defaulting to `none`, then the
-- granted rows override it. Same matrix as src/lib/hotel/capabilities.ts.
INSERT INTO public.role_capabilities (role, capability, scope_kind)
SELECT r.role, c.capability, COALESCE(m.scope_kind, 'none')
FROM unnest(ARRAY['admin','supervisor','events','receptionist','viewer']) AS r(role)
CROSS JOIN unnest(ARRAY[
  'conversation.read', 'conversation.reply', 'conversation.assign',
  'conversation.transfer', 'conversation.resolve', 'conversation.reopen',
  'conversation.supervise', 'events.manage', 'knowledge.read',
  'knowledge.read_internal', 'knowledge.create', 'knowledge.approve',
  'documents.read', 'documents.upload', 'documents.delete', 'team.read',
  'team.manage', 'dashboard.read', 'settings.read', 'settings.manage'
]) AS c(capability)
LEFT JOIN (VALUES
  -- admin — everything, account-wide.
  ('admin','conversation.read','all'),
  ('admin','conversation.reply','all'),
  ('admin','conversation.assign','all'),
  ('admin','conversation.transfer','all'),
  ('admin','conversation.resolve','all'),
  ('admin','conversation.reopen','all'),
  ('admin','conversation.supervise','all'),
  ('admin','events.manage','all'),
  ('admin','knowledge.read','all'),
  ('admin','knowledge.read_internal','all'),
  ('admin','knowledge.create','all'),
  ('admin','knowledge.approve','all'),
  ('admin','documents.read','all'),
  ('admin','documents.upload','all'),
  ('admin','documents.delete','all'),
  ('admin','team.read','all'),
  ('admin','team.manage','all'),
  ('admin','dashboard.read','all'),
  ('admin','settings.read','all'),
  ('admin','settings.manage','all'),
  -- supervisor — supervises the operation, cannot change the team or the account.
  ('supervisor','conversation.read','all'),
  ('supervisor','conversation.reply','all'),
  ('supervisor','conversation.assign','all'),
  ('supervisor','conversation.transfer','all'),
  ('supervisor','conversation.resolve','all'),
  ('supervisor','conversation.reopen','all'),
  ('supervisor','conversation.supervise','all'),
  ('supervisor','events.manage','all'),
  ('supervisor','knowledge.read','all'),
  ('supervisor','knowledge.read_internal','all'),
  ('supervisor','knowledge.create','own'),
  ('supervisor','knowledge.approve','all'),
  ('supervisor','documents.read','all'),
  ('supervisor','documents.upload','own'),
  ('supervisor','team.read','all'),
  ('supervisor','dashboard.read','all'),
  ('supervisor','settings.read','all'),
  -- events — its own department only. No global anything.
  ('events','conversation.read','department'),
  ('events','conversation.reply','department'),
  ('events','conversation.assign','department'),
  ('events','conversation.transfer','department'),
  ('events','conversation.resolve','department'),
  ('events','conversation.reopen','department'),
  ('events','conversation.supervise','department'),
  ('events','events.manage','department'),
  ('events','knowledge.read','all'),
  ('events','knowledge.read_internal','all'),
  ('events','documents.read','department'),
  ('events','documents.upload','own'),
  ('events','team.read','department'),
  ('events','dashboard.read','department'),
  -- receptionist — the queue. Assign only what is already theirs.
  ('receptionist','conversation.read','department'),
  ('receptionist','conversation.reply','department'),
  ('receptionist','conversation.assign','assigned'),
  ('receptionist','conversation.transfer','department'),
  ('receptionist','conversation.resolve','department'),
  ('receptionist','conversation.reopen','assigned'),
  ('receptionist','knowledge.read','all'),
  ('receptionist','knowledge.read_internal','all'),
  ('receptionist','documents.read','department'),
  ('receptionist','documents.upload','own'),
  ('receptionist','team.read','department'),
  ('receptionist','dashboard.read','own'),
  -- viewer — read-only. `conversation.reply` stays an explicit `none`.
  ('viewer','conversation.read','all'),
  ('viewer','conversation.reply','none'),
  ('viewer','knowledge.read','all'),
  ('viewer','team.read','all'),
  ('viewer','dashboard.read','all')
) AS m(role, capability, scope_kind)
  ON m.role = r.role AND m.capability = c.capability
ON CONFLICT (role, capability) DO UPDATE
  SET scope_kind = EXCLUDED.scope_kind,
      updated_at = NOW();

-- ============================================================
-- 2. AUTHORIZATION FUNCTION
-- ============================================================

-- The caller's effective role. `hotel_role` wins; the legacy enum is the
-- fallback so access keeps working before the data migration is signed off.
-- plpgsql on purpose: the columns it reads are added later in this
-- migration, and a LANGUAGE sql body would resolve them at CREATE time.
CREATE OR REPLACE FUNCTION public.hotel_role_for(p_profile public.profiles)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public
AS $$
BEGIN
  RETURN COALESCE(
    p_profile.hotel_role,
    CASE p_profile.account_role
      WHEN 'owner' THEN 'admin'
      WHEN 'admin' THEN 'admin'
      WHEN 'agent' THEN 'receptionist'
      WHEN 'viewer' THEN 'viewer'
    END,
    'viewer'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.hotel_role_for(public.profiles) FROM PUBLIC;

-- Core guard. Identity comes from auth.uid() only — no user parameter, so
-- there is nothing to spoof. The account check is what stops a member of
-- account A from passing account B's id.
--
-- p_department  — department of the row being read/written.
-- p_is_assigned — true when the row is assigned to the caller.
-- p_is_owner    — true when the caller created the row.
CREATE OR REPLACE FUNCTION public.has_capability(
  p_capability   TEXT,
  p_account_id   UUID,
  p_department   TEXT DEFAULT NULL,
  p_is_assigned  BOOLEAN DEFAULT FALSE,
  p_is_owner     BOOLEAN DEFAULT FALSE
)
RETURNS BOOLEAN
-- plpgsql, not sql: the body reads `profiles.departments`, which is
-- added later in this migration. A LANGUAGE sql body would be validated
-- at CREATE time and fail on a fresh database.
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_allowed BOOLEAN;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM profiles p
    JOIN role_capabilities rc
      ON rc.role = hotel_role_for(p)
     AND rc.capability = p_capability
    WHERE p.user_id = auth.uid()
      AND p.account_id = p_account_id
      AND CASE rc.scope_kind
            WHEN 'all' THEN TRUE
            WHEN 'department' THEN
              p_department IS NOT NULL
              AND p_department = ANY (p.departments)
            WHEN 'assigned' THEN COALESCE(p_is_assigned, FALSE)
            WHEN 'own' THEN COALESCE(p_is_owner, FALSE)
            ELSE FALSE
          END
  ) INTO v_allowed;
  RETURN COALESCE(v_allowed, FALSE);
END;
$$;

ALTER FUNCTION public.has_capability(TEXT, UUID, TEXT, BOOLEAN, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.has_capability(TEXT, UUID, TEXT, BOOLEAN, BOOLEAN) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.has_capability(TEXT, UUID, TEXT, BOOLEAN, BOOLEAN)
  TO authenticated, service_role;

-- UI helper: the caller's matrix, so the client never recomputes it.
CREATE OR REPLACE FUNCTION public.my_capabilities()
RETURNS TABLE (capability TEXT, scope_kind TEXT)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT rc.capability, rc.scope_kind
  FROM profiles p
  JOIN role_capabilities rc ON rc.role = hotel_role_for(p)
  WHERE p.user_id = auth.uid();
$$;

ALTER FUNCTION public.my_capabilities() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.my_capabilities() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.my_capabilities() TO authenticated;

-- Human-readable view for "why can this person do that?".
CREATE OR REPLACE VIEW public.effective_capabilities AS
  SELECT p.user_id, p.account_id, hotel_role_for(p) AS role,
         rc.capability, rc.scope_kind
  FROM profiles p
  JOIN role_capabilities rc ON rc.role = hotel_role_for(p);

REVOKE ALL ON public.effective_capabilities FROM anon, authenticated;

-- ============================================================
-- 3. PROFILE COLUMNS
-- ============================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS hotel_role TEXT,
  ADD COLUMN IF NOT EXISTS departments TEXT[] NOT NULL DEFAULT ARRAY['reception']::TEXT[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_hotel_role_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_hotel_role_check
      CHECK (hotel_role IS NULL OR hotel_role IN
        ('admin', 'supervisor', 'events', 'receptionist', 'viewer'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'profiles_departments_check'
  ) THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_departments_check
      CHECK (
        cardinality(departments) > 0
        AND departments <@ ARRAY['reception', 'events', 'management']::TEXT[]
      );
  END IF;
END $$;

-- Backfill. Admins get every department so the hotel can grow without a
-- second migration; everyone else gets the department they work in.
UPDATE public.profiles
SET hotel_role = CASE account_role
      WHEN 'owner' THEN 'admin'
      WHEN 'admin' THEN 'admin'
      WHEN 'agent' THEN 'receptionist'
      WHEN 'viewer' THEN 'viewer'
    END
WHERE hotel_role IS NULL;

UPDATE public.profiles
SET departments = CASE hotel_role
      WHEN 'admin' THEN ARRAY['reception', 'events', 'management']::TEXT[]
      WHEN 'supervisor' THEN ARRAY['reception', 'events', 'management']::TEXT[]
      WHEN 'events' THEN ARRAY['events']::TEXT[]
      ELSE ARRAY['reception']::TEXT[]
    END
WHERE departments IS NULL OR departments = ARRAY['reception']::TEXT[];

-- Extend the anti-self-promotion guard (034) to the new columns.
CREATE OR REPLACE FUNCTION public.enforce_profile_privilege_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- No client INSERT policy exists (055), but the signup trigger runs as
  -- definer. Refuse any direct authenticated insert outright.
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'authenticated' THEN
      RAISE EXCEPTION 'profiles rows are created by the signup trigger or the invitation RPCs'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.account_role IS DISTINCT FROM OLD.account_role
      OR NEW.account_id IS DISTINCT FROM OLD.account_id
      OR NEW.hotel_role IS DISTINCT FROM OLD.hotel_role
      OR NEW.departments IS DISTINCT FROM OLD.departments)
     AND current_user = 'authenticated'
  THEN
    RAISE EXCEPTION
      'account_role, account_id, hotel_role and departments cannot be changed directly; use the account member RPCs'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.enforce_profile_privilege_columns() OWNER TO postgres;

DROP TRIGGER IF EXISTS enforce_profile_privilege_columns ON public.profiles;
CREATE TRIGGER enforce_profile_privilege_columns
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.enforce_profile_privilege_columns();

-- ============================================================
-- 4. CONVERSATIONS
-- ============================================================

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS department TEXT NOT NULL DEFAULT 'reception',
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS hotel_status TEXT NOT NULL DEFAULT 'new';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_department_check'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_department_check
      CHECK (department IN ('reception', 'events', 'management'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_category_check'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_category_check
      CHECK (category IN (
        'reservations', 'availability', 'rates', 'breakfast', 'invoice',
        'location', 'parking', 'hotel_services', 'modifications',
        'cancellations', 'events', 'documents', 'complaints',
        'human_support', 'other'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_hotel_status_check'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_hotel_status_check
      CHECK (hotel_status IN ('new', 'in_progress', 'waiting_guest', 'waiting_team', 'resolved'));
  END IF;
END $$;

-- Backfill from the legacy column. `open` cannot distinguish new from
-- in_progress, so existing threads start as in_progress.
UPDATE public.conversations
SET hotel_status = CASE status
      WHEN 'open' THEN 'in_progress'
      WHEN 'pending' THEN 'waiting_team'
      WHEN 'closed' THEN 'resolved'
    END
WHERE hotel_status IS DISTINCT FROM CASE status
      WHEN 'open' THEN 'in_progress'
      WHEN 'pending' THEN 'waiting_team'
      WHEN 'closed' THEN 'resolved'
    END
  AND hotel_status = 'new';

UPDATE public.conversations
SET category = 'events', department = 'events'
WHERE category = 'events';

CREATE INDEX IF NOT EXISTS conversations_account_department_status_idx
  ON public.conversations (account_id, department, hotel_status);
CREATE INDEX IF NOT EXISTS conversations_account_category_idx
  ON public.conversations (account_id, category);

-- Keep `status` and `hotel_status` consistent. The legacy column stays
-- writable because existing code (close/resolve) still sets it; the new
-- column is what the hotel UI reads.
CREATE OR REPLACE FUNCTION public.sync_hotel_conversation_status()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.hotel_status := CASE NEW.status
      WHEN 'closed' THEN 'resolved'
      WHEN 'pending' THEN 'waiting_team'
      ELSE NEW.hotel_status
    END;
    NEW.status := CASE NEW.hotel_status
      WHEN 'waiting_guest' THEN 'pending'
      WHEN 'waiting_team' THEN 'pending'
      WHEN 'resolved' THEN 'closed'
      ELSE 'open'
    END;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status
     AND NEW.hotel_status IS NOT DISTINCT FROM OLD.hotel_status THEN
    NEW.hotel_status := CASE NEW.status
      WHEN 'closed' THEN 'resolved'
      WHEN 'pending' THEN 'waiting_team'
      ELSE 'in_progress'
    END;
  ELSIF NEW.hotel_status IS DISTINCT FROM OLD.hotel_status THEN
    NEW.status := CASE NEW.hotel_status
      WHEN 'waiting_guest' THEN 'pending'
      WHEN 'waiting_team' THEN 'pending'
      WHEN 'resolved' THEN 'closed'
      ELSE 'open'
    END;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.sync_hotel_conversation_status() OWNER TO postgres;

DROP TRIGGER IF EXISTS sync_hotel_conversation_status ON public.conversations;
CREATE TRIGGER sync_hotel_conversation_status
  BEFORE INSERT OR UPDATE OF status, hotel_status ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.sync_hotel_conversation_status();

-- ============================================================
-- 5. CONVERSATION RLS — capability + department
-- ============================================================
--
-- Legacy guard was `is_account_member(account_id, 'agent')`: every agent
-- in the account could read/write every thread. The policies below keep
-- the same result for the mapped legacy roles (agent → receptionist,
-- department = reception) while adding the department boundary.
--
-- Viewer loses write access (it already had none through the insert
-- policy) and gains nothing new.

DROP POLICY IF EXISTS conversations_select ON public.conversations;
CREATE POLICY conversations_select ON public.conversations
  FOR SELECT TO authenticated
  USING (
    has_capability(
      'conversation.read', account_id, department,
      assigned_agent_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS conversations_insert ON public.conversations;
CREATE POLICY conversations_insert ON public.conversations
  FOR INSERT TO authenticated
  WITH CHECK (
    has_capability('conversation.reply', account_id, department)
  );

DROP POLICY IF EXISTS conversations_update ON public.conversations;
CREATE POLICY conversations_update ON public.conversations
  FOR UPDATE TO authenticated
  USING (
    has_capability('conversation.reply', account_id, department,
                   assigned_agent_id = auth.uid())
    OR has_capability('conversation.assign', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.transfer', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.resolve', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.reopen', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.supervise', account_id, department)
  )
  WITH CHECK (
    has_capability('conversation.reply', account_id, department,
                   assigned_agent_id = auth.uid())
    OR has_capability('conversation.assign', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.transfer', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.resolve', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.reopen', account_id, department,
                      assigned_agent_id = auth.uid())
    OR has_capability('conversation.supervise', account_id, department)
  );

-- Deleting a thread is supervision (Admin/Supervisor), not reception work.
DROP POLICY IF EXISTS conversations_delete ON public.conversations;
CREATE POLICY conversations_delete ON public.conversations
  FOR DELETE TO authenticated
  USING (has_capability('conversation.supervise', account_id, department));

-- ---- messages ---------------------------------------------------
DROP POLICY IF EXISTS messages_select ON public.messages;
CREATE POLICY messages_select ON public.messages
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND has_capability('conversation.read', c.account_id, c.department,
                           c.assigned_agent_id = auth.uid())
    )
  );

-- Same shape as 066: only the caller's own agent messages, never bot,
-- never a teammate, never an edit.
DROP POLICY IF EXISTS messages_insert_own_agent ON public.messages;
CREATE POLICY messages_insert_own_agent ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    sender_type = 'agent'
    AND sender_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM conversations c
      WHERE c.id = messages.conversation_id
        AND has_capability('conversation.reply', c.account_id, c.department,
                           c.assigned_agent_id = auth.uid())
    )
  );

-- ---- message_reactions -----------------------------------------
DROP POLICY IF EXISTS message_reactions_select ON public.message_reactions;
CREATE POLICY message_reactions_select ON public.message_reactions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND has_capability('conversation.read', c.account_id, c.department,
                           c.assigned_agent_id = auth.uid())
    )
  );

DROP POLICY IF EXISTS message_reactions_modify ON public.message_reactions;
CREATE POLICY message_reactions_modify ON public.message_reactions
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND has_capability('conversation.reply', c.account_id, c.department,
                           c.assigned_agent_id = auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.id = message_reactions.message_id
        AND has_capability('conversation.reply', c.account_id, c.department,
                           c.assigned_agent_id = auth.uid())
    )
  );

-- ---- contact_notes ---------------------------------------------
-- Notes are account-level (a receptionist must read the guest's notes
-- before answering), but writing one still requires reply.
DROP POLICY IF EXISTS contact_notes_select ON public.contact_notes;
CREATE POLICY contact_notes_select ON public.contact_notes
  FOR SELECT TO authenticated
  USING (has_capability('conversation.read', account_id));

DROP POLICY IF EXISTS contact_notes_insert ON public.contact_notes;
CREATE POLICY contact_notes_insert ON public.contact_notes
  FOR INSERT TO authenticated
  WITH CHECK (has_capability('conversation.reply', account_id));

DROP POLICY IF EXISTS contact_notes_update ON public.contact_notes;
CREATE POLICY contact_notes_update ON public.contact_notes
  FOR UPDATE TO authenticated
  USING (has_capability('conversation.reply', account_id));

DROP POLICY IF EXISTS contact_notes_delete ON public.contact_notes;
CREATE POLICY contact_notes_delete ON public.contact_notes
  FOR DELETE TO authenticated
  USING (has_capability('conversation.supervise', account_id));

-- ============================================================
-- 6. KNOWLEDGE METADATA
-- ============================================================

ALTER TABLE public.ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'other',
  ADD COLUMN IF NOT EXISTS audience TEXT NOT NULL DEFAULT 'guest',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'draft',
  ADD COLUMN IF NOT EXISTS language TEXT NOT NULL DEFAULT 'pt-BR',
  ADD COLUMN IF NOT EXISTS source TEXT,
  ADD COLUMN IF NOT EXISTS valid_from TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS valid_to TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_reviewed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS approved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_status_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      ADD CONSTRAINT ai_knowledge_documents_status_check
      CHECK (status IN ('draft', 'pending', 'approved', 'expired'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_audience_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      ADD CONSTRAINT ai_knowledge_documents_audience_check
      CHECK (audience IN ('guest', 'staff'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_validity_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      ADD CONSTRAINT ai_knowledge_documents_validity_check
      CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from);
  END IF;
END $$;

-- Existing documents were already answering guests, so `approved/guest`
-- preserves today's behaviour instead of silently emptying the bot.
UPDATE public.ai_knowledge_documents
SET status = 'approved',
    audience = 'guest',
    approved_at = COALESCE(approved_at, updated_at, created_at),
    last_reviewed_at = COALESCE(last_reviewed_at, updated_at, created_at)
WHERE status = 'draft' AND approved_at IS NULL;

-- One FAQ category per document, matching the conversation categories.
UPDATE public.ai_knowledge_documents
SET category = 'other'
WHERE category IS NULL;

CREATE INDEX IF NOT EXISTS ai_knowledge_documents_retrieval_idx
  ON public.ai_knowledge_documents (account_id, status, audience, valid_to);

-- ---- knowledge RLS ---------------------------------------------
DROP POLICY IF EXISTS ai_knowledge_documents_select ON public.ai_knowledge_documents;
CREATE POLICY ai_knowledge_documents_select ON public.ai_knowledge_documents
  FOR SELECT TO authenticated
  USING (
    has_capability('knowledge.read', account_id)
    AND (
      audience = 'guest'
      OR has_capability('knowledge.read_internal', account_id)
    )
  );

DROP POLICY IF EXISTS ai_knowledge_documents_insert ON public.ai_knowledge_documents;
CREATE POLICY ai_knowledge_documents_insert ON public.ai_knowledge_documents
  FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND has_capability('knowledge.create', account_id, NULL, FALSE, TRUE)
  );

DROP POLICY IF EXISTS ai_knowledge_documents_update ON public.ai_knowledge_documents;
CREATE POLICY ai_knowledge_documents_update ON public.ai_knowledge_documents
  FOR UPDATE TO authenticated
  USING (
    has_capability('knowledge.approve', account_id)
    OR (created_by = auth.uid()
        AND has_capability('knowledge.create', account_id, NULL, FALSE, TRUE))
  )
  WITH CHECK (
    has_capability('knowledge.approve', account_id)
    OR (created_by = auth.uid()
        AND has_capability('knowledge.create', account_id, NULL, FALSE, TRUE))
  );

DROP POLICY IF EXISTS ai_knowledge_documents_delete ON public.ai_knowledge_documents;
CREATE POLICY ai_knowledge_documents_delete ON public.ai_knowledge_documents
  FOR DELETE TO authenticated
  USING (has_capability('knowledge.approve', account_id));

-- Chunks follow their document. Writes stay with the service-role ingest.
DROP POLICY IF EXISTS ai_knowledge_chunks_select ON public.ai_knowledge_chunks;
CREATE POLICY ai_knowledge_chunks_select ON public.ai_knowledge_chunks
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM ai_knowledge_documents d
      WHERE d.id = ai_knowledge_chunks.document_id
        AND has_capability('knowledge.read', d.account_id)
        AND (d.audience = 'guest'
             OR has_capability('knowledge.read_internal', d.account_id))
    )
  );

-- ---- RAG retrieval: approved + in force + guest only -----------
--
-- The bot runs with the service role, so RLS never applied to it. The
-- filter has to be in the function. `p_audience` defaults to 'guest' —
-- the safe choice: an unmodified caller can never retrieve staff
-- content or an unapproved draft.
--
-- The 3-argument versions from 032 are DROPPED, not replaced: adding a
-- parameter would create an overload and leave the unfiltered one
-- callable.
DROP FUNCTION IF EXISTS public.match_ai_knowledge_fts(uuid, text, integer);
DROP FUNCTION IF EXISTS public.match_ai_knowledge_semantic(uuid, text, integer);

CREATE OR REPLACE FUNCTION public.match_ai_knowledge_fts(
  p_account_id  uuid,
  p_query       text,
  p_match_count integer,
  p_audience    text DEFAULT 'guest'
)
RETURNS TABLE (id uuid, content text, rank real) AS $$
  SELECT c.id,
         c.content,
         ts_rank(c.fts, plainto_tsquery('simple', p_query)) AS rank
  FROM ai_knowledge_chunks c
  JOIN ai_knowledge_documents d ON d.id = c.document_id
  WHERE c.account_id = p_account_id
    AND d.status = 'approved'
    AND (d.valid_from IS NULL OR d.valid_from <= NOW())
    AND (d.valid_to IS NULL OR d.valid_to >= NOW())
    AND (p_audience = 'staff' OR d.audience = 'guest')
    AND c.fts @@ plainto_tsquery('simple', p_query)
  ORDER BY rank DESC
  LIMIT GREATEST(p_match_count, 0);
$$ LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public;

CREATE OR REPLACE FUNCTION public.match_ai_knowledge_semantic(
  p_account_id      uuid,
  p_query_embedding text,
  p_match_count     integer,
  p_audience        text DEFAULT 'guest'
)
RETURNS TABLE (id uuid, content text, distance real) AS $$
  SELECT c.id,
         c.content,
         (c.embedding <=> p_query_embedding::vector(1536)) AS distance
  FROM ai_knowledge_chunks c
  JOIN ai_knowledge_documents d ON d.id = c.document_id
  WHERE c.account_id = p_account_id
    AND d.status = 'approved'
    AND (d.valid_from IS NULL OR d.valid_from <= NOW())
    AND (d.valid_to IS NULL OR d.valid_to >= NOW())
    AND (p_audience = 'staff' OR d.audience = 'guest')
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> p_query_embedding::vector(1536)
  LIMIT GREATEST(p_match_count, 0);
$$ LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public;

REVOKE ALL ON FUNCTION public.match_ai_knowledge_fts(uuid, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_fts(uuid, text, integer, text)
  TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.match_ai_knowledge_semantic(uuid, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_semantic(uuid, text, integer, text)
  TO authenticated, service_role;

-- ============================================================
-- 7. AUDIT TRAIL
-- ============================================================

CREATE TABLE IF NOT EXISTS public.hotel_audit_events (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  actor_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action        TEXT NOT NULL,
  entity_type   TEXT NOT NULL CHECK (entity_type IN
                  ('conversation', 'document', 'knowledge', 'member')),
  entity_id     UUID,
  metadata      JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.hotel_audit_events IS
  'Insert-only operational trail. Rows are written by the server with the service role; identity and time never come from the request body.';

CREATE INDEX IF NOT EXISTS hotel_audit_events_account_created_idx
  ON public.hotel_audit_events (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS hotel_audit_events_entity_idx
  ON public.hotel_audit_events (entity_type, entity_id);

ALTER TABLE public.hotel_audit_events ENABLE ROW LEVEL SECURITY;

-- Supervisors and admins read; nobody edits or deletes.
DROP POLICY IF EXISTS hotel_audit_events_select ON public.hotel_audit_events;
CREATE POLICY hotel_audit_events_select ON public.hotel_audit_events
  FOR SELECT TO authenticated
  USING (has_capability('conversation.supervise', account_id));

REVOKE ALL ON public.hotel_audit_events FROM anon, authenticated;
GRANT SELECT ON public.hotel_audit_events TO authenticated;

COMMIT;

-- ============================================================
-- Verification (run locally after `supabase db reset`)
-- ============================================================
--   -- 1. Every role has all 20 capabilities.
--   SELECT role, count(*) FROM role_capabilities GROUP BY role ORDER BY role;
--
--   -- 2. An events user cannot read a reception thread.
--   SET LOCAL role authenticated;
--   SELECT has_capability('conversation.read', '<acct>', 'reception', false, false);
--     -- false for an events profile, true for a receptionist profile
--
--   -- 3. A viewer cannot reply.
--   SELECT has_capability('conversation.reply', '<acct>', 'reception');
--     -- false
--
--   -- 4. A guest answer never contains a draft.
--   SELECT content FROM match_ai_knowledge_fts('<acct>', 'café', 5);
--     -- only rows joined to an approved, in-force, guest document
-- ============================================================
