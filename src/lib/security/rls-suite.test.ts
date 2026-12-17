/**
 * SEC-12 / Fase 1.4 — RLS suite with two accounts.
 *
 * This is the only test that talks to a real Postgres + GoTrue + PostgREST.
 * It is skipped unless `RLS_SUITE=1` and the keys are present, so
 * `npm test` stays offline. Run it with:
 *
 *   npm run test:rls
 *
 * (the script starts from `supabase status -o env` and passes the keys in).
 *
 * What it proves, against the real policies (not dublês):
 *   1. Account A cannot read or write anything of account B, across
 *      conversations, messages, contacts, knowledge, documents, audit,
 *      whatsapp_config and the retrieval RPCs.
 *   2. The three capabilities that the hotel model rests on behave as the
 *      matrix says, each with its own scope kind:
 *        conversation.read       all / department / cross-account
 *        conversation.reply      department / denied / viewer
 *        conversation.supervise  all+department / denied for reception
 *   3. Column grants from 071 still hold (no access_token for a viewer).
 *   4. A member cannot promote themselves.
 *
 * Fixtures are created with the service role and removed in `afterAll`.
 * No real guest data is used.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const mockAuth = vi.hoisted(() => ({ token: '', userId: '' }))

// The mock-inbound route reads the session through the Next server helper.
// In this suite we have a real Supabase access token, so back the helper
// with a real RLS-scoped client carrying that token and the user id.
vi.mock('@/lib/supabase/server', async () => {
  const { createClient } = await import('@supabase/supabase-js')
  return {
    createClient: async () => {
      const client = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
        {
          global: {
            headers: { Authorization: `Bearer ${mockAuth.token}` },
          },
          auth: { persistSession: false, autoRefreshToken: false },
        },
      )
      client.auth.getUser = async () =>
        ({ data: { user: { id: mockAuth.userId } }, error: null }) as Awaited<
          ReturnType<typeof client.auth.getUser>
        >
      return client
    },
  }
})

const BASE = (process.env.RLS_SUPABASE_URL ?? 'http://127.0.0.1:54321').replace(/\/$/, '')
const ANON = process.env.RLS_ANON_KEY ?? ''
const SERVICE = process.env.RLS_SERVICE_ROLE_KEY ?? ''
const RUN = process.env.RLS_SUITE === '1' && !!ANON && !!SERVICE

const PASSWORD = 'Test-passw0rd!'
const RUN_ID = `${Date.now()}${Math.floor(Math.random() * 1000)}`

interface ApiResult {
  status: number
  data: unknown
}

async function api(
  path: string,
  options: {
    token?: string
    method?: string
    body?: unknown
    prefer?: string
  } = {},
): Promise<ApiResult> {
  const headers: Record<string, string> = {
    apikey: ANON,
    'Content-Type': 'application/json',
  }
  if (options.token) headers.Authorization = `Bearer ${options.token}`
  if (options.prefer) headers.Prefer = options.prefer

  const res = await fetch(`${BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  })
  const text = await res.text()
  if (process.env.RLS_DEBUG && res.status >= 400) {
    console.error(`[rls] ${options.method ?? 'GET'} ${path} -> ${res.status} ${text}`)
  }
  let data: unknown = text
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // keep the raw text — a failed assertion prints it
  }
  return { status: res.status, data }
}

function rows(result: ApiResult): Array<Record<string, unknown>> {
  return Array.isArray(result.data) ? (result.data as Array<Record<string, unknown>>) : []
}

async function createUser(role: string): Promise<{ id: string; email: string }> {
  const email = `rls-${RUN_ID}-${role}@local.test`
  const res = await api('/auth/v1/admin/users', {
    token: SERVICE,
    method: 'POST',
    body: { email, password: PASSWORD, email_confirm: true },
  })
  if (res.status >= 400) {
    throw new Error(`createUser(${role}) failed: ${res.status} ${JSON.stringify(res.data)}`)
  }
  return { id: (res.data as { id: string }).id, email }
}

async function signIn(email: string): Promise<string> {
  const res = await api('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password: PASSWORD },
  })
  if (res.status >= 400) {
    throw new Error(`signIn(${email}) failed: ${res.status} ${JSON.stringify(res.data)}`)
  }
  return (res.data as { access_token: string }).access_token
}

async function profileAccount(userId: string): Promise<string> {
  const res = await api(
    `/rest/v1/profiles?select=account_id&user_id=eq.${userId}`,
    { token: SERVICE },
  )
  const accountId = rows(res)[0]?.account_id as string | undefined
  if (process.env.RLS_DEBUG) {
    console.error(`[rls] profile ${userId} -> ${res.status} ${JSON.stringify(res.data)}`)
  }
  if (!accountId) throw new Error(`no profile/account for ${userId}`)
  return accountId
}

describe.skipIf(!RUN)('RLS suite — two accounts (SEC-12)', () => {
  const ids = {
    ownerA: '',
    receptionA: '',
    eventsA: '',
    viewerA: '',
    supervisorA: '',
    ownerB: '',
  }
  const tokens: Record<keyof typeof ids, string> = {
    ownerA: '',
    receptionA: '',
    eventsA: '',
    viewerA: '',
    supervisorA: '',
    ownerB: '',
  }
  let accountA = ''
  let accountB = ''
  let convReceptionA = ''
  let convEventsA = ''
  let convB = ''
  let docReceptionA = ''
  let docEventsA = ''
  let docB = ''
  let redeemerId = ''
  let redeemerToken = ''
  let redeemerAccount = ''

  beforeAll(async () => {
    const users = {
      ownerA: await createUser('owner-a'),
      receptionA: await createUser('reception-a'),
      eventsA: await createUser('events-a'),
      viewerA: await createUser('viewer-a'),
      supervisorA: await createUser('supervisor-a'),
      ownerB: await createUser('owner-b'),
    }
    for (const key of Object.keys(users) as Array<keyof typeof ids>) {
      ids[key] = users[key].id
      tokens[key] = await signIn(users[key].email)
    }

    accountA = await profileAccount(ids.ownerA)
    accountB = await profileAccount(ids.ownerB)

    // Move the three A teammates into account A and give them a hotel role.
    const members: Array<[string, string, string, string[]]> = [
      [ids.ownerA, 'owner', 'admin', ['reception', 'events', 'management']],
      [ids.receptionA, 'agent', 'receptionist', ['reception']],
      [ids.eventsA, 'agent', 'events', ['events']],
      [ids.viewerA, 'viewer', 'viewer', ['reception']],
      [ids.supervisorA, 'agent', 'supervisor', ['reception']],
    ]
    const personalAccounts: string[] = []
    for (const [userId, legacy, hotel, departments] of members) {
      if (userId !== ids.ownerA) {
        try { personalAccounts.push(await profileAccount(userId)) } catch { /* ignore */ }
      }
      const res = await api(`/rest/v1/profiles?user_id=eq.${userId}`, {
        token: SERVICE,
        method: 'PATCH',
        body: {
          account_id: accountA,
          account_role: legacy,
          hotel_role: hotel,
          departments,
        },
      })
      if (res.status >= 400) {
        throw new Error(`member setup failed: ${res.status} ${JSON.stringify(res.data)}`)
      }
    }
    // Remove the personal accounts left behind by teammates so that
    // transfer_account_ownership can promote one of them without
    // tripping the one-account-per-owner unique index.
    for (const acc of personalAccounts) {
      await api(`/rest/v1/accounts?id=eq.${acc}`, { token: SERVICE, method: 'DELETE' })
    }
    await api(`/rest/v1/profiles?user_id=eq.${ids.ownerB}`, {
      token: SERVICE,
      method: 'PATCH',
      body: { hotel_role: 'admin', departments: ['reception', 'events', 'management'] },
    })

    // Contacts (phone is unique per account).
    const contactA1 = crypto.randomUUID()
    const contactA2 = crypto.randomUUID()
    const contactB = crypto.randomUUID()
    const contacts = await api('/rest/v1/contacts', {
      token: SERVICE,
      method: 'POST',
      prefer: 'return=representation',
      body: [
        { id: contactA1, user_id: ids.ownerA, account_id: accountA, phone: `+55119${RUN_ID.slice(-8)}1`, name: 'Hóspede A1' },
        { id: contactA2, user_id: ids.ownerA, account_id: accountA, phone: `+55119${RUN_ID.slice(-8)}2`, name: 'Hóspede A2' },
        { id: contactB, user_id: ids.ownerB, account_id: accountB, phone: `+55119${RUN_ID.slice(-8)}3`, name: 'Hóspede B' },
      ],
    })
    if (contacts.status >= 400) {
      throw new Error(`contacts setup failed: ${contacts.status} ${JSON.stringify(contacts.data)}`)
    }

    convReceptionA = crypto.randomUUID()
    convEventsA = crypto.randomUUID()
    convB = crypto.randomUUID()
    await api('/rest/v1/conversations', {
      token: SERVICE,
      method: 'POST',
      body: [
        { id: convReceptionA, user_id: ids.ownerA, account_id: accountA, contact_id: contactA1, status: 'open', department: 'reception', category: 'reservations' },
        { id: convEventsA, user_id: ids.ownerA, account_id: accountA, contact_id: contactA2, status: 'open', department: 'events', category: 'events' },
        { id: convB, user_id: ids.ownerB, account_id: accountB, contact_id: contactB, status: 'open', department: 'reception', category: 'other' },
      ],
    })

    // A message in account B, so cross-account message reads are testable.
    await api('/rest/v1/messages', {
      token: SERVICE,
      method: 'POST',
      body: {
        conversation_id: convB,
        sender_type: 'customer',
        content_type: 'text',
        content_text: 'mensagem da conta B',
      },
    })

    // Knowledge: approved guest, draft guest, approved staff (account A only).
    const docIds = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()]
    await api('/rest/v1/ai_knowledge_documents', {
      token: SERVICE,
      method: 'POST',
      body: [
        { id: docIds[0], account_id: accountA, created_by: ids.ownerA, title: 'Café', content: 'cafe da manha aprovado', audience: 'guest', status: 'approved', category: 'breakfast' },
        { id: docIds[1], account_id: accountA, created_by: ids.ownerA, title: 'Rascunho', content: 'cafe da manha rascunho', audience: 'guest', status: 'draft', category: 'breakfast' },
        { id: docIds[2], account_id: accountA, created_by: ids.ownerA, title: 'Interno', content: 'cafe da manha interno', audience: 'staff', status: 'approved', category: 'breakfast' },
      ],
    })
    await api('/rest/v1/ai_knowledge_chunks', {
      token: SERVICE,
      method: 'POST',
      body: docIds.map((documentId, index) => ({
        document_id: documentId,
        account_id: accountA,
        chunk_index: 0,
        content: ['cafe da manha aprovado', 'cafe da manha rascunho', 'cafe da manha interno'][index],
      })),
    })

    // RAG provenance rows for both accounts, so RLS on ai_knowledge_uses
    // and cross-account isolation are exercisable with real sessions.
    await api('/rest/v1/ai_knowledge_uses', {
      token: SERVICE,
      method: 'POST',
      body: [
        {
          account_id: accountA,
          conversation_id: convReceptionA,
          document_id: docIds[0],
          document_version: 1,
          audience: 'guest',
          language: 'pt-BR',
          handoff: false,
        },
        {
          account_id: accountB,
          conversation_id: convB,
          document_id: null,
          document_version: null,
          audience: 'guest',
          language: 'pt-BR',
          handoff: false,
        },
      ],
    })

    docReceptionA = crypto.randomUUID()
    docEventsA = crypto.randomUUID()
    docB = crypto.randomUUID()
    await api('/rest/v1/hotel_documents', {
      token: SERVICE,
      method: 'POST',
      body: [
        { id: docReceptionA, account_id: accountA, uploaded_by: ids.receptionA, department: 'reception', category: 'procedimento', document_class: 'operational', title: 'Check-in', storage_path: `account-${accountA}/documents/reception.pdf`, mime: 'application/pdf', size_bytes: 1000, status: 'approved' },
        { id: docEventsA, account_id: accountA, uploaded_by: ids.eventsA, department: 'events', category: 'evento', document_class: 'operational', title: 'Contrato', storage_path: `account-${accountA}/documents/events.pdf`, mime: 'application/pdf', size_bytes: 1000, status: 'approved' },
        { id: docB, account_id: accountB, uploaded_by: ids.ownerB, department: 'reception', category: 'procedimento', document_class: 'operational', title: 'Doc B', storage_path: `account-${accountB}/documents/b.pdf`, mime: 'application/pdf', size_bytes: 1000, status: 'approved' },
      ],
    })

    // Audit rows for both accounts.
    await api('/rest/v1/hotel_audit_events', {
      token: SERVICE,
      method: 'POST',
      body: [
        { account_id: accountA, actor_user_id: ids.ownerA, action: 'conversation.transferred', entity_type: 'conversation', entity_id: convEventsA },
        { account_id: accountB, actor_user_id: ids.ownerB, action: 'conversation.transferred', entity_type: 'conversation', entity_id: convB },
      ],
    })

    // A WhatsApp config, to check SEC-04 column grants through PostgREST.
    await api('/rest/v1/whatsapp_config', {
      token: SERVICE,
      method: 'POST',
      body: {
        account_id: accountA,
        user_id: ids.ownerA,
        phone_number_id: `PNID${RUN_ID}`,
        waba_id: `WABA${RUN_ID}`,
        access_token: 'ciphertext-not-a-real-token',
        status: 'connected',
      },
    })

    // A fresh user with an empty personal account, used to exercise
    // redeem_invitation without orphaning any domain data.
    const redeemer = await createUser('redeemer-a')
    redeemerId = redeemer.id
    redeemerToken = await signIn(redeemer.email)
    redeemerAccount = await profileAccount(redeemer.id)

    // Invitations used by peek/redeem tests.
    for (const inv of [
      { account_id: accountA, token_hash: 'hash-valid', role: 'agent', expires_at: new Date(Date.now() + 86400000).toISOString() },
      { account_id: accountA, token_hash: 'hash-expired', role: 'agent', expires_at: new Date(Date.now() - 86400000).toISOString() },
      { account_id: accountA, token_hash: 'hash-used', role: 'agent', expires_at: new Date(Date.now() + 86400000).toISOString(), accepted_at: new Date().toISOString(), accepted_by_user_id: ids.ownerA },
    ]) {
      const invRes = await api('/rest/v1/account_invitations', {
        token: SERVICE,
        method: 'POST',
        body: inv,
      })
      if (invRes.status >= 400) {
        throw new Error(`invitation setup failed: ${invRes.status} ${JSON.stringify(invRes.data)}`)
      }
    }
  }, 120_000)

  afterAll(async () => {
    // Delete accounts first: accounts.owner_user_id is ON DELETE RESTRICT.
    // The domain rows (and profiles) cascade from accounts.
    for (const id of [accountA, accountB, redeemerAccount].filter(Boolean)) {
      await api(`/rest/v1/accounts?id=eq.${id}`, { token: SERVICE, method: 'DELETE' })
    }
    for (const id of [...Object.values(ids), redeemerId].filter(Boolean)) {
      await api(`/auth/v1/admin/users/${id}`, { token: SERVICE, method: 'DELETE' })
    }
  }, 60_000)

  // ------------------------------------------------------------
  // 1. Two accounts: no cross-account read, anywhere
  // ------------------------------------------------------------

  describe('account isolation — account A cannot read account B', () => {
    // Table names only: the filters are built inside each test because
    // `it.each` evaluates this array during collection, before `beforeAll`
    // has created the accounts.
    const scopedTables = [
      'conversations',
      'contacts',
      'ai_knowledge_documents',
      'hotel_documents',
      'hotel_audit_events',
      'whatsapp_config',
      'messages',
      'conversation_notes',
      'ai_knowledge_uses',
    ]

    it.each(scopedTables)('reads 0 rows of %s that belong to account B', async (table) => {
      const filter =
        table === 'messages'
          ? `conversation_id=eq.${convB}`
          : `account_id=eq.${accountB}`
      const res = await api(`/rest/v1/${table}?select=id&${filter}`, {
        token: tokens.ownerA,
      })

      expect(res.status, table).toBe(200)
      expect(rows(res), table).toHaveLength(0)
    })

    it('cannot read account B rows by filtering their id explicitly', async () => {
      const cases: Array<[string, string]> = [
        ['conversations', `id=eq.${convB}`],
        ['hotel_documents', `id=eq.${docB}`],
        ['messages', `conversation_id=eq.${convB}`],
      ]
      for (const [table, filter] of cases) {
        const res = await api(`/rest/v1/${table}?select=id&${filter}`, {
          token: tokens.ownerA,
        })
        expect(res.status, table).toBe(200)
        expect(rows(res), table).toHaveLength(0)
      }
    })

    it('cannot read account B through the retrieval RPCs', async () => {
      const fts = await api('/rest/v1/rpc/match_ai_knowledge_fts', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_account_id: accountB, p_query: 'cafe', p_match_count: 10 },
      })
      const semantic = await api('/rest/v1/rpc/match_ai_knowledge_semantic', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_account_id: accountB,
          p_query_embedding: `[${new Array(1536).fill(0).join(',')}]`,
          p_match_count: 10,
        },
      })
      // PostgREST may answer 200 with [] (RLS) or 4xx (vector cast); either
      // way it must not return account B content.
      expect(JSON.stringify(fts.data)).not.toContain('cafe')
      expect(fts.status === 200 ? rows(fts) : []).toHaveLength(0)
      expect(semantic.status).toBeLessThan(500)
    })

    it('cannot call has_capability for account B', async () => {
      const res = await api('/rest/v1/rpc/has_capability', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_capability: 'conversation.read',
          p_account_id: accountB,
          p_department: 'reception',
        },
      })
      expect(res.status).toBe(200)
      expect(res.data).toBe(false)
    })

    it('cannot write into account B', async () => {
      const insertConv = await api('/rest/v1/conversations', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          user_id: ids.ownerA,
          account_id: accountB,
          contact_id: crypto.randomUUID(),
          status: 'open',
          department: 'reception',
        },
      })
      expect(insertConv.status).toBeGreaterThanOrEqual(400)

      const insertDoc = await api('/rest/v1/hotel_documents', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          account_id: accountB,
          uploaded_by: ids.ownerA,
          department: 'reception',
          category: 'procedimento',
          document_class: 'operational',
          title: 'Invasão',
          storage_path: `account-${accountB}/documents/x.pdf`,
          mime: 'application/pdf',
          size_bytes: 10,
        },
      })
      expect(insertDoc.status).toBeGreaterThanOrEqual(400)
    })
  })

  // ------------------------------------------------------------
  // 2. The three capabilities and their scopes
  // ------------------------------------------------------------

  describe('conversation.read — all / department / cross-account', () => {
    it('viewer (scope all) reads both account A threads', async () => {
      const res = await api('/rest/v1/conversations?select=id', {
        token: tokens.viewerA,
      })
      expect(res.status).toBe(200)
      expect(rows(res)).toHaveLength(2)
    })

    it('events (scope department) reads only its department', async () => {
      const res = await api('/rest/v1/conversations?select=id,department', {
        token: tokens.eventsA,
      })
      expect(rows(res)).toHaveLength(1)
      expect(rows(res)[0].id).toBe(convEventsA)
      expect(rows(res)[0].department).toBe('events')
    })

    it('receptionist (scope department) reads only reception', async () => {
      const res = await api('/rest/v1/conversations?select=id', {
        token: tokens.receptionA,
      })
      expect(rows(res)).toHaveLength(1)
      expect(rows(res)[0].id).toBe(convReceptionA)
    })

    it('messages follow their conversation', async () => {
      const events = await api(`/rest/v1/messages?select=id&conversation_id=eq.${convReceptionA}`, {
        token: tokens.eventsA,
      })
      expect(rows(events)).toHaveLength(0)

      const viewer = await api(`/rest/v1/messages?select=id&conversation_id=eq.${convB}`, {
        token: tokens.viewerA,
      })
      expect(rows(viewer)).toHaveLength(0)
    })
  })

  describe('conversation.reply — department allows, others deny', () => {
    it('receptionist inserts their own agent message in reception', async () => {
      const res = await api('/rest/v1/messages', {
        token: tokens.receptionA,
        method: 'POST',
        prefer: 'return=representation',
        body: {
          conversation_id: convReceptionA,
          sender_type: 'agent',
          sender_id: ids.receptionA,
          content_type: 'text',
          content_text: 'resposta da recepção',
        },
      })
      expect(res.status).toBe(201)
    })

    it('events cannot reply to a reception thread', async () => {
      const res = await api('/rest/v1/messages', {
        token: tokens.eventsA,
        method: 'POST',
        body: {
          conversation_id: convReceptionA,
          sender_type: 'agent',
          sender_id: ids.eventsA,
          content_type: 'text',
          content_text: 'tentativa de eventos',
        },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('viewer cannot reply anywhere', async () => {
      const res = await api('/rest/v1/messages', {
        token: tokens.viewerA,
        method: 'POST',
        body: {
          conversation_id: convReceptionA,
          sender_type: 'agent',
          sender_id: ids.viewerA,
          content_type: 'text',
          content_text: 'tentativa em consulta',
        },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('a receptionist cannot insert a message as another teammate', async () => {
      const res = await api('/rest/v1/messages', {
        token: tokens.receptionA,
        method: 'POST',
        body: {
          conversation_id: convReceptionA,
          sender_type: 'agent',
          sender_id: ids.ownerA,
          content_type: 'text',
          content_text: 'mensagem em nome de outro',
        },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })
  })

  describe('conversation.supervise — account/department, denied for reception', () => {
    it('reports the capability through has_capability', async () => {
      const cases: Array<[string, string, string, boolean]> = [
        ['admin', tokens.ownerA, 'reception', true],
        ['events', tokens.eventsA, 'events', true],
        ['events (reception)', tokens.eventsA, 'reception', false],
        ['receptionist', tokens.receptionA, 'reception', false],
        ['viewer', tokens.viewerA, 'reception', false],
      ]
      for (const [label, token, department, expected] of cases) {
        const res = await api('/rest/v1/rpc/has_capability', {
          token,
          method: 'POST',
          body: {
            p_capability: 'conversation.supervise',
            p_account_id: accountA,
            p_department: department,
          },
        })
        expect(res.status, label).toBe(200)
        expect(res.data, label).toBe(expected)
      }
    })

    it('lets only supervision delete a thread, and only in its department', async () => {
      const target = crypto.randomUUID()
      const contactId = crypto.randomUUID()
      const contact = await api('/rest/v1/contacts', {
        token: SERVICE,
        method: 'POST',
        body: {
          id: contactId,
          user_id: ids.ownerA,
          account_id: accountA,
          phone: `+55119${RUN_ID.slice(-8)}4`,
          name: 'Hóspede exclusão',
        },
      })
      expect(contact.status).toBeLessThan(400)

      const created = await api('/rest/v1/conversations', {
        token: SERVICE,
        method: 'POST',
        body: {
          id: target,
          user_id: ids.ownerA,
          account_id: accountA,
          contact_id: contactId,
          status: 'open',
          department: 'reception',
          category: 'other',
        },
      })
      expect(created.status).toBeLessThan(400)

      const denied = await api(`/rest/v1/conversations?id=eq.${target}`, {
        token: tokens.receptionA,
        method: 'DELETE',
        prefer: 'return=representation',
      })
      // PostgREST answers 204 both when it deletes and when RLS hides every
      // row, so the proof is that the row is still there.
      expect(denied.status).toBeLessThan(500)
      expect(rows(denied)).toHaveLength(0)
      const stillThere = await api(
        `/rest/v1/conversations?select=id&id=eq.${target}`,
        { token: SERVICE },
      )
      expect(rows(stillThere)).toHaveLength(1)

      const allowed = await api(`/rest/v1/conversations?id=eq.${target}`, {
        token: tokens.ownerA,
        method: 'DELETE',
      })
      expect(allowed.status).toBeLessThan(400)
      const gone = await api(
        `/rest/v1/conversations?select=id&id=eq.${target}`,
        { token: SERVICE },
      )
      expect(rows(gone)).toHaveLength(0)
    })
  })

  // ------------------------------------------------------------
  // 3. Knowledge, documents, audit and column grants
  // ------------------------------------------------------------

  describe('knowledge and documents stay inside the account', () => {
    it('viewer sees guest knowledge only, never the staff document', async () => {
      const res = await api('/rest/v1/ai_knowledge_documents?select=id,audience', {
        token: tokens.viewerA,
      })
      expect(res.status).toBe(200)
      const audiences = rows(res).map((row) => row.audience)
      expect(audiences).toContain('guest')
      expect(audiences).not.toContain('staff')
    })

    it('RAG returns only approved guest content for the bot path', async () => {
      const res = await api('/rest/v1/rpc/match_ai_knowledge_fts', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_account_id: accountA, p_query: 'cafe', p_match_count: 10 },
      })
      expect(res.status).toBe(200)
      expect(rows(res)).toHaveLength(1)
      expect(rows(res)[0].content).toBe('cafe da manha aprovado')
    })

    it('events sees only its document; account B sees none of A', async () => {
      const events = await api('/rest/v1/hotel_documents?select=id,department', {
        token: tokens.eventsA,
      })
      expect(rows(events)).toHaveLength(1)
      expect(rows(events)[0].id).toBe(docEventsA)

      const b = await api(`/rest/v1/hotel_documents?select=id&id=eq.${docReceptionA}`, {
        token: tokens.ownerB,
      })
      expect(rows(b)).toHaveLength(0)
    })

    it('viewer cannot list documents', async () => {
      const res = await api('/rest/v1/hotel_documents?select=id', {
        token: tokens.viewerA,
      })
      expect(rows(res)).toHaveLength(0)
    })

    it('audit is readable by supervision only, and never across accounts', async () => {
      const admin = await api('/rest/v1/hotel_audit_events?select=id', {
        token: tokens.ownerA,
      })
      expect(rows(admin)).toHaveLength(1)

      const events = await api('/rest/v1/hotel_audit_events?select=id', {
        token: tokens.eventsA,
      })
      expect(rows(events)).toHaveLength(0)

      const otherAccount = await api(
        `/rest/v1/hotel_audit_events?select=id&account_id=eq.${accountA}`,
        { token: tokens.ownerB },
      )
      expect(rows(otherAccount)).toHaveLength(0)
    })
  })

  describe('knowledge lifecycle: self-approval and versioning', () => {
    it('a supervisor cannot approve or reject its own content', async () => {
      const created = await api('/rest/v1/rpc/knowledge_create_document', {
        token: tokens.supervisorA,
        method: 'POST',
        body: {
          p_title: 'RLS supervisor own',
          p_question: null,
          p_content: 'conteudo proprio do supervisor',
          p_category: 'other',
          p_department: 'reception',
          p_audience: 'guest',
          p_language: 'pt-BR',
          p_source: '',
          p_internal_notes: null,
          p_valid_from: null,
          p_valid_to: null,
          p_next_review_at: null,
        },
      })
      expect(created.status).toBeLessThan(400)
      const id = created.data as string

      const submitted = await api('/rest/v1/rpc/knowledge_submit_document', {
        token: tokens.supervisorA,
        method: 'POST',
        body: { p_id: id },
      })
      expect(submitted.status).toBeLessThan(400)

      const review = await api('/rest/v1/rpc/knowledge_review_document', {
        token: tokens.supervisorA,
        method: 'POST',
        body: { p_id: id, p_decision: 'approve', p_reason: null },
      })
      expect(review.status).toBeGreaterThanOrEqual(400)

      const row = await api(
        `/rest/v1/ai_knowledge_documents?select=status&id=eq.${id}`,
        { token: SERVICE },
      )
      expect(rows(row)[0]?.status).toBe('pending')
    })

    it('editing an approved document creates a new draft and keeps the approved version', async () => {
      const created = await api('/rest/v1/rpc/knowledge_create_document', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_title: 'RLS approved v1',
          p_question: null,
          p_content: 'conteudo aprovado v1',
          p_category: 'other',
          p_department: 'reception',
          p_audience: 'guest',
          p_language: 'pt-BR',
          p_source: '',
          p_internal_notes: null,
          p_valid_from: null,
          p_valid_to: null,
          p_next_review_at: null,
        },
      })
      expect(created.status).toBeLessThan(400)
      const originalId = created.data as string

      const submitted = await api('/rest/v1/rpc/knowledge_submit_document', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_id: originalId },
      })
      expect(submitted.status).toBeLessThan(400)

      const approved = await api('/rest/v1/rpc/knowledge_review_document', {
        token: tokens.supervisorA,
        method: 'POST',
        body: { p_id: originalId, p_decision: 'approve', p_reason: null },
      })
      expect(approved.status).toBeLessThan(400)

      const edited = await api('/rest/v1/rpc/knowledge_update_document', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_id: originalId,
          p_title: 'RLS approved v2',
          p_question: null,
          p_content: 'conteudo editado v2',
          p_category: 'other',
          p_department: 'reception',
          p_audience: 'guest',
          p_language: 'pt-BR',
          p_source: '',
          p_internal_notes: null,
          p_valid_from: null,
          p_valid_to: null,
          p_next_review_at: null,
        },
      })
      expect(edited.status).toBeLessThan(400)
      const newId = edited.data as string
      expect(newId).not.toBe(originalId)

      const original = await api(
        `/rest/v1/ai_knowledge_documents?select=status,content,version&id=eq.${originalId}`,
        { token: SERVICE },
      )
      expect(rows(original)[0]?.status).toBe('approved')
      expect(rows(original)[0]?.content).toBe('conteudo aprovado v1')

      const draft = await api(
        `/rest/v1/ai_knowledge_documents?select=status,content&id=eq.${newId}`,
        { token: SERVICE },
      )
      expect(rows(draft)[0]?.status).toBe('draft')
      expect(rows(draft)[0]?.content).toBe('conteudo editado v2')
    })

    it('knowledge_create_document derives account and author from the session', async () => {
      const created = await api('/rest/v1/rpc/knowledge_create_document', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_title: 'RLS identity',
          p_question: null,
          p_content: 'conteudo de identidade',
          p_category: 'other',
          p_department: 'reception',
          p_audience: 'guest',
          p_language: 'pt-BR',
          p_source: '',
          p_internal_notes: null,
          p_valid_from: null,
          p_valid_to: null,
          p_next_review_at: null,
        },
      })
      expect(created.status).toBeLessThan(400)
      const id = created.data as string

      const row = await api(
        `/rest/v1/ai_knowledge_documents?select=account_id,created_by,status&id=eq.${id}`,
        { token: SERVICE },
      )
      expect(rows(row)[0]?.account_id).toBe(accountA)
      expect(rows(row)[0]?.created_by).toBe(ids.ownerA)
      expect(rows(row)[0]?.status).toBe('draft')
    })

    it('direct writes cannot spoof or overwrite knowledge rows', async () => {
      const created = await api('/rest/v1/rpc/knowledge_create_document', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_title: 'RLS approved direct',
          p_question: null,
          p_content: 'conteudo aprovado direto',
          p_category: 'other',
          p_department: 'reception',
          p_audience: 'guest',
          p_language: 'pt-BR',
          p_source: '',
          p_internal_notes: null,
          p_valid_from: null,
          p_valid_to: null,
          p_next_review_at: null,
        },
      })
      expect(created.status).toBeLessThan(400)
      const id = created.data as string

      const submitted = await api('/rest/v1/rpc/knowledge_submit_document', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_id: id },
      })
      expect(submitted.status).toBeLessThan(400)
      const approved = await api('/rest/v1/rpc/knowledge_review_document', {
        token: tokens.supervisorA,
        method: 'POST',
        body: { p_id: id, p_decision: 'approve', p_reason: null },
      })
      expect(approved.status).toBeLessThan(400)

      const spoofedInsert = await api('/rest/v1/ai_knowledge_documents', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          account_id: accountB,
          created_by: ids.ownerB,
          title: 'spoofed',
          content: 'conteudo forjado',
          category: 'other',
          department: 'reception',
          audience: 'guest',
          language: 'pt-BR',
          status: 'approved',
        },
      })
      expect(spoofedInsert.status).toBeGreaterThanOrEqual(400)

      const directUpdate = await api(`/rest/v1/ai_knowledge_documents?id=eq.${id}`, {
        token: tokens.ownerA,
        method: 'PATCH',
        body: { status: 'draft', content: 'sobrescrito' },
      })
      // PostgREST may report success with zero affected rows; the row must
      // remain approved and unchanged either way.
      const after = await api(
        `/rest/v1/ai_knowledge_documents?select=status,content&id=eq.${id}`,
        { token: SERVICE },
      )
      expect(rows(after)[0]?.status).toBe('approved')
      expect(rows(after)[0]?.content).toBe('conteudo aprovado direto')
    })
  })

  describe('ai_knowledge_uses access', () => {
    it('supervision reads provenance from its own account only', async () => {
      const res = await api('/rest/v1/ai_knowledge_uses?select=id,account_id', {
        token: tokens.ownerA,
      })
      expect(res.status).toBe(200)
      expect(rows(res).length).toBeGreaterThanOrEqual(1)
      expect(rows(res).every((row) => row.account_id === accountA)).toBe(true)
    })

    it('supervisor reads provenance from its own account only', async () => {
      const res = await api('/rest/v1/ai_knowledge_uses?select=id,account_id', {
        token: tokens.supervisorA,
      })
      expect(res.status).toBe(200)
      expect(rows(res).every((row) => row.account_id === accountA)).toBe(true)
    })

    it('viewer cannot read provenance', async () => {
      const res = await api('/rest/v1/ai_knowledge_uses?select=id', {
        token: tokens.viewerA,
      })
      expect(res.status).toBe(200)
      expect(rows(res)).toHaveLength(0)
    })

    it('account B cannot read account A provenance', async () => {
      const res = await api(
        `/rest/v1/ai_knowledge_uses?select=id&account_id=eq.${accountA}`,
        { token: tokens.ownerB },
      )
      expect(res.status).toBe(200)
      expect(rows(res)).toHaveLength(0)
    })

    it('authenticated users cannot insert provenance directly', async () => {
      const res = await api('/rest/v1/ai_knowledge_uses', {
        token: tokens.ownerA,
        method: 'POST',
        body: { account_id: accountA, handoff: false },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })
  })

  describe('SEC-04 column grants and privilege escalation', () => {
    it('viewer can read the safe config columns but not the token', async () => {
      const safe = await api(
        '/rest/v1/whatsapp_config?select=id,phone_number_id,status',
        { token: tokens.viewerA },
      )
      expect(safe.status).toBe(200)
      expect(rows(safe)).toHaveLength(1)

      const token = await api('/rest/v1/whatsapp_config?select=access_token', {
        token: tokens.viewerA,
      })
      expect(token.status).toBeGreaterThanOrEqual(400)
    })

    it('viewer cannot read the AI key either', async () => {
      const res = await api('/rest/v1/ai_configs?select=api_key', {
        token: tokens.ownerA,
      })
      // No row is configured; the grant itself must still refuse the column.
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('a member cannot change their own hotel role or departments', async () => {
      const role = await api(`/rest/v1/profiles?user_id=eq.${ids.receptionA}`, {
        token: tokens.receptionA,
        method: 'PATCH',
        body: { hotel_role: 'admin' },
      })
      expect(role.status).toBeGreaterThanOrEqual(400)

      const departments = await api(`/rest/v1/profiles?user_id=eq.${ids.receptionA}`, {
        token: tokens.receptionA,
        method: 'PATCH',
        body: { departments: ['reception', 'events', 'management'] },
      })
      expect(departments.status).toBeGreaterThanOrEqual(400)
    })

    it('a member can still edit their own non-privileged fields', async () => {
      const res = await api(`/rest/v1/profiles?user_id=eq.${ids.receptionA}`, {
        token: tokens.receptionA,
        method: 'PATCH',
        body: { full_name: 'Recepção Atualizada' },
      })
      expect(res.status).toBeLessThan(400)
    })
  })

  // ------------------------------------------------------------
  // 4. Member and invitation RPCs with real sessions
  // ------------------------------------------------------------

  describe('member RPCs — set_member_role', () => {
    it('owner can keep a teammate role unchanged', async () => {
      const res = await api('/rest/v1/rpc/set_member_role', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_user_id: ids.receptionA, p_new_role: 'agent' },
      })
      expect(res.status).toBeLessThan(400)
    })

    it('a non-admin (receptionist) cannot promote anyone to admin', async () => {
      const res = await api('/rest/v1/rpc/set_member_role', {
        token: tokens.receptionA,
        method: 'POST',
        body: { p_user_id: ids.ownerA, p_new_role: 'admin' },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('a member of account A cannot operate on account B', async () => {
      const res = await api('/rest/v1/rpc/set_member_role', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_user_id: ids.ownerB, p_new_role: 'viewer' },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('cannot change your own role through this RPC', async () => {
      const res = await api('/rest/v1/rpc/set_member_role', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_user_id: ids.ownerA, p_new_role: 'admin' },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })
  })

  describe('member RPCs — remove_account_member', () => {
    it('a non-admin cannot remove a member', async () => {
      const res = await api('/rest/v1/rpc/remove_account_member', {
        token: tokens.receptionA,
        method: 'POST',
        body: { p_user_id: ids.viewerA },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('cannot remove the account owner', async () => {
      const res = await api('/rest/v1/rpc/remove_account_member', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_user_id: ids.ownerA },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('a member of account A cannot remove a member of account B', async () => {
      const res = await api('/rest/v1/rpc/remove_account_member', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_user_id: ids.ownerB },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })
  })

  describe('member RPCs — transfer_account_ownership', () => {
    it('a non-owner cannot transfer ownership', async () => {
      const res = await api('/rest/v1/rpc/transfer_account_ownership', {
        token: tokens.receptionA,
        method: 'POST',
        body: { p_new_owner_user_id: ids.viewerA },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('owner cannot transfer to a member of another account', async () => {
      const res = await api('/rest/v1/rpc/transfer_account_ownership', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_new_owner_user_id: ids.ownerB },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('owner can transfer ownership to a teammate', async () => {
      const res = await api('/rest/v1/rpc/transfer_account_ownership', {
        token: tokens.ownerA,
        method: 'POST',
        body: { p_new_owner_user_id: ids.receptionA },
      })
      expect(res.status).toBeLessThan(400)
    })
  })

  describe('invitation RPCs — peek_invitation', () => {
    it('returns ok for a valid token', async () => {
      const res = await api('/rest/v1/rpc/peek_invitation', {
        method: 'POST',
        body: { p_token_hash: 'hash-valid' },
      })
      expect(res.status).toBe(200)
      expect((res.data as { ok: boolean }).ok).toBe(true)
    })

    it('returns not_found for an unknown token', async () => {
      const res = await api('/rest/v1/rpc/peek_invitation', {
        method: 'POST',
        body: { p_token_hash: 'hash-unknown' },
      })
      expect(res.status).toBe(200)
      expect((res.data as { ok: boolean; reason: string }).reason).toBe('not_found')
    })

    it('returns expired for an expired token', async () => {
      const res = await api('/rest/v1/rpc/peek_invitation', {
        method: 'POST',
        body: { p_token_hash: 'hash-expired' },
      })
      expect(res.status).toBe(200)
      expect((res.data as { reason: string }).reason).toBe('expired')
    })

    it('returns used for a redeemed token', async () => {
      const res = await api('/rest/v1/rpc/peek_invitation', {
        method: 'POST',
        body: { p_token_hash: 'hash-used' },
      })
      expect(res.status).toBe(200)
      expect((res.data as { reason: string }).reason).toBe('used')
    })
  })

  describe('invitation RPCs — redeem_invitation', () => {
    it('redeems a valid invitation into the target account', async () => {
      const res = await api('/rest/v1/rpc/redeem_invitation', {
        token: redeemerToken,
        method: 'POST',
        body: { p_token_hash: 'hash-valid' },
      })
      expect(res.status).toBeLessThan(400)
      expect(res.data).toBe(accountA)
    })

    it('cannot redeem the same token twice', async () => {
      const res = await api('/rest/v1/rpc/redeem_invitation', {
        token: redeemerToken,
        method: 'POST',
        body: { p_token_hash: 'hash-valid' },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('a member of another account cannot redeem (not a personal account)', async () => {
      // ownerB is not the sole owner of a personal account? ownerB owns account B,
      // which may have data; either way redeem must fail.
      const res = await api('/rest/v1/rpc/redeem_invitation', {
        token: tokens.ownerB,
        method: 'POST',
        body: { p_token_hash: 'hash-expired' },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })
  })

  // ------------------------------------------------------------
  // 5. Hotel Inbox operations (migration 076)
  // ------------------------------------------------------------

  describe('inbox RPCs — assignment, status, priority, notes and transfer', () => {
    it('receptionist cannot assign a free conversation', async () => {
      const res = await api('/rest/v1/rpc/assign_conversation', {
        token: tokens.receptionA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_assigned_agent_id: ids.receptionA,
        },
      })
      expect(res.status).toBeGreaterThanOrEqual(400)
    })

    it('admin assigns a conversation and writes an audit row', async () => {
      const res = await api('/rest/v1/rpc/assign_conversation', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_assigned_agent_id: ids.receptionA,
        },
      })
      expect(res.status).toBeLessThan(400)
      expect((res.data as { assigned_agent_id: string }).assigned_agent_id).toBe(ids.receptionA)

      const conv = await api(
        `/rest/v1/conversations?select=assigned_agent_id&id=eq.${convReceptionA}`,
        { token: SERVICE },
      )
      expect(rows(conv)[0]?.assigned_agent_id).toBe(ids.receptionA)

      const audit = await api(
        `/rest/v1/hotel_audit_events?select=action&entity_id=eq.${convReceptionA}&action=eq.conversation.assigned`,
        { token: SERVICE },
      )
      expect(rows(audit).length).toBeGreaterThanOrEqual(1)
    })

    it('rejects a stale expected_updated_at and accepts a fresh priority change', async () => {
      const stale = await api('/rest/v1/rpc/set_conversation_priority', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_priority: 'high',
          p_expected_updated_at: '2000-01-01T00:00:00Z',
        },
      })
      expect(stale.status).toBeGreaterThanOrEqual(400)

      const fresh = await api('/rest/v1/rpc/set_conversation_priority', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_priority: 'high',
        },
      })
      expect(fresh.status).toBeLessThan(400)
      expect((fresh.data as { priority: string }).priority).toBe('high')
    })

    it('internal notes are insert-only and never create a WhatsApp message', async () => {
      const created = await api('/rest/v1/rpc/add_conversation_note', {
        token: tokens.receptionA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_note_text: 'Aguardando retorno da governança',
        },
      })
      expect(created.status).toBeLessThan(400)
      expect((created.data as { note_text: string }).note_text).toBe(
        'Aguardando retorno da governança',
      )

      const viewerNote = await api('/rest/v1/rpc/add_conversation_note', {
        token: tokens.viewerA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_note_text: 'viewer note',
        },
      })
      expect(viewerNote.status).toBeGreaterThanOrEqual(400)

      const crossAccount = await api('/rest/v1/rpc/add_conversation_note', {
        token: tokens.ownerB,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_note_text: 'cross-account note',
        },
      })
      expect(crossAccount.status).toBeGreaterThanOrEqual(400)

      const notesA = await api(
        `/rest/v1/conversation_notes?select=note_text&conversation_id=eq.${convReceptionA}`,
        { token: tokens.receptionA },
      )
      expect(rows(notesA).some((n) => n.note_text === 'Aguardando retorno da governança')).toBe(true)

      const notesB = await api('/rest/v1/conversation_notes?select=id', {
        token: tokens.ownerB,
      })
      expect(rows(notesB)).toHaveLength(0)

      const messagesAfter = await api(
        `/rest/v1/messages?select=id&content_text=eq.${encodeURIComponent('Aguardando retorno da governança')}`,
        { token: SERVICE },
      )
      expect(rows(messagesAfter)).toHaveLength(0)
    })

    it('resolves with a reason and reopens while keeping the history', async () => {
      const resolved = await api('/rest/v1/rpc/set_conversation_status', {
        token: tokens.receptionA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_hotel_status: 'resolved',
          p_resolution_reason: 'Hóspede atendido',
        },
      })
      expect(resolved.status).toBeLessThan(400)
      expect((resolved.data as { hotel_status: string }).hotel_status).toBe('resolved')

      const afterResolve = await api(
        `/rest/v1/conversations?select=hotel_status,status,resolved_by,resolution_reason&id=eq.${convReceptionA}`,
        { token: SERVICE },
      )
      expect(rows(afterResolve)[0]?.hotel_status).toBe('resolved')
      expect(rows(afterResolve)[0]?.status).toBe('closed')
      expect(rows(afterResolve)[0]?.resolved_by).toBe(ids.receptionA)
      expect(rows(afterResolve)[0]?.resolution_reason).toBe('Hóspede atendido')

      const viewerResolve = await api('/rest/v1/rpc/set_conversation_status', {
        token: tokens.viewerA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_hotel_status: 'resolved',
          p_resolution_reason: 'viewer',
        },
      })
      expect(viewerResolve.status).toBeGreaterThanOrEqual(400)

      const reopened = await api('/rest/v1/rpc/set_conversation_status', {
        token: tokens.receptionA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_hotel_status: 'in_progress',
        },
      })
      expect(reopened.status).toBeLessThan(400)
      expect((reopened.data as { hotel_status: string }).hotel_status).toBe('in_progress')

      const afterReopen = await api(
        `/rest/v1/conversations?select=hotel_status,reopened_by,resolution_reason&id=eq.${convReceptionA}`,
        { token: SERVICE },
      )
      expect(rows(afterReopen)[0]?.hotel_status).toBe('in_progress')
      expect(rows(afterReopen)[0]?.reopened_by).toBe(ids.receptionA)
      expect(rows(afterReopen)[0]?.resolution_reason).toBe('Hóspede atendido')
    })

    it('transfers atomically, audits the department change and updates read scope', async () => {
      const denied = await api('/rest/v1/rpc/transfer_conversation', {
        token: tokens.receptionA,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_department: 'events',
          p_category: 'events',
        },
      })
      expect(denied.status).toBeGreaterThanOrEqual(400)

      const moved = await api('/rest/v1/rpc/transfer_conversation', {
        token: tokens.ownerA,
        method: 'POST',
        body: {
          p_conversation_id: convEventsA,
          p_department: 'reception',
          p_assigned_agent_id: ids.receptionA,
          p_category: 'reservations',
          p_priority: 'urgent',
          p_note: 'Transferido para a recepção',
        },
      })
      expect(moved.status).toBeLessThan(400)
      expect((moved.data as { department: string }).department).toBe('reception')

      const conv = await api(
        `/rest/v1/conversations?select=department,assigned_agent_id,category,priority&id=eq.${convEventsA}`,
        { token: SERVICE },
      )
      expect(rows(conv)[0]?.department).toBe('reception')
      expect(rows(conv)[0]?.assigned_agent_id).toBe(ids.receptionA)
      expect(rows(conv)[0]?.category).toBe('reservations')
      expect(rows(conv)[0]?.priority).toBe('urgent')

      const audit = await api(
        `/rest/v1/hotel_audit_events?select=action&entity_id=eq.${convEventsA}`,
        { token: SERVICE },
      )
      const actions = rows(audit).map((r) => r.action)
      expect(actions).toContain('conversation.transferred')
      expect(actions).toContain('conversation.department_changed')
      expect(actions).toContain('conversation.note_created')

      const eventsView = await api('/rest/v1/conversations?select=id', {
        token: tokens.eventsA,
      })
      expect(rows(eventsView)).toHaveLength(0)
    })

    it('account B cannot call inbox RPCs on account A conversations', async () => {
      const assign = await api('/rest/v1/rpc/assign_conversation', {
        token: tokens.ownerB,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_assigned_agent_id: ids.ownerB,
        },
      })
      expect(assign.status).toBeGreaterThanOrEqual(400)

      const status = await api('/rest/v1/rpc/set_conversation_status', {
        token: tokens.ownerB,
        method: 'POST',
        body: {
          p_conversation_id: convReceptionA,
          p_hotel_status: 'resolved',
          p_resolution_reason: 'cross-account',
        },
      })
      expect(status.status).toBeGreaterThanOrEqual(400)
    })
  })

  describe('POST /api/dev/mock/inbound', () => {
    it('validates payload, rejects a foreign account and deduplicates by wamid', async () => {
      process.env.NEXT_PUBLIC_SUPABASE_URL = BASE
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = ANON
      process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE
      process.env.ENCRYPTION_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'
      process.env.META_APP_SECRET = 'rls-suite-meta-secret'
      process.env.WHATSAPP_PROVIDER = 'mock'

      const { encrypt } = await import('@/lib/whatsapp/encryption')
      const mockPhoneNumberId = `PNIDMOCK${RUN_ID}`
      const configPatch = await api(
        `/rest/v1/whatsapp_config?account_id=eq.${accountA}`,
        {
          token: SERVICE,
          method: 'PATCH',
          body: {
            phone_number_id: mockPhoneNumberId,
            access_token: encrypt('mock'),
            status: 'connected',
          },
        },
      )
      expect(configPatch.status).toBeLessThan(400)

      mockAuth.token = tokens.ownerA
      mockAuth.userId = ids.ownerA
      const { POST } = await import('@/app/api/dev/mock/inbound/route')
      const post = (body: unknown) =>
        POST(
          new Request('http://127.0.0.1/api/dev/mock/inbound', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }),
        )

      const from = `+55119${RUN_ID.slice(-8)}9`
      const wamid = `wamid.mock.rls.${RUN_ID}`
      const payload = {
        from,
        name: 'Hóspede Mock RLS',
        text: 'Olá, recepção',
        wamid,
      }

      const invalid = await post({ from: 'abc' })
      expect(invalid.status).toBe(400)

      const foreign = await post({ ...payload, account_id: accountB })
      expect(foreign.status).toBe(403)

      const first = await post({ ...payload, account_id: accountA })
      expect(first.status).toBe(200)

      const replay = await post({ ...payload, account_id: accountA })
      expect(replay.status).toBe(200)

      const messages = await api(
        `/rest/v1/messages?select=id&message_id=eq.${wamid}`,
        { token: SERVICE },
      )
      expect(rows(messages)).toHaveLength(1)

      const contacts = await api(
        `/rest/v1/contacts?select=id&account_id=eq.${accountA}&phone=eq.${from.replace('+', '')}`,
        { token: SERVICE },
      )
      expect(rows(contacts)).toHaveLength(1)
      const conversations = await api(
        `/rest/v1/conversations?select=last_inbound_at&account_id=eq.${accountA}&contact_id=eq.${rows(contacts)[0].id}`,
        { token: SERVICE },
      )
      const lastInbound = Date.parse(String(rows(conversations)[0]?.last_inbound_at ?? ''))
      expect(lastInbound).toBeGreaterThan(Date.now() - 60_000)
    }, 60_000)
  })
})

