# Ficha 03 — Inbox Operativo Hoteleiro: implementação

**Data:** 2026-12-17
**Branch:** `dev` (sem commit, sem push, sem deploy)
**Base:** WACRM + Ficha 01 + Ficha 02
**Auditoria prévia:** `docs/radisson/ficha-03-inbox-audit.md`

## 1. Resultado

O Inbox existente foi adaptado, não reconstruído. Continuam a ser usados o
`ConversationList`, o `MessageThread`, o `MessageComposer`, os componentes de
mensagem, Realtime, contatos, notificações e a matriz de capacidades da Ficha
02. Foram acrescentadas as operações hoteleiras: fila por estado, atribuição,
transferência atómica, resolução com motivo, reabertura, notas internas,
prioridade explícita, auditoria e integração local do Mock Provider.

## 2. Arquivos

### Criados

**Migração**
- `supabase/migrations/076_hotel_inbox_operations.sql`

**Domínio / servidor**
- `src/lib/inbox/server.ts` — validação de UUID, verificação de capacidade por
  recurso e mapeamento de erros das RPC (`42501`→403, `P0002`→404,
  `40001`→409, validação→400).

**Rotas**
- `src/app/api/inbox/conversations/[id]/assign/route.ts`
- `src/app/api/inbox/conversations/[id]/transfer/route.ts`
- `src/app/api/inbox/conversations/[id]/status/route.ts`
- `src/app/api/inbox/conversations/[id]/priority/route.ts`
- `src/app/api/inbox/conversations/[id]/notes/route.ts` (`GET` e `POST`)
- `src/app/api/dev/mock/status/route.ts`
- `src/app/api/dev/mock/inbound/route.test.ts`

**UI**
- `src/hooks/use-conversation-notes.ts`
- `src/components/inbox/hotel-badges.tsx`
- `src/components/inbox/conversation-notes.tsx`
- `src/components/inbox/transfer-dialog.tsx`
- `src/components/inbox/resolve-dialog.tsx`

**Testes**
- `src/lib/whatsapp/mock-send.test.ts`

**Documentação**
- `docs/radisson/ficha-03-inbox-audit.md`
- este arquivo

### Modificados

- `supabase/migrations/076_hotel_inbox_operations.sql` (novo; nenhuma migração
  histórica foi alterada)
- `src/types/index.ts` — campos hoteleiros em `Conversation`, `Profile` e
  `ConversationNote`.
- `src/lib/hotel/types.ts`, `audit.ts`, `conversations.ts` — prioridade,
  ações auditadas e validação.
- `src/lib/inbox/conversations.ts` — `withHotelDefaults` e normalização.
- `src/lib/inbox/inbox-filters.ts` — filtros hoteleiros, prioridade,
  departamento, responsável, data, não lidas; `unassigned` passa a significar
  “não resolvida e sem responsável”.
- `src/app/(dashboard)/inbox/page.tsx` — notas, atualização otimista da
  conversa, deteção de alteração por outro utilizador, sheet de detalhes,
  indicador de ambiente de teste.
- `src/components/inbox/conversation-list.tsx` — chips de fila, filtros
  adicionais, indicadores de estado/departamento/responsável/prioridade.
- `src/components/inbox/message-thread.tsx` — ações por capacidade, resolução,
  reabertura, transferência, prioridade, notas no timeline, indicador de
  responsável e presença, diálogos.
- `src/components/inbox/contact-sidebar.tsx` — apenas dados hoteleiros,
  histórico e notas internas; removidos deals, tags e notas de contato do CRM.
- `src/components/inbox/message-composer.tsx` — aceita `canReply` hotelar e
  respeita a safe area inferior no telemóvel.
- `src/components/inbox/message-bubble.tsx` — badge `TESTE` para envios
  simulados.
- `src/lib/whatsapp/send-message.ts` — em modo mock todos os tipos usam o
  Mock Provider (nunca Meta) e devolvem `simulated: true`.
- `src/app/api/whatsapp/send/route.ts` — devolve `simulated`.
- `src/app/api/whatsapp/react/route.ts` — em modo mock não chama Meta.
- `src/app/api/dev/mock/inbound/route.ts` — sem fallback anónimo, valida o
  payload, exige sessão e `conversation.read`, reutiliza
  `normalizeMetaWebhook` e `processWebhook`.
