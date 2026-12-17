-- ============================================================
-- 075 — Tighten guest_personal document visibility (Ficha 02)
-- ============================================================
--
-- `guest_personal` documents hold personal guest data (passports, IDs,
-- signed contracts). The 073 policy let any user with
-- `conversation.supervise` in the document's department read them, which
-- included an `events` user supervising the events queue. That is too
-- wide: personal guest data is management work, not department work.
--
-- New rule: a `guest_personal` document is readable only by roles that
-- supervise the whole account (admin, supervisor). Department-level
-- supervisors (events) keep `documents.read` on operational and
-- knowledge documents in their department, but never on guest personal
-- data.
--
-- We do not add a capability: `conversation.supervise` with account
-- scope already means "admin or supervisor", and its department scope
-- means "events only in its own department". Calling it without a
-- department (NULL) keeps the account-wide meaning and drops the
-- department one, which is exactly the distinction we need.
-- ============================================================

BEGIN;

DROP POLICY IF EXISTS hotel_documents_select ON public.hotel_documents;
CREATE POLICY hotel_documents_select ON public.hotel_documents
  FOR SELECT TO authenticated
  USING (
    has_capability('documents.read', account_id, department)
    AND (
      document_class <> 'guest_personal'
      OR has_capability('conversation.supervise', account_id)
    )
  );

COMMIT;
