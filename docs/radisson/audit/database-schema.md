# Esquema de Dados — Radisson Smart Reception

**Base:** 68 migrações em `supabase/migrations/`, 8 280 linhas, 37 tabelas em `public`.
**Método:** leitura das migrações. Colunas marcadas `[VC]` foram lidas no `CREATE TABLE`. Colunas marcadas `[PV]` existem na tabela mas não foram conferidas coluna a coluna nesta auditoria — o informe não inventa a lista.
**Regra seguida:** nenhuma migração foi executada nem alterada.

---

## 1. Visão geral

O esquema é **multi-tenant por conta**. Toda tabela de domínio carrega `account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE` desde a migração 017. A coluna legada `user_id UUID REFERENCES auth.users(id)` permanece em quase todas e **não é mais usada para isolamento** — só para atribuição e auditoria `[VC]` (`017_account_sharing.sql`, comentário de cabeçalho).

Três níveis:

```
auth.users (Supabase)
   └── profiles (1:1, account_id + account_role)
          └── accounts (1:N membros, 1:1 dono)
                 ├── whatsapp_config (1 por conta)
                 ├── contacts ──► conversations ──► messages
                 ├── tags / custom_fields / contact_notes
                 ├── message_templates / quick_replies
                 ├── broadcasts / broadcast_recipients
                 ├── automations / automation_* / flows / flow_*
                 ├── ai_configs / ai_knowledge_* / ai_usage_log
                 ├── api_keys / webhook_endpoints
                 ├── notifications / member_presence
                 └── account_invitations
```

---

## 2. Tabelas

### 2.1 Identidade e tenancy

#### `accounts` `[VC]` — migração 017
| Coluna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `name` | TEXT NOT NULL | Nome exibido |
| `owner_user_id` | UUID NOT NULL → `auth.users(id)` ON DELETE RESTRICT | Dono |
| `created_at`, `updated_at` | TIMESTAMPTZ | Trigger `set_updated_at` |

Índice único `idx_accounts_one_per_owner (owner_user_id)` — **um usuário só pode ser dono de uma conta**. RLS habilitado.

#### `profiles` `[VC]` — migrações 001, 017
| Coluna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | UUID NOT NULL UNIQUE → `auth.users` CASCADE | |
| `full_name`, `email` | TEXT NOT NULL | |
| `avatar_url` | TEXT | Normalizado para `/api/media/...` pela migração 069 |
| `role` | TEXT DEFAULT `'user'` | **Legado, não usado** — a própria 017 marca para remoção futura |
| `account_id` | UUID NOT NULL → `accounts` CASCADE | Tenancy |
| `account_role` | `account_role_enum` NOT NULL | Papel |
| `beta_features` | TEXT[] | Migração 011 |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

#### `account_invitations` `[VC]` — migração 017
`id`, `account_id` (→ `accounts` CASCADE), `token_hash TEXT NOT NULL UNIQUE` (SHA-256), `role account_role_enum NOT NULL CHECK (role <> 'owner')`, `created_by_user_id`, `label`, `created_at`, `expires_at NOT NULL`, `accepted_at`, `accepted_by_user_id`.

O token em texto puro **nunca é persistido** `[VC]` (`src/lib/auth/invitations.ts`, 32 bytes CSPRNG → base64url).

#### `api_keys` `[VC]` — migração 026
`id`, `account_id`, `created_by`, `name`, `key_prefix` (`wacrm_live_a1b2c3d4`), `key_hash TEXT NOT NULL UNIQUE` (SHA-256), `scopes TEXT[] DEFAULT '{}'`, `last_used_at`, `expires_at`, `revoked_at`, `created_at`.

#### `member_presence` `[VC]` — migração 024
`user_id UUID PK`, `account_id UUID NOT NULL`, `status TEXT CHECK ('online','away')`, `last_seen_at`. RPC `touch_presence`.

### 2.2 WhatsApp e conversas

#### `whatsapp_config` `[VC]` — migrações 001, 013, 015, 017, 039, 067, 070
| Coluna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `user_id` | UUID NOT NULL → `auth.users` | Admin que salvou |
| `account_id` | UUID NOT NULL, **UNIQUE** (017) | Um número por conta |
| `phone_number_id` | TEXT NOT NULL, único (013) | Chave de roteamento do webhook |
| `waba_id` | TEXT | |
| `access_token` | TEXT NOT NULL | **AES-256-GCM em repouso** `[VC]` `lib/whatsapp/encryption.ts` |
| `verify_token` | TEXT | Cifrado; atualizado para GCM no GET do webhook |
| `status` | TEXT CHECK ('connected','disconnected') | |
| `connected_at` | TIMESTAMPTZ | |
| `registered_at`, `registered_phone` | TIMESTAMPTZ, TEXT | Migração 015 |
| `mirror_inbound_media` | BOOLEAN DEFAULT TRUE | Migração 039 |
| `app_secret_binding` | TEXT | Migração 070 — liga a config ao segredo Meta que assina |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

