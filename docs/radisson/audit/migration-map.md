# Mapa de Migrações — Radisson Smart Reception

**Diretório:** `supabase/migrations/`
**Arquivos:** 68 `[VE]`
**Linhas:** 8 280 `[VE]`
**`CREATE POLICY` no histórico:** 165 `[VE]`
**Regra seguida:** nenhuma migração foi alterada, renomeada ou executada.

---

## 1. Como as migrações são aplicadas

- **Local / CI:** `supabase/config.toml` existe com um único propósito declarado — permitir que `.github/workflows/migrations.yml` suba um Postgres 17 descartável e reproduza todas as migrações em ordem. O cabeçalho do workflow explica que o "Supabase Preview" antigo nunca aplicou nada.
- **Produção:** não há script de aplicação automática no repositório. O operador aplica manualmente (`supabase db push` ou SQL editor).
- **Convenção:** cada arquivo é declarado idempotente. Usam `IF NOT EXISTS`, `DROP POLICY IF EXISTS` antes de `CREATE POLICY`, e `DO $$ … IF NOT EXISTS (SELECT 1 FROM pg_type …)` para enums.
- **Ordem:** numérica, três dígitos. Confirmada como única fonte de ordem `[VC]`.

---

## 2. Lacunas na numeração

`[VE]` Não existem os arquivos `050` e `056`.

| Faixa | Situação |
|---|---|
| 001–049 | 49 arquivos, contínuos |
| 051–055 | 5 arquivos |
| 057–070 | 14 arquivos |

**Interpretação possível:** arquivos removidos no upstream (por exemplo, migração descartada antes do merge) ou renumerados. **Não é possível confirmar sem consultar o histórico do upstream.** Risco prático: se algum ambiente já aplicou `050`/`056` e elas não estão aqui, o banco tem objetos que este repositório não conhece. Ver §7 e `security-report.md` SEC-12.

---

## 3. Inventário completo

Legenda de criticidade: **C** = crítica para tenancy/segurança; **A** = alta (feature central); **M** = média; **B** = baixa (cosmética/correção pontual).
Marcas: `[VC]` = conteúdo lido; `[N]` = descrição derivada do nome do arquivo, SQL não lido linha a linha.

