# Ficha 03 — Auditoria previa do Inbox

**Data:** 2026-12-17
**Branch:** `dev`
**Base:** WACRM + Ficha 01 + Ficha 02 (migrações 001–075)

Este documento registra o estado real do Inbox antes de qualquer alteração da
Ficha 03. Nenhuma rota, coluna ou função foi inventada.

## 1. Arquitetura atual do Inbox

```text
src/app/(dashboard)/inbox/page.tsx            (client, estado da tela)
  ├── ConversationList  (lista, filtros, busca, tags/empresa)
  ├── MessageThread     (header, histórico, composer, assign/status)
  ├── ContactSidebar    (contato, tags, negócios, notas de contato)
  └── NewConversationDialog

Dados:
  Supabase browser client (RLS) para leitura e writes antigos
  Realtime: useRealtime (messages + conversations)
  Presença: usePresence (member_presence)
```

### 1.1 Como carrega uma conversa
- `ConversationList` faz `select CONVERSATION_SELECT` em `conversations`
  (inclui `contact` e `contact_tags(tags(*))`), ordenado por
  `last_message_at`. A RLS da 072 filtra por `conversation.read` e
  departamento.
- `handleSelectConversation` guarda a conversa na página e abre
  `/inbox?c=<id>`.
- `MessageThread` carrega até 200 mensagens de `messages` por
  `conversation_id`, com paginação para trás e marca `unread_count = 0`
  quando a conversa está aberta.

### 1.2 Como envia mensagem
- `MessageThread` → `POST /api/whatsapp/send` (texto, mídia, template,
  interativo) → `src/lib/whatsapp/send-message.ts`.
- O send core resolve provider via `getWhatsAppProvider()`.
  **Gap:** só o texto usa o provider; template/mídia/interativo ainda chamam
  `meta-api.ts` diretamente.
- Persistência em `messages`, atualização de `last_message_text` /
  `last_message_at` em `conversations`.

### 1.3 Como recebe mensagem
- `POST /api/whatsapp/webhook` valida assinatura HMAC, responde 200 e
  processa em `after()` com `processWebhook` → `processMessage`:
  contato → conversa → insert idempotente em `messages` → bump de não lidas
  → reabertura de conversa fechada → flows/automações/IA/webhooks.
- Existe `POST /api/dev/mock/inbound` já criada, porém:
  - aceita chamada sem sessão informando `accountId` no corpo;
  - não valida payload nem reutiliza o normalizador do provider.

### 1.4 Como atualiza estado e responsável
- `MessageThread` grava direto em `conversations` pelo browser:
  - `update({ status })` no dropdown de status legado;
  - `update({ assigned_agent_id })` no dropdown de atribuição.
- Não há rota de servidor, RPC, concorrência otimista nem auditoria.
- A trigger `notify_conversation_assigned` (055) já cria notificação ao
  responsável quando `assigned_agent_id` muda.
- A trigger `sync_hotel_conversation_status` (072) sincroniza
  `conversations.status` ↔ `hotel_status`.

### 1.5 Realtime e presença
- `useRealtime` assina `messages` e `conversations` (INSERT/UPDATE) e
  atualiza lista e thread ativa. Reconexão e visibilidade forçam refetch.
- `usePresence` lê `member_presence` e assina mudanças; `PresenceDot`
  aparece no dropdown de atribuição.
- Não há assinatura de notas internas nem aviso de alteração concorrente.

### 1.6 Departamento
- `profiles.departments` e `conversations.department` existem desde 072.
- A RLS de conversas/mensagens usa `has_capability(... p_department)`.
- O Inbox não exibe departamento nem categoria, e não há ação de
  transferência.

## 2. Componentes reutilizáveis

| Componente | Uso na Ficha 03 |
|---|---|
| `ConversationList` | mantido; ganha filtros/indicadores hoteleiros |
| `MessageThread` | mantido; ganha ações hoteleiras, notas, transferência |
| `ContactSidebar` | mantido; simplificado para dados hoteleiros |
| `MessageComposer`, `MessageBubble`, `MessageActions` | mantidos |
| `useRealtime`, `usePresence`, `PresenceDot` | reutilizados |
| `Dialog`, `Sheet`, `DropdownMenu`, `Badge` | reutilizados para modais/drawers |
| `src/lib/hotel/{capabilities,conversations,categories,departments,audit}.ts` | reutilizados |

## 3. Endpoints existentes relevantes

| Rota | Papel atual |
|---|---|
| `POST /api/whatsapp/send` | envio; já usa `requireCapability('conversation.reply')` |
| `POST /api/whatsapp/react` | reação; já usa `requireCapability('conversation.reply')` |
| `POST /api/ai/autoreply/[conversationId]` | pausar/retomar IA; já usa capability |
| `POST /api/dev/mock/inbound` | simulação inbound; precisa endurecer |
| `POST /api/whatsapp/webhook` | recepção Meta |
| `/api/v1/conversations*` | API pública existente, não alterada |

Não existem endpoints de: atribuição, transferência, mudança de status
hoteleiro, prioridade, resolução/reaplicação com motivo, notas internas,
status do provider mock.

## 4. Permissões atuais por operação