- `messages/{pt,en,es,ko}.json` — namespace `InboxHotel`.
- `supabase/ci/hotel-rls-checks.sql` — secção 7 com operações do Inbox.
- `src/lib/security/rls-suite.test.ts` — cobertura das RPC do Inbox.
- `src/lib/inbox/inbox-filters.test.ts`, `src/lib/hotel/conversations.test.ts`
  — novos testes de domínio/filtros.
- `docs/radisson/implementation-status.md` — estado atualizado.

## 3. Componentes reutilizados

- Página e layout do Inbox, `ConversationList` e `MessageThread`.
- `MessageComposer`, `MessageBubble`, `MessageActions`, `TemplatePicker`,
  `MediaLightbox`, loader de mensagens antigas e reações.
- `useRealtime`, `usePresence`, `useAuth`, `can()` e a matriz
  `src/lib/hotel/capabilities.ts`.
- `profiles`, `member_presence`, `notifications` e `hotel_audit_events`.
- Normalizador de webhook e `processWebhook` existentes.
- `Sheet` e `Dialog` do sistema visual atual; nenhuma dependência nova.

## 4. Endpoints e RPC

| Endpoint | RPC | Capacidade no servidor |
|---|---|---|
| `POST /api/inbox/conversations/[id]/assign` | `assign_conversation` | `conversation.assign` (origem) |
| `POST /api/inbox/conversations/[id]/transfer` | `transfer_conversation` | `conversation.transfer` (origem e destino) |
| `POST /api/inbox/conversations/[id]/status` | `set_conversation_status` | `conversation.reply`, `conversation.resolve` ou `conversation.reopen` |
| `POST /api/inbox/conversations/[id]/priority` | `set_conversation_priority` | `conversation.reply` |
| `GET/POST /api/inbox/conversations/[id]/notes` | `GET` com RLS; `add_conversation_note` | `conversation.read` / `conversation.reply` |
| `GET /api/dev/mock/status` | — | `conversation.read`; 404 fora de desenvolvimento/mock |
| `POST /api/dev/mock/inbound` | — | `conversation.read`; 404 em produção ou com provider Meta |

Todas as rotas usam `requireCapability` + verificação de âmbito/departamento
com `hasCapability` antes de chamar a RPC. As RPC são `SECURITY DEFINER`,
bloqueiam a linha com `FOR UPDATE`, validam a conta do ator, usam
`p_expected_updated_at` para concorrência otimista (`40001`) e gravam a
auditoria na mesma transação. O browser nunca decide o ator nem o
`account_id`.

## 5. Permissões aplicadas

A matriz de `src/lib/hotel/capabilities.ts` (espelho de `has_capability` no
SQL) não foi duplicada nem substituída:

- **Admin:** todas as operações, incluindo transferência para qualquer
  departamento.
- **Supervisor:** atribuição, transferência, resolução, reabertura e notas em
  todos os departamentos; sem gestão de equipa/configuração global.
- **Eventos:** apenas no departamento `events`; não vê nem transfere conversas
  de receção.
- **Recepcionista:** lê e responde em `reception`; notas e prioridade no seu
  departamento; resolve no seu departamento; reabre apenas conversas
  atribuídas a si; transfere apenas dentro do seu âmbito (`reception`).
- **Consulta:** lê conversas e notas permitidas pela RLS; não envia mensagens,
  não cria notas, não muda estado, prioridade, responsável ou departamento.

**Decisão/limitação registada:** a matriz atual dá ao recepcionista
`conversation.assign = assigned`, pelo que ele **não** consegue atribuir uma
conversa livre a si próprio; apenas Admin, Supervisor e Eventos (no seu
departamento) podem atribuir conversas sem responsável. Isto segue a matriz
aprovada da Ficha 02; se o Radisson quiser que o recepcionista “assuma” a
fila livre, é necessário alterar a matriz (não foi alterada nesta ficha).

## 6. Migração 076

- Colunas em `conversations`: `priority` (CHECK `normal|high|urgent`),
  `resolved_at`, `resolved_by`, `resolution_reason`, `reopened_at`,
  `reopened_by`, com índice para fila/prioridade.
- Tabela `conversation_notes`: notas internas por conversa, apenas `SELECT`
  direto para `authenticated`; escrita exclusivamente via
  `add_conversation_note`; sem políticas de UPDATE/DELETE.
- RPC `assign_conversation`, `transfer_conversation`,
  `set_conversation_status`, `set_conversation_priority`,
  `add_conversation_note`.
