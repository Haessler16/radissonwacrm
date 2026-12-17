# Estado da implementação — Fichas 02, 03 e 04B

**Data:** 2026-12-17
**Branch:** `dev` (sem commit, sem push, sem deploy)

## 0. Ficha 04B — gestão da base de conhecimento (mais recente)

**Estado:** implementada e verificada; UI inspecionada no navegador local (desktop/tablet/móvel) — ver `docs/radisson/ficha-04b-browser-testing.md`.

- Auditoria: `docs/radisson/ficha-04b-audit.md`.
- Implementação: `docs/radisson/ficha-04b-implementation.md`.
- Migração nova: `077_hotel_knowledge_lifecycle.sql` (nenhuma histórica
  editada).
- Entregue: estados `rejected`/`archived`, audiência `both`, versão/família,
  separação autor/aprovador, RPCs auditadas com escrita direta revogada,
  filtros RAG de conta/estado/vigência/audiência/idioma/departamento/versão,
  `ai_knowledge_uses`, resposta sem evidência + handoff, tela `/knowledge`,
  importação JSON com preview, seed de 7 rascunhos do Radisson.
- Verificação real (2026-12-17): lint 0 erros/33 avisos; typecheck OK;
  `npm test` 192 ficheiros passaram + 1 saltado (2143 testes passaram, 56
  saltados); `npx supabase db reset --local` 77/77 migrações;
  `npm run test:rls:sql` passou com novas asserções 04B; `npm run test:rls` 66/66 (inclui casos de conhecimento: autoaprovação, versionamento, identidade de importação e `ai_knowledge_uses`); `npm run build` exit 0.
- Teste de navegador executado em 2026-12-17: `docs/radisson/ficha-04b-browser-testing.md` (listado, filtros, formulário, aprovação, rejeição, histórico, importação, estados de carga/erro/vazio e responsividade).
- Pendências do hotel: confirmar dados do seed (café, estacionamento, RHC14,
  feijoada, faixas etárias) antes de aprovar/publicar.

## 1. Ficha 03 — estado anterior (mantido)

**Verificação à época:** `npm run lint` (0 erros), `npm run typecheck`,
`npm test` (189 ficheiros / 2105 testes passaram, 55 saltados), `next build`,
`npx supabase db reset --local` (76/76 migrações), `npm run test:rls:sql` e
`npm run test:rls` (55/55).

## 2. Ficha 03 — critérios de aceitação

| # | Critério | Estado |
|---|---|---|
| 1 | Inbox existente conserva funcionalidades | ✅ componentes e fluxos reutilizados |
| 2 | Interface adaptada ao domínio hoteleiro | ⚠️ implementada/compilada; sem inspeção visual/browser nesta ficha |
| 3 | Filtros refletem estados e departamentos reais | ✅ testes de domínio |
| 4 | Atribuir e transferir conversa | ✅ rotas + RPC + UI |
| 5 | Resolver e reabrir | ✅ motivo, ator, data e auditoria |
| 6 | Notas internas não enviadas ao hóspede | ✅ tabela separada + teste RLS/RPC |
| 7 | Mock Provider funciona desde o Inbox | ✅ envio simulado + banner + badge |
| 8 | Simular mensagens entrantes localmente | ✅ `POST /api/dev/mock/inbound` |
| 9 | Sem via para ativar Mock em produção | ✅ construtor + fábrica + rotas 404 |
| 10 | Ações críticas respeitam capacidades/âmbito | ✅ `requireCapability` + `hasCapability` + RPC |
| 11 | Eventos importantes auditados | ✅ `hotel_audit_events` nas RPC |
| 12 | Realtime mantém utilizadores sincronizados | ✅ canais existentes + `conversation_notes`; conflito 409 |
| 13 | Interface desktop, tablet e móvel | ⚠️ implementada sobre o layout existente; não testada em browser |
| 14 | Testes relevantes passam | ✅ lint, typecheck, 2105 testes, build, SQL RLS e suíte RLS 55/55 |
| 15 | Documentação reflete o resultado real | ✅ este ficheiro + `ficha-03-inbox-implementation.md` |

## 3. Ficha 03 — arquivos principais

**Novos**
- `supabase/migrations/076_hotel_inbox_operations.sql`
- `src/lib/inbox/server.ts`
- `src/app/api/inbox/conversations/[id]/{assign,transfer,status,priority,notes}/route.ts`
- `src/app/api/dev/mock/status/route.ts`
- `src/hooks/use-conversation-notes.ts`
- `src/components/inbox/{hotel-badges,conversation-notes,transfer-dialog,resolve-dialog}.tsx`
- `src/app/api/dev/mock/inbound/route.test.ts`
- `src/lib/whatsapp/mock-send.test.ts`
- `docs/radisson/ficha-03-inbox-audit.md`
- `docs/radisson/ficha-03-inbox-implementation.md`

**Modificados**
- Migração nova 076; nenhuma migração histórica alterada.
- `src/types/index.ts`, `src/lib/hotel/{types,audit,conversations}.ts`,
  `src/lib/inbox/{conversations,inbox-filters}.ts`.
- `src/app/(dashboard)/inbox/page.tsx`,
  `src/components/inbox/{conversation-list,message-thread,contact-sidebar,message-composer,message-bubble}.tsx`.
- `src/lib/whatsapp/send-message.ts`,
  `src/app/api/whatsapp/{send,react}/route.ts`,
  `src/app/api/dev/mock/inbound/route.ts`.
