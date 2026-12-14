# Matriz de RLS e Autorização — Radisson Smart Reception

**Escopo:** políticas RLS atuais, funções de autorização, RPCs, papéis originais, matriz de operações sensíveis, proposta para os cinco papéis hoteleiros e riscos de isolamento.
**Método:** leitura das 68 migrações + dos guards em `src/app/api/**` e `src/lib/auth/**`.
**Nada foi alterado no banco nem nas políticas.**

---

## 1. Como a autorização funciona hoje

Três camadas, nesta ordem:

```
1. Sessão        proxy.ts → supabase.auth.getUser()   (cookie @supabase/ssr)
2. Papel         profiles.account_role  (enum: owner|admin|agent|viewer)
3. RLS           is_account_member(account_id, min_role) em 165 políticas
```

Para chamadas de API pública, a camada 1–2 é substituída por:

```
API key  →  SHA-256 → api_keys.key_hash → account_id + scopes[]
```

Para chamadas de sistema (webhook, cron, motores), usa-se `SUPABASE_SERVICE_ROLE_KEY`, que **ignora RLS por completo**. Nesses caminhos, o isolamento é responsabilidade do código.

### 1.1 A função central

`supabase/migrations/017_account_sharing.sql` `[VC]`:

```sql
CREATE OR REPLACE FUNCTION is_account_member(
  target_account_id UUID,
  min_role account_role_enum DEFAULT 'viewer'
) RETURNS BOOLEAN
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM profiles p
    WHERE p.user_id = auth.uid()
      AND p.account_id = target_account_id
      AND CASE p.account_role
            WHEN 'owner' THEN 4 WHEN 'admin' THEN 3
            WHEN 'agent' THEN 2 WHEN 'viewer' THEN 1 END
        >=
          CASE min_role
            WHEN 'owner' THEN 4 WHEN 'admin' THEN 3
            WHEN 'agent' THEN 2 WHEN 'viewer' THEN 1 END
  );
$$;
```

Três propriedades:

- **`SECURITY DEFINER`, dono `postgres`** — evita recursão de RLS ao ler `profiles`.
- **`search_path = public`** — fecha o vetor clássico de sequestro de `search_path`.
- **`auth.uid()` é a única fonte de identidade.** Não há parâmetro de usuário, então não há spoofing por parâmetro.

A limitação é conceitual: **é uma comparação ordinal e global**. Não expressa "este papel pode esta ação neste recurso". É exatamente o que a ficha §5 proíbe como modelo final.

### 1.2 Espelho em TypeScript

`src/lib/auth/roles.ts` `[VC]` replica o rank numérico:

```ts
export function roleRank(role: AccountRole): number {
  switch (role) {
    case "owner": return 4;
    case "admin": return 3;
    case "agent": return 2;
    case "viewer": return 1;
  }
}
export function hasMinRole(role, min) { return roleRank(role) >= roleRank(min); }
```

Predicados: `canManageMembers` (admin+), `canEditSettings` (admin+), `canSendMessages` (agent+), `canViewOnly` (viewer), `canDeleteAccount` (owner), `canTransferOwnership` (owner).

`src/lib/auth/account.ts` `[VC]` expõe `getCurrentAccount()` e `requireRole(min)` para rotas. `src/hooks/use-can.ts` e `src/components/auth/require-role.tsx` fazem o mesmo no cliente.

**Consequência:** os cinco papéis hoteleiros não encaixam. `Eventos` precisa de autoridade sobre **algumas** conversas e **alguns** recepcionistas, sem virar admin global. Um ordinal não expressa isso.

---

## 2. Políticas RLS atuais, por tabela

165 `CREATE POLICY` no histórico. O estado final é o da última migração que tocou a tabela. Abaixo, o estado efetivo `[VC]` salvo indicação.

### 2.1 Tabelas de conteúdo operacional