| # | Arquivo | Crit. | Conteúdo | Verificação |
|---|---|---|---|---|
| 001 | `001_initial_schema.sql` | **C** | 16 tabelas base, RLS por `auth.uid() = user_id`, trigger `handle_new_user`, realtime em `messages`/`conversations` | `[VC]` |
| 002 | `002_pipelines_enhancements.sql` | M | Ajustes de pipelines | `[N]` |
| 003 | `003_broadcast_recipient_wamid.sql` | M | `whatsapp_message_id` em `broadcast_recipients` + trigger de agregação | `[VC parcial]` |
| 004 | `004_contact_delete_set_null.sql` | M | Troca CASCADE por SET NULL em histórico de contato | `[VC parcial]` |
| 005 | `005_broadcast_counts_incremental.sql` | M | Contadores incrementais de broadcast | `[N]` |
| 006 | `006_automations.sql` | A | `automations`, `automation_steps`, `automation_logs` + políticas | `[VC]` |
| 007 | `007_automations_increment_counter.sql` | B | Contador atômico de execução | `[VC parcial]` |
| 008 | `008_profile_avatars_storage.sql` | A | Bucket `avatars` (2 MB, 4 MIME) + políticas por usuário | `[VC]` |
| 009 | `009_message_actions.sql` | A | `message_reactions` + 4 políticas | `[VC]` |
| 010 | `010_flows.sql` | A | `flows`, `flow_nodes`, `flow_runs`, `flow_run_events`; amplia `content_type` para `interactive` | `[VC]` |
| 011 | `011_profile_beta_features.sql` | B | `profiles.beta_features TEXT[]` | `[VC parcial]` |
| 012 | `012_flows_increment_counter.sql` | B | Contador atômico de flow | `[N]` |
| 013 | `013_whatsapp_config_phone_number_id_unique.sql` | **C** | UNIQUE em `phone_number_id` — impede dois clientes receberem o mesmo webhook | `[VC parcial]` |
| 014 | `014_message_templates_meta_integration.sql` | A | Campos Meta em `message_templates` (198 linhas) | `[VC parcial]` |
| 015 | `015_whatsapp_config_registration.sql` | M | `registered_at`, `registered_phone` | `[VC parcial]` |
| 016 | `016_flow_media.sql` | A | Bucket `flow-media` (16 MB) + `node_type` `send_media` | `[VC]` |
| 017 | `017_account_sharing.sql` | **C** | **Migração central.** `accounts`, `account_invitations`, `account_role_enum`, `is_account_member`, `account_id` em 15 tabelas, backfill, 76 políticas reescritas, novo `handle_new_user` | `[VC]` |
| 018 | `018_account_member_rpcs.sql` | **C** | `set_member_role`, `remove_account_member`, `transfer_account_ownership` (283 linhas, 9 validações cada) | `[VC]` |
| 019 | `019_invitation_rpcs.sql` | **C** | `peek_invitation`, `redeem_invitation` (237 linhas) | `[VC]` |
| 020 | `020_account_sharing_followups.sql` | **C** | Correções da revisão; move `flow-media` para caminho `account-<id>` | `[VC parcial]` |
| 021 | `021_account_default_currency.sql` | B | Moeda padrão por conta (antes USD fixo) | `[VC parcial]` |
| 022 | `022_contact_phone_dedup.sql` | A | Unicidade de telefone; dedupe de contatos | `[VC parcial]` |
| 023 | `023_chat_media.sql` | A | Bucket `chat-media` (16 MB, MIME ampliado com áudio) | `[VC]` |
| 024 | `024_member_presence.sql` | M | `member_presence` + política | `[VC]` |
| 025 | `025_filter_contacts_by_tags.sql` | M | RPC `filter_contacts_by_tags`, deliberadamente `SECURITY INVOKER` (RLS faz o escopo) | `[VC]` |
| 026 | `026_api_keys.sql` | **C** | `api_keys` (hash SHA-256, escopos, prefixo) | `[VC]` |
| 027 | `027_notifications.sql` | A | `notifications` + trigger `notify_conversation_assigned` (`SECURITY DEFINER`) | `[VC]` |
| 028 | `028_webhook_endpoints.sql` | A | `webhook_endpoints` (URL, segredo, eventos) | `[VC]` |
| 029 | `029_ai_reply.sql` | A | `ai_configs` + colunas de IA em `conversations` | `[VC]` |
| 030 | `030_ai_knowledge.sql` | A | `ai_knowledge_documents` / `_chunks`, pgvector, RPCs FTS e semântica | `[VC]` |
| 031 | `031_ai_reply_slot_grant.sql` | B | Corrige grant que impedia o auto-reply de rodar | `[VC parcial]` |
| 032 | `032_fix_ai_knowledge_membership.sql` | **C** | Corrige GHSA-fg5p-2qc3-jmxr (H2): recria as duas RPCs de RAG como `SECURITY INVOKER`, fechando leitura cross-account da KB | `[VC]` |
| 033 | `033_ai_reply_polish.sql` | M | `ai_usage_log` | `[VC]` |
| 034 | `034_fix_profiles_update_rls.sql` | **C** | "lock down privilege columns" | `[N]` |
| 035 | `035_interactive_messages.sql` | A | `quick_replies`, `interactive_reply_id` | `[VC]` |
| 036 | `036_conversation_contact_dedup.sql` | A | Unicidade de conversa por contato | `[VC parcial]` |
| 037 | `037_webhook_broadcast_reliability.sql` | **C** | `bump_conversation_on_inbound`, índice único `(conversation_id, message_id)` — idempotência do webhook | `[VC parcial]` |
| 038 | `038_broadcast_resume.sql` | M | Lease de entrega de broadcast | `[VC parcial]` |
| 039 | `039_inbound_media_mirror.sql` | A | Espelhamento de mídia; `mirror_inbound_media`, `media_type` | `[VC parcial]` |
| 040 | `040_contact_business_scoped_user_id.sql` | A | `contacts.wa_user_id` (BSUID) + índices únicos | `[VC parcial]` |
| 041 | `041_fix_broadcast_contact_id_ambiguity.sql` | B | Desambigua `contact_id` | `[N]` |
| 042 | `042_message_failure_reason.sql` | M | `error_code`, `error_title`, `error_details` | `[VC parcial]` |
| 043 | `043_storage_scoped_select.sql` | **C** | Substitui políticas públicas de leitura por políticas por conta/uid | `[VC]` |
| 044 | `044_internal_definer_grants.sql` | **C** | `REVOKE ALL … FROM PUBLIC, anon, authenticated` em 6 funções internas | `[VC]` |
| 045 | `045_automation_wait_for_reply.sql` | M | Passo "esperar resposta" | `[VC parcial]` |
| 046 | `046_ai_openai_compatible.sql` | A | Provider `openai_compatible` + `base_url` | `[VC parcial]` |
| 047 | `047_account_membership_integrity.sql` | **C** | Triggers de coerência de membro/papel (375 linhas) | `[VC parcial]` |
| 048 | `048_quick_reply_content_matches_kind.sql` | B | Constraint de coerência | `[N]` |
| 049 | `049_broadcast_params_jsonb.sql` | B | `template_params JSONB` | `[VC parcial]` |
| **—** | **`050` não existe** | — | — | `[VE]` |
| 051 | `051_automation_pending_integrity.sql` | M | Integridade de execuções pendentes | `[N]` |
| 052 | `052_flow_run_integrity.sql` | **C** | `replace_flow_nodes` e `replace_flow_graph` com `auth.uid()` + `is_account_member`; integridade de run | `[VC]` |
| 053 | `053_ai_reply_integrity.sql` | M | Integridade de slots de IA | `[N]` |
| 054 | `054_webhook_status_integrity.sql` | A | `pending_message_statuses` (status fora de ordem) | `[VC]` |
| 055 | `055_authz_membership_holes.sql` | **C** | Remove `profiles_insert`; trigger `enforce_profile_privilege_columns`; reforça políticas de Storage | `[VC parcial]` |
| **—** | **`056` não existe** | — | — | `[VE]` |
| 057 | `057_message_templates_account_unique.sql` | M | Unicidade de template por conta | `[N]` |
| 058 | `058_engine_race_gaps.sql` | M | Correções de corrida nos motores | `[VC parcial]` |
| 059 | `059_dashboard_overview.sql` | M | RPC `dashboard_overview` (646 linhas) | `[VC parcial]` |
| 060 | `060_inbound_unsupported_reason.sql` | B | Motivo de mensagem não suportada | `[VC parcial]` |
| 061 | `061_leave_account.sql` | A | RPC `leave_account` (168 linhas) | `[VC parcial]` |
| 062 | `062_filter_contacts_by_phone_country.sql` | M | Filtro por país | `[N]` |
| 063 | `063_contact_referral_source.sql` | B | Origem Click-to-WhatsApp | `[VC parcial]` |
| 064 | `064_explicit_api_grants.sql` | **C** | Grants explícitos por tabela; revoga escrita ampla em `notifications`; default privileges | `[VC]` |
| 065 | `065_one_pending_wait_per_contact_step.sql` | B | Um `wait` pendente por contato/passo | `[N]` |
| 066 | `066_messages_agent_insert_only.sql` | **C** | `messages` só INSERT do próprio agente; revoga UPDATE/DELETE | `[VC]` |
| 067 | `067_whatsapp_config_identity_server_only.sql` | **C** | Revoga INSERT/UPDATE de `whatsapp_config` para `authenticated` | `[VC]` |
| 068 | `068_deals_same_account_pipeline.sql` | A | Trigger de coerência deals/pipeline/conta (513 linhas) | `[VC parcial]` |
| 069 | `069_private_storage_buckets.sql` | **C** | Torna 3 buckets privados; reescreve URLs para `/api/media`; triggers de normalização | `[VC]` |
| 070 | `070_whatsapp_config_app_secret_binding.sql` | **C** | `app_secret_binding` — amarra a config ao segredo Meta que assina | `[VC]` |

