-- ============================================================
-- 076 — Hotel Inbox operations (Ficha 03)
-- ============================================================
--
-- Adds the operational layer of the hotel Inbox WITHOUT replacing the
-- existing schema:
--   1. conversations.priority + resolution/reopen metadata.
--   2. conversation_notes — internal notes tied to a conversation,
--      never sent to WhatsApp, insert-only for authenticated users.
--   3. Atomic RPCs with capability checks, optimistic concurrency,
--      audit trail and destination notifications:
--        assign_conversation
--        transfer_conversation
--        set_conversation_status
--        set_conversation_priority
--        add_conversation_note
--   4. Conversation notes in Realtime and in redeem_invitation's
--      account-data guard.
--
-- Rollback (manual, only if the feature is reverted before any data
-- that matters exists):
--   DROP FUNCTION public.add_conversation_note(uuid, text);
--   DROP FUNCTION public.set_conversation_priority(uuid, text, timestamptz);
--   DROP FUNCTION public.set_conversation_status(uuid, text, text, timestamptz);
--   DROP FUNCTION public.transfer_conversation(uuid, text, uuid, text, text, text, timestamptz);
--   DROP FUNCTION public.assign_conversation(uuid, uuid, timestamptz);
--   DROP TABLE public.conversation_notes;
--   ALTER TABLE public.conversations DROP COLUMN priority,
--     DROP COLUMN resolved_at, DROP COLUMN resolved_by,
--     DROP COLUMN resolution_reason, DROP COLUMN reopened_at,
--     DROP COLUMN reopened_by;
--   -- And recreate redeem_invitation from 074.
-- ============================================================

BEGIN;

-- ============================================================
-- 1. CONVERSATION COLUMNS
-- ============================================================

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS priority TEXT NOT NULL DEFAULT 'normal',
  ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS resolved_by UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS resolution_reason TEXT,
  ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS reopened_by UUID REFERENCES auth.users(id) ON DELETE SET NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_priority_check'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_priority_check
      CHECK (priority IN ('normal', 'high', 'urgent'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversations_resolution_reason_check'
  ) THEN
    ALTER TABLE public.conversations
      ADD CONSTRAINT conversations_resolution_reason_check
      CHECK (resolution_reason IS NULL OR length(resolution_reason) <= 1000);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS conversations_account_priority_idx
  ON public.conversations (account_id, priority, hotel_status);

-- ============================================================
-- 2. INTERNAL CONVERSATION NOTES
-- ============================================================

CREATE TABLE IF NOT EXISTS public.conversation_notes (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  author_user_id  UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  note_text       TEXT NOT NULL CHECK (length(trim(note_text)) BETWEEN 1 AND 4000),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.conversation_notes IS
  'Internal notes attached to a conversation. Never sent to WhatsApp and never shown to the guest.';

CREATE INDEX IF NOT EXISTS conversation_notes_conversation_created_idx
  ON public.conversation_notes (conversation_id, created_at);
CREATE INDEX IF NOT EXISTS conversation_notes_account_idx
  ON public.conversation_notes (account_id, created_at DESC);

ALTER TABLE public.conversation_notes ENABLE ROW LEVEL SECURITY;

-- Read follows the conversation itself: same capability, department and
-- assignment rules. No INSERT/UPDATE/DELETE policies: writes go only
-- through add_conversation_note so the audit row is always written.
DROP POLICY IF EXISTS conversation_notes_select ON public.conversation_notes;
CREATE POLICY conversation_notes_select ON public.conversation_notes
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.conversations c
      WHERE c.id = conversation_notes.conversation_id
        AND has_capability(
          'conversation.read', c.account_id, c.department,
          c.assigned_agent_id = auth.uid()
        )
    )
  );

REVOKE ALL ON public.conversation_notes FROM anon, authenticated;
GRANT SELECT ON public.conversation_notes TO authenticated;