| Tabela | SELECT | INSERT | UPDATE | DELETE | Origem |
|---|---|---|---|---|---|
| `contacts` | `is_account_member(account_id)` | `agent`+ | `agent`+ | `agent`+ | 017 |
| `conversations` | membro | `agent`+ | `agent`+ | `agent`+ | 017 |
| `messages` | membro (via `conversations`) | **`messages_insert_own_agent`**: `sender_type='agent' AND sender_id=auth.uid()` + membro `agent`+ da conversa | **revogado** | **revogado** | 017 + 066 |
| `message_reactions` | membro (via `messages`→`conversations`) | `agent`+ | `agent`+ | `agent`+ | 017 |
| `contact_notes` | membro | `agent`+ | `agent`+ | `agent`+ | 017 |
| `contact_tags` | membro (via `contacts`) | `agent`+ | `agent`+ | `agent`+ | 017 |
| `contact_custom_values` | membro (via `contacts`) | `agent`+ | `agent`+ | `agent`+ | 017 |

`messages` é o caso mais duro do repositório `[VC]` (migração 066):

```sql
CREATE POLICY messages_insert_own_agent ON messages FOR INSERT TO authenticated
  WITH CHECK (
    sender_type = 'agent' AND sender_id = auth.uid()
    AND EXISTS (SELECT 1 FROM conversations c
                WHERE c.id = messages.conversation_id
                  AND is_account_member(c.account_id, 'agent'))
  );
REVOKE UPDATE, DELETE ON messages FROM anon, authenticated;
```

Um `agent` não pode inserir mensagem como `bot`, nem em nome de outro usuário, nem editar ou apagar histórico. **Isso é exatamente a trilha de auditoria que a recepção hoteleira precisa** e deve ser preservado.

### 2.2 Tabelas de configuração ("settings-class", admin+)

| Tabela | SELECT | Escrita | Origem |
|---|---|---|---|
| `tags`, `custom_fields` | membro | `admin`+ | 017 |
| `pipelines`, `pipeline_stages` | membro | `admin`+ | 017 |
| `message_templates` | membro | `admin`+ | 017 |
| `whatsapp_config` | membro | **INSERT/UPDATE revogados** de `authenticated`; só `UPDATE (mirror_inbound_media)` | 017 + 067 |
| `ai_configs` | membro | `admin`+ | 029 |
| `ai_knowledge_documents` | membro | `admin`+ | 030 |
| `api_keys` | membro | `admin`+ | 026 |
| `webhook_endpoints` | membro | `admin`+ | 028 |
| `accounts` | membro | `admin`+ (sem INSERT por cliente) | 017 |
| `account_invitations` | `admin`+ | `admin`+ | 017 |
| `quick_replies` | membro | não verificado por operação `[PV]` | 035 |
| `notifications` | próprio usuário | só `UPDATE (read_at)` | 027/064 |

**Observação importante sobre `whatsapp_config`** `[VC]`: a migração 017 concedia INSERT/UPDATE a `admin`+. A 067 revogou ambos de `anon, authenticated` e liberou apenas a coluna `mirror_inbound_media`. Toda gravação de credencial passa pelo handler `POST /api/whatsapp/config`, que usa `requireRole('admin')` e criptografa antes de gravar. **Bom endurecimento** — mas o SELECT continua liberado para qualquer membro e a tabela contém `access_token`, `verify_token` e `app_secret_binding` (cifrados). Ver SEC-05.

### 2.3 Tabelas de automação / fluxo

| Tabela | SELECT | Escrita | Origem |
|---|---|---|---|
| `automations`, `automation_steps`, `flows`, `flow_nodes` | membro | `agent`+ | 017 |
| `automation_logs` | membro | **nenhuma política** (só service role) | 017 |
| `automation_pending_executions` | — | **nenhuma política** (só service role) | 017 |
| `flow_runs` | membro | **nenhuma política** (só service role) | 017 |
| `flow_run_events` | membro (via run) | **nenhuma política** | 017 |