#### `contacts` `[VC]` — migrações 001, 017, 022, 040, 063
`id`, `user_id`, `account_id NOT NULL`, `phone TEXT NOT NULL`, `name`, `email`, `company`, `avatar_url`, `wa_user_id` (BSUID, migração 040), `referral_source` (migração 063), `created_at`, `updated_at`.

Índices: `idx_contacts_user_id`, `idx_contacts_phone`, `idx_contacts_account`, e índice único por `(account_id, phone)` e por `(account_id, wa_user_id)` introduzidos em 040/022 `[INF]` a partir do comentário de `036`/`040`.

#### `conversations` `[VC]` — migrações 001, 017, 029, 037, 060
| Coluna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `user_id`, `account_id NOT NULL` | UUID | |
| `contact_id` | UUID NOT NULL → `contacts` CASCADE | |
| `status` | TEXT CHECK ('open','pending','closed') DEFAULT 'open' | |
| `assigned_agent_id` | UUID | Sem FK declarada no `CREATE TABLE` original; integridade adicionada em 047 (`enforce_conversation_assignee_membership`) |
| `last_message_text`, `last_message_at` | TEXT, TIMESTAMPTZ | |
| `unread_count` | INTEGER DEFAULT 0 | Atualizado pela RPC `bump_conversation_on_inbound` (037) |
| `ai_autoreply_disabled` | BOOLEAN | Migração 029 — handoff sticky |
| `ai_handoff_summary` | TEXT | Migração 029 |
| `ai_reply_count` | INTEGER | Contador por conversa |
| `closed_at` | TIMESTAMPTZ | Trigger `stamp_conversation_closed_at` |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

#### `messages` `[VC]` — migrações 001, 009, 010, 014, 035, 037, 039, 042, 060
| Coluna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `conversation_id` | UUID NOT NULL → `conversations` CASCADE | |
| `sender_type` | TEXT CHECK ('customer','agent','bot') | |
| `sender_id` | UUID | |
| `content_type` | TEXT CHECK — ampliado em 010 para `interactive` | `text,image,document,audio,video,location,template,interactive` |
| `content_text`, `media_url`, `media_type` | TEXT | `media_type` = MIME (039) |
| `template_name`, `message_id` (wamid) | TEXT | |
| `status` | TEXT CHECK ('sending','sent','delivered','read','failed') | |
| `reply_to_message_id` | UUID | |
| `interactive_reply_id` | TEXT | Migração 035 |
| `error_code`, `error_title`, `error_details` | INTEGER, TEXT, TEXT | Migração 042 |
| `created_at` | TIMESTAMPTZ | |

Índice único `(conversation_id, message_id)` (037) — **é a fronteira de idempotência do webhook** `[VC]` (`route.ts`, `upsert(..., { onConflict: 'conversation_id,message_id', ignoreDuplicates: true })`).

#### `message_reactions` `[VC]` — migração 009
`id`, `message_id` (→ `messages` CASCADE), `conversation_id` (→ `conversations` CASCADE), `actor_type CHECK ('customer','agent')`, `actor_id`, `emoji`, `created_at`. Upsert em `(message_id, actor_type, actor_id)`.

#### `message_templates` `[VC]` — migrações 001, 014, 057
`id`, `user_id`, `account_id`, `name`, `category CHECK ('Marketing','Utility','Authentication')`, `language`, `header_type`, `header_content`, `header_media_url`, `body_text`, `footer_text`, `buttons JSONB`, `status CHECK ('Draft','Pending','Approved','Rejected')`, `meta_template_id`, `quality_rating`, `rejected_reason` (014) `[VC parcial]`.

**Atenção:** o `status` aqui é o status do **template Meta**, não um estado de aprovação de conteúdo interno. Não serve para `draft/pending/approved/expired` da base hoteleira.

#### `quick_replies` `[VC]` — migração 035
`id`, `account_id`, `user_id`, `title`, `kind CHECK ('text','interactive')`, `content_text`, `interactive_payload JSONB`, `created_at`, `updated_at`. Constraint de coerência em 048.

