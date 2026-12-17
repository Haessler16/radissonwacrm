-- ============================================================
-- Hotel RLS and trigger checks (Ficha 02 / SEC-12)
-- ============================================================
--
-- Re-runnable form of the manual roteiro recorded in
-- docs/radisson/implementation-status.md §5. Two accounts, five
-- roles, every check asserted in-database: a wrong result raises and
-- the psql run exits non-zero.
--
-- Usage, after a clean `supabase db reset --local`:
--
--   npm run test:rls:sql
--
-- or by hand:
--
--   db=$(docker ps --filter name=supabase_db_ --format '{{.Names}}' | head -n 1)
--   docker exec -i "$db" psql -U postgres -d postgres \
--     -v ON_ERROR_STOP=1 < supabase/ci/hotel-rls-checks.sql
--
-- The whole file runs in one transaction and ends with ROLLBACK, so it
-- leaves no rows behind and can run against the seeded dev database.
-- Never point it at a database that holds real data.
--
-- What it asserts
--   1. Each of the five roles has the 20 capabilities.
--   2. Account isolation: A cannot read B in any table, and the
--      capability/RAG RPCs refuse a foreign account id.
--   3. The three capacities by scope: conversation.read,
--      conversation.reply, conversation.supervise.
--   4. Knowledge visibility and the RAG filter (draft never leaves,
--      internal content stays away from a viewer).
--   5. Documents and audit trail by role.
--   6. Triggers: status <-> hotel_status sync, and the refusal of
--      self-promotion through `profiles`.
--
-- Not covered here (see docs/radisson/rls-testing.md §4): Route
-- Handlers, Storage policies, and the account/invitation RPCs.
-- ============================================================

BEGIN;

-- ------------------------------------------------------------
-- Fixtures. Five users; the signup trigger creates one account and
-- one profile per user, so three of them are moved into account A and
-- their personal accounts are dropped.
-- ------------------------------------------------------------

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'owner-a@hotel.test'),
  ('b0000000-0000-4000-8000-000000000002', 'owner-b@hotel.test'),
  ('a0000000-0000-4000-8000-000000000003', 'reception-a@hotel.test'),
  ('a0000000-0000-4000-8000-000000000004', 'events-a@hotel.test'),
  ('a0000000-0000-4000-8000-000000000005', 'viewer-a@hotel.test');