Tabelas sem política = "negado para todo cliente autenticado". Está correto: o motor roda com service role.

### 2.4 IA

| Tabela | SELECT | Escrita | Origem |
|---|---|---|---|
| `ai_knowledge_documents` | membro | `admin`+ | 030 |
| `ai_knowledge_chunks` | membro | `admin`+ | 030 |
| `ai_usage_log` | membro | **nenhuma** | 033 |
| `ai_configs` | membro | `admin`+ | 029 |

**Problema de escopo:** o serviço de RAG (`retrieveKnowledge`) roda com o cliente **service role** e recebe `accountId` por parâmetro. RLS não participa da recuperação em produção `[VC]` (`src/lib/ai/knowledge.ts` + chamada em `auto-reply.ts`). O filtro de conta existe e está correto (`p_account_id: accountId` nas duas RPCs; `.eq('account_id', accountId)` no `COUNT`), mas é **código**, não política. Um erro de parâmetro vira vazamento.

### 2.5 Storage

| Política | Bucket | Regra | Origem |
|---|---|---|---|
| `Users can read their own avatar` | `avatars` | `auth.uid()::text = (storage.foldername(name))[1]` | 043 |
| `Members can read flow media` | `flow-media` | `account-<account_id>` na 1ª pasta, ou uid | 043 |
| `Members can read chat media` | `chat-media` | `account-<account_id>` na 1ª pasta | 043 |
| `Members can upload flow media` | `flow-media` | `agent`+ e pasta da própria conta | 055 |
| `Members can upload/update/delete chat media` | `chat-media` | idem `[PV]` a lista completa de operações | 023 + 055 |

**Os buckets eram públicos** até a migração 069, que rodou `UPDATE storage.buckets SET public = FALSE WHERE id IN ('avatars','flow-media','chat-media')` e reescreveu URLs antigas para o proxy `/api/media/...` `[VC]`.

**A leitura de chat-media depende de RLS de storage**, mas a rota `/api/media/...` **não usa o cliente do usuário**: ela valida o dono no código e emite **URL assinada com service role** (`src/lib/storage/media-access.ts`). Ou seja, a política de SELECT do bucket é uma segunda barreira, não a barreira efetiva.

### 2.6 Tabelas sem RLS

Nenhuma. As 37 tabelas criadas têm `ENABLE ROW LEVEL SECURITY` `[VE]`. `pending_message_statuses` tem RLS habilitado **e** `REVOKE ALL` de `anon, authenticated` (054/064) — dupla proteção.

---

## 3. RPCs e quem pode chamá-las

| RPC | Grant | Valida identidade? | Valida âmbito? | Risco |
|---|---|---|---|---|
| `is_account_member` | `authenticated, service_role` | Sim (`auth.uid()`) | Sim (`account_id` do argumento) | Baixo |
| `set_member_role` | `authenticated` | Sim | Sim (admin da mesma conta, alvo membro) | Baixo — 9 validações |
| `remove_account_member` | `authenticated` | Sim | Sim | Baixo |
| `transfer_account_ownership` | `authenticated` | Sim | Sim (só owner) | Baixo |
| `leave_account` | `authenticated` `[INF]` | Sim | Sim | Baixo |
| `peek_invitation(text)` | **`anon`**, `authenticated` | **Não** — chamada anônima | Pelo token | Aceitável; token 256 bits + rate limit 30/min |
| `redeem_invitation(text)` | `authenticated` | Sim | Sim (valida conta vazia, uso único, expiração) | Baixo |
| `filter_contacts_by_tags` | `authenticated` | Sim — `SECURITY INVOKER` | RLS de `contacts` / `contact_tags` | **Baixo** — verificado na 025 |
| `match_ai_knowledge_fts` | `authenticated, service_role` | **Não precisa** — é `SECURITY INVOKER` desde a 032 | RLS de `ai_knowledge_chunks` | **Baixo** — corrigido (GHSA-fg5p-2qc3-jmxr) |
| `match_ai_knowledge_semantic` | `authenticated, service_role` | **Não precisa** — `SECURITY INVOKER` desde a 032 | RLS de `ai_knowledge_chunks` | **Baixo** — corrigido |
| `bump_conversation_on_inbound` | `service_role` | n/a | n/a | Baixo |
| `claim_ai_reply_slot` | `service_role` | n/a | n/a | Baixo |
| `create_broadcast_with_recipients` | `service_role` | n/a | n/a | Baixo |
| `replace_flow_nodes`, `replace_flow_graph` | `authenticated, service_role` | Sim — `auth.uid()` nulo → erro | Sim — `is_account_member(v_account_id,'agent')` | **Baixo** — verificado na 052 |
| `dashboard_overview` | `[PV]` | — | — | Verificar antes de expor |
| `storage_media_proxy_url` | `[PV]` (função pura, `IMMUTABLE`) | n/a | n/a | Baixo |