### 2.3 Marketing / CRM comercial (candidatos a exclusão)

#### `tags` `[VC]` — 001/017: `id`, `user_id`, `account_id`, `name`, `color`.
#### `contact_tags` `[VC]` — 001: `id`, `contact_id`, `tag_id`, `UNIQUE(contact_id, tag_id)`.
#### `custom_fields` `[VC]` — 001: `id`, `user_id`, `account_id`, `field_name`, `field_type`, `field_options JSONB`.
#### `contact_custom_values` `[VC]` — 001: `id`, `contact_id`, `custom_field_id`, `value`, `UNIQUE(contact_id, custom_field_id)`.
#### `contact_notes` `[VC]` — 001: `id`, `contact_id`, `user_id`, `account_id`, `note_text`, `created_at`.
#### `pipelines` `[VC]` — 001: `id`, `user_id`, `account_id`, `name`.
#### `pipeline_stages` `[VC]` — 001: `id`, `pipeline_id`, `name`, `position`, `color`.
#### `deals` `[VC]` — 001/021/068: `id`, `user_id`, `account_id`, `pipeline_id`, `stage_id`, `contact_id`, `conversation_id`, `title`, `value NUMERIC(12,2)`, `currency`, `notes`, `expected_close_date`, `status`, `closed_at`, `created_at`, `updated_at`.
#### `broadcasts` `[VC]` — 001/049: `id`, `user_id`, `account_id`, `name`, `template_name`, `template_language`, `template_variables JSONB`, `template_params JSONB` (049), `audience_filter JSONB`, `scheduled_at`, `status CHECK ('draft','scheduled','sending','sent','failed')`, contadores `total/sent/delivered/read/replied/failed`.
#### `broadcast_recipients` `[VC]` — 001/003: `id`, `broadcast_id`, `contact_id`, `status CHECK ('pending','sent','delivered','read','replied','failed')`, marcas de tempo, `error_message`, `whatsapp_message_id`.

### 2.4 Automações e Flows

#### `automations` `[VC]` — 006/017
`id`, `user_id`, `account_id`, `name`, `description`, `trigger_type TEXT NOT NULL` (sem CHECK no `CREATE TABLE`), `trigger_config JSONB`, `is_active BOOLEAN DEFAULT FALSE`, `execution_count`, `last_executed_at`, `created_at`, `updated_at`.

#### `automation_steps` `[VC]` — 006
`id`, `automation_id` CASCADE, `parent_step_id` (auto-referência), `branch CHECK ('yes','no')`, `step_type`, `step_config JSONB`, `position`, `created_at`.

#### `automation_logs` `[VC]` — 006
`id`, `automation_id`, `user_id`, `account_id`, `contact_id` SET NULL, `trigger_event`, `steps_executed JSONB`, `status CHECK ('success','partial','failed')`, `error_message`, `created_at` `[VC parcial]`.

#### `automation_pending_executions` — 017/045/051/065. Colunas `[PV]` (não lidas linha a linha). Serve para o passo "esperar resposta".

#### `flows` `[VC]` — 010/016
`id`, `user_id`, `account_id`, `name`, `description`, `status DEFAULT 'draft'`, `trigger_type`, `trigger_config JSONB`, `entry_node_id`, `fallback_policy JSONB`, `execution_count`, `last_executed_at`, `created_at`, `updated_at`.

#### `flow_nodes` `[VC]` — 010/016
`id`, `flow_id` CASCADE, `node_key`, `node_type CHECK (...)` (lista ampliada em 016 com `send_media`), `config JSONB`, `position_x`, `position_y`, `created_at`.

#### `flow_runs` `[VC]` — 010/017/052
`id`, `flow_id`, `user_id`, `account_id`, `contact_id` SET NULL, `conversation_id` SET NULL, `status CHECK (active, …)`, `current_node_key` `[PV]`, marcas de tempo.

Invariante: índice único parcial `idx_one_active_run_per_contact ON flow_runs(account_id, contact_id) WHERE status = 'active'` `[VC]` (017).

#### `flow_run_events` — 010/017. Colunas `[PV]`.

### 2.5 IA

