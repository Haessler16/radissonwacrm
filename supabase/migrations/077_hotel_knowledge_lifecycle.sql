-- ============================================================
-- 077 — Hotel knowledge lifecycle, versioning, safe RAG & traceability
--       (Radisson Smart Reception, Ficha 04B)
-- ============================================================
-- Incremental only: extends the Ficha 04A objects from 030/032/072.
--
-- What this migration adds
--   1. Statuses `rejected` / `archived`, audience `both`, and the
--      functional fields question, department, next_review_at, version,
--      root_id, rejection_reason, archived_at/by.
--   2. Capabilities knowledge.update / knowledge.submit / knowledge.archive
--      (same matrix as src/lib/hotel/capabilities.ts).
--   3. Versioning: each version is a row; one approved row per root_id.
--      Editing an approved document inserts a new `draft` row; approving
--      it archives the previous approved row in the same transaction.
--   4. All authenticated writes go through SECURITY DEFINER RPCs that
--      re-check has_capability(), separate author and approver, validate
--      transitions and write hotel_audit_events. Direct INSERT/UPDATE/
--      DELETE on knowledge tables is revoked from `authenticated`.
--   5. RAG RPCs with account/status/validity/audience(both)/language/
--      department filters and structured source metadata. Old overloads
--      are dropped so the unfiltered versions cannot be called.
--   6. ai_knowledge_uses — which approved chunk/version backed an answer.
--
-- Rollback (manual, only if needed before production use):
--   DROP TABLE IF EXISTS public.ai_knowledge_uses;
--   DROP FUNCTION IF EXISTS public.expire_ai_knowledge_documents(uuid);
--   DROP FUNCTION IF EXISTS public.knowledge_archive_document(uuid);
--   DROP FUNCTION IF EXISTS public.knowledge_review_document(uuid,text,text);
--   DROP FUNCTION IF EXISTS public.knowledge_submit_document(uuid);
--   DROP FUNCTION IF EXISTS public.knowledge_update_document(uuid,text,text,text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz);
--   DROP FUNCTION IF EXISTS public.knowledge_create_document(text,text,text,text,text,text,text,text,text,timestamptz,timestamptz,timestamptz);
--   DROP FUNCTION IF EXISTS public.match_ai_knowledge_fts(uuid,text,integer,text,text,text);
--   DROP FUNCTION IF EXISTS public.match_ai_knowledge_semantic(uuid,text,integer,text,text,text);
--   -- Restore the 072 retrieval functions and the 072 RLS write policies,
--   -- then drop added columns and re-create the 072 status/audience checks.
--   DELETE FROM public.role_capabilities
--    WHERE capability IN ('knowledge.update','knowledge.submit','knowledge.archive');
-- ============================================================

BEGIN;

-- ============================================================
-- 1. SCHEMA
-- ============================================================

ALTER TABLE public.ai_knowledge_documents
  ADD COLUMN IF NOT EXISTS question TEXT,
  ADD COLUMN IF NOT EXISTS internal_notes TEXT,
  ADD COLUMN IF NOT EXISTS department TEXT NOT NULL DEFAULT 'reception',
  ADD COLUMN IF NOT EXISTS next_review_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS root_id UUID,
  ADD COLUMN IF NOT EXISTS rejection_reason TEXT,
  ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS archived_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

UPDATE public.ai_knowledge_documents
SET root_id = id
WHERE root_id IS NULL;