-- Realtime for the Inbox timeline.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
     AND NOT EXISTS (
       SELECT 1 FROM pg_publication_tables
       WHERE pubname = 'supabase_realtime'
         AND schemaname = 'public'
         AND tablename = 'conversation_notes'
     )
  THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.conversation_notes;
  END IF;
END $$;

-- ============================================================
-- 3. ATOMIC RPCs
-- ============================================================

-- ------------------------------------------------------------
-- assign_conversation
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assign_conversation(
  p_conversation_id    UUID,
  p_assigned_agent_id  UUID,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv public.conversations%ROWTYPE;
  v_assignee public.profiles%ROWTYPE;
  v_changed BOOLEAN;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_conv
  FROM public.conversations
  WHERE id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id = v_uid AND account_id = v_conv.account_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT has_capability(
    'conversation.assign', v_conv.account_id, v_conv.department,
    v_conv.assigned_agent_id = v_uid, FALSE
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_expected_updated_at IS NOT NULL
     AND v_conv.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Conversation changed since it was loaded'
      USING ERRCODE = '40001';
  END IF;

  IF p_assigned_agent_id IS NOT NULL THEN
    SELECT * INTO v_assignee
    FROM public.profiles
    WHERE user_id = p_assigned_agent_id
      AND account_id = v_conv.account_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Assignee is not a member of this account'
        USING ERRCODE = '22023';
    END IF;

    IF NOT (
      v_assignee.departments @> ARRAY[v_conv.department]::TEXT[]
      OR v_assignee.departments @> ARRAY['management']::TEXT[]
    ) THEN
      RAISE EXCEPTION 'Assignee has no access to this department'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_changed := v_conv.assigned_agent_id IS DISTINCT FROM p_assigned_agent_id;

  IF v_changed THEN
    UPDATE public.conversations
    SET assigned_agent_id = p_assigned_agent_id,
        updated_at = v_now
    WHERE id = v_conv.id;

    INSERT INTO public.hotel_audit_events (
      account_id, actor_user_id, action, entity_type, entity_id, metadata
    ) VALUES (
      v_conv.account_id,
      v_uid,
      'conversation.assigned',
      'conversation',
      v_conv.id,
      jsonb_build_object(
        'previous_assignee_id', v_conv.assigned_agent_id,
        'assignee_id', p_assigned_agent_id,
        'department', v_conv.department,
        'reassigned', v_conv.assigned_agent_id IS NOT NULL
      )
    );
  END IF;

  RETURN jsonb_build_object(
    'id', v_conv.id,
    'assigned_agent_id', p_assigned_agent_id,
    'changed', v_changed,
    'updated_at', CASE WHEN v_changed THEN v_now ELSE v_conv.updated_at END
  );
END;
$$;

ALTER FUNCTION public.assign_conversation(UUID, UUID, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.assign_conversation(UUID, UUID, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.assign_conversation(UUID, UUID, TIMESTAMPTZ)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- transfer_conversation
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.transfer_conversation(
  p_conversation_id    UUID,
  p_department         TEXT,
  p_assigned_agent_id  UUID DEFAULT NULL,
  p_category           TEXT DEFAULT NULL,
  p_priority           TEXT DEFAULT NULL,
  p_note               TEXT DEFAULT NULL,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv public.conversations%ROWTYPE;
  v_assignee public.profiles%ROWTYPE;
  v_note_id UUID;
  v_note_text TEXT;
  v_now TIMESTAMPTZ := NOW();
  v_new_category TEXT;
  v_new_priority TEXT;
  v_contact_name TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_department NOT IN ('reception', 'events', 'management') THEN
    RAISE EXCEPTION 'Invalid department' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_conv
  FROM public.conversations
  WHERE id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id = v_uid AND account_id = v_conv.account_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- Source department and destination department both need transfer
  -- capability. A receptionist cannot move a thread to events, and
  -- events cannot move one to reception.
  IF NOT has_capability(
    'conversation.transfer', v_conv.account_id, v_conv.department,
    v_conv.assigned_agent_id = v_uid, FALSE
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT has_capability(
    'conversation.transfer', v_conv.account_id, p_department,
    FALSE, FALSE
  ) THEN
    RAISE EXCEPTION 'Forbidden for the destination department'
      USING ERRCODE = '42501';
  END IF;

  IF p_expected_updated_at IS NOT NULL
     AND v_conv.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Conversation changed since it was loaded'
      USING ERRCODE = '40001';
  END IF;

  IF p_category IS NOT NULL AND p_category NOT IN (
    'reservations', 'availability', 'rates', 'breakfast', 'invoice',
    'location', 'parking', 'hotel_services', 'modifications',
    'cancellations', 'events', 'documents', 'complaints',
    'human_support', 'other'
  ) THEN
    RAISE EXCEPTION 'Invalid category' USING ERRCODE = '22023';
  END IF;

  IF p_category = 'events' AND p_department <> 'events' THEN
    RAISE EXCEPTION 'The events category requires the events department'
      USING ERRCODE = '22023';
  END IF;

  IF p_priority IS NOT NULL AND p_priority NOT IN ('normal', 'high', 'urgent') THEN
    RAISE EXCEPTION 'Invalid priority' USING ERRCODE = '22023';
  END IF;

  IF p_assigned_agent_id IS NOT NULL THEN
    SELECT * INTO v_assignee
    FROM public.profiles
    WHERE user_id = p_assigned_agent_id
      AND account_id = v_conv.account_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Assignee is not a member of this account'
        USING ERRCODE = '22023';
    END IF;

    IF NOT (
      v_assignee.departments @> ARRAY[p_department]::TEXT[]
      OR v_assignee.departments @> ARRAY['management']::TEXT[]
    ) THEN
      RAISE EXCEPTION 'Assignee has no access to the destination department'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  v_new_category := COALESCE(p_category, v_conv.category);
  v_new_priority := COALESCE(p_priority, v_conv.priority);
  v_note_text := NULLIF(trim(COALESCE(p_note, '')), '');

  UPDATE public.conversations
  SET department = p_department,
      assigned_agent_id = p_assigned_agent_id,
      category = v_new_category,
      priority = v_new_priority,
      updated_at = v_now
  WHERE id = v_conv.id;

  INSERT INTO public.hotel_audit_events (
    account_id, actor_user_id, action, entity_type, entity_id, metadata
  ) VALUES (
    v_conv.account_id,
    v_uid,
    'conversation.transferred',
    'conversation',
    v_conv.id,
    jsonb_build_object(
      'from_department', v_conv.department,
      'to_department', p_department,
      'previous_assignee_id', v_conv.assigned_agent_id,
      'assignee_id', p_assigned_agent_id,
      'category', v_new_category,
      'priority', v_new_priority,
      'has_note', v_note_text IS NOT NULL
    )
  );

  IF v_conv.department IS DISTINCT FROM p_department THEN
    INSERT INTO public.hotel_audit_events (
      account_id, actor_user_id, action, entity_type, entity_id, metadata
    ) VALUES (
      v_conv.account_id,
      v_uid,
      'conversation.department_changed',
      'conversation',
      v_conv.id,
      jsonb_build_object('from_department', v_conv.department, 'to_department', p_department)
    );
  END IF;

  IF v_note_text IS NOT NULL THEN
    INSERT INTO public.conversation_notes (
      account_id, conversation_id, author_user_id, note_text
    ) VALUES (
      v_conv.account_id, v_conv.id, v_uid, v_note_text
    )
    RETURNING id INTO v_note_id;

    INSERT INTO public.hotel_audit_events (
      account_id, actor_user_id, action, entity_type, entity_id, metadata
    ) VALUES (
      v_conv.account_id,
      v_uid,
      'conversation.note_created',
      'conversation',
      v_conv.id,
      jsonb_build_object('note_id', v_note_id, 'source', 'transfer')
    );
  END IF;

  -- When no individual assignee is chosen, notify the destination team.
  -- When one is chosen, the 055 trigger notify_conversation_assigned
  -- creates the individual notification.
  IF p_assigned_agent_id IS NULL THEN
    SELECT COALESCE(NULLIF(name, ''), phone, 'um contato')
    INTO v_contact_name
    FROM public.contacts
    WHERE id = v_conv.contact_id;

    INSERT INTO public.notifications (
      account_id, user_id, type, conversation_id, contact_id,
      actor_user_id, title, body
    )
    SELECT
      v_conv.account_id,
      p.user_id,
      'conversation_assigned',
      v_conv.id,
      v_conv.contact_id,
      v_uid,
      'Conversation transferred',
      'Conversation with ' || COALESCE(v_contact_name, 'a contact')
        || ' transferred to ' || p_department
    FROM public.profiles p
    WHERE p.account_id = v_conv.account_id
      AND p.user_id <> v_uid
      AND hotel_role_for(p) IN ('admin', 'supervisor', 'events', 'receptionist')
      AND (
        p.departments @> ARRAY[p_department]::TEXT[]
        OR p.departments @> ARRAY['management']::TEXT[]
      );
  END IF;

  RETURN jsonb_build_object(
    'id', v_conv.id,
    'department', p_department,
    'assigned_agent_id', p_assigned_agent_id,
    'category', v_new_category,
    'priority', v_new_priority,
    'hotel_status', v_conv.hotel_status,
    'updated_at', v_now
  );
END;
$$;

ALTER FUNCTION public.transfer_conversation(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.transfer_conversation(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.transfer_conversation(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- set_conversation_status
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_conversation_status(
  p_conversation_id    UUID,
  p_hotel_status       TEXT,
  p_resolution_reason  TEXT DEFAULT NULL,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv public.conversations%ROWTYPE;
  v_from TEXT;
  v_reason TEXT;
  v_now TIMESTAMPTZ := NOW();
  v_audit_action TEXT;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_hotel_status NOT IN ('new', 'in_progress', 'waiting_guest', 'waiting_team', 'resolved') THEN
    RAISE EXCEPTION 'Invalid hotel status' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_conv
  FROM public.conversations
  WHERE id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id = v_uid AND account_id = v_conv.account_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_expected_updated_at IS NOT NULL
     AND v_conv.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Conversation changed since it was loaded'
      USING ERRCODE = '40001';
  END IF;

  v_from := v_conv.hotel_status;

  -- Capability is checked BEFORE the same-state no-op: a viewer must
  -- never receive 200 from a write RPC just because the thread is
  -- already resolved. The required capability follows the action
  -- being requested (resolve, reopen, or ordinary status change).
  IF p_hotel_status = 'resolved' THEN
    IF NOT has_capability(
      'conversation.resolve', v_conv.account_id, v_conv.department,
      v_conv.assigned_agent_id = v_uid, FALSE
    ) THEN
      RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
    END IF;
  ELSIF v_from = 'resolved' THEN
    IF NOT has_capability(
      'conversation.reopen', v_conv.account_id, v_conv.department,
      v_conv.assigned_agent_id = v_uid, FALSE
    ) THEN
      RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
    END IF;
  ELSE
    IF NOT has_capability(
      'conversation.reply', v_conv.account_id, v_conv.department,
      v_conv.assigned_agent_id = v_uid, FALSE
    ) THEN
      RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_from = p_hotel_status THEN
    RETURN jsonb_build_object(
      'id', v_conv.id,
      'hotel_status', v_from,
      'changed', FALSE,
      'updated_at', v_conv.updated_at
    );
  END IF;

  -- Same transition table as src/lib/hotel/conversations.ts.
  IF v_from = 'new' AND p_hotel_status NOT IN ('in_progress', 'waiting_guest', 'waiting_team', 'resolved') THEN
    RAISE EXCEPTION 'Invalid status transition' USING ERRCODE = '22023';
  ELSIF v_from = 'in_progress' AND p_hotel_status NOT IN ('new', 'waiting_guest', 'waiting_team', 'resolved') THEN
    RAISE EXCEPTION 'Invalid status transition' USING ERRCODE = '22023';
  ELSIF v_from = 'waiting_guest' AND p_hotel_status NOT IN ('in_progress', 'waiting_team', 'resolved') THEN
    RAISE EXCEPTION 'Invalid status transition' USING ERRCODE = '22023';
  ELSIF v_from = 'waiting_team' AND p_hotel_status NOT IN ('in_progress', 'waiting_guest', 'resolved') THEN
    RAISE EXCEPTION 'Invalid status transition' USING ERRCODE = '22023';
  ELSIF v_from = 'resolved' AND p_hotel_status NOT IN ('new', 'in_progress') THEN
    RAISE EXCEPTION 'Invalid status transition' USING ERRCODE = '22023';
  END IF;

  IF p_hotel_status = 'resolved' THEN
    v_reason := NULLIF(trim(COALESCE(p_resolution_reason, '')), '');
    IF v_reason IS NULL THEN
      RAISE EXCEPTION 'Resolution reason is required' USING ERRCODE = '22023';
    END IF;
    IF length(v_reason) > 1000 THEN
      RAISE EXCEPTION 'Resolution reason is too long' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.conversations
  SET hotel_status = p_hotel_status,
      resolved_at = CASE WHEN p_hotel_status = 'resolved' THEN v_now ELSE resolved_at END,
      resolved_by = CASE WHEN p_hotel_status = 'resolved' THEN v_uid ELSE resolved_by END,
      resolution_reason = CASE WHEN p_hotel_status = 'resolved' THEN v_reason ELSE resolution_reason END,
      reopened_at = CASE WHEN v_from = 'resolved' AND p_hotel_status <> 'resolved' THEN v_now ELSE reopened_at END,
      reopened_by = CASE WHEN v_from = 'resolved' AND p_hotel_status <> 'resolved' THEN v_uid ELSE reopened_by END,
      updated_at = v_now
  WHERE id = v_conv.id;

  v_audit_action := CASE
    WHEN p_hotel_status = 'resolved' THEN 'conversation.resolved'
    WHEN v_from = 'resolved' THEN 'conversation.reopened'
    ELSE 'conversation.status_changed'
  END;

  INSERT INTO public.hotel_audit_events (
    account_id, actor_user_id, action, entity_type, entity_id, metadata
  ) VALUES (
    v_conv.account_id,
    v_uid,
    v_audit_action,
    'conversation',
    v_conv.id,
    jsonb_build_object(
      'from_status', v_from,
      'to_status', p_hotel_status,
      'resolution_reason', v_reason
    )
  );

  RETURN jsonb_build_object(
    'id', v_conv.id,
    'hotel_status', p_hotel_status,
    'status', CASE
      WHEN p_hotel_status IN ('waiting_guest', 'waiting_team') THEN 'pending'
      WHEN p_hotel_status = 'resolved' THEN 'closed'
      ELSE 'open'
    END,
    'resolution_reason', CASE WHEN p_hotel_status = 'resolved' THEN v_reason ELSE v_conv.resolution_reason END,
    'changed', TRUE,
    'updated_at', v_now
  );
END;
$$;

ALTER FUNCTION public.set_conversation_status(UUID, TEXT, TEXT, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_conversation_status(UUID, TEXT, TEXT, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_conversation_status(UUID, TEXT, TEXT, TIMESTAMPTZ)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- set_conversation_priority
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.set_conversation_priority(
  p_conversation_id    UUID,
  p_priority           TEXT,
  p_expected_updated_at TIMESTAMPTZ DEFAULT NULL
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv public.conversations%ROWTYPE;
  v_now TIMESTAMPTZ := NOW();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF p_priority NOT IN ('normal', 'high', 'urgent') THEN
    RAISE EXCEPTION 'Invalid priority' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_conv
  FROM public.conversations
  WHERE id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id = v_uid AND account_id = v_conv.account_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT has_capability(
    'conversation.reply', v_conv.account_id, v_conv.department,
    v_conv.assigned_agent_id = v_uid, FALSE
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF p_expected_updated_at IS NOT NULL
     AND v_conv.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'Conversation changed since it was loaded'
      USING ERRCODE = '40001';
  END IF;

  IF v_conv.priority = p_priority THEN
    RETURN jsonb_build_object(
      'id', v_conv.id,
      'priority', v_conv.priority,
      'changed', FALSE,
      'updated_at', v_conv.updated_at
    );
  END IF;

  UPDATE public.conversations
  SET priority = p_priority,
      updated_at = v_now
  WHERE id = v_conv.id;

  INSERT INTO public.hotel_audit_events (
    account_id, actor_user_id, action, entity_type, entity_id, metadata
  ) VALUES (
    v_conv.account_id,
    v_uid,
    'conversation.priority_changed',
    'conversation',
    v_conv.id,
    jsonb_build_object('from_priority', v_conv.priority, 'to_priority', p_priority)
  );

  RETURN jsonb_build_object(
    'id', v_conv.id,
    'priority', p_priority,
    'changed', TRUE,
    'updated_at', v_now
  );
END;
$$;

ALTER FUNCTION public.set_conversation_priority(UUID, TEXT, TIMESTAMPTZ) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_conversation_priority(UUID, TEXT, TIMESTAMPTZ) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_conversation_priority(UUID, TEXT, TIMESTAMPTZ)
  TO authenticated, service_role;

-- ------------------------------------------------------------
-- add_conversation_note
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.add_conversation_note(
  p_conversation_id UUID,
  p_note_text       TEXT
) RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_conv public.conversations%ROWTYPE;
  v_text TEXT := trim(COALESCE(p_note_text, ''));
  v_note public.conversation_notes%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  IF v_text = '' OR length(v_text) > 4000 THEN
    RAISE EXCEPTION 'Note text must be between 1 and 4000 characters'
      USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_conv
  FROM public.conversations
  WHERE id = p_conversation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Conversation not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE user_id = v_uid AND account_id = v_conv.account_id
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  IF NOT has_capability(
    'conversation.reply', v_conv.account_id, v_conv.department,
    v_conv.assigned_agent_id = v_uid, FALSE
  ) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.conversation_notes (
    account_id, conversation_id, author_user_id, note_text
  ) VALUES (
    v_conv.account_id, v_conv.id, v_uid, v_text
  )
  RETURNING * INTO v_note;

  INSERT INTO public.hotel_audit_events (
    account_id, actor_user_id, action, entity_type, entity_id, metadata
  ) VALUES (
    v_conv.account_id,
    v_uid,
    'conversation.note_created',
    'conversation',
    v_conv.id,
    jsonb_build_object('note_id', v_note.id)
  );

  RETURN jsonb_build_object(
    'id', v_note.id,
    'account_id', v_note.account_id,
    'conversation_id', v_note.conversation_id,
    'author_user_id', v_note.author_user_id,
    'note_text', v_note.note_text,
    'created_at', v_note.created_at
  );
END;
$$;

ALTER FUNCTION public.add_conversation_note(UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.add_conversation_note(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.add_conversation_note(UUID, TEXT)
  TO authenticated, service_role;

-- ============================================================
-- 4. redeem_invitation — include conversation_notes
-- ============================================================
-- Body is 074's verbatim plus conversation_notes, so the "empty account"
-- promise still holds for every account-scoped table.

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

-- ============================================================
-- Verification (run locally after `supabase db reset`)
-- ============================================================
--   -- Assign, transfer, resolve/reopen, priority and notes are atomic
--   -- and audited. See supabase/ci/hotel-rls-checks.sql.
-- ============================================================