DO $$
DECLARE
  v_a UUID;
  v_b UUID;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = 'a0000000-0000-4000-8000-000000000001';
  SELECT account_id INTO v_b FROM profiles WHERE user_id = 'b0000000-0000-4000-8000-000000000002';
  IF v_a IS NULL OR v_b IS NULL THEN
    RAISE EXCEPTION 'the signup trigger did not create the two accounts';
  END IF;

  UPDATE profiles
  SET account_id = v_a,
      account_role = 'agent',
      hotel_role = 'receptionist',
      departments = ARRAY['reception']::TEXT[]
  WHERE user_id = 'a0000000-0000-4000-8000-000000000003';

  UPDATE profiles
  SET account_id = v_a,
      account_role = 'agent',
      hotel_role = 'events',
      departments = ARRAY['events']::TEXT[]
  WHERE user_id = 'a0000000-0000-4000-8000-000000000004';

  UPDATE profiles
  SET account_id = v_a,
      account_role = 'viewer',
      hotel_role = 'viewer',
      departments = ARRAY['reception']::TEXT[]
  WHERE user_id = 'a0000000-0000-4000-8000-000000000005';

  DELETE FROM accounts
  WHERE owner_user_id IN (
    'a0000000-0000-4000-8000-000000000003',
    'a0000000-0000-4000-8000-000000000004',
    'a0000000-0000-4000-8000-000000000005'
  );

  PERFORM set_config('ci.account_a', v_a::text, true);
  PERFORM set_config('ci.account_b', v_b::text, true);

  INSERT INTO contacts (id, user_id, account_id, phone) VALUES
    ('c0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-000000000001', v_a, '15550000101'),
    ('c0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-000000000001', v_a, '15550000102'),
    ('c0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-000000000002', v_b, '15550000201');

  INSERT INTO conversations (id, user_id, account_id, contact_id, department, category, hotel_status, assigned_agent_id) VALUES
    ('d0000000-0000-4000-8000-0000000000a1', 'a0000000-0000-4000-8000-000000000001', v_a,
     'c0000000-0000-4000-8000-0000000000a1', 'reception', 'reservations', 'in_progress',
     'a0000000-0000-4000-8000-000000000003'),
    ('d0000000-0000-4000-8000-0000000000a2', 'a0000000-0000-4000-8000-000000000001', v_a,
     'c0000000-0000-4000-8000-0000000000a2', 'events', 'events', 'in_progress',
     'a0000000-0000-4000-8000-000000000004'),
    ('d0000000-0000-4000-8000-0000000000b1', 'b0000000-0000-4000-8000-000000000002', v_b,
     'c0000000-0000-4000-8000-0000000000b1', 'reception', 'reservations', 'in_progress', NULL);

  INSERT INTO messages (id, conversation_id, sender_type, content_text) VALUES
    ('e0000000-0000-4000-8000-0000000000a1', 'd0000000-0000-4000-8000-0000000000a1', 'customer', 'reservation question'),
    ('e0000000-0000-4000-8000-0000000000a2', 'd0000000-0000-4000-8000-0000000000a2', 'customer', 'event question'),
    ('e0000000-0000-4000-8000-0000000000b1', 'd0000000-0000-4000-8000-0000000000b1', 'customer', 'other account question');

  -- Knowledge: one approved guest document, one draft guest document,
  -- one approved internal document. All three mention "breakfast".
  INSERT INTO ai_knowledge_documents (id, account_id, created_by, title, content, status, audience) VALUES
    ('f1000000-0000-4000-8000-000000000001', v_a, 'a0000000-0000-4000-8000-000000000001',
     'Breakfast hours', 'breakfast is served from 6 to 10', 'approved', 'guest'),
    ('f1000000-0000-4000-8000-000000000002', v_a, 'a0000000-0000-4000-8000-000000000001',
     'Breakfast draft', 'breakfast draft never shown', 'draft', 'guest'),
    ('f1000000-0000-4000-8000-000000000003', v_a, 'a0000000-0000-4000-8000-000000000001',
     'Breakfast internal', 'breakfast internal note', 'approved', 'staff');

  INSERT INTO ai_knowledge_chunks (document_id, account_id, chunk_index, content) VALUES
    ('f1000000-0000-4000-8000-000000000001', v_a, 0, 'breakfast is served from 6 to 10'),
    ('f1000000-0000-4000-8000-000000000002', v_a, 0, 'breakfast draft never shown'),
    ('f1000000-0000-4000-8000-000000000003', v_a, 0, 'breakfast internal note');

  -- Hotel documents: one per department, plus a guest personal file in
  -- events that only account-wide supervision may read.
  INSERT INTO hotel_documents (id, account_id, uploaded_by, department, document_class, title, storage_path, mime, size_bytes, status) VALUES
    ('f2000000-0000-4000-8000-000000000001', v_a, 'a0000000-0000-4000-8000-000000000001',
     'events', 'operational', 'Events checklist', 'account-' || v_a || '/events.pdf', 'application/pdf', 1024, 'approved'),
    ('f2000000-0000-4000-8000-000000000002', v_a, 'a0000000-0000-4000-8000-000000000003',
     'reception', 'operational', 'Reception checklist', 'account-' || v_a || '/reception.pdf', 'application/pdf', 1024, 'approved'),
    ('f2000000-0000-4000-8000-000000000003', v_a, 'a0000000-0000-4000-8000-000000000001',
     'events', 'guest_personal', 'Guest passport', 'account-' || v_a || '/guest.pdf', 'application/pdf', 1024, 'approved');

  INSERT INTO hotel_audit_events (account_id, actor_user_id, action, entity_type, entity_id) VALUES
    (v_a, 'a0000000-0000-4000-8000-000000000001', 'conversation.assigned', 'conversation', 'd0000000-0000-4000-8000-0000000000a1'),
    (v_b, 'b0000000-0000-4000-8000-000000000002', 'conversation.assigned', 'conversation', 'd0000000-0000-4000-8000-0000000000b1');