- Transferência atualiza departamento, responsável, categoria, prioridade e
  nota na mesma transação; regista `conversation.transferred`,
  `conversation.department_changed` e `conversation.note_created`; notifica o
  responsável (trigger de 055) ou o equipa de destino quando não há
  responsável individual.
- Resolução grava motivo, ator e data; mantém o histórico; atualiza
  `hotel_status` e o `status` legado (trigger de 072 sincroniza). A
  capacidade é verificada antes do no-op de estado igual, para que um
  perfil Consulta nunca receba 200 de uma RPC de escrita.
- Reabertura regista `reopened_by`/`reopened_at` e não apaga o motivo
  histórico.
- `conversation_notes` adicionada à publicação `supabase_realtime`.
- `redeem_invitation` recriada (base 074) incluindo `conversation_notes` na
  proteção de conta vazia.
- Rollback manual documentado no cabeçalho da migração.

## 7. Mock Provider

- **Dupla proteção:** `MockWhatsAppProvider` recusa ser construído com
  `NODE_ENV=production`; `createWhatsAppProvider` também recusa; as rotas
  `/api/dev/mock/*` respondem 404 em produção, quando o mock não está
  permitido ou quando `WHATSAPP_PROVIDER` não é `mock`.
- **Saída:** `send-message.ts` resolve o provider uma vez; com `mock`, texto,
  template, mídia e interativo são persistidos na conversa e “enviados” pelo
  Mock Provider, sem chamar Meta, devolvendo `simulated: true`. A bolha mostra
  um badge `TESTE` e o Inbox mostra o banner
  `AMBIENTE DE TESTE — WHATSAPP SIMULADO`.
- **Entrada:** `POST /api/dev/mock/inbound` exige sessão e capacidade
  `conversation.read`; valida `from`, `text`, `name`, `wamid` e `timestamp`;
  recusa `account_id` de outra conta; reutiliza `normalizeMetaWebhook` e
  `processWebhook` (mesma persistência, idempotência e Realtime).
- Reações em modo mock deixam de chamar Meta; o registo local mantém-se.

## 8. UI por ambiente

Não foram capturadas capturas de ecrã neste ambiente; a UI foi validada por
typecheck/build e não por inspeção visual no browser. Descrição do que foi
implementado:

- **Desktop (≥1024px):** três zonas — lista com chips de fila e filtros
  adicionais; thread com header de estado/prioridade/transferência/
  atribuição/notas, timeline com notas internas distintas; painel lateral com
  contato, departamento, responsável, categoria, prioridade, estado,
  histórico e notas. O painel lateral continua oculto por breakpoint `lg` e
  pode ser recolhido.
- **Tablet:** abaixo de `lg` a lista e a conversa são vistas independentes;
  o botão de voltar regressa à lista; os detalhes abrem num `Sheet` lateral
  (`max-w-sm`/`md`) e o composer fica sempre acessível no fundo da conversa.
- **Smartphone:** uma única vista (lista ou conversa) em ecrã inteiro; header
  compacto com ícones de detalhes, notas, prioridade, estado, transferência e
  atribuição; filtros em chips com scroll horizontal contido; `Sheet` a
  largura total para detalhes; composer com `safe-area-inset-bottom`; sem
  dependência de hover; estados de loading, vazio, erro e offline são os
  existentes do Inbox, acrescidos dos toasts de conflito/atualização pela
  equipa.

## 9. Realtime e concorrência

- `conversations`/`messages` continuam no canal Realtime existente.
- `conversation_notes` tem subscrição própria por conversa para `INSERT`.
- Alterações de responsável, departamento, estado, categoria ou prioridade
  feitas por outro utilizador atualizam a conversa ativa e mostram
  “A conversa foi atualizada pela equipa.” quando são detetadas por Realtime.
- Todas as ações críticas enviam `expected_updated_at`; se outra pessoa mudou
  a conversa entretanto, a RPC devolve `40001`, a rota devolve 409 e a UI
  mostra o aviso de conflito e recarrega.
- Não foi implementado bloqueio exclusivo; a concorrência resolve-se por
  atualização condicional + auditoria.

## 10. SLA e prioridade