**Ponto crítico — resolvido** `[VC]`: `match_ai_knowledge_fts` e `match_ai_knowledge_semantic` recebem `p_account_id` como **parâmetro**, não derivam de `auth.uid()`. Isso **era** um vazamento cross-account real (GHSA-fg5p-2qc3-jmxr, classificado H2 pelo projeto). A migração 030 as criou como `SECURITY DEFINER`; a **032 as recriou como `SECURITY INVOKER`** com corpo idêntico. Com isso, a política `ai_knowledge_chunks_select = is_account_member(account_id)` passa a valer para `authenticated`, e um `p_account_id` estrangeiro retorna zero linhas. O bot de auto-reply continua funcionando por usar `service_role`.

**Risco residual:** o cabeçalho da 032 declara *"This migration was not run against a live database"*. Não há confirmação de que ela está aplicada em nenhum ambiente. Ver SEC-10 e SEC-03 em `security-report.md`.

---

## 4. Guards nos Route Handlers

Varredura automática dos 59 handlers `[VE]`:

| Guarda | Quantidade |
|---|---|
| `requireRole('agent')` | 21 |
| `requireRole('admin')` | 14 |
| `requireRole('owner')` | 1 |
| `getCurrentAccount()` apenas | 6 |
| `requireApiKey(...)` com escopo | 11 |
| `getSessionUser()` | 3 |
| `CRON_SECRET` | 2 |
| HMAC do webhook | 1 |
| Público por desenho | 3 (`health`, `peek`, `redeem`) |

Nenhum handler ficou sem guarda não justificada.

**Um caso merece nota** `[VC]` (`src/app/api/whatsapp/send/route.ts`): o comentário do próprio código registra que antes a rota só resolvia `account_id` do perfil — qualquer `viewer` passava, a RLS bloqueava o INSERT, mas **a mensagem já tinha sido enviada à Meta**. A correção foi `requireRole('agent')` antes do envio. Esse é o padrão correto e deve ser replicado em qualquer rota nova que fale com a Meta.

---

## 5. Operações sensíveis — mapa atual