---

## 4. Migrações críticas (ler e entender antes de qualquer mudança)

### 4.1 `017_account_sharing.sql` — a fundação

É a migração que transforma o app de "um usuário = um dono" em "uma conta = N usuários". Ela:

1. cria `account_role_enum`, `accounts`, `account_invitations`;
2. cria `is_account_member` com `SECURITY DEFINER`;
3. adiciona `account_id` a 15 tabelas e faz backfill por `user_id → profiles.account_id`;
4. aplica `NOT NULL` em 17 colunas;
5. **faz um loop em `pg_policies` e dropa toda política das 26 tabelas envolvidas** antes de recriar;
6. troca `whatsapp_config UNIQUE(user_id)` por `UNIQUE(account_id)`;
7. substitui o trigger de signup.

O passo 5 é o mais delicado. Qualquer migração futura que rode um `DROP POLICY` amplo assim pode apagar políticas adicionadas depois. A 055, por exemplo, adiciona políticas de Storage que a 017 não conhece.

**Recomendação:** não escrever migrações hoteleiras com loops de `DROP` genéricos. Dropar política por nome, sempre.

### 4.2 `037_webhook_broadcast_reliability.sql` — idempotência

Introduz o índice único `(conversation_id, message_id)` e `bump_conversation_on_inbound`. É o que garante que uma reentrega da Meta não duplique mensagem, não incremente não-lido duas vezes e não dispare de novo flows, automações, IA e webhooks. **Não tocar nesse índice sem substituir o mecanismo.**