- Não existe motor de SLA nesta ficha e não foram inventados prazos. Ficam
  disponíveis os timestamps existentes (`last_inbound_at`, `last_reply_at`,
  `created_at`) e os novos (`resolved_at`, `reopened_at`) para a próxima
  ficha calcular tempo até primeira resposta, tempo desde a última resposta,
  espera do hóspede/equipa e atrasos segundo regras do hotel.
- A prioridade é explícita (`normal`, `high`, `urgent`), alterável por quem tem
  `conversation.reply` e auditada em `conversation.priority_changed`. Não é
  inferida do texto do hóspede.

## 11. Testes executados

| Comando | Resultado |
|---|---|
| `npm run lint` | 0 erros; avisos pré-existentes do repositório (os avisos novos desta ficha foram corrigidos) |
| `npm run typecheck` | ✅ |
| `npm test` | ✅ 189 ficheiros, 2105 testes passaram, 55 saltados |
| Build com env dummy da CI | ✅ `next build` |
| `npx supabase db reset --local` | ✅ 76/76 migrações aplicadas em base limpa |
| `npm run test:rls:sql` | ✅ todas as asserções verdes; 9 linhas revertidas por `ROLLBACK` |
| `npm run test:rls` | ✅ 55/55 testes passaram contra Postgres/PostgREST local |

Cobertura nova relevante:
- filtros hoteleiros (`mine`, `in_progress`, `waiting_guest`, `waiting_team`,
  `resolved`, departamento, categoria, responsável, prioridade, data, não
  lidas) e `hotelStatusOf`;
- prioridades explícitas e transições de estado;
- envio mock para texto, mídia e template sem chamar Meta, com
  `simulated: true`;
- rejeição das rotas de mock em produção e com provider Meta;
- RLS SQL/RPC: atribuição, prioridade, concorrência `40001`, notas internas,
  resolução/reabertura, transferência, auditoria, isolamento por papel e por
  conta (ver secção 12).

## 12. Verificação local da migração e RLS

Executado em 2026-12-17 com stack local de Supabase:

1. `npx supabase db reset --local` aplicou as 76 migrações numa base limpa,
   incluindo `076_hotel_inbox_operations.sql`.
2. `npm run test:rls:sql` passou todas as asserções (as 49 anteriores + as
   novas de atribuição, prioridade, concorrência `40001`, notas internas,
   resolução/reabertura, transferência, auditoria, isolamento por papel e
   por conta); o script terminou com `ROLLBACK` e 9 linhas revertidas.
3. `npm run test:rls` passou 55/55 testes, incluindo as novas verificações
   das RPC do Inbox.

A primeira execução encontrou um bypass real: `set_conversation_status`
retornava 200 para um viewer quando o estado já era `resolved`, porque o
no-op precedia a verificação de capacidade. A migração 076 foi corrigida para
verificar a capacidade antes do no-op; a base foi recriada e as duas suítes
passaram de novo.

## 13. Limitações conhecidas

- A suíte SQL/RLS não cobre Storage nem cada Route Handler individualmente;
  cobre as tabelas, funções e RPC desta ficha.
- Não há testes de browser/E2E nem capturas automáticas nesta ficha; a
  responsividade foi construída sobre o layout existente e validada por
  build/typecheck.
- O Mock Provider persiste mensagens simuladas na conversa, como pedido;
  em desenvolvimento é necessário não confundir esses dados com mensagens
  reais (o banner e o badge `TESTE` existem para isso).
- O recepcionista não pode atribuir conversas livres por causa do âmbito
  `assigned` da matriz atual (ver §5).
- O envio de template/mídia em modo mock passa pelo `sendText` do Mock
  Provider com o corpo textual de pré-visualização; não há simulação de
  entrega de mídia real (o Mock Provider não faz rede).
- A UI de filtros de tags/empresa do fork foi mantida; o painel lateral foi
  limpo de CRM.

## 14. Pendências para a próxima ficha

1. Definir com o Radisson se o recepcionista pode assumir conversas livres e,
   se sim, ajustar a matriz `conversation.assign` (TS + SQL).
2. Definir regras de SLA por departamento e implementar o motor com base nos
   timestamps já disponíveis.
3. Chatbot autónomo/RAG, documentos, dashboard analítico e integração Letsbook
   continuam fora do alcance desta ficha.
4. Rotas antigas ainda com `requireRole` fora do Inbox podem ser migradas para
   `requireCapability` numa etapa própria.
5. Adicionar testes de browser/E2E de responsividade e acessibilidade quando
   houver ambiente com stack local e browser.