#### `ai_configs` `[VC]` — 029/030/033/046
| Coluna | Tipo | Notas |
|---|---|---|
| `id` | UUID PK | |
| `account_id` | UUID **UNIQUE** | Uma config por conta |
| `provider` | TEXT CHECK ('openai','anthropic') + `openai_compatible` (046) | |
| `model` | TEXT NOT NULL | Texto livre |
| `api_key` | TEXT NOT NULL | **AES-256-GCM** |
| `embeddings_api_key` | TEXT | Migração 030; também cifrada |
| `base_url` | TEXT | Migração 046 `[PVC]` |
| `system_prompt` | TEXT | Contexto do negócio |
| `is_active`, `auto_reply_enabled` | BOOLEAN DEFAULT FALSE | |
| `auto_reply_max_per_conversation` | INTEGER CHECK 1..20 DEFAULT 3 | |
| `handoff_agent_id` | UUID | `[INF]` a partir de `auto-reply.ts` |
| `created_at`, `updated_at` | TIMESTAMPTZ | |

#### `ai_knowledge_documents` `[VC]` — 030
`id`, `account_id`, `created_by`, `title TEXT NOT NULL`, `content TEXT NOT NULL`, `created_at`, `updated_at`.

**Não existe coluna de estado.** Não há `status`, nem `approved`, nem `expires_at`, nem `visibility`. Este é o delta central para a base hoteleira (ficha §7).

#### `ai_knowledge_chunks` `[VC]` — 030
`id`, `document_id` CASCADE, `account_id` (desnormalizado), `chunk_index`, `content`, `embedding vector(1536)` (nullable), `fts tsvector` gerado, `created_at`.

#### `ai_usage_log` `[VC]` — 033
`id`, `account_id`, `conversation_id` SET NULL, `mode CHECK ('auto_reply','draft')`, `provider`, `model`, `prompt_tokens`, `completion_tokens`, `total_tokens`, `created_at`.

### 2.6 Operação e integrações

#### `notifications` `[VC]` — 027
`id`, `account_id`, `user_id`, `type DEFAULT 'conversation_assigned'`, `conversation_id` CASCADE, `contact_id` SET NULL, `actor_user_id` SET NULL, `title NOT NULL`, `body`, `read_at`, `created_at`.

#### `webhook_endpoints` `[VC]` — 028
`id`, `account_id`, `created_by`, `url`, `secret`, `events TEXT[]`, `is_active DEFAULT TRUE`, `last_delivery_at`, `failure_count`, `created_at`.

#### `pending_message_statuses` `[VC]` — 054
`id`, `account_id`, `wamid`, `status`, `error_code`, `error_title`, `error_details`, `status_at`, `created_at`. Único por `(account_id, wamid, status)`. Usado para status que chegam antes da mensagem existir.

---

## 3. Enums

| Tipo | Valores | Origem |
|---|---|---|
| `account_role_enum` | `owner`, `admin`, `agent`, `viewer` | 017 |
| `storage.buckets` (não é enum, mas config) | `avatars` (2 MB), `flow-media` (16 MB), `chat-media` (16 MB) | 008, 016, 023 |

Todos os outros estados são `TEXT` + `CHECK`. **Não há enum para status de conversa, mensagem, broadcast ou documento.** Isso facilita adicionar estados hoteleiros sem `ALTER TYPE`, mas também significa que validação vive no SQL de constraint.

---

## 4. Funções

Verificado por busca de `CREATE [OR REPLACE] FUNCTION` `[VC]`.

### 4.1 Autorização
- `public.is_account_member(uuid, account_role_enum) → boolean` — `SECURITY DEFINER`, `STABLE`, dono `postgres`, `search_path = public`. Grant: `authenticated, service_role`.

### 4.2 Gestão de membros e convites (todas `SECURITY DEFINER`)
- `set_member_role(uuid, account_role_enum)` — valida `auth.uid()`, papel admin+, proíbe auto-alteração, proíbe promover/rebaixar owner, valida que o alvo é membro da mesma conta. Grant `authenticated` (018).
- `remove_account_member(uuid)` — mesmas validações + proíbe auto-remoção e remoção do owner (018).
- `transfer_account_ownership(uuid)` — só owner, alvo precisa ser membro (018).
- `leave_account()` — migração 061.
- `detach_member_to_personal_account(...)` — migração 047 `[INF]`.
- `peek_invitation(text)` — `SECURITY DEFINER`, grant `anon, authenticated` (019).
- `redeem_invitation(text)` — `SECURITY DEFINER`, valida expiração, uso único, conta atual, dados existentes. Grant `authenticated` (019).