| Operação | Caminho | Autenticação | Autorização | Validação | Depende de RLS? | Problema potencial |
|---|---|---|---|---|---|---|
| Listar conversas | `GET /inbox` (cliente) / `GET /api/v1/conversations` | Sessão / API key | `viewer`+ / escopo `conversations:read` | — | Sim | Nenhum identificado |
| Criar conversa | `POST /api/whatsapp/send` (via `contact_id`) | Sessão | `agent`+ | Contato da mesma conta | Sim | Nenhum |
| Enviar mensagem | `POST /api/whatsapp/send` | Sessão | `agent`+ | `validateSendMessageParams` | Sim | Meta é chamada antes do INSERT — se o INSERT falhar, a mensagem já saiu. Aceitável, mas gera divergência |
| Enviar mensagem (API) | `POST /api/v1/messages` | API key | `messages:send` | Mesma função | Não — service role | `account_id` vem da key; OK |
| Modificar mensagem | — | — | — | — | — | **Nenhuma rota expõe edição.** `UPDATE/DELETE` revogados (066). Bom |
| Atribuir responsável | Cliente direto no Supabase | Sessão | `agent`+ (`conversations_update`) | Trigger `enforce_conversation_assignee_membership` (047) | Sim | Qualquer `agent` pode atribuir para qualquer membro — inclusive para si — sem regra de fila |
| Transferir conversa | **Não existe entidade** | — | — | — | — | Precisa ser criada |
| Resolver conversa | Cliente direto (`status='closed'`) | Sessão | `agent`+ | Trigger `stamp_conversation_closed_at` | Sim | Sem exigência de motivo nem registro de quem fechou |
| Gerenciar usuários | `/api/account/members/*`, RPCs | Sessão | `admin`+ / `owner` | 9 validações na RPC | Não (RPC definer) | Sólido |
| Modificar configurações | `/api/whatsapp/config`, `/api/ai/config` | Sessão | `admin`+ | Cifra antes de gravar | Parcial (067 revogou escrita) | Bom |
| Gerenciar documentos | **Não existe** | — | — | — | — | A criar |
| Administrar conhecimento | `/api/ai/knowledge*` | Sessão | `admin`+ | Título + conteúdo | Sim (select) / Não (retrieval) | Sem estado de aprovação |
| Ler mídia de outra conta | `/api/media/...` | Sessão ou API key | `messages:read` | `accountOwnsMedia` | Não — service role | Se `parseMediaObject` aceitar caminho arbitrário, risco. Ver SEC-07 |

---

## 6. Proposta de matriz para os cinco papéis hoteleiros

> Proposta. Não implementada.

### 6.1 Capacidades

| Capacidade | Admin | Supervisor | Eventos | Recepcionista | Consulta |
|---|---|---|---|---|---|
| `conversation.read` | ✅ | ✅ | ✅ (escopo eventos) | ✅ (fila) | ✅ (leitura) |
| `conversation.reply` | ✅ | ✅ | ✅ (escopo eventos) | ✅ | ❌ |
| `conversation.assign` | ✅ | ✅ | ✅ (eventos) | ✅ (própria) | ❌ |
| `conversation.transfer` | ✅ | ✅ | ✅ (eventos) | ✅ (entre recepção) | ❌ |
| `conversation.resolve` | ✅ | ✅ | ✅ (eventos) | ✅ | ❌ |
| `conversation.supervise` | ✅ | ✅ | ✅ (equipe de eventos) | ❌ | ❌ |
| `conversation.reopen` | ✅ | ✅ | ✅ | ✅ | ❌ |
| `events.manage` | ✅ | ✅ | ✅ | ❌ | ❌ |
| `knowledge.read` | ✅ | ✅ | ✅ (público) | ✅ (público) | ✅ (público) |
| `knowledge.read_internal` | ✅ | ✅ | ✅ | ✅ | ❌ |
| `knowledge.manage` | ✅ | ❌ (propor) | ❌ | ❌ | ❌ |
| `knowledge.approve` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `documents.read` | ✅ | ✅ | ✅ (eventos) | ✅ (hóspede) | ❌ |
| `documents.manage` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `team.manage` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `team.supervise` | ✅ | ✅ | ✅ (eventos) | ❌ | ❌ |
| `settings.manage` | ✅ | ❌ | ❌ | ❌ | ❌ |
| `audit.read` | ✅ | ✅ | ❌ | ❌ | ❌ |
| `ai.toggle` | ✅ | ✅ | ✅ (eventos) | ❌ | ❌ |
| `dashboard.read` | ✅ | ✅ | ✅ (eventos) | ✅ (própria) | ✅ |

### 6.2 Âmbitos (`scope`)

Uma capacidade só vale dentro de um âmbito. Proposta de âmbitos:

| Âmbito | Definição |
|---|---|
| `account` | Toda a conta |
| `department:<key>` | Conversas do departamento (`recepcao`, `eventos`, …) |
| `queue:<id>` | Fila específica |
| `conversation:<id>` | Uma conversa |
| `self` | Apenas a própria atuação |

Exemplo aplicado a **Eventos**: `conversation.read` + `conversation.reply` + `conversation.transfer` + `conversation.supervise` com âmbito `department:eventos`; `team.supervise` com âmbito `department:eventos`; `events.manage` com âmbito `account`. **Nenhuma capacidade com âmbito `account` além de `events.manage`, `conversation.read` e `knowledge.read`.**

Isso cumpre a exigência da ficha: autoridade operativa sobre eventos e sobre os recepcionistas daquelas solicitações, sem permissão administrativa global.

### 6.3 Por que não reutilizar `roleRank`

Se implementarmos `owner`→Admin, `admin`→Supervisor, `agent`→Recepcionista, `viewer`→Consulta, o papel **Eventos não tem lugar**, e `Supervisor` herdaria `settings.manage` e `team.manage` — violação da hierarquia funcional proposta.

### 6.4 Forma técnica sugerida

```sql
-- catálogo (ADR-001: 13 capacidades, 3 âmbitos, sem 'queue' na primeira versão)
CREATE TABLE role_capabilities (
  role       text NOT NULL,          -- admin | supervisor | eventos | recepcionista | consulta
  capability text NOT NULL,          -- 'conversation.reply'
  scope_kind text NOT NULL,          -- 'account' | 'department' | 'self'
  PRIMARY KEY (role, capability, scope_kind)
);

-- resolução com âmbito
CREATE FUNCTION public.has_capability(
  p_capability text,
  p_account_id uuid,
  p_department text DEFAULT NULL
) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM profiles p
    JOIN role_capabilities rc ON rc.role = p.role_key
    WHERE p.user_id = auth.uid()
      AND p.account_id = p_account_id
      AND rc.capability = p_capability
      AND (
        rc.scope_kind = 'account'
        OR (rc.scope_kind = 'department' AND p_department = ANY (p.departments))
        OR (rc.scope_kind = 'self')
      )
  );
$$;
```

As políticas passariam a chamar `has_capability('conversation.reply', c.account_id, c.department)` em vez de `is_account_member(c.account_id,'agent')`.

**Custo real, contado por arquivo:** **12 políticas existentes** de conteúdo precisam de âmbito — `conversations` 4, `messages` 2 (a `messages_modify` foi removida em 066), `message_reactions` 2, `contact_notes` 4 — mais 2 de leitura em `ai_knowledge_*` na Fase 5, mais 4 a 8 em tabelas novas. As 4 de `contacts` ficam por conta de propósito. **Não são as 165 do histórico nem as ~30 estimadas antes da contagem.** Continua sendo a maior migração de autorização do projeto, e deve ser fase própria com testes de regressão.

**Decisão tomada:** `adr-001-role-model.md` (ADR-001, 2026-12-14).

### 6.5 Migração de dados dos papéis

| Papel atual | Papel hoteleiro inicial |
|---|---|
| `owner` | `admin` (mantém o dono separado, só para transferência) |
| `admin` | `supervisor` |
| `agent` | `recepcionista` |
| `viewer` | `consulta` |

`eventos` não tem origem — é papel novo, criado por convite após a migração.

**Não remover `account_role_enum` na primeira migração.** Manter as duas colunas em paralelo até a nova autorização estar validada, e migrar leitura por feature flag.

---

## 7. Riscos de isolamento identificados

