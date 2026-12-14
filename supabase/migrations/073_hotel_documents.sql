-- ============================================================
-- 073 — Hotel documents and access log (Ficha 02 §11)
-- ============================================================
--
-- A document stops being a message attachment and becomes a business
-- entity: category, status, visibility, validity and an access trail.
--
-- Storage: one new PRIVATE bucket, `hotel-documents`, account-scoped with
-- the same `account-<id>` first segment as `chat-media` (023/043/069).
-- The app uploads and serves through a Route Handler with the service
-- role, because the file validation (magic number, size) and the audit
-- log must happen server-side.
--
-- What this migration does NOT do
--   - It does not build the upload/preview screens (later ficha).
--   - It does not index documents into RAG. `document_class =
--     'guest_personal'` is explicitly excluded by
--     `isIndexableInKnowledgeBase` in src/lib/hotel/documents.ts.
--   - It does not enforce a retention period; that needs the Radisson
--     legal decision (blocker B-06).
-- ============================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.hotel_documents (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id       UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  uploaded_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  department       TEXT NOT NULL DEFAULT 'reception'
                   CHECK (department IN ('reception', 'events', 'management')),
  category         TEXT NOT NULL DEFAULT 'procedimento'
                   CHECK (category IN ('politica', 'procedimento', 'contrato',
                                       'menu', 'evento', 'conhecimento', 'hospede')),
  -- Why the file exists. `guest_personal` never reaches the RAG.
  document_class   TEXT NOT NULL DEFAULT 'operational'
                   CHECK (document_class IN ('knowledge', 'operational', 'guest_personal')),
  title            TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description      TEXT,
  storage_path     TEXT NOT NULL,
  mime             TEXT NOT NULL,
  size_bytes       BIGINT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 26214400),
  checksum_sha256  TEXT,
  status           TEXT NOT NULL DEFAULT 'draft'
                   CHECK (status IN ('draft', 'pending', 'approved', 'expired', 'rejected')),
  visibility       TEXT NOT NULL DEFAULT 'staff'
                   CHECK (visibility IN ('guest', 'staff', 'internal')),
  valid_from       TIMESTAMPTZ,
  valid_to         TIMESTAMPTZ,
  approved_by      UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  approved_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT hotel_documents_validity_check
    CHECK (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from),
  -- One storage object per account path.
  UNIQUE (account_id, storage_path)
);

CREATE INDEX IF NOT EXISTS hotel_documents_account_status_idx
  ON public.hotel_documents (account_id, status, category);
CREATE INDEX IF NOT EXISTS hotel_documents_account_department_idx
  ON public.hotel_documents (account_id, department);

DROP TRIGGER IF EXISTS set_updated_at ON public.hotel_documents;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.hotel_documents
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();

ALTER TABLE public.hotel_documents ENABLE ROW LEVEL SECURITY;

-- Read: `documents.read` at the document's department. A guest-personal
-- file additionally requires staff supervision (it is never guest-shown).
DROP POLICY IF EXISTS hotel_documents_select ON public.hotel_documents;
CREATE POLICY hotel_documents_select ON public.hotel_documents
  FOR SELECT TO authenticated
  USING (
    has_capability('documents.read', account_id, department)
    AND (
      document_class <> 'guest_personal'
      OR has_capability('conversation.supervise', account_id, department)
    )
  );

DROP POLICY IF EXISTS hotel_documents_insert ON public.hotel_documents;
CREATE POLICY hotel_documents_insert ON public.hotel_documents
  FOR INSERT TO authenticated
  WITH CHECK (
    uploaded_by = auth.uid()
    AND has_capability('documents.upload', account_id, department, FALSE, TRUE)
  );

-- Approval and metadata edits are management work; the uploader may still
-- edit their own draft before it is submitted.
DROP POLICY IF EXISTS hotel_documents_update ON public.hotel_documents;
CREATE POLICY hotel_documents_update ON public.hotel_documents
  FOR UPDATE TO authenticated
  USING (
    has_capability('documents.delete', account_id)
    OR (uploaded_by = auth.uid() AND status IN ('draft', 'pending'))
  )
  WITH CHECK (
    has_capability('documents.delete', account_id)
    OR (uploaded_by = auth.uid() AND status IN ('draft', 'pending'))
  );

