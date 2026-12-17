# Suíte de RLS (SEC-12, Fase 1.4)

## 1. Como rodar

```bash
npx supabase start -x studio
npx supabase db reset --local
npm run test:rls
```

`scripts/rls-suite.mjs` lê `API_URL`, `ANON_KEY` e `SERVICE_ROLE_KEY` de
`supabase status -o env`, passa para o vitest e falha com uma mensagem clara se
a stack não estiver no ar. Também aceita `RLS_SUPABASE_URL`, `RLS_ANON_KEY` e
`RLS_SERVICE_ROLE_KEY` por variável de ambiente.

`RLS_DEBUG=1 npm run test:rls` imprime o corpo de toda resposta 4xx — útil
quando uma política muda.

A suíte **não** entra no `npm test`: sem `RLS_SUITE=1` ela aparece como 30
testes ignorados. Isso mantém o teste offline e sem dependência de Docker.

### 1.1 Checagens SQL diretas (`npm run test:rls:sql`)

A suíte acima fala com a API. As mesmas políticas, e os triggers, também podem
ser exercitadas direto no Postgres, que é como o roteiro da Ficha 02 foi
levantado à mão. Esse roteiro está versionado em
`supabase/ci/hotel-rls-checks.sql`:

```bash
npx supabase db reset --local
npm run test:rls:sql
```

O script abre uma transação, cria cinco usuários (`auth.users`, o trigger de
signup cria contas e perfis), move três deles para a conta A, monta conversas,
mensagens, conhecimento com chunks, documentos de hotel e auditoria, e então
assume `authenticated` com o `request.jwt.claims` de cada usuário. Cada
verificação imprime `ok: …`; qualquer resultado diferente do esperado levanta
exceção e o psql sai com código diferente de zero (`ON_ERROR_STOP=1`). O
arquivo termina em `ROLLBACK`, então não deixa linha nenhuma — pode rodar
sobre um banco de desenvolvimento com dados.

Cobre 49 asserções: 20 capacidades por papel (5 papéis), escopo por
departamento do papel `events`, recepcionista (responder sim, supervisionar
não, atribuir só o que já é seu, autoelevação recusada, `full_name` liberado),
consulta (lê tudo, não responde, não insere mensagem, não vê documento nem
auditoria), isolamento da conta B em conversas, mensagens, documentos,
auditoria, RAG e `has_capability`, o filtro do RAG (rascunho nunca sai,
conteúdo interno oculto para a consulta) e o trigger `status` ↔
`hotel_status` nas duas direções.

Diferente do runner do vitest, este não pede a API nem chaves: só o container
`supabase_db_*` no ar. Também não entra em CI por enquanto (ver §4).

## 2. O que ela monta

Oito contas de teste por execução, criadas pela API admin do GoTrue e removidas
no `afterAll`:

| Usuário | Conta | Papel | Departamentos |
|---|---|---|---|
| ownerA | A | admin | reception, events, management |
| receptionA | A | receptionist | reception |
| eventsA | A | events | events |
| viewerA | A | viewer | reception |
| ownerB | B | admin | todos |

Dados: 3 contatos, 3 conversas (A recepção, A eventos, B recepção), 1 mensagem
em B, 3 documentos de conhecimento (aprovado/guest, rascunho/guest,
aprovado/staff), 3 documentos de hotel, 1 linha de auditoria por conta e 1
`whatsapp_config` em A.

Todas as consultas usam o **access token real** de cada usuário. A service role
só aparece na preparação e na limpeza.

## 3. O que foi verificado por execução

Executado duas vezes seguidas em 2026-12-14, 30/30 em cada uma.

### Isolamento entre contas

- Conta A filtra explicitamente por `account_id` de B e recebe 0 linhas em
  `conversations`, `contacts`, `ai_knowledge_documents`, `hotel_documents`,
  `hotel_audit_events` e `whatsapp_config`; em `messages`, filtra pelo
  `conversation_id` de B e também recebe 0.
- A não insere conversa nem documento na conta B: RLS `42501`.
- `match_ai_knowledge_fts` com `p_account_id` de B: 0 linhas.
- `has_capability` com conta de B: `false`.
- Conta B não lê documento nem auditoria de A.

### As três capacidades e seus âmbitos

| Capacidade | Âmbito `all` | Âmbito `department` | Âmbito `assigned` / negado |
|---|---|---|---|
| `conversation.read` | Consulta lê as 2 conversas de A | Eventos lê 1 (só `events`); Recepcionista lê 1 (só `reception`) | Conta B não lê nada de A |
| `conversation.reply` | — | Recepcionista grava na recepção; Eventos é recusado na recepção | Consulta recusada; ninguém grava como outro usuário |
| `conversation.supervise` | Admin `true` | Eventos `true` em `events`, `false` em `reception` | Recepcionista e Consulta `false`; só supervisão apaga conversa |

A exclusão de conversa é checada pelo efeito, não pelo status HTTP: o
PostgREST devolve 204 tanto ao apagar quanto ao não encontrar linha, então o
teste relê a linha com service role. A conversa continua lá depois da tentativa
da Recepcionista e some depois da exclusão do Admin.

### Conhecimento, documentos, auditoria e colunas

- Consulta vê documento `guest` e não vê `staff`.
- RAG (hóspede) devolve só o trecho aprovado; o rascunho não aparece.
- Eventos vê 1 documento (o de eventos); Consulta vê 0.
- Auditoria: Admin 1, Eventos 0, conta B 0 da conta A.
- SEC-04: Consulta lê `id, phone_number_id, status` de `whatsapp_config` e
  recebe 42501 em `access_token`; `ai_configs.api_key` também é recusado.
- Autoelevação: `PATCH` em `hotel_role` e em `departments` do próprio perfil é
  recusado; `full_name` continua permitido.

## 4. O que ficou pendente

1. **Route Handlers.** A suíte prova a RLS, não cada rota. As rotas antigas
   ainda usam `requireRole`; a troca por `requireCapability` é a etapa 4.5 do
   ADR-001. Quando ela acontecer, o mesmo arquivo ganha casos por rota.
2. **Storage.** As políticas dos buckets `chat-media`, `flow-media`,
   `hotel-documents` e `avatars` não são exercitadas: exigiriam upload real no
   Storage local. Fica para a Fase 6, junto da rota de documentos.
3. **RPCs de conta e convite.** `set_member_role`, `remove_account_member`,
   `transfer_account_ownership`, `redeem_invitation` e `peek_invitation` têm
   testes de contrato por leitura de SQL (`src/lib/auth/*migration.test.ts`),
   mas não são chamadas com sessão real nesta suíte.
4. **CI.** Não foi criado workflow. Para rodar em CI é preciso um job que suba
   `supabase start` e execute `npm run test:rls`. O
   `supabase/ci/hotel-rls-checks.sql` também não está ligado ao
   `.github/workflows/migrations.yml`, que já sobe a stack e roda
   `supabase db reset` — encaixá-lo lá é uma linha.
5. **Ambiente alvo.** A suíte roda em base local limpa. Continua aberto o item
   1.2: confirmar no ambiente alvo que a 032 (e as demais migrações de
   segurança) estão aplicadas.