### 4.3 `043` + `069` — storage

- `043` trocou "todos leem" por "só a conta lê".
- `069` tornou os buckets privados de verdade e migrou URLs gravadas.

Juntas, mudaram o modelo de mídia de público para privado com URL assinada. **Esse é o alicerce para os documentos hoteleiros privados** (ficha §8). Reaproveitar, não refazer.

### 4.4 `044` + `064` + `066` + `067` — endurecimento

Quatro migrações pequenas, todas de segurança:

- `044` revogou execução pública de funções internas.
- `064` tornou grants explícitos e revogou `UPDATE` amplo em `notifications`.
- `066` fechou `messages` contra edição.
- `067` fechou `whatsapp_config` contra escrita do cliente.

Este é o "cinto de segurança" do repositório. **Qualquer migração hoteleira deve assumir que esses grants existem.** Em particular: `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES` para `authenticated` (064) significa que **a única barreira é RLS**. Uma tabela nova sem `ENABLE ROW LEVEL SECURITY` fica aberta.

### 4.5 `070` — binding de segredo

Adiciona `whatsapp_config.app_secret_binding` e é usada por `isSignedByAccountApp` para rejeitar webhook assinado por outro app Meta. É defesa em profundidade sobre a verificação HMAC. Relevante para a fase de provider: o mock não terá esse conceito.

### 4.6 `032` — correção de isolamento da KB `[VC]`

Corrige o GHSA-fg5p-2qc3-jmxr (classificado H2 pelo próprio projeto). O defeito: as duas RPCs de RAG da migração 030 eram `SECURITY DEFINER`, filtravam só o `p_account_id` recebido e eram concedidas a `authenticated` — qualquer usuário logado lia a KB de outra conta via PostgREST. A correção recria as funções como **`SECURITY INVOKER`**, com o corpo idêntico, deixando a RLS de `ai_knowledge_chunks` fazer o escopo. O `service_role` (bot de auto-reply) continua funcionando.

**Atenção:** o cabeçalho do arquivo diz explicitamente *"This migration was not run against a live database"*. O código-fonte está correto; a aplicação no banco é que não pode ser confirmada nesta auditoria `[PV]`.

---

## 5. Dependências entre migrações

```
001 ──► todas
   └─► 017 (adiciona account_id a tudo que 001 criou)
        └─► 018 (RPCs dependem de is_account_member)
        └─► 019 (idem)
        └─► 020 (depende de 017 + 016 para bucket)
        └─► 026, 027, 028, 029, 030, 035 (todas usam account_id e is_account_member)
             └─► 044 (grants dependem dos nomes das funções de 029/030)
        └─► 055 (mexe em políticas de 017 + 043)
        └─► 064 (grants globais — precisa rodar depois de todas as tabelas existirem)
             └─► 066, 067 (revogações pontuais por cima de 064)

016 ──► 020 ──► 043 ──► 069   (cadeia de storage)
013 ──► 070                   (identidade de número + binding)
003 ──► 005 ──► 038 ──► 049   (cadeia de broadcast)
```

**Ordem obrigatória:** `001 < 017 < 018/019 < 026–035 < 043 < 055 < 064 < 066/067/069/070`.
Rodar `064` antes de `043`, por exemplo, concederia acesso amplo a `storage.objects` sem as políticas. O `GRANT ALL ON ALL TABLES` de 064 **não** inclui `storage.objects` (schema diferente) `[INF]`, mas o ponto vale como disciplina.

---

## 6. Migrações que devem ser conservadas sem alteração

Todas as 68. Mas estas cinco são especialmente sensíveis e **não devem ser editadas nem consolidadas**:

1. `017_account_sharing.sql`
2. `037_webhook_broadcast_reliability.sql`
3. `043_storage_scoped_select.sql`
4. `064_explicit_api_grants.sql`
5. `069_private_storage_buckets.sql`