### 4.3 Índices e busca
- `match_ai_knowledge_fts(uuid, text, integer)` — grant `authenticated, service_role`.
- `match_ai_knowledge_semantic(uuid, text, integer)` — idem.
- `filter_contacts_by_tags(uuid[], text, int, int)` — 025.
- `filter_contacts_by_phone_country(...)` — 062.
- `dashboard_overview(...)` — 059.

### 4.4 Operação
- `bump_conversation_on_inbound(uuid, text)` — grant **apenas** `service_role` (037).
- `claim_ai_reply_slot(uuid, integer)` — apenas `service_role` (031/044).
- `create_broadcast_with_recipients(...)` — apenas `service_role`.
- `acquire_broadcast_delivery_lease`, `renew_broadcast_delivery_lease`, `broadcast_delivery_in_flight` — `authenticated, service_role` (038).
- `replace_flow_nodes`, `replace_flow_graph` — `authenticated, service_role` (010/052).
- `list_timed_out_flow_runs(timestamptz, integer)` — apenas `service_role`.
- `merge_duplicate_contacts()`, `merge_duplicate_conversations()`, `record_webhook_failure(uuid, int)`, `recompute_broadcast_counts(uuid)`, `_bcast_bump(...)` — **`REVOKE` de `PUBLIC, anon, authenticated`; só `service_role`** (044). Bom controle.
- `storage_media_proxy_url(text)` — `IMMUTABLE`, `search_path = ''` (069).
- `normalize_storage_media_urls()` — trigger, `search_path = ''`.
- `touch_presence`, `handle_new_user`, `update_updated_at_column`, `increment_*_count`, `stamp_*_closed_at`, `enforce_*`.

### 4.5 Triggers notáveis
| Trigger | Tabela | Efeito |
|---|---|---|
| `on_auth_user_created` | `auth.users` | Cria `accounts` + `profiles` como `owner` (017) |
| `on_conversation_assigned` | `conversations` | Insere em `notifications` (`SECURITY DEFINER`, 027) |
| `enforce_profile_privilege_columns` | `profiles` | Bloqueia alteração de `account_role`/`account_id` por `authenticated` (055) |
| `enforce_conversation_assignee_membership` | `conversations` | Atribuído precisa ser membro (047) |
| `enforce_deal_pipeline_account` | `deals` | Pipeline e contato da mesma conta (068) |
| `enforce_account_identity_columns` | `whatsapp_config` | Coerência de identidade (047/067) |
| `broadcast_recipient_aggregate_trigger` | `broadcast_recipients` | Recalcula contadores do pai (003/005) |
| `normalize_storage_media_urls` | `messages`, `profiles`, `message_templates`, `flow_nodes` | Reescreve URL pública → proxy (069) |
| `set_updated_at` | 8 tabelas | `updated_at` |

---

## 5. Foreign keys e integridade

- Todas as FKs para `accounts(id)` usam `ON DELETE CASCADE` — apagar a conta apaga o domínio inteiro.
- `accounts.owner_user_id` usa `ON DELETE RESTRICT` — não se apaga um usuário que ainda é dono.
- `messages.conversation_id`, `contact_tags.contact_id`, `flow_nodes.flow_id`, `automation_steps.automation_id` usam `CASCADE`.
- `contact_id` em `automation_logs`, `flow_runs`, `notifications`, `ai_usage_log` usa `SET NULL` — preserva histórico quando o contato sai.
- `broadcast_recipients.contact_id` **não** tem `ON DELETE` explícito; a migração 004 trata o caso `SET NULL` `[VC]` (nome do arquivo: `004_contact_delete_set_null.sql`).

**Lacuna conhecida:** `conversations.assigned_agent_id` foi criado **sem FK** em 001. A integridade passou a ser garantida por trigger em 047, não por constraint. Isso significa que um `UPDATE` direto por `service_role` ainda pode gravar um UUID inexistente `[INF]`. Precisa de validação em teste.

---

## 6. Campos multi-tenant

Inventário completo das tabelas com `account_id NOT NULL` `[VC]`:

`contacts`, `tags`, `custom_fields`, `contact_notes`, `conversations`, `whatsapp_config`, `message_templates`, `pipelines`, `deals`, `broadcasts`, `automations`, `automation_logs`, `automation_pending_executions`, `flows`, `flow_runs` (migração 017) — mais, criadas já com a coluna: `accounts` (por definição), `profiles`, `account_invitations`, `member_presence`, `api_keys`, `notifications`, `webhook_endpoints`, `ai_configs`, `ai_knowledge_documents`, `ai_knowledge_chunks`, `ai_usage_log`, `quick_replies`, `pending_message_statuses`.