| # | Risco | Severidade | Evidência |
|---|---|---|---|
| R-01 | ~~RPCs de RAG com `p_account_id` por parâmetro~~ — **corrigido na 032** (`SECURITY INVOKER`). Risco residual: a 032 pode não estar aplicada no banco | Baixo (era High) | `030_ai_knowledge.sql` + `032_fix_ai_knowledge_membership.sql` `[VC]` |
| R-02 | ~~`replace_flow_nodes` / `replace_flow_graph` sem validação~~ — **validam `auth.uid()` e `is_account_member`** na 052 | Baixo (era Medium) | `052_flow_run_integrity.sql` `[VC]` |
| R-03 | ~~`filter_contacts_by_tags` sem validação~~ — é `SECURITY INVOKER` por decisão documentada na 025 | Baixo (era Medium) | `025_filter_contacts_by_tags.sql` `[VC]` |
| R-04 | Caminhos com service role dependem de `.eq('account_id')` manual | Medium | webhook, motores, IA, `api-context.ts` |
| R-05 | `conversations.assigned_agent_id` sem FK; integridade só por trigger | Low | 001 + 047 |
| R-06 | Tabelas filhas herdam tenancy do pai; erro no pai propaga | Low | 017 |
| R-07 | `role` legado em `profiles` (`TEXT DEFAULT 'user'`) pode confundir leitura futura | Informational | 001, comentário em 017 |
| R-08 | `is_account_member` é ordinal; não suporta Eventos | High (de desenho) | 017 |

Detalhe de exploração e prova em `security-report.md`.

---

## 8. Mudanças necessárias para implementar "Eventos"

1. **Coluna de departamento na conversa.** `conversations.department TEXT` com valor derivado da fila de entrada. Sem isso não há âmbito.
2. **Associação de usuário a departamentos.** `profiles.departments TEXT[]` ou tabela `member_departments`.
3. **Catálogo de capacidades** (`role_capabilities`) e função `has_capability` com âmbito.
4. **Reescrever as políticas de `conversations` e `messages`** para usar `has_capability` com o departamento da conversa.
5. **Regra de supervisão.** `conversation.supervise` com âmbito `department:eventos` permite ver e reatribuir **apenas** conversas de eventos, e **apenas** para membros daquele departamento. A validação de "o alvo é do meu departamento" precisa de trigger, como já existe para membros (`enforce_conversation_assignee_membership`).
6. **Endpoint de transferência.** Criar `POST /api/conversations/[id]/transfer` com registro em tabela de auditoria (`conversation_transfers`), porque hoje não existe nem entidade nem rota.
7. **Motivo de resolução.** `conversation_resolutions (conversation_id, reason, resolved_by, resolved_at)` — sem isso o dashboard não mede nada.

---

## 9. O que preservar

1. `messages` só-INSERT-para-o-próprio-agente e `REVOKE UPDATE/DELETE` (066). É auditoria de graça.
2. As 9 validações dentro de `set_member_role` / `remove_account_member` / `transfer_account_ownership` (018).
3. O trigger `enforce_profile_privilege_columns` (055), que impede um usuário de se promover escrevendo em `profiles`.
4. A revogação de INSERT/UPDATE em `whatsapp_config` para `authenticated` (067).
5. Os `REVOKE ALL … FROM PUBLIC, anon, authenticated` nas funções internas (044).
6. A separação `whatsappAdmin` / `aiDraft` / `publicApi` no rate limit (mesmo sendo em memória).

---

## 10. Limitações

1. **Revisão 2:** os corpos de `match_ai_knowledge_fts`, `match_ai_knowledge_semantic`, `replace_flow_nodes`, `replace_flow_graph` e `filter_contacts_by_tags` **foram lidos**. R-01, R-02 e R-03 foram encerrados por validação presente no código. Permanece sem leitura linha a linha apenas `dashboard_overview` (646 linhas, migração 059) — não é vetor de autorização hoje, mas deve ser lido antes de expor novos painéis.
2. Não houve execução de SQL. Nenhuma política foi testada contra dados reais.
3. O estado efetivo das políticas pressupõe que as 68 migrações foram aplicadas na ordem numérica. O CI `migrations.yml` faz esse replay, mas o resultado desse CI não foi observado `[PV]`.