- `messages/{pt,en,es,ko}.json` (namespace `InboxHotel`).
- `supabase/ci/hotel-rls-checks.sql`, `src/lib/security/rls-suite.test.ts`,
  `src/lib/inbox/inbox-filters.test.ts`, `src/lib/hotel/conversations.test.ts`.

## 4. Ficha 02 — estado anterior (mantido)

A fundação da Ficha 02 continua válida: `role_capabilities` + `has_capability`,
`profiles.hotel_role/departments`, `has_capability`, `my_capabilities`,
`effective_capabilities`, `conversations.department/category/hotel_status` +
trigger, metadados de conhecimento/RAG, `hotel_documents`, `hotel_audit_events`,
bucket privado `hotel-documents`, provider WhatsApp abstrato e Mock Provider.
As telas de conhecimento e documentos continuam em modo fundação.

## 5. Migrações

| Arquivo | Conteúdo | Reversível |
|---|---|---|
| 072 | `role_capabilities` + seed, `has_capability`; colunas hoteleiras; RLS; `hotel_audit_events` | Sim |
| 073 | `hotel_documents`, `document_access_log`, bucket privado | Sim |
| 074 | `redeem_invitation` com tabelas hoteleiras | Sim |
| 075 | `hotel_documents.guest_personal` restrito à supervisão de conta | Sim |
| 076 | Prioridade, resolução/reabertura, `conversation_notes`, RPCs atómicas do Inbox, auditoria, Realtime e `redeem_invitation` atualizada | Sim (rollback no cabeçalho da migração) |
| 077 | Conhecimento 04B: estados/audiência, versão/família, RPCs de ciclo de vida auditadas, escrita direta revogada, RAG com filtros e fontes, `ai_knowledge_uses`, `redeem_invitation` atualizada | Sim (rollback no cabeçalho) |

## 6. Testes executados (offline / build — Ficha 03)

- `npm run lint` — 0 erros; restam avisos pré-existentes do repositório.
- `npm run typecheck` — passou.
- `npm test` — 189 ficheiros, 2105 testes passaram, 55 saltados.
- `npm run build` com env dummy da CI — passou (59 páginas geradas; rotas
  `/api/inbox/conversations/[id]/*` e `/api/dev/mock/*` incluídas).

Testes novos:
- filtros hoteleiros e prioridade/transições de estado;
- envio mock em texto, mídia e template sem chamar Meta, com `simulated: true`;
- rejeição das rotas mock em produção e com provider Meta;
- envio mock, idempotência e normalização de entrada já cobertos em
  `providers.test.ts`.

## 7. Verificação local (migração 076 e RLS — Ficha 03)

Executado em 2026-12-17:

- `npx supabase db reset --local` — 76/76 migrações aplicadas em base limpa.
- `npm run test:rls:sql` — passou; asserções antigas + novas de atribuição,
  prioridade, concorrência `40001`, notas internas, resolução/reapertura,
  transferência, auditoria, isolamento por papel e por conta; terminou com
  `ROLLBACK` e 9 linhas revertidas.
- `npm run test:rls` — 55/55 testes passaram contra Postgres/PostgREST local.

A primeira execução detetou que `set_conversation_status` respondia 200 a um
viewer quando o estado já era `resolved` (o no-op precedia a capacidade).
Corrigido na migração 076 (capacidade antes do no-op); base recriada e ambas
as suítes verdes de novo.

## 8. Decisões e limitações conhecidas

- **Atribuição pelo recepcionista:** a matriz da Ficha 02 concede
  `conversation.assign = assigned`; por isso o recepcionista não atribui uma
  conversa livre. Admin, Supervisor e Eventos (no seu departamento) podem
  fazê-lo. Se o Radisson quiser que o recepcionista assuma a fila livre, é
  necessário alterar a matriz (TS + SQL).
- **Notas internas:** são por conversa (`conversation_notes`), nunca passam
  pelo envio de WhatsApp e não têm UPDATE/DELETE direto.
- **Concorrência:** atualização condicional por `expected_updated_at` +
  aviso/recarga (409); sem bloqueio exclusivo.
- **SLA:** não implementado; não foram inventados prazos. Ficam disponíveis
  timestamps para a próxima ficha.
- **Mock:** dupla proteção de produção; a UI mostra banner e badge `TESTE`.
  Em modo mock não há chamada a Meta para envio nem reação.
- **UI:** não houve capturas nem teste de browser/E2E nesta ficha; a
  responsividade foi construída sobre o layout existente e validada por
  build/typecheck.

## 9. Pendências para próximas fichas

1. Confirmar com o Radisson a regra de atribuição da fila livre pelo
   recepcionista (matriz `conversation.assign`).
2. Definir regras de SLA por departamento e implementar o motor com os
   timestamps já disponíveis.
3. Chatbot autónomo/RAG, upload completo de documentos, dashboard analítico,
   integração Letsbook, MCP e número real do hotel continuam fora do alcance.
4. Migrar rotas antigas fora do Inbox de `requireRole` para
   `requireCapability` numa etapa própria.
5. Testes de browser/E2E de responsividade e acessibilidade quando houver
   stack local + browser disponíveis.

## 10. Comandos

```bash
npm run lint
npm run typecheck
npm test
npm run test:rls      # requer stack local
npm run test:rls:sql  # requer base local limpa com 076 aplicada
NEXT_PUBLIC_SUPABASE_URL=https://ci.example.supabase.co \
NEXT_PUBLIC_SUPABASE_ANON_KEY=ci-dummy-anon-key \
ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
META_APP_SECRET=ci-dummy-meta-secret \
npm run build
npx supabase start -x studio && npx supabase db reset --local
```
