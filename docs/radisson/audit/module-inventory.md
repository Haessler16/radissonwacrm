# Inventário de Módulos — Radisson Smart Reception

**Fonte:** fork local `Haessler16/radissonwacrm` (upstream `ArnasDon/wacrm`), branch `dev`, commit `183b310` (`Merge pull request #833 from ArnasDon/fix/keep-saved-contact-names`).
**Data da auditoria:** 2026-12-14.
**Escopo:** leitura estática do repositório. Nenhuma funcionalidade foi alterada.
**Estado do working tree no início:** limpo (`git status -sb` → `## dev`).

**Legenda de evidência usada em todos os informes:**

| Marca | Significado |
|---|---|
| `[VC]` | Verificado mediante código (arquivo e linha lidos) |
| `[VE]` | Verificado mediante execução (comando rodado nesta máquina) |
| `[INF]` | Inferido a partir de outros achados — não confirmado diretamente |
| `[PV]` | Pendente de validação (bloqueio ou falta de ambiente) |

---

## 1. Resumo executivo

O repositório é um CRM de WhatsApp completo e maduro, não um esqueleto. Números medidos nesta máquina `[VE]`:

| Métrica | Valor |
|---|---|
| Migrações SQL | 68 arquivos, 8 280 linhas |
| `CREATE POLICY` no histórico | 165 |
| Tabelas com RLS habilitado | 37 (todas as tabelas criadas) |
| Route Handlers (`route.ts`) | 59 |
| Páginas App Router (`page.tsx`) | 23 |
| Layouts | 4 |
| Componentes React (`.tsx`) | 119 |
| Arquivos de biblioteca (`.ts` sem teste) | 163 |
| Arquivos de teste | 181 |
| Linhas em `src/` | ~102 000 |
| Catálogo i18n pt-BR | 2 568 chaves |

O produto já tem o que o MVP hoteleiro precisa em termos de infraestrutura: inbox compartilhado, multiusuário por conta, atribuição, notas internas, notificações, documentos multimídia, base de conhecimento com RAG e provider de IA com chave própria. O trabalho maior é **trocar o modelo de domínio** (CRM comercial → operação hoteleira) e **endurecer autenticação, arquivos e IA**, não reconstruir o transporte.

Dois riscos arquiteturais dominam a adaptação:

1. **Não existe camada `WhatsAppProvider`.** A dependência da Meta está espalhada por 83 arquivos em `src/lib/whatsapp/` e por vários módulos que chamam `meta-api.ts` diretamente. A separação exigida pela ficha (§6) **não existe** e precisa ser introduzida.
2. **A autorização é numérica e global.** `is_account_member(account_id, min_role)` compara ranks ordinais (`owner=4 … viewer=1`) em 165 políticas. O modelo por capacidade e âmbito (ficha §5) não cabe nessa função sem migração de políticas.

---

## 2. Stack tecnológico confirmado

Verificado em `package.json` `[VC]`.

| Camada | Tecnologia | Versão declarada |
|---|---|---|
| Framework | Next.js | `16.4.6` (fixa, sem `^`) |
| UI | React / React DOM | `19.2.4` |
| Linguagem | TypeScript | `^6` |
| Estilo | Tailwind CSS | `^4` (PostCSS `@tailwindcss/postcss`) |
| Componentes | shadcn (style `base-nova`) + `@base-ui/react` `^1.9.0` | — |
| Ícones | lucide-react `^1.77.0` | — |
| Dados | `@supabase/supabase-js` `^2.120.0`, `@supabase/ssr` `^0.12.7` | — |
| i18n | `next-intl` `^4.14.9` | — |
| Datas / números | `date-fns` `^4.4.0`, `recharts` `^3.11.0` | — |
| Drag & drop | `@dnd-kit/*`, `@xyflow/react` `^12.12.0`, `@dagrejs/dagre` | — |
| HTTP | `undici` `^7.29.1` | — |
| Áudio | `opus-recorder` `^8.0.5` | — |
| Notificações UI | `sonner` `^2.0.8` | — |
| Testes | Vitest | `^5.1.2` |
| Lint | ESLint `^9` + `eslint-config-next` `16.3.8` | — |
| Formatação | Prettier `^3.10.2` + plugin Tailwind | — |
| Runtime declarado | Node `>=22.12.0`, `packageManager: npm@10.9.9` | — |