Motivo: consolidar migrações antigas quebra o replay do CI e cria divergência entre ambientes que já aplicaram e ambientes novos.

---

## 7. Estado de aplicação — bloqueio

`[PV]` **Não foi possível verificar quais migrações estão aplicadas.**

- Não há `.env.local`, nem `NEXT_PUBLIC_SUPABASE_URL`, nesta máquina `[VE]`.
- Nenhuma conexão com Supabase local ou remoto foi feita (a ficha proíbe).
- `supabase` CLI não foi executado.

Para confirmar em fase futura, com autorização:

```bash
supabase migration list --linked     # lista local vs remoto
```

Sem isso, qualquer afirmação sobre "o banco está no estado X" seria invenção.

---

## 8. Proposta de migrações hoteleiras

> Proposta. Nada foi criado.
>
> **Atualização 2026-12-14:** a ordem **071 já foi usada** por `071_credential_column_grants.sql` (SEC-04, grants por coluna em `whatsapp_config` e `ai_configs`). O bloco hoteleiro abaixo começa em **072**: leia cada número da tabela **+1**.

| Ordem | Arquivo sugerido | Objetivo | Depende de | Reversível? |
|---|---|---|---|---|
| 071 | `071_hotel_capabilities.sql` | `role_capabilities`, `has_capability()`, `profiles.departments` | 017, 055 | Sim (DROP) |
| 072 | `072_conversation_domain.sql` | `department`, `priority`, `sla_due_at`, `guest_language` em `conversations` | 071 | Sim |
| 073 | `073_conversation_transfers.sql` | `conversation_transfers` (de, para, motivo, autor, data) + trigger | 072 | Sim |
| 074 | `074_conversation_resolutions.sql` | `conversation_resolutions` (motivo, autor, data) | 072 | Sim |
| 075 | `075_knowledge_lifecycle.sql` | `status`, `visibility`, `expires_at`, `approved_by/at` em `ai_knowledge_documents` | 030 | Sim |
| 076 | `076_knowledge_approved_only.sql` | RPCs de match filtram `status='approved' AND visibility='guest'` | 075 | Sim |
| 077 | `077_hotel_documents.sql` | `hotel_documents`, `document_access_log` | 069, 075 | Sim |
| 078 | `078_message_visibility.sql` | `messages.visibility` (`guest`/`internal`) + política | 017, 066 | **Não trivial** — exige reescrever `messages_select` |
| 079 | `079_guest_domain.sql` | `guest_profiles`, `stay_references` | 071 | Sim |
| 080 | `080_whatsapp_provider.sql` | `whatsapp_config.provider` + `provider_metadata JSONB` | 070 | Sim |
| 081 | `081_hotel_roles_backfill.sql` | Mapeia `owner→admin`, `admin→supervisor`, `agent→recepcionista`, `viewer→consulta` | 071 | **Não** — guardar snapshot antes |
| 082 | `082_retire_crm_tables.sql` | Desativa (não apaga) `deals`, `pipelines`, `broadcasts`, `automations` | 081 | Sim, até o drop |

### Regras para essas migrações

1. **Nunca** `DROP POLICY` genérico em loop.
2. **Sempre** `ENABLE ROW LEVEL SECURITY` na mesma migração que cria a tabela. `064` já deu `GRANT` amplo a `authenticated`; tabela nova sem RLS nasce aberta.
3. **Sempre** `REVOKE ALL … FROM PUBLIC, anon, authenticated` em função nova, e conceder só a quem precisa.
4. `SECURITY DEFINER` sempre com `SET search_path = public` (ou `''`) e `OWNER TO postgres`.
5. Migração de papel (`081`) roda em transação única, com contagem de linhas antes e depois.
6. Nenhuma migração hoteleira deve rodar em produção sem passagem prévia pelo workflow `migrations.yml`.

---

## 9. Notas sobre o workflow de migrações

`[VC]` `.github/workflows/migrations.yml`:

- Dispara em `pull_request`/`push` só quando `supabase/**` muda.
- Sobe Postgres limpo com a CLI.
- O cabeçalho avisa: "GitHub leaves a required check that never ran stuck as 'expected'" — ou seja, **não marcar como required sem remover o filtro de `paths`**.

`[PV]` O resultado da última execução desse workflow não foi observado. Não é possível afirmar que as 68 migrações aplicam sem erro.