ALTER TABLE public.ai_knowledge_documents
  ALTER COLUMN root_id SET DEFAULT gen_random_uuid(),
  ALTER COLUMN root_id SET NOT NULL;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_status_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      DROP CONSTRAINT ai_knowledge_documents_status_check;
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_audience_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      DROP CONSTRAINT ai_knowledge_documents_audience_check;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_status_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      ADD CONSTRAINT ai_knowledge_documents_status_check
      CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'expired', 'archived'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_audience_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      ADD CONSTRAINT ai_knowledge_documents_audience_check
      CHECK (audience IN ('guest', 'staff', 'both'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_department_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      ADD CONSTRAINT ai_knowledge_documents_department_check
      CHECK (department IN ('reception', 'events', 'management'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'ai_knowledge_documents_version_check'
  ) THEN
    ALTER TABLE public.ai_knowledge_documents
      ADD CONSTRAINT ai_knowledge_documents_version_check
      CHECK (version >= 1);
  END IF;
END $$;

-- Only one live approved version per family.
CREATE UNIQUE INDEX IF NOT EXISTS ai_knowledge_documents_one_approved_idx
  ON public.ai_knowledge_documents (root_id)
  WHERE status = 'approved';

CREATE INDEX IF NOT EXISTS ai_knowledge_documents_family_idx
  ON public.ai_knowledge_documents (root_id, version DESC);

CREATE INDEX IF NOT EXISTS ai_knowledge_documents_rag_idx
  ON public.ai_knowledge_documents (account_id, status, audience, language, department, valid_to);

-- ============================================================
-- 2. CAPABILITIES (same matrix as src/lib/hotel/capabilities.ts)
-- ============================================================

INSERT INTO public.role_capabilities (role, capability, scope_kind)
SELECT r.role, c.capability, 'none'
FROM unnest(ARRAY['admin','supervisor','events','receptionist','viewer']) AS r(role)
CROSS JOIN unnest(ARRAY['knowledge.update','knowledge.submit','knowledge.archive']) AS c(capability)
ON CONFLICT (role, capability) DO NOTHING;

UPDATE public.role_capabilities
SET scope_kind = 'all', updated_at = NOW()
WHERE role IN ('admin', 'supervisor')
  AND capability IN ('knowledge.update', 'knowledge.submit', 'knowledge.archive');

-- ============================================================
-- 3. RLS — read stays, writes go through RPCs only
-- ============================================================

DROP POLICY IF EXISTS ai_knowledge_documents_insert ON public.ai_knowledge_documents;
DROP POLICY IF EXISTS ai_knowledge_documents_update ON public.ai_knowledge_documents;
DROP POLICY IF EXISTS ai_knowledge_documents_delete ON public.ai_knowledge_documents;

DROP POLICY IF EXISTS ai_knowledge_chunks_insert ON public.ai_knowledge_chunks;
DROP POLICY IF EXISTS ai_knowledge_chunks_update ON public.ai_knowledge_chunks;
DROP POLICY IF EXISTS ai_knowledge_chunks_delete ON public.ai_knowledge_chunks;

REVOKE INSERT, UPDATE, DELETE ON public.ai_knowledge_documents FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.ai_knowledge_chunks FROM anon, authenticated;

-- Read policies updated so `both` is public guest-readable while `staff`
-- still requires knowledge.read_internal. Service role keeps bypassing
-- RLS for chunk ingest.
DROP POLICY IF EXISTS ai_knowledge_documents_select ON public.ai_knowledge_documents;
CREATE POLICY ai_knowledge_documents_select ON public.ai_knowledge_documents
  FOR SELECT TO authenticated
  USING (
    has_capability('knowledge.read', account_id)
    AND (
      audience IN ('guest', 'both')
      OR has_capability('knowledge.read_internal', account_id)
    )
  );

DROP POLICY IF EXISTS ai_knowledge_chunks_select ON public.ai_knowledge_chunks;
CREATE POLICY ai_knowledge_chunks_select ON public.ai_knowledge_chunks
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM ai_knowledge_documents d
      WHERE d.id = ai_knowledge_chunks.document_id
        AND has_capability('knowledge.read', d.account_id)
        AND (d.audience IN ('guest', 'both')
             OR has_capability('knowledge.read_internal', d.account_id))
    )
  );

-- ============================================================
-- 4. LIFECYCLE RPCs
-- ============================================================

CREATE OR REPLACE FUNCTION public.knowledge_create_document(
  p_title          TEXT,
  p_question       TEXT,
  p_content        TEXT,
  p_category       TEXT,
  p_department     TEXT,
  p_audience       TEXT,
  p_language       TEXT,
  p_source         TEXT,
  p_internal_notes TEXT,
  p_valid_from     TIMESTAMPTZ,
  p_valid_to       TIMESTAMPTZ,
  p_next_review_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_account UUID;
  v_id      UUID := gen_random_uuid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '28000';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_uid;
  IF v_account IS NULL THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT has_capability('knowledge.create', v_account, NULL, FALSE, TRUE) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF btrim(COALESCE(p_title, '')) = '' OR btrim(COALESCE(p_content, '')) = '' THEN
    RAISE EXCEPTION 'title and content are required' USING ERRCODE = '22023';
  END IF;
  IF p_audience NOT IN ('guest', 'staff', 'both') THEN
    RAISE EXCEPTION 'audience is required (guest, staff or both)' USING ERRCODE = '22023';
  END IF;
  IF p_department NOT IN ('reception', 'events', 'management') THEN
    RAISE EXCEPTION 'invalid department' USING ERRCODE = '22023';
  END IF;
  IF p_category NOT IN (
    'reservations','availability','rates','breakfast','invoice','location',
    'parking','hotel_services','modifications','cancellations','events',
    'documents','complaints','human_support','other'
  ) THEN
    RAISE EXCEPTION 'invalid category' USING ERRCODE = '22023';
  END IF;
  IF btrim(COALESCE(p_language, '')) = '' THEN
    RAISE EXCEPTION 'language is required' USING ERRCODE = '22023';
  END IF;
  IF p_category IN (
    'reservations','availability','rates','breakfast','invoice','parking',
    'hotel_services','modifications','cancellations','events','documents'
  ) AND btrim(COALESCE(p_source, '')) = '' THEN
    RAISE EXCEPTION 'source is required for rates, schedules and policies' USING ERRCODE = '22023';
  END IF;
  IF p_valid_from IS NOT NULL AND p_valid_to IS NOT NULL AND p_valid_to < p_valid_from THEN
    RAISE EXCEPTION 'valid_to must be after valid_from' USING ERRCODE = '22023';
  END IF;

  INSERT INTO ai_knowledge_documents (
    id, account_id, created_by, title, question, content, category,
    department, audience, language, source, internal_notes, status, valid_from, valid_to,
    next_review_at, version, root_id, approved_by, approved_at
  ) VALUES (
    v_id, v_account, v_uid, btrim(p_title), NULLIF(btrim(COALESCE(p_question, '')), ''),
    btrim(p_content), p_category, p_department, p_audience, btrim(p_language),
    NULLIF(btrim(COALESCE(p_source, '')), ''), NULLIF(btrim(COALESCE(p_internal_notes, '')), ''),
    'draft', p_valid_from, p_valid_to, p_next_review_at, 1, v_id, NULL, NULL
  );

  INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_account, v_uid, 'knowledge.created', 'knowledge', v_id,
          jsonb_build_object('version', 1, 'status', 'draft', 'audience', p_audience));

  RETURN v_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.knowledge_update_document(
  p_id             UUID,
  p_title          TEXT,
  p_question       TEXT,
  p_content        TEXT,
  p_category       TEXT,
  p_department     TEXT,
  p_audience       TEXT,
  p_language       TEXT,
  p_source         TEXT,
  p_internal_notes TEXT,
  p_valid_from     TIMESTAMPTZ,
  p_valid_to       TIMESTAMPTZ,
  p_next_review_at TIMESTAMPTZ
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_account UUID;
  v_doc     ai_knowledge_documents%ROWTYPE;
  v_new_id  UUID;
  v_version INTEGER;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '28000';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_uid;
  SELECT * INTO v_doc FROM ai_knowledge_documents WHERE id = p_id FOR UPDATE;
  IF v_doc.id IS NULL OR v_account IS NULL OR v_doc.account_id <> v_account THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT has_capability('knowledge.update', v_doc.account_id, v_doc.department,
                        FALSE, v_doc.created_by = v_uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_doc.status = 'archived' THEN
    RAISE EXCEPTION 'archived content cannot be edited' USING ERRCODE = '22023';
  END IF;

  IF btrim(COALESCE(p_title, '')) = '' OR btrim(COALESCE(p_content, '')) = '' THEN
    RAISE EXCEPTION 'title and content are required' USING ERRCODE = '22023';
  END IF;
  IF p_audience NOT IN ('guest', 'staff', 'both') THEN
    RAISE EXCEPTION 'audience is required' USING ERRCODE = '22023';
  END IF;
  IF p_department NOT IN ('reception', 'events', 'management') THEN
    RAISE EXCEPTION 'invalid department' USING ERRCODE = '22023';
  END IF;
  IF p_category NOT IN (
    'reservations','availability','rates','breakfast','invoice','location',
    'parking','hotel_services','modifications','cancellations','events',
    'documents','complaints','human_support','other'
  ) THEN
    RAISE EXCEPTION 'invalid category' USING ERRCODE = '22023';
  END IF;
  IF btrim(COALESCE(p_language, '')) = '' THEN
    RAISE EXCEPTION 'language is required' USING ERRCODE = '22023';
  END IF;
  IF p_category IN (
    'reservations','availability','rates','breakfast','invoice','parking',
    'hotel_services','modifications','cancellations','events','documents'
  ) AND btrim(COALESCE(p_source, '')) = '' THEN
    RAISE EXCEPTION 'source is required for rates, schedules and policies' USING ERRCODE = '22023';
  END IF;
  IF p_valid_from IS NOT NULL AND p_valid_to IS NOT NULL AND p_valid_to < p_valid_from THEN
    RAISE EXCEPTION 'valid_to must be after valid_from' USING ERRCODE = '22023';
  END IF;

  -- A published version is never overwritten: create the next draft in
  -- the same family and keep the approved row live until approval.
  IF v_doc.status = 'approved' THEN
    SELECT COALESCE(MAX(version), v_doc.version) + 1 INTO v_version
    FROM ai_knowledge_documents WHERE root_id = v_doc.root_id;

    v_new_id := gen_random_uuid();
    INSERT INTO ai_knowledge_documents (
      id, account_id, created_by, title, question, content, category,
      department, audience, language, source, internal_notes, status, valid_from, valid_to,
      next_review_at, version, root_id, approved_by, approved_at
    ) VALUES (
      v_new_id, v_doc.account_id, v_uid, btrim(p_title),
      NULLIF(btrim(COALESCE(p_question, '')), ''), btrim(p_content), p_category,
      p_department, p_audience, btrim(p_language),
      NULLIF(btrim(COALESCE(p_source, '')), ''), NULLIF(btrim(COALESCE(p_internal_notes, '')), ''),
      'draft', p_valid_from, p_valid_to, p_next_review_at, v_version, v_doc.root_id, NULL, NULL
    );

    INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (v_doc.account_id, v_uid, 'knowledge.version_created', 'knowledge', v_new_id,
            jsonb_build_object('root_id', v_doc.root_id, 'version', v_version,
                               'from_version', v_doc.version, 'status', 'draft'));
    RETURN v_new_id;
  END IF;

  UPDATE ai_knowledge_documents
  SET title = btrim(p_title),
      question = NULLIF(btrim(COALESCE(p_question, '')), ''),
      content = btrim(p_content),
      category = p_category,
      department = p_department,
      audience = p_audience,
      language = btrim(p_language),
      source = NULLIF(btrim(COALESCE(p_source, '')), ''),
      internal_notes = NULLIF(btrim(COALESCE(p_internal_notes, '')), ''),
      valid_from = p_valid_from,
      valid_to = p_valid_to,
      next_review_at = p_next_review_at,
      status = CASE WHEN status = 'pending' THEN 'draft' ELSE status END
  WHERE id = p_id;

  INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_doc.account_id, v_uid, 'knowledge.updated', 'knowledge', p_id,
          jsonb_build_object('version', v_doc.version, 'status',
                             CASE WHEN v_doc.status = 'pending' THEN 'draft' ELSE v_doc.status END));

  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.knowledge_submit_document(p_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_account UUID;
  v_doc     ai_knowledge_documents%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '28000';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_uid;
  SELECT * INTO v_doc FROM ai_knowledge_documents WHERE id = p_id FOR UPDATE;
  IF v_doc.id IS NULL OR v_account IS NULL OR v_doc.account_id <> v_account THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT has_capability('knowledge.submit', v_doc.account_id, v_doc.department,
                        FALSE, v_doc.created_by = v_uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_doc.status NOT IN ('draft', 'rejected') THEN
    RAISE EXCEPTION 'only draft or rejected content can be submitted' USING ERRCODE = '22023';
  END IF;

  UPDATE ai_knowledge_documents
  SET status = 'pending', rejection_reason = NULL
  WHERE id = p_id;

  INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_doc.account_id, v_uid, 'knowledge.submitted', 'knowledge', p_id,
          jsonb_build_object('version', v_doc.version));

  RETURN p_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.knowledge_review_document(
  p_id       UUID,
  p_decision TEXT,
  p_reason   TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_account UUID;
  v_doc     ai_knowledge_documents%ROWTYPE;
  v_old     RECORD;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '28000';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_uid;
  SELECT * INTO v_doc FROM ai_knowledge_documents WHERE id = p_id FOR UPDATE;
  IF v_doc.id IS NULL OR v_account IS NULL OR v_doc.account_id <> v_account THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT has_capability('knowledge.approve', v_doc.account_id, v_doc.department, FALSE, FALSE) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_doc.status <> 'pending' THEN
    RAISE EXCEPTION 'only pending content can be reviewed' USING ERRCODE = '22023';
  END IF;

  IF v_doc.created_by = v_uid THEN
    RAISE EXCEPTION 'author cannot approve or reject own content' USING ERRCODE = '42501';
  END IF;

  IF p_decision = 'approve' THEN
    -- Supersede the currently approved version in the same family.
    FOR v_old IN
      SELECT id, version FROM ai_knowledge_documents
      WHERE root_id = v_doc.root_id
        AND id <> v_doc.id
        AND status = 'approved'
      FOR UPDATE
    LOOP
      UPDATE ai_knowledge_documents
      SET status = 'archived', archived_at = NOW(), archived_by = v_uid
      WHERE id = v_old.id;

      INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
      VALUES (v_doc.account_id, v_uid, 'knowledge.archived', 'knowledge', v_old.id,
              jsonb_build_object('version', v_old.version, 'reason', 'superseded',
                                 'superseded_by', v_doc.id));
    END LOOP;

    UPDATE ai_knowledge_documents
    SET status = 'approved', approved_by = v_uid, approved_at = NOW(),
        last_reviewed_at = NOW(), rejection_reason = NULL
    WHERE id = v_doc.id;

    INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (v_doc.account_id, v_uid, 'knowledge.approved', 'knowledge', v_doc.id,
            jsonb_build_object('version', v_doc.version, 'root_id', v_doc.root_id));
    RETURN v_doc.id;
  ELSIF p_decision = 'reject' THEN
    IF btrim(COALESCE(p_reason, '')) = '' THEN
      RAISE EXCEPTION 'rejection reason is required' USING ERRCODE = '22023';
    END IF;

    UPDATE ai_knowledge_documents
    SET status = 'rejected', rejection_reason = left(btrim(p_reason), 500),
        approved_by = NULL, approved_at = NULL
    WHERE id = v_doc.id;

    INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (v_doc.account_id, v_uid, 'knowledge.rejected', 'knowledge', v_doc.id,
            jsonb_build_object('version', v_doc.version, 'reason', left(btrim(p_reason), 500)));
    RETURN v_doc.id;
  END IF;

  RAISE EXCEPTION 'invalid review decision' USING ERRCODE = '22023';
END;
$$;

CREATE OR REPLACE FUNCTION public.knowledge_archive_document(p_id UUID)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     UUID := auth.uid();
  v_account UUID;
  v_doc     ai_knowledge_documents%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '28000';
  END IF;

  SELECT account_id INTO v_account FROM profiles WHERE user_id = v_uid;
  SELECT * INTO v_doc FROM ai_knowledge_documents WHERE id = p_id FOR UPDATE;
  IF v_doc.id IS NULL OR v_account IS NULL OR v_doc.account_id <> v_account THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT has_capability('knowledge.archive', v_doc.account_id, v_doc.department,
                        FALSE, v_doc.created_by = v_uid) THEN
    RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
  END IF;

  IF v_doc.status = 'archived' THEN
    RETURN p_id;
  END IF;

  UPDATE ai_knowledge_documents
  SET status = 'archived', archived_at = NOW(), archived_by = v_uid
  WHERE id = p_id;

  INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
  VALUES (v_doc.account_id, v_uid, 'knowledge.archived', 'knowledge', p_id,
          jsonb_build_object('version', v_doc.version, 'previous_status', v_doc.status));

  RETURN p_id;
END;
$$;

-- Persist `approved` -> `expired` once the validity end has passed. RAG
-- never depends on this function: the retrieval date filter already
-- excludes expired rows even if nobody ran it.
CREATE OR REPLACE FUNCTION public.expire_ai_knowledge_documents(p_account_id UUID)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid   UUID := auth.uid();
  v_row   RECORD;
  v_count INTEGER := 0;
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role' THEN
    IF v_uid IS NULL OR NOT has_capability('knowledge.read', p_account_id) THEN
      RAISE EXCEPTION 'forbidden' USING ERRCODE = '42501';
    END IF;
  END IF;

  FOR v_row IN
    UPDATE ai_knowledge_documents
    SET status = 'expired'
    WHERE account_id = p_account_id
      AND status = 'approved'
      AND valid_to IS NOT NULL
      AND valid_to < NOW()
    RETURNING id, version
  LOOP
    v_count := v_count + 1;
    INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id, metadata)
    VALUES (p_account_id, v_uid, 'knowledge.expired', 'knowledge', v_row.id,
            jsonb_build_object('version', v_row.version));
  END LOOP;

  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.knowledge_create_document(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.knowledge_update_document(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.knowledge_submit_document(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.knowledge_review_document(UUID,TEXT,TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.knowledge_archive_document(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.expire_ai_knowledge_documents(UUID) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.knowledge_create_document(TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_update_document(UUID,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TEXT,TIMESTAMPTZ,TIMESTAMPTZ,TIMESTAMPTZ) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_submit_document(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_review_document(UUID,TEXT,TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.knowledge_archive_document(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.expire_ai_knowledge_documents(UUID) TO authenticated, service_role;

-- ============================================================
-- 5. RAG — safe retrieval with source metadata
-- ============================================================

DROP FUNCTION IF EXISTS public.match_ai_knowledge_fts(uuid, text, integer);
DROP FUNCTION IF EXISTS public.match_ai_knowledge_fts(uuid, text, integer, text);
DROP FUNCTION IF EXISTS public.match_ai_knowledge_semantic(uuid, text, integer);
DROP FUNCTION IF EXISTS public.match_ai_knowledge_semantic(uuid, text, integer, text);

CREATE OR REPLACE FUNCTION public.match_ai_knowledge_fts(
  p_account_id  UUID,
  p_query       TEXT,
  p_match_count INTEGER,
  p_audience    TEXT DEFAULT 'guest',
  p_language    TEXT DEFAULT 'pt-BR',
  p_department  TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID, document_id UUID, content TEXT, title TEXT, version INTEGER, score REAL
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT c.id,
         c.document_id,
         c.content,
         d.title,
         d.version,
         ts_rank(c.fts, plainto_tsquery('simple', p_query)) AS score
  FROM ai_knowledge_chunks c
  JOIN ai_knowledge_documents d ON d.id = c.document_id
  WHERE c.account_id = p_account_id
    AND d.status = 'approved'
    AND (d.valid_from IS NULL OR d.valid_from <= NOW())
    AND (d.valid_to IS NULL OR d.valid_to >= NOW())
    AND CASE WHEN p_audience = 'staff'
             THEN d.audience IN ('guest', 'staff', 'both')
             ELSE d.audience IN ('guest', 'both')
        END
    AND (p_language IS NULL OR btrim(p_language) = '' OR lower(d.language) = lower(p_language))
    AND (p_department IS NULL OR btrim(p_department) = '' OR d.department = p_department)
    AND c.fts @@ plainto_tsquery('simple', p_query)
  ORDER BY score DESC
  LIMIT GREATEST(p_match_count, 0);
$$;

CREATE OR REPLACE FUNCTION public.match_ai_knowledge_semantic(
  p_account_id      UUID,
  p_query_embedding TEXT,
  p_match_count     INTEGER,
  p_audience        TEXT DEFAULT 'guest',
  p_language        TEXT DEFAULT 'pt-BR',
  p_department      TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID, document_id UUID, content TEXT, title TEXT, version INTEGER, score REAL
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = public
AS $$
  SELECT c.id,
         c.document_id,
         c.content,
         d.title,
         d.version,
         (1 - (c.embedding <=> p_query_embedding::vector(1536)))::REAL AS score
  FROM ai_knowledge_chunks c
  JOIN ai_knowledge_documents d ON d.id = c.document_id
  WHERE c.account_id = p_account_id
    AND d.status = 'approved'
    AND (d.valid_from IS NULL OR d.valid_from <= NOW())
    AND (d.valid_to IS NULL OR d.valid_to >= NOW())
    AND CASE WHEN p_audience = 'staff'
             THEN d.audience IN ('guest', 'staff', 'both')
             ELSE d.audience IN ('guest', 'both')
        END
    AND (p_language IS NULL OR btrim(p_language) = '' OR lower(d.language) = lower(p_language))
    AND (p_department IS NULL OR btrim(p_department) = '' OR d.department = p_department)
    AND c.embedding IS NOT NULL
  ORDER BY c.embedding <=> p_query_embedding::vector(1536)
  LIMIT GREATEST(p_match_count, 0);
$$;

REVOKE ALL ON FUNCTION public.match_ai_knowledge_fts(UUID,TEXT,INTEGER,TEXT,TEXT,TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.match_ai_knowledge_semantic(UUID,TEXT,INTEGER,TEXT,TEXT,TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_fts(UUID,TEXT,INTEGER,TEXT,TEXT,TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.match_ai_knowledge_semantic(UUID,TEXT,INTEGER,TEXT,TEXT,TEXT) TO authenticated, service_role;

-- ============================================================
-- 6. TRACEABILITY — which approved source backed an answer
-- ============================================================

CREATE TABLE IF NOT EXISTS public.ai_knowledge_uses (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id  UUID REFERENCES conversations(id) ON DELETE SET NULL,
  message_id       TEXT,
  document_id      UUID REFERENCES ai_knowledge_documents(id) ON DELETE SET NULL,
  chunk_id         UUID REFERENCES ai_knowledge_chunks(id) ON DELETE SET NULL,
  document_version INTEGER,
  score            REAL,
  audience         TEXT,
  language         TEXT,
  handoff          BOOLEAN NOT NULL DEFAULT FALSE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.ai_knowledge_uses IS
  'Per-answer RAG provenance (no message/knowledge body). Written by the server; readable by account supervision.';

CREATE INDEX IF NOT EXISTS ai_knowledge_uses_account_created_idx
  ON public.ai_knowledge_uses (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ai_knowledge_uses_conversation_idx
  ON public.ai_knowledge_uses (conversation_id);

ALTER TABLE public.ai_knowledge_uses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_knowledge_uses_select ON public.ai_knowledge_uses;
CREATE POLICY ai_knowledge_uses_select ON public.ai_knowledge_uses
  FOR SELECT TO authenticated
  USING (has_capability('conversation.supervise', account_id));

REVOKE ALL ON public.ai_knowledge_uses FROM anon, authenticated;
GRANT SELECT ON public.ai_knowledge_uses TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ai_knowledge_uses TO service_role;

-- ============================================================
-- 7. redeem_invitation — guard the new traceability table too
-- ============================================================

CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversation_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_uses WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM hotel_audit_events WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM document_access_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM hotel_documents WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;

COMMIT;