**Divergência de ambiente** `[VE]`: máquina tem Node `v24.22.2` e npm `11.19.1`. O projeto declara `npm@10.9.9` e Node `>=22.12.0`. Node 24 satisfaz o `engines`; o npm é mais novo que o declarado. Isso não bloqueia, mas o lockfile foi gerado por npm 10 — ver `dependency-report.md`.

**Versões de Next.js:** o `AGENTS.md` do projeto avisa que esta versão tem mudanças de quebra e que a documentação local fica em `node_modules/next/dist/docs/`. `node_modules/` **não existe** nesta máquina `[VE]`, então essa documentação não pôde ser consultada `[PV]`. Nenhum código foi escrito, então não houve risco de usar API obsoleta nesta fase.

---

## 3. Estrutura real do repositório

```
/
├── .github/                  CI, templates, SECURITY.md, dependabot
│   ├── workflows/ci.yml      lint → typecheck → typecheck MCP → test → build
│   ├── workflows/migrations.yml  replay das 68 migrações em Postgres limpo
│   └── dependabot.yml
├── docs/                     7 documentos do upstream (api pública, MCP, docker, …)
├── mcp-server/               servidor MCP independente (npm próprio, 96 pacotes)
│   ├── src/{index,client,config}.ts
│   └── src/tools/{read,write,broadcast,shared,index}.ts
├── messages/                 catálogos i18n: en, es, ko, pt (642 KB no total)
├── public/                   estáticos + encoder opus vendorizado
├── scripts/                  require-node.mjs, reencrypt-secrets.mts
├── src/
│   ├── app/
│   │   ├── (auth)/           login, signup, forgot-password, reset-password
│   │   ├── (dashboard)/      dashboard, inbox, contacts, pipelines, broadcasts,
│   │   │                     automations, flows, agents, notifications, settings
│   │   ├── api/              59 route handlers (ver §5)
│   │   ├── auth/callback/    troca de código OAuth/OTP por sessão
│   │   └── join/[token]/     aceite de convite
│   ├── components/           119 tsx: ui/ (25 primitivos), inbox/, contacts/,
│   │                         broadcasts/, automations/, flows/, dashboard/,
│   │                         settings/, pipelines/, notifications/, agents/,
│   │                         layout/, presence/, interactive/, tremor/
│   ├── hooks/                use-auth, use-can, use-realtime, use-presence,
│   │                         use-media-blob-url, use-broadcast-sending,
│   │                         use-browser-notifications, use-unread-notifications,
│   │                         use-total-unread, use-theme
│   ├── i18n/                 request.ts do next-intl
│   ├── lib/                  163 módulos (ver §6)
│   ├── types/index.ts        tipos de domínio (21 KB)
│   └── proxy.ts              refresh de sessão + redirecionamento
├── supabase/
│   ├── config.toml           usado só pelo CI de migrações (Postgres 17)
│   ├── migrations/           68 arquivos
│   └── ci/
├── Dockerfile                3 estágios, output standalone
├── docker-compose.yml
├── next.config.ts            headers de segurança, CSP Report-Only
├── vitest.config.ts          env node, 2 segredos dummy
├── eslint.config.mjs
└── tsconfig.json             strict, paths `@/*` e `@app-messages`
```

---

## 4. Frontend

### 4.1 Rotas de página `[VC]`

| Rota | Arquivo | Papel no produto |
|---|---|---|
| `/` e `/login` etc. | `src/app/page.tsx`, `src/app/(auth)/*` | Entrada e autenticação |
| `/dashboard` | `(dashboard)/dashboard/page.tsx` | Painel com métricas (`dashboard_overview` RPC) |
| `/inbox` | `(dashboard)/inbox/page.tsx` | Inbox compartilhado |
| `/contacts` | `(dashboard)/contacts/page.tsx` | Contatos, tags, campos personalizados |
| `/pipelines` | `(dashboard)/pipelines/page.tsx` | Kanban de negócios (CRM comercial) |
| `/broadcasts`, `/broadcasts/new`, `/broadcasts/[id]` | idem | Disparo em massa com templates |
| `/automations`, `/new`, `/[id]/edit`, `/[id]/logs` | idem | Automações de gatilho |
| `/flows`, `/[id]`, `/[id]/runs` | idem | Construtor de bot (grafo) |
| `/agents` | idem | Configuração do assistente IA |
| `/notifications` | idem | Central de notificações |
| `/settings` | idem | Conta, membros, WhatsApp, templates, API keys, IA |
| `/join/[token]` | `src/app/join/[token]/page.tsx` | Aceite de convite |

Todas as rotas de `(dashboard)` são renderizadas no cliente sobre um `dashboard-shell.tsx` que consome `useAuth()`.

### 4.2 Estado e contexto `[VC]`

- `src/hooks/use-auth.tsx` (17 KB) — **um único contexto global**: usuário Supabase, perfil, papel da conta, conta, moeda, `signIn/signOut`. Expõe `canEditSettings`, `canManageMembers`, `canSendMessages` derivados de `src/lib/auth/roles.ts`.
- `src/hooks/use-realtime.ts` — assinatura de canais Realtime para `messages` e `conversations` (publicadas na migração 001).
- `src/hooks/use-can.ts` + `src/components/auth/require-role.tsx` — dois mecanismos de gate de UI, ambos **ordinais** (`min: "admin"`), não por capacidade.
- Não há Redux/Zustand/SWR/React Query. O estado remoto é carregado com `createBrowserClient()` direto nos componentes.

### 4.3 Componentes compartilhados `[VC]`

`src/components/ui/` tem 25 primitivos (shadcn/base). `src/components/tremor/` fornece blocos de gráfico. Os componentes de domínio moram em pastas por módulo. `src/components/inbox/` é o maior conjunto e concentra bolha de mensagem, composer, mídia, templates, reações e atribuição.

---

## 5. Backend: Route Handlers

**Não existe Server Action neste repositório** `[VC]` — busca por `'use server'` em `src/` retorna 0 resultados. Toda mutação passa por (a) Route Handler ou (b) escrita direta do browser no Supabase com RLS. Isso é relevante para a adaptação: o padrão de autorização a seguir é o handler explícito.

### 5.1 Inventário por área (59 handlers)

| Área | Handlers | Guarda observada |
|---|---|---|
| `api/account/*` | 6 (`route`, `members`, `members/[userId]`, `invitations`, `invitations/[id]`, `api-keys`, `api-keys/[id]`, `transfer-ownership`, `leave`) | `requireRole("admin")` / `"owner"` / `getCurrentAccount()` |
| `api/ai/*` | 9 (`config`, `draft`, `knowledge`, `knowledge/[id]`, `knowledge/reindex`, `playground`, `test`, `usage`, `autoreply/[conversationId]`) | `requireRole('admin')` ou `'agent'` |
| `api/automations/*` | 5 | `requireRole('agent')`; `cron` usa `CRON_SECRET` |
| `api/flows/*` | 7 | `requireRole('agent')`; `[id]/runs` e `templates` usam apenas sessão + RLS |
| `api/contacts/[id]/tags` | 1 | `requireRole('agent')` |
| `api/quick-replies/*` | 2 | `requireRole('agent')` |
| `api/media/[bucket]/[...path]` | 1 | `getCurrentAccount()` **ou** `requireApiKey(..., 'messages:read')` |
| `api/v1/*` | 11 | `requireApiKey` com escopo por endpoint |
| `api/whatsapp/*` | 14 | `requireRole('agent'/'admin')`, `getSessionUser()`, ou HMAC (webhook) |
| `api/invitations/[token]/{peek,redeem}` | 2 | público por desenho (token + rate limit) |
| `api/health` | 1 | público (probe de banco) |

### 5.2 Observações técnicas sobre o backend

1. **O proxy não protege `/api/`.** `src/proxy.ts` só trata páginas (`protectedPaths`) e um subconjunto de `/api/whatsapp/*`. Toda rota de `/api/v1`, `/api/account`, `/api/ai`, `/api/media`, `/api/flows` depende de auth interna. A varredura automática `[VE]` encontrou guarda explícita em 54 dos 59 handlers; os 5 restantes são cron (segredo), health, e os dois de convite — todos justificados.
2. **O cliente Supabase de serviço (`SUPABASE_SERVICE_ROLE_KEY`) ignora RLS.** Ele é usado no webhook, no motor de automações, nas flows, na IA e no caminho de API key. Nesses caminhos, o isolamento entre contas depende de `.eq('account_id', …)` explícito no código. Isso é uma dependência frágil: um `WHERE` esquecido é vazamento cross-account. Ver `security-report.md`, achado SEC-06.
3. **Rate limit é em memória do processo** (`src/lib/rate-limit.ts`). Em qualquer deploy com mais de uma instância, o limite é multiplicado pelo número de instâncias. O próprio arquivo documenta isso.
4. **`maxDuration = 60`** no webhook; o processamento roda em `after()` depois do ACK 200.

---

## 6. Biblioteca (`src/lib`) — módulos e responsabilidades

| Pasta | Arquivos | Responsabilidade |
|---|---|---|
| `lib/whatsapp/` | 44 módulos (47 KB só em `meta-api.ts`) | **Acoplamento à Meta**: envio, mídia, templates, criptografia AES-GCM, HMAC, status, broadcast, espelhamento de mídia, telefone |
| `lib/ai/` | 15 módulos + `providers/` | Config BYO-key, prompts, RAG (FTS + pgvector), auto-reply, handoff, uso |
| `lib/inbox/` | 14 módulos | Consultas de conversa, filtros, atribuição, histórico, otimismo |
| `lib/auth/` | 9 módulos | `roles.ts`, `account.ts`, `api-context.ts`, convites, callback |
| `lib/api/v1/` | 5 | Serialização, paginação keyset, envelope de erro |
| `lib/api-keys/` | 3 | Hash, escopos, store |
| `lib/automations/` | 8 | Motor de gatilhos, passos, árvore |
| `lib/flows/` | 14 | Motor de grafo, validação, layout, timeout, envio |
| `lib/webhooks/` | 6 | Entrega com HMAC, **guarda SSRF**, DNS pinning |
| `lib/storage/` | 3 | Caminho de mídia, URL assinada, upload, autorização por conta |
| `lib/contacts/`, `lib/conversations/`, `lib/dashboard/`, `lib/notifications/`, `lib/pipelines/`, `lib/quick-replies/`, `lib/settings/`, `lib/media/`, `lib/health/`, `lib/i18n/` | 45 | Domínio e utilitários |

**Todos os 163 módulos não-teste têm co-localização de teste** em 181 arquivos `.test.ts(x)`. A densidade de teste é alta e é um ativo a preservar.

---

## 7. Integrações externas

| Integração | Onde | Autenticação | Observação |
|---|---|---|---|
| Meta WhatsApp Cloud API | `lib/whatsapp/meta-api.ts` (47 KB) | Bearer token por conta, AES-GCM em repouso | 30+ funções de envio, mídia, template, health |
| Webhooks Meta (entrada) | `app/api/whatsapp/webhook/route.ts` | HMAC-SHA256 `x-hub-signature-256` | Multi-segredo por lista CSV (multi-WABA) |
| OpenAI / Anthropic / OpenAI-compatible | `lib/ai/providers/` | Chave por conta, AES-GCM | Timeout, allowlist de host privado |
| pgvector | migração 030 | — | Opcional; fallback lexical |
| Supabase Storage | 3 buckets | RLS por caminho | Ver §8 |
| Supabase Realtime | `messages`, `conversations` | RLS | — |
| Webhooks de saída | `lib/webhooks/` | HMAC de saída + SSRF guard | Opt-in por conta |
| MCP | `mcp-server/` | API key `wacrm_live_*` | Read-only por padrão |
| Lettable / Letsbook / pagamentos | **não existe** | — | Fora do MVP |

---

## 8. Autenticação e autorização — resumo

Detalhe completo em `rls-matrix.md`.

- **Autenticação:** Supabase Auth com `@supabase/ssr`. Sessão em cookies; `src/proxy.ts` chama `getUser()` (que renova o token) e copia os cookies renovados para qualquer resposta de redirecionamento — correção do issue #288.
- **Papéis:** enum Postgres `account_role_enum` = `owner | admin | agent | viewer`. Um único papel por usuário (`profiles.account_role`), uma conta por usuário (`accounts.owner_user_id` é UNIQUE, `accounts.id` é UNIQUE para o dono).
- **Helper de autorização:** `public.is_account_member(target_account_id uuid, min_role account_role_enum)` — `SECURITY DEFINER`, dono `postgres`, `search_path = public`, compara rank numérico.
- **RLS:** habilitado nas 37 tabelas. 165 `CREATE POLICY` no histórico. Tabelas filhas usam `EXISTS` no pai (ex.: `messages` → `conversations.account_id`).
- **API pública:** escopos de string (`messages:send`, `conversations:read`, …). A chave é válida por hash SHA-256; o papel de quem criou não influencia os escopos.
- **MCP:** nenhuma autorização própria; usa a API key e os escopos dela.

**O modelo de cinco papéis hoteleiros (Admin, Supervisor, Eventos, Recepcionista, Consulta) não existe e não é representável neste esquema sem migração.** Ver proposta em `rls-matrix.md` §6 e `adaptation-plan.md` §5.

---

## 9. Sistema de testes

`[VC]` `vitest.config.ts`: ambiente `node`, inclui `src/**/*.test.ts(x)`, injeta `ENCRYPTION_KEY` e `META_APP_SECRET` dummy, `clearMocks: true`. Não há configuração de cobertura, nem testes de integração de banco, nem Playwright/Cypress. Os testes cobrem funções puras e helpers; os handlers são testados com dublês (`vi.mock`) do cliente Supabase.

`[VE]` **Executado com autorização:** `npm test` → **181 arquivos, 2 027 testes, todos passaram, 5,82 s**. `npm run lint` → 0 erros, 39 avisos. `npm run typecheck` → limpo. `npm run build` → passa com as variáveis dummy da CI. Detalhe em `dependency-report.md` §7.

---

## 10. Classificação dos módulos para Radisson

| Módulo / área | Classificação | Justificativa |
|---|---|---|
| Autenticação Supabase + proxy de sessão | **Reutilizar** | Correto, com correção de rotação de token documentada |
| Contas + convites + RPCs de membro | **Reutilizar** (base) | Multiusuário já resolvido; papéis precisam de migração |
| `is_account_member` + RLS de isolamento | **Adaptar** | Trocar comparação ordinal por capacidade + âmbito |
| Inbox (`/inbox`, `lib/inbox/`) | **Adaptar** | Núcleo do produto hoteleiro; remover campos de venda |
| Envio/recebimento de mensagens (`lib/whatsapp/send-message.ts`, webhook) | **Adaptar** | Extrair interface `WhatsAppProvider` |
| `meta-api.ts` | **Adaptar** | Vira `MetaCloudProvider` atrás da interface |
| Mock provider | **Reemplazar/criar** | Não existe nenhum mock hoje |
| Templates de mensagem Meta | **Adaptar** | Útil para avisos proativos; prudente manter |
| Broadcast | **Excluir do MVP** | Disparo em massa não é operação de recepção |
| Pipelines / deals (`/pipelines`, `lib/pipelines/`, `deals`, `pipeline_stages`) | **Excluir** | CRM comercial puro |
| Automações por gatilho | **Excluir do MVP** | Concorre com Flows e com o bot; simplifica a operação |
| Flows (grafo de bot) | **Adaptar ou excluir** | Pode servir de menu; hoje é um construtor complexo |
| IA auto-reply + RAG (`lib/ai/`) | **Adaptar** | Precisa de estado de aprovação e de escopo público/interno |
| Base de conhecimento (`ai_knowledge_*`) | **Adaptar** | Falta `draft/pending/approved/expired` e visibilidade |
| Storage de mídia (`lib/storage/`, 3 buckets) | **Adaptar** | Base privada correta; falta pipeline de documento |
| Documentos PDF + impressão | **Reemplazar/criar** | Não existe; só `document-click.ts` e `download.ts` |
| Notificações (`notifications`, `use-browser-notifications`) | **Reutilizar** | Já tem trigger de atribuição e unread |
| Dashboard (`dashboard_overview` RPC) | **Adaptar** | Métricas de vendas → métricas de recepção |
| API pública `/api/v1` | **Adaptar** | Manter leitura; escopos a alinhar |
| MCP server | **Excluir do MVP** (desligado) | Ficha §9 diz desligado; código existe e é read-only por padrão |
| Quick replies | **Reutilizar** | Respostas rápidas de recepção |
| Presença de membros | **Reutilizar** | Útil para saber quem está no turno |
| i18n pt-BR | **Reutilizar** | Catálogo com 2 568 chaves já traduzido |
| Webhooks de saída | **Reutilizar** | Com guarda SSRF testada |
| E2E / testes de UI | **Reemplazar/criar** | Não existe infraestrutura |

---

## 11. Dependências entre módulos

```
proxy.ts ──► @supabase/ssr (sessão)
       │
       ▼
