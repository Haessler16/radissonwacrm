# Estado da implementação — Ficha 02

**Data:** 2026-12-14
**Branch:** `dev` (sem commit, sem push)
**Verificação:** `tsc --noEmit`, `eslint`, `vitest run` e `next build` foram
executados; as migrações rodaram em base local limpa (`supabase db reset`).

## 1. Critérios de aceitação

| # | Critério | Estado |
|---|---|---|
| 1 | Arquitetura documentada | ✅ `architecture.md` |
| 2 | Cinco papéis definidos | ✅ TS + `profiles.hotel_role` |
| 3 | Permissões implementadas e testadas | ✅ RLS + 56 testes de domínio; rotas antigas ainda com `requireRole` |
| 4 | Eventos com escopo limitado | ✅ provado no banco (lê 1 de 2 conversas, 0 de auditoria) |
| 5 | Categorias hoteleiras | ✅ 15 categorias + CHECK |
| 6 | Estados mapeados | ✅ `hotel_status` + trigger nos dois sentidos |
| 7 | Conhecimento com metadados e estados | ✅ colunas, RLS, filtro no RAG |
| 8 | Abstração de WhatsApp funcional | ✅ contrato, mock, wrapper Meta |
| 9 | Mock funciona localmente | ✅ testado; **não** ligado ao inbox (falta rota de dev) |
| 10 | Meta isolado, sem número real | ✅ nenhum número configurado |
| 11 | RLS atualizada e testada | ✅ suíte `npm run test:rls`, 30 testes, duas execuções verdes (ver `rls-testing.md`) |
| 12 | Eventos de auditoria | ⚠️ tabela, RLS e construtor prontos; call sites pendentes |
| 13 | Navegação adaptada | ✅ menu pt-BR por permissão; telas de conhecimento e documentos em modo fundação |
| 14 | Documentos de arquitetura atualizados | ✅ este diretório |
| 15 | Migrações aplicam em base limpa | ✅ 074/074 aplicadas em `db reset` |
| 16 | Lint, typecheck e testes | ✅ (ver §5) |
| 17 | Sem vulnerabilidade crítica nova | ✅ nenhuma aberta; pendências em §6 |

## 2. Arquivos criados

**Domínio**
- `src/lib/hotel/types.ts`
- `src/lib/hotel/capabilities.ts`
- `src/lib/hotel/departments.ts`
- `src/lib/hotel/categories.ts`
- `src/lib/hotel/conversations.ts`
- `src/lib/hotel/knowledge.ts`
- `src/lib/hotel/documents.ts`
- `src/lib/hotel/audit.ts`
- `src/lib/hotel/navigation.ts`

**Autorização**
- `src/lib/auth/capabilities.ts`

**Provider**
- `src/lib/whatsapp/providers/types.ts`
- `src/lib/whatsapp/providers/normalize.ts`
- `src/lib/whatsapp/providers/mock-provider.ts`
- `src/lib/whatsapp/providers/meta-provider.ts`
- `src/lib/whatsapp/providers/index.ts`

**Telas**
- `src/app/(dashboard)/knowledge/page.tsx`
- `src/app/(dashboard)/documents/page.tsx`

**Migrações**
- `supabase/migrations/072_hotel_domain_foundation.sql`
- `supabase/migrations/073_hotel_documents.sql`
- `supabase/migrations/074_redeem_invitation_hotel_tables.sql`

**Testes**
- `supabase/ci/hotel-rls-checks.sql` + `npm run test:rls:sql` (SQL direto no Postgres local)
- `src/lib/security/rls-suite.test.ts` + `scripts/rls-suite.mjs` (integração, fora do `npm test`)
- `src/lib/hotel/capabilities.test.ts`
- `src/lib/hotel/conversations.test.ts`
- `src/lib/hotel/knowledge-documents.test.ts`
- `src/lib/hotel/audit.test.ts`
- `src/lib/whatsapp/providers/providers.test.ts`

**Documentação**
- `docs/radisson/{architecture,hotel-domain,roles-and-permissions,whatsapp-provider,knowledge-base,storage-and-documents,audit-events,rls-testing,implementation-status}.md`

## 3. Arquivos modificados

- `src/hooks/use-auth.tsx` — lê `hotel_role`/`departments` (com fallback se a
  migração não estiver aplicada) e expõe `can()`.
- `src/components/layout/sidebar.tsx` — menu das cinco seções, chip do papel
  hoteleiro, itens de CRM removidos do menu.