| Operação | Hoje | Problema |
|---|---|---|
| Ler conversa/mensagem | RLS `conversation.read` | OK |
| Responder | RLS + `requireCapability('conversation.reply')` | OK |
| Atribuir | update direto browser + RLS `conversation.assign` | sem auditoria, sem validação de departamento do responsável, sem concorrência |
| Transferir | inexistente | falta |
| Resolver/reabrir | update direto de `status` legado | sem capability específica, sem motivo, sem auditoria |
| Prioridade | inexistente | falta modelo explícito |
| Notas internas | `contact_notes` por contato | não é por conversa, aparece fora do histórico, sem auditoria |
| Mock inbound | rota dev com bypass de sessão | risco de personificação |
| Mock outbound | só texto usa provider | mídia/template/interativo ainda falam com Meta |

## 5. Diferenças entre Ficha 02 e implementação real

1. **Ficha 02 previa RLS por capacidade** — está aplicada para tabelas, mas o
   Inbox ainda grava status/atribuição direto pelo browser, fora de RPC.
2. **Ficha 02 previa `hotel_audit_events`** — tabela, RLS e builder existem;
   nenhum call site gravava eventos.
3. **Ficha 02 previa notas internas** — só existe `contact_notes` (contato).
4. **Ficha 02 previa prioridade/SLA** — não existe coluna de prioridade nem
   motor de SLA; a Ficha 03 pede apenas preparar a arquitetura e não inventar
   prazos.
5. **Ficha 02 previa Mock ligado ao Inbox** — provider existe; rota de dev
   existe mas insegura e envio não cobre todos os tipos.
6. **Ficha 02 previa cinco papéis** — matriz TS/SQL está alinhada; a UI do
   Inbox ainda usa `useCan('send-messages')` (papel legado) em alguns pontos.

## 6. Arquivos que precisam mudar

**Novos**
- `supabase/migrations/076_hotel_inbox_operations.sql`
- `src/app/api/inbox/conversations/[id]/{assign,transfer,status,priority,notes}/route.ts`
- `src/app/api/dev/mock/status/route.ts`
- `src/hooks/use-conversation-notes.ts`
- `src/components/inbox/{transfer-dialog,resolve-dialog,conversation-notes,hotel-badges}.tsx`
- `src/lib/inbox/hotel-labels.ts` (ou helpers puros)
- testes de domínio/filtros/rotas/mock
- `docs/radisson/ficha-03-inbox-implementation.md`

**Modificados**
- `src/types/index.ts` — campos hoteleiros de conversa + nota interna.
- `src/lib/inbox/conversations.ts` — normalização dos campos novos.
- `src/lib/inbox/inbox-filters.ts` — filtros hoteleiros + testes.
- `src/lib/hotel/{types,audit,conversations}.ts` — prioridade, ações de
  auditoria, rótulos.
- `src/app/(dashboard)/inbox/page.tsx` — notas, atualização de conversa,
  banner mock, sheet mobile.
- `src/components/inbox/{conversation-list,message-thread,contact-sidebar,message-bubble}.tsx`
- `src/app/api/dev/mock/inbound/route.ts`
- `src/app/api/whatsapp/react/route.ts`
- `src/lib/whatsapp/send-message.ts`
- `messages/{pt,en,es,ko}.json`
- `docs/radisson/implementation-status.md`
- `supabase/ci/hotel-rls-checks.sql` + `src/lib/security/rls-suite.test.ts`

## 7. Migração necessária

Uma única migração nova, `076_hotel_inbox_operations.sql`:
- `conversations.priority`, `resolved_at/by`, `resolution_reason`,
  `reopened_at/by` (com CHECKs).
- tabela `conversation_notes` (por conversa, autor, insert-only; leitura por
  RLS `conversation.read`; escrita somente via RPC).
- RPCs `SECURITY DEFINER` com `auth.uid()`:
  - `assign_conversation`
  - `transfer_conversation`
  - `set_conversation_status`
  - `set_conversation_priority`
  - `add_conversation_note`
- auditoria em `hotel_audit_events` dentro da mesma transação da RPC.
- notificação ao responsável (trigger 055 existente) ou ao time de destino.
- `conversation_notes` adicionada à publicação Realtime e ao
  `redeem_invitation` (teste de migração exige listar toda tabela com
  `account_id`).

## 8. Riscos e decisões

- **Concorrência:** toda RPC recebe `expected_updated_at`; se a linha mudou,
  devolve `40001` e a UI pede atualização em vez de sobrescrever.
- **Transferência para departamento sem permissão:** a RPC exige
  `conversation.transfer` no departamento de origem e no de destino.
- **Responsável sem acesso ao departamento:** rejeitado na RPC via
  `profiles.departments` (ou `management`).
- **Eventos:** continua limitado ao departamento `events`; não recebe
  administração global.
- **Consulta (viewer):** lê e recebe Realtime, sem ações de escrita.
- **Prioridade:** explícita (`normal`/`high`/`urgent`); nenhuma inferência por
  texto do hóspede.
- **SLA:** não implementado; só há timestamps existentes (`created_at`,
  `last_inbound_at`, `last_reply_at`, `resolved_at`) para uma ficha futura.
- **Mock em produção:** negado em três pontos (constructor do provider,
  `createWhatsAppProvider`, rotas dev `404` em produção).
- **Notas internas:** nunca passam por `/api/whatsapp/send`; não há update nem
  delete no banco para usuário autenticado.