DROP POLICY IF EXISTS hotel_documents_delete ON public.hotel_documents;
CREATE POLICY hotel_documents_delete ON public.hotel_documents
  FOR DELETE TO authenticated
  USING (has_capability('documents.delete', account_id));

-- ============================================================
-- ACCESS LOG — insert-only for the server
-- ============================================================

CREATE TABLE IF NOT EXISTS public.document_access_log (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  document_id   UUID NOT NULL REFERENCES public.hotel_documents(id) ON DELETE CASCADE,
  user_id       UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  action        TEXT NOT NULL CHECK (action IN ('view', 'download', 'print')),
  -- Hashed, never raw: an IP is personal data and the log only needs to
  -- correlate repeated accesses.
  ip_hash       TEXT,
  user_agent_hash TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS document_access_log_document_idx
  ON public.document_access_log (document_id, created_at DESC);
CREATE INDEX IF NOT EXISTS document_access_log_account_idx
  ON public.document_access_log (account_id, created_at DESC);

ALTER TABLE public.document_access_log ENABLE ROW LEVEL SECURITY;

-- Only supervisors read the trail. No INSERT policy: the route writes with
-- the service role after it has authenticated the caller and checked the
-- document belongs to their account, so a forged row cannot be inserted
-- from the browser.
DROP POLICY IF EXISTS document_access_log_select ON public.document_access_log;
CREATE POLICY document_access_log_select ON public.document_access_log
  FOR SELECT TO authenticated
  USING (has_capability('conversation.supervise', account_id));

REVOKE ALL ON public.document_access_log FROM anon, authenticated;
GRANT SELECT ON public.document_access_log TO authenticated;
REVOKE UPDATE, DELETE ON public.hotel_documents FROM anon, authenticated;

-- ============================================================
-- STORAGE BUCKET
-- ============================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'hotel-documents',
  'hotel-documents',
  FALSE,
  26214400, -- 25 MB, matches MAX_DOCUMENT_BYTES
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Direct storage access is a second barrier, not the main one: the app
-- serves files through a route that checks the table policy and writes the
-- access log. Only account admins (documents.delete at account scope) may
-- touch objects directly; everyone else goes through the route.
DROP POLICY IF EXISTS "Hotel document admins can read" ON storage.objects;
CREATE POLICY "Hotel document admins can read" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'hotel-documents'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND (storage.foldername(name))[1] = 'account-' || p.account_id::text
        AND has_capability('documents.delete', p.account_id)
    )
  );

DROP POLICY IF EXISTS "Hotel document admins can write" ON storage.objects;
CREATE POLICY "Hotel document admins can write" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'hotel-documents'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND (storage.foldername(name))[1] = 'account-' || p.account_id::text
        AND has_capability('documents.delete', p.account_id)
    )
  );

DROP POLICY IF EXISTS "Hotel document admins can update" ON storage.objects;
CREATE POLICY "Hotel document admins can update" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'hotel-documents'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND (storage.foldername(name))[1] = 'account-' || p.account_id::text
        AND has_capability('documents.delete', p.account_id)
    )
  );

DROP POLICY IF EXISTS "Hotel document admins can delete" ON storage.objects;
CREATE POLICY "Hotel document admins can delete" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'hotel-documents'
    AND EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.user_id = auth.uid()
        AND (storage.foldername(name))[1] = 'account-' || p.account_id::text
        AND has_capability('documents.delete', p.account_id)
    )
  );

COMMIT;

-- ============================================================
-- Verification (local)
-- ============================================================
--   -- A viewer must see no document and no access log.
--   SELECT * FROM hotel_documents;      -- 0 rows (no documents.read)
--   SELECT * FROM document_access_log;  -- 0 rows
--
--   -- An events user must not read a reception document.
--   INSERT INTO hotel_documents (...) VALUES (..., 'reception', ...);
--   -- as events: SELECT * FROM hotel_documents; -> 0 rows
--
--   -- The bucket is private.
--   SELECT public FROM storage.buckets WHERE id = 'hotel-documents';  -- false
-- ============================================================