- `src/proxy.ts` — `/knowledge` e `/documents` na lista de rotas protegidas.
- `messages/{pt,en,es,ko}.json` — rótulos do menu e papéis; título do produto.
- `src/lib/ai/knowledge.ts` não mudou: as RPCs mantêm os nomes dos parâmetros,
  e `p_audience` tem default.

## 4. Migrações

| Arquivo | Conteúdo | Reversível |
|---|---|---|
| 072 | `role_capabilities` + seed, `has_capability`, `my_capabilities`, `effective_capabilities`; `profiles.hotel_role/departments`; `conversations.department/category/hotel_status` + trigger; RLS de conversas, mensagens, reações e notas; metadados de conhecimento + RLS + filtro no RAG; `hotel_audit_events` | Sim (drop) |
| 073 | `hotel_documents`, `document_access_log`, bucket privado `hotel-documents` e políticas | Sim |
| 074 | `redeem_invitation` recriada para checar as tabelas novas antes de apagar a conta antiga | Sim (recriar a de 047) |

## 5. Prova no banco local

`supabase db reset` aplicou 74/74 migrações. Roteiro com 5 usuários fictícios e
duas contas, agora versionado em `supabase/ci/hotel-rls-checks.sql` e
executável com `npm run test:rls:sql` (roda em transação e termina em
`ROLLBACK`, sem deixar linhas). Verificado em 2026-12-14, três execuções
seguidas sobre `db reset` limpo, 49 asserções verdes e zero resíduos em
`auth.users`, `accounts` e `conversations`:

| Verificação | Resultado |
|---|---|
| `role_capabilities` por papel | 20 em cada um dos 5 papéis |
| Eventos vê conversas | 1 (só `events`) |
| Eventos supervisiona `events` / `reception` | verdadeiro / falso |
| Eventos `settings.manage`, `team.manage` | falso, falso |
| Eventos vê documentos / auditoria | 1 (de eventos) / 0 |
| Recepcionista vê conversas / documentos | 1 (recepção) / 1 |
| Recepcionista `conversation.supervise` | falso |
| Recepcionista atribui conversa livre / própria | falso / verdadeiro |
| Consulta vê conversas / documentos / auditoria | 2 / 0 / 0 |
| Consulta `conversation.reply` | falso |
| Conta B lê conversa da conta A | 0 |
| Consulta insere mensagem | RLS recusa |
| Recepcionista muda o próprio `hotel_role` | `insufficient_privilege` |
| `status='closed'` → `hotel_status` | `resolved` |
| `hotel_status='waiting_guest'` → `status` | `pending` |
| RAG como hóspede (`audience=guest`) | 1 trecho: só o aprovado; rascunho excluído |
| RAG como `staff`, sessão de Consulta | 1: conteúdo interno fica fora |

## 6. Pendências e decisões

**Pendências técnicas (documentadas, não escondidas)**

0. A suíte de RLS cobre tabelas e as RPCs de conhecimento/capacidade; não cobre Storage, RPCs de conta/convite nem cada Route Handler, e não roda em CI. Ver `rls-testing.md` §4.
1. Rotas antigas ainda usam `requireRole(min)`; a troca por
   `requireCapability` é a etapa 4.5 do ADR-001. A RLS já é por capacidade.
2. O webhook e os três caminhos de envio ainda chamam `meta-api.ts`
   diretamente (etapas 2.4/2.5). Falta a rota de desenvolvimento
   `/api/dev/mock/inbound`.
3. Nenhum call site grava `hotel_audit_events` ainda.
4. Não há endpoint de transferência, fila, SLA nem resolução com motivo
   (Fase 3).
5. As telas de conhecimento e documentos são de fundação: mostram regras e
   vocabulário, não fazem upload nem aprovação.

**Decisões que precisam do Radisson**

- Confirmar o mapa de papéis legados (`owner`/`admin` → `admin`) — adotado
  como comportamento seguro, mas é uma decisão de produto.
- Âmbito padrão de `conversations.department` para conversas antigas
  (`reception`).
- Se Eventos pode ler conversa de recepção já encerrada (hoje: não).
- SLA por departamento (B-09), política de retenção de documento (B-06) e
  textos oficiais (B-07).

## 7. Comandos

```bash
npm run typecheck
npm run lint
npm test
npm run test:rls   # requer stack local
NEXT_PUBLIC_SUPABASE_URL=https://ci.example.supabase.co \
NEXT_PUBLIC_SUPABASE_ANON_KEY=ci-dummy-anon-key \
ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
META_APP_SECRET=ci-dummy-meta-secret \
npx next build
npx supabase start -x studio && npx supabase db reset --local
```