use-auth ──► roles.ts ──► (espelho de) is_account_member (SQL)
       │
       ├──► lib/inbox ──► lib/whatsapp ──► meta-api ──► Meta Cloud API
       │                        │
       │                        ├──► encryption (AES-GCM)
       │                        ├──► mirror-inbound-media ──► storage
       │                        └──► broadcast-*
       │
       ├──► lib/ai ──► providers ──► OpenAI/Anthropic
       │        └──► knowledge ──► match_ai_knowledge_* (SQL, pgvector/FTS)
       │
       ├──► lib/flows ──► engine ──► meta-send ──► meta-api
       └──► lib/automations ──► engine ──► meta-send ──► meta-api
```

**Três caminhos independentes enviam mensagem para a Meta** `[VC]`: `lib/whatsapp/send-message.ts` (inbox e API v1), `lib/flows/meta-send.ts` (flows e IA) e `lib/automations/meta-send.ts`. Qualquer abstração de provider precisa cobrir os três, senão o mock de desenvolvimento fica incompleto.

---

## 12. Observações técnicas finais

1. **`types/index.ts` é a fonte de tipos de domínio** (21 KB). Ele reflete o esquema atual; mudanças de esquema exigem mudança aqui.
2. **Não há pasta `tests/`** na raiz. Os testes são co-localizados em `src/`. A ficha (§4) cita `tests/` — esse diretório **não existe**.
3. **`mcp-server/` está fora do `tsconfig.json` da raiz** (`exclude: ["node_modules", "mcp-server"]`) e tem `package.json`/lockfile próprios com TypeScript 5.7 (o app usa 6). São dois projetos npm independentes.
4. **Existem dois arquivos de documentação por agente** (`AGENTS.md`, `CLAUDE.md` → `@AGENTS.md`) e `next.config.ts` desativa `agentRules` para não sobrescrevê-los.
5. **Lacunas na numeração de migrações:** não existem `050` e `056` `[VE]`. Ver `migration-map.md` §2.
6. **`docs/` tem 7 documentos do upstream** e nenhuma documentação de arquitetura interna. Este diretório `docs/radisson/audit/` é novo.
7. **Três deprecações do Next 16.4.6** aparecem no build `[VE]`: a convenção `middleware` foi substituída por `proxy`; o Edge Runtime está deprecado; `turbopackPluginRuntimeStrategy: 'workerThreads'` é desativado em Node 24. **A primeira foi resolvida em 2026-12-14:** `src/middleware.ts` virou `src/proxy.ts` com a função `proxy`, e o aviso desapareceu do build. As outras duas continuam; a de Edge vem de `src/app/icon.tsx:11`. Ver `dependency-report.md` §8.1.