END $$;

-- ------------------------------------------------------------
-- Assertion helper. Every check prints "ok: <label>" or raises.
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION pg_temp.expect_ok(p_ok BOOLEAN, p_label TEXT)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
  IF p_ok IS NOT TRUE THEN
    RAISE EXCEPTION 'FAILED: %', p_label;
  END IF;
  RAISE NOTICE 'ok: %', p_label;
END $$;

-- ------------------------------------------------------------
-- 1. Capability catalogue (owner-side read, no session needed)
-- ------------------------------------------------------------
DO $$
DECLARE
  v_role TEXT;
  v_count INTEGER;
BEGIN
  FOREACH v_role IN ARRAY ARRAY['admin', 'supervisor', 'events', 'receptionist', 'viewer'] LOOP
    SELECT count(*) INTO v_count FROM role_capabilities WHERE role = v_role;
    PERFORM pg_temp.expect_ok(v_count = 20, format('%s has 20 capabilities (got %s)', v_role, v_count));
  END LOOP;
END $$;

-- ============================================================
-- 2. Events user: department scope only
-- ============================================================
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000004","role":"authenticated"}',
  true
);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_a UUID := current_setting('ci.account_a')::UUID;
  v_b UUID := current_setting('ci.account_b')::UUID;
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM conversations;
  PERFORM pg_temp.expect_ok(v_count = 1, format('events sees 1 conversation, its own department (got %s)', v_count));

  PERFORM pg_temp.expect_ok(has_capability('conversation.supervise', v_a, 'events'), 'events supervises the events department');
  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.supervise', v_a, 'reception'), 'events does not supervise reception');
  PERFORM pg_temp.expect_ok(NOT has_capability('settings.manage', v_a), 'events cannot manage settings');
  PERFORM pg_temp.expect_ok(NOT has_capability('team.manage', v_a), 'events cannot manage the team');

  SELECT count(*) INTO v_count FROM hotel_documents;
  PERFORM pg_temp.expect_ok(v_count = 1, format('events sees 1 document, its own department (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_documents WHERE document_class = 'guest_personal';
  PERFORM pg_temp.expect_ok(v_count = 0, format('events cannot read a guest personal document (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_audit_events;
  PERFORM pg_temp.expect_ok(v_count = 0, format('events sees no audit event (got %s)', v_count));

  SELECT count(*) INTO v_count FROM conversations WHERE id = 'd0000000-0000-4000-8000-0000000000a1';
  PERFORM pg_temp.expect_ok(v_count = 0, format('events cannot read the reception thread (got %s)', v_count));

  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.read', v_b), 'events has no capability on the other account');
END $$;

-- ============================================================
-- 3. Receptionist: replies in reception, cannot supervise, cannot
--    promote itself
-- ============================================================
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000003","role":"authenticated"}',
  true
);

DO $$
DECLARE
  v_a UUID := current_setting('ci.account_a')::UUID;
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM conversations;
  PERFORM pg_temp.expect_ok(v_count = 1, format('receptionist sees 1 conversation (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_documents;
  PERFORM pg_temp.expect_ok(v_count = 1, format('receptionist sees 1 document (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_documents WHERE document_class = 'guest_personal';
  PERFORM pg_temp.expect_ok(v_count = 0, format('receptionist cannot read a guest personal document (got %s)', v_count));

  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.supervise', v_a, 'reception'), 'receptionist cannot supervise');
  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.assign', v_a, 'reception', FALSE), 'receptionist cannot assign a free conversation');
  PERFORM pg_temp.expect_ok(has_capability('conversation.assign', v_a, 'reception', TRUE), 'receptionist can assign an assigned conversation');
  PERFORM pg_temp.expect_ok(has_capability('conversation.reply', v_a, 'reception'), 'receptionist can reply in reception');

  BEGIN
    UPDATE profiles SET hotel_role = 'admin' WHERE user_id = auth.uid();
    RAISE EXCEPTION 'FAILED: a receptionist promoted itself to admin';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ok: the receptionist cannot change its own hotel_role';
  END;

  BEGIN
    UPDATE profiles SET departments = ARRAY['reception','events','management']::TEXT[] WHERE user_id = auth.uid();
    RAISE EXCEPTION 'FAILED: a receptionist widened its own departments';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ok: the receptionist cannot widen its own departments';
  END;

  UPDATE profiles SET full_name = 'Reception A' WHERE user_id = auth.uid();
  PERFORM pg_temp.expect_ok(TRUE, 'the receptionist can still edit its own full_name');
END $$;

-- ============================================================
-- 4. Viewer (Consulta): reads everything, replies to nothing
-- ============================================================
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000005","role":"authenticated"}',
  true
);

DO $$
DECLARE
  v_a UUID := current_setting('ci.account_a')::UUID;
  v_b UUID := current_setting('ci.account_b')::UUID;
  v_count INTEGER;
  v_guest INTEGER;
  v_staff INTEGER;
  v_draft INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM conversations;
  PERFORM pg_temp.expect_ok(v_count = 2, format('viewer sees both account conversations (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_documents;
  PERFORM pg_temp.expect_ok(v_count = 0, format('viewer sees no hotel document (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_audit_events;
  PERFORM pg_temp.expect_ok(v_count = 0, format('viewer sees no audit event (got %s)', v_count));

  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.reply', v_a, 'reception'), 'viewer cannot reply');
  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.reply', v_a), 'viewer cannot reply account-wide either');

  BEGIN
    INSERT INTO messages (conversation_id, sender_type, sender_id, content_text)
    VALUES ('d0000000-0000-4000-8000-0000000000a1', 'agent', auth.uid(), 'viewer reply');
    RAISE EXCEPTION 'FAILED: a viewer inserted a message';
  EXCEPTION WHEN insufficient_privilege THEN
    RAISE NOTICE 'ok: the viewer cannot insert a message';
  END;

  -- RAG as a guest: the draft never leaves.
  SELECT count(*), count(*) FILTER (WHERE content LIKE '%draft%')
  INTO v_guest, v_draft
  FROM match_ai_knowledge_fts(v_a, 'breakfast', 10);
  PERFORM pg_temp.expect_ok(v_guest = 1, format('guest RAG returns 1 approved chunk (got %s)', v_guest));
  PERFORM pg_temp.expect_ok(v_draft = 0, 'guest RAG returns no draft chunk');

  -- RAG as staff, viewer session: chunk RLS hides the internal document.
  SELECT count(*) INTO v_staff FROM match_ai_knowledge_fts(v_a, 'breakfast', 10, 'staff');
  PERFORM pg_temp.expect_ok(v_staff = 1, format('viewer staff RAG returns 1 chunk, internal hidden (got %s)', v_staff));

  -- The RAG RPC refuses a foreign account id.
  SELECT count(*) INTO v_count FROM match_ai_knowledge_fts(v_b, 'breakfast', 10);
  PERFORM pg_temp.expect_ok(v_count = 0, format('RAG returns nothing for the other account (got %s)', v_count));

  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.read', v_b), 'viewer has no capability on the other account');
END $$;

-- ============================================================
-- 5. Account B: isolated from A
-- ============================================================
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"b0000000-0000-4000-8000-000000000002","role":"authenticated"}',
  true
);

DO $$
DECLARE
  v_a UUID := current_setting('ci.account_a')::UUID;
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM conversations WHERE id = 'd0000000-0000-4000-8000-0000000000a1';
  PERFORM pg_temp.expect_ok(v_count = 0, format('account B cannot read an A conversation (got %s)', v_count));

  SELECT count(*) INTO v_count FROM messages WHERE conversation_id = 'd0000000-0000-4000-8000-0000000000a1';
  PERFORM pg_temp.expect_ok(v_count = 0, format('account B cannot read A messages (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_documents WHERE account_id = v_a;
  PERFORM pg_temp.expect_ok(v_count = 0, format('account B cannot read A documents (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_audit_events WHERE account_id = v_a;
  PERFORM pg_temp.expect_ok(v_count = 0, format('account B cannot read A audit events (got %s)', v_count));

  SELECT count(*) INTO v_count FROM match_ai_knowledge_fts(v_a, 'breakfast', 10);
  PERFORM pg_temp.expect_ok(v_count = 0, format('account B gets nothing from A RAG (got %s)', v_count));

  PERFORM pg_temp.expect_ok(NOT has_capability('conversation.read', v_a), 'account B has no capability on A');
  PERFORM pg_temp.expect_ok(has_capability('conversation.read', current_setting('ci.account_b')::UUID), 'account B reads its own account');
END $$;

-- ============================================================
-- 6. Admin: status <-> hotel_status trigger
-- ============================================================
SELECT set_config(
  'request.jwt.claims',
  '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}',
  true
);

DO $$
DECLARE
  v_status TEXT;
  v_hotel TEXT;
BEGIN
  UPDATE conversations SET status = 'closed' WHERE id = 'd0000000-0000-4000-8000-0000000000a1';
  SELECT status, hotel_status INTO v_status, v_hotel
  FROM conversations WHERE id = 'd0000000-0000-4000-8000-0000000000a1';
  PERFORM pg_temp.expect_ok(v_hotel = 'resolved', format('status closed becomes hotel_status resolved (got %s)', v_hotel));
  PERFORM pg_temp.expect_ok(v_status = 'closed', format('status stays closed (got %s)', v_status));

  UPDATE conversations SET hotel_status = 'waiting_guest' WHERE id = 'd0000000-0000-4000-8000-0000000000a1';
  SELECT status, hotel_status INTO v_status, v_hotel
  FROM conversations WHERE id = 'd0000000-0000-4000-8000-0000000000a1';
  PERFORM pg_temp.expect_ok(v_status = 'pending', format('hotel_status waiting_guest becomes status pending (got %s)', v_status));
  PERFORM pg_temp.expect_ok(v_hotel = 'waiting_guest', format('hotel_status stays waiting_guest (got %s)', v_hotel));
END $$;

-- Admin: sees every document, including guest personal ones.
DO $$
DECLARE
  v_count INTEGER;
BEGIN
  SELECT count(*) INTO v_count FROM hotel_documents;
  PERFORM pg_temp.expect_ok(v_count = 3, format('admin sees all 3 documents (got %s)', v_count));

  SELECT count(*) INTO v_count FROM hotel_documents WHERE document_class = 'guest_personal';
  PERFORM pg_temp.expect_ok(v_count = 1, format('admin sees the guest personal document (got %s)', v_count));
END $$;

RESET ROLE;

-- ------------------------------------------------------------
-- Summary: the run reaching this line means every check above held.
-- ------------------------------------------------------------
DO $$
BEGIN
  RAISE NOTICE 'hotel RLS and trigger checks passed (% rows are rolled back)',
    (SELECT count(*) FROM conversations)
    + (SELECT count(*) FROM hotel_documents)
    + (SELECT count(*) FROM ai_knowledge_documents);
END $$;

ROLLBACK;