**Tabelas sem `account_id`:** `messages`, `message_reactions`, `contact_tags`, `contact_custom_values`, `pipeline_stages`, `broadcast_recipients`, `automation_steps`, `flow_nodes`, `flow_run_events`, `ai_knowledge_chunks` (tem, mas é desnormalizado).

Essas dependem do **pai** para tenancy, via `EXISTS` nas políticas. É uma decisão consistente, mas aumenta o custo de cada política e cria um ponto de falha: se a política do pai estiver errada, a filha herda o erro.

---

## 7. Entidades relacionadas a WhatsApp

| Entidade | Papel |
|---|---|
| `whatsapp_config` | Credenciais e identidade do número |
| `contacts.wa_user_id` | BSUID (identidade sem telefone) |
| `messages.message_id` | wamid da Meta |
| `messages.status` | espelho do status de entrega |
| `broadcast_recipients.whatsapp_message_id` | wamid por destinatário |
| `pending_message_statuses` | buffer de status fora de ordem |
| `message_templates.meta_template_id` | vínculo com o template aprovado na Meta |
| Storage `chat-media` | cópia durável de mídia recebida (Meta apaga em ~30 dias) |

---

## 8. Entidades relacionadas a IA

`ai_configs` (1:1 com conta), `ai_knowledge_documents` → `ai_knowledge_chunks` (FTS + `vector(1536)`), `ai_usage_log`, mais três colunas em `conversations` (`ai_autoreply_disabled`, `ai_handoff_summary`, `ai_reply_count`).

**Não há:** coleção de prompts versionados, tabela de feedback, avaliação de resposta, log de qual trecho foi usado na resposta, nem tabela de "documento aprovado".

---

## 9. Proposta de domínio hoteleiro (não implementada)

> Esta seção é **proposta**. Nada foi criado no banco.

### 9.1 Novas tabelas

```
departments            (id, account_id, key, name)            -- recepção, eventos, gerência
guest_profiles         (id, account_id, contact_id, doc_type, doc_last4, consent_at)
stay_references        (id, account_id, contact_id, reservation_code, checkin, checkout, source)
staff_shifts           (id, account_id, user_id, starts_at, ends_at, department)
knowledge_visibility   enum: guest | internal
knowledge_status       enum: draft | pending | approved | expired
hotel_documents        (id, account_id, category, title, storage_path, mime, size,
                        status, approved_by, approved_at, expires_at, visibility,
                        checksum, uploaded_by, created_at)
document_access_log    (id, account_id, document_id, user_id, action, at, ip_hash)
conversation_queue     (id, account_id, department, conversation_id, entered_at, sla_due_at)
```

### 9.2 Alterações em tabelas existentes

| Tabela | Alteração proposta | Motivo |
|---|---|---|
| `conversations` | `department`, `priority`, `sla_due_at`, `guest_language` | Fila de recepção e eventos |
| `messages` | `visibility` (`guest`/`internal`) | Nota interna hoje é só `content_type='text'`; falta sigilo |
| `ai_knowledge_documents` | `status`, `visibility`, `expires_at`, `approved_by`, `approved_at` | Ficha §7 |
| `contacts` | `is_guest`, `preferred_language`, `vip_notes` | Operação hoteleira |
| `profiles` | papel compatível com capacidade (nova tabela `role_capabilities`) | Ficha §5 |
| `whatsapp_config` | `provider` (`mock`/`meta_cloud`) | Ficha §6 |

### 9.3 Tabelas a desativar no MVP

`deals`, `pipeline_stages`, `pipelines`, `broadcasts`, `broadcast_recipients`, `automations`, `automation_steps`, `automation_logs`, `automation_pending_executions`.

**Não apagar no primeiro momento.** Desativar rotas e menus primeiro; remover depois de estabilizar. Apagar tabelas é irreversível e a ficha proíbe operação destrutiva.

---

## 10. Limitações desta auditoria

1. Não houve conexão com banco (local ou remoto). O esquema foi lido **nas migrações**, não no banco em execução. Divergência entre migração e banco real é possível `[PV]`.
2. Colunas marcadas `[PV]` não foram conferidas uma a uma.
3. Índices foram listados só quando aparecem explicitamente no SQL lido.
4. Não foi possível confirmar se as 68 migrações estão aplicadas em algum projeto Supabase. Ver `migration-map.md` §7.
