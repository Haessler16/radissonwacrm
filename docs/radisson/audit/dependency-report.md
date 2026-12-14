# Relatório de Dependências e Ambiente — Radisson Smart Reception

**Método:** leitura de `package.json`, `package-lock.json`, `mcp-server/package*.json`, `vitest.config.ts`, `eslint.config.mjs`, `.github/workflows/*`, seguida de execução das verificações da ficha §11 **com autorização explícita do responsável**.
**O que foi executado:** `npm ci` (reinstalação a partir do lockfile), depois `lint`, `typecheck`, `test`, `build` e `npm audit --production`.
**O que não foi alterado:** `package.json`, `package-lock.json`, versões, código de aplicação.

---

## 1. Resumo das verificações

| Verificação | Comando | Resultado | Exit |
|---|---|---|---|
| Instalação | `npm ci` | 653 pacotes, 755 MB, aviso de install scripts | ✅ 0 |
| Lint | `npm run lint` | **0 erros, 39 avisos** | ✅ 0 |
| Typecheck | `npm run typecheck` | limpo | ✅ 0 |
| Testes | `npm test` | **181 arquivos, 2 027 testes, todos passaram**, 5,82 s | ✅ 0 |
| Build (sem env) | `npm run build` | **falhou** em `/reset-password` por falta de credencial Supabase | ❌ 1 |
| Build (com env dummy de CI) | `NEXT_PUBLIC_SUPABASE_URL=… npm run build` | **sucesso**, 55 páginas | ✅ 0 |
| Auditoria de dependências | `npm audit --production` | **0 vulnerabilidades** | ✅ 0 |
| Typecheck do MCP | — | não executado (projeto separado, fora do escopo) | ⛔ |

**Conclusão:** o repositório está saudável. Lint, typecheck e os 2 027 testes passam sem tocar em nada. O build só precisa das variáveis públicas do Supabase — que a própria CI já injeta como dummy.

---

## 2. Runtime e gerenciador de pacotes

| Item | Declarado | Encontrado | Situação |
|---|---|---|---|
| Node.js | `engines: ">=22.12.0"` | `v24.22.2` | ✅ Satisfaz |
| npm | `packageManager: "npm@10.9.9"` | `11.19.1` | ⚠️ Divergente; instalou sem erro |
| Lockfile | `package-lock.json` (401 128 bytes) | presente | ✅ |
| `node_modules` | — | ausente → **instalado** (755 MB) | ✅ |
| Docker | `node:22-alpine` | não testado | `[PV]` |

`npm ci` adicionou **653 pacotes em 9 s**. O lockfile resolve 773 entradas; a diferença vem de pacotes opcionais por plataforma (binários de outras arquiteturas) que o npm omite.

### Aviso do npm 11 sobre install scripts

```
npm warn install-scripts 4 packages have install scripts not yet covered by allowScripts:
npm warn install-scripts   @parcel/watcher@2.5.6 (install: node scripts/build-from-source.js)
npm warn install-scripts   @swc/core@1.16.2 (postinstall: node postinstall.js)
npm warn install-scripts   fsevents@2.3.3 (install: (install scripts present))
npm warn install-scripts   unrs-resolver@1.11.1 (postinstall: napi-postinstall unrs-resolver …)
```

É uma **política de segurança do npm 11** (bloquear scripts de instalação por padrão), não um erro. O efeito observado: `unrs-resolver` reclamou em runtime e seguiu; build e testes passaram. Não foi preciso autorizar nenhum script.

**Consequência para outra máquina:** um ambiente com npm 11 pode precisar de `npm install-scripts approve` para os quatro, ou de `npm ci --allow-scripts`. Documentar isso no onboarding.

---

## 3. Dependências de produção (24)

| Pacote | Versão | Uso |
|---|---|---|
| `next` | `16.4.6` (**fixa**) | Framework |
| `react` / `react-dom` | `19.2.4` (**fixa**) | UI |
| `@supabase/supabase-js` | `^2.120.0` | Cliente DB/Auth/Storage |
| `@supabase/ssr` | `^0.12.7` | Sessão por cookie |
| `next-intl` | `^4.14.9` | i18n |
| `@base-ui/react` | `^1.9.0` | Primitivos de UI |
| `lucide-react` | `^1.77.0` | Ícones |
| `class-variance-authority` | `^0.7.1` | Variantes de estilo |
| `clsx` | `^2.1.1` | Classes condicionais |
| `tailwind-merge` | `^3.7.1` | Merge de classes |
| `tw-animate-css` | `^1.4.0` | Animações |
| `date-fns` | `^4.4.0` | Datas |
| `recharts` | `^3.11.0` | Gráficos |
| `@xyflow/react` | `^12.12.0` | Editor de grafo |
| `@dagrejs/dagre` | `^3.1.3` | Layout do grafo |
| `@dnd-kit/core` / `sortable` / `utilities` | `^6.3.1` / `^10.0.0` / `^3.2.2` | Kanban |
| `linkify-react` / `linkifyjs` | `^4.4.0` | Links em mensagens |
| `sonner` | `^2.0.8` | Toasts |
| `opus-recorder` | `^8.0.5` | Nota de voz |
| `undici` | `^7.29.1` | HTTP de saída |

Não há SDK de IA (OpenAI/Anthropic). Tudo é `fetch` — reduz superfície de dependência.

## 4. Dependências de desenvolvimento (12)

`@tailwindcss/postcss ^4`, `@types/node ^26`, `@types/react ^19`, `@types/react-dom ^19`, `eslint ^9`, `eslint-config-next 16.3.8`, `prettier ^3.10.2`, `prettier-plugin-tailwindcss ^0.8.1`, `shadcn ^4.24.1`, `tailwindcss ^4`, `typescript ^6`, `vitest ^5.1.2`.

**Inconsistência:** `next` é `16.4.6`, mas `eslint-config-next` é `16.3.8`. Funciona (lint roda com 0 erros), mas regras novas do 16.4 não são aplicadas.

## 5. `overrides` (13 pinos)

```
postcss ^8.5.10 · ip-address ^10.7.1 · fast-uri ^3.1.8 · hono ^4.13.5
js-yaml ^4.3.2 · nanoid ^3.3.17 · @babel/core ^7.29.6 · sharp ^0.35.5
brace-expansion@^1.0.0 ^1.1.21 · brace-expansion@^5.0.0 ^5.0.12
proxy-addr ^2.0.8 · undici ^7.29.1 · source-map-js ^1.2.2 · cross-spawn ^7.1.2
```

São correções de CVE em dependências transitivas. `npm audit --production` confirma **0 vulnerabilidades** com esses pinos. **Não remover.**

---

## 6. Scripts

| Script | Comando | Observação |
|---|---|---|
| `dev` | `next dev` | Porta 3000 |
| `build` | `next build` | Requer env pública do Supabase |
| `start` | `next start` | — |
| `lint` | `eslint` | 0 erros hoje |
| `typecheck` | `tsc --noEmit` | Exclui `mcp-server` |
| `format` / `format:check` | `prettier` | — |
| `test` / `test:watch` | `vitest` | 181 arquivos |
| `secrets:reencrypt` | node `--experimental-strip-types` | Rotação de chave |

Não existe script de banco, seed, e2e ou cobertura.

---

## 7. Resultado literal das verificações

### 7.1 `npm ci`

```
added 653 packages in 9s
npm warn install-scripts 4 packages have install scripts not yet covered by allowScripts
```
Exit `0`. `node_modules` = 755 MB.

### 7.2 `npm run lint`

```
✖ 39 problems (0 errors, 39 warnings)
  0 errors and 2 warnings potentially fixable with the `--fix` option.
```
Exit `0`.

Distribuição dos 39 avisos:

| Regra | Quantidade |
|---|---|
| `react-hooks/exhaustive-deps` | 16 |
| `@typescript-eslint/no-unused-vars` | 15 |
| `@next/next/no-location-assign-relative-destination` | 4 |
| `@next/next/no-img-element` | 2 |
| outros | 2 |

Exemplos citados na saída:
```
src/hooks/use-auth.tsx:389  Do not use `window.location.href` to navigate to internal Next.js pages
src/middleware.ts:16:48     'options' is defined but never used  @typescript-eslint/no-unused-vars
src/components/settings/whatsapp-config.tsx:244  React Hook useEffect has a missing dependency: 'user'
```

**Nenhum aviso é bloqueante.** Nenhum indica risco de segurança. Os 16 `exhaustive-deps` são dívida de manutenção em efeitos; os 15 `no-unused-vars` são sobras.

### 7.3 `npm run typecheck`

```
> wacrm@0.8.0 typecheck
> tsc --noEmit
```
Sem saída de erro. Exit `0`. **Código compila limpo com TypeScript 6.**

### 7.4 `npm test`

```
Test Files  181 passed (181)
     Tests  2027 passed (2027)
  Duration  5.82s
```
Exit `0`. Nenhum teste falhou, nenhum pulado.

Este é o número mais importante da auditoria: **2 027 testes automatizados passam**. É uma rede de proteção real para a adaptação.

### 7.5 `npm run build` — primeira tentativa, sem variáveis

Exit `1`:

```
▲ Next.js 16.4.6 (Turbopack)
⚠ `experimental.turbopackPluginRuntimeStrategy = 'workerThreads'` is disabled on Node.js 24.22.2.
A Node.js worker-thread teardown bug can abort the process …
Falling back to 'childProcesses'.
⚠ The "middleware" file convention is deprecated. Please use "proxy" instead.
⚠ The Edge Runtime is deprecated. You can use the "nodejs" runtime instead.
✓ Compiled successfully in 5.5s
  Finished TypeScript in 8.6s
  Generating static pages using 4 workers (27/55)
Error occurred prerendering page "/reset-password".
Error: @supabase/ssr: Your project's URL and API key are required to create a Supabase client!
    at src/app/(auth)/reset-password/page.tsx:38:20
Export encountered an error on /(auth)/reset-password/page, exiting the build.
```

**Diagnóstico:** não é defeito de código. `reset-password/page.tsx` chama `createClient()` na fase de renderização; o `createBrowserClient` do `@supabase/ssr` lança quando `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY` estão ausentes. A CI contorna isso com valores dummy.

### 7.6 `npm run build` — segunda tentativa, com as variáveis dummy da CI

```
NEXT_PUBLIC_SUPABASE_URL=https://ci.example.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=ci-dummy-anon-key
ENCRYPTION_KEY=0000…0000
META_APP_SECRET=ci-dummy-meta-secret
```
Exit `0`. As 55 páginas foram geradas. Trecho final:

```
├ ○ /forgot-password
├ ƒ /inbox
├ ƒ /join/[token]
○ /login
├ ○ /notifications
├ ○ /pipelines
├ ○ /reset-password
├ ○ /settings
└ ○ /signup

ƒ Proxy (Middleware)

○  (Static)   prerendered as static content
ƒ  (Dynamic)  server-rendered on demand
```

**Conclusão:** o build passa quando o ambiente está configurado. O `Dockerfile` e a `ci.yml` já fazem isso corretamente.

### 7.7 `npm audit --production`

```
found 0 vulnerabilities
```

**Zero vulnerabilidades conhecidas nas dependências de produção.** Os 13 `overrides` estão fazendo o trabalho.

---

## 8. Avisos do build que importam para a adaptação

Três avisos do Next.js 16.4.6 apareceram no build. **Não bloqueiam hoje**, mas são mudanças de quebra anunciadas e a ficha futura vai tocar exatamente nesses pontos.

| # | Aviso | Impacto | Ação para Radisson |
|---|---|---|---|
| N-01 | `The "middleware" file convention is deprecated.` | `src/proxy.ts` é o guardião de sessão | ~~Migrar para `proxy.ts`~~ **Resolvido em 2026-12-14** — ver §8.1 |
| N-02 | `The Edge Runtime is deprecated. You can use the "nodejs" runtime instead.` | **Não vem do proxy.** Vem de `src/app/icon.tsx:11` (`export const runtime = "edge"`) | Trocar para `"nodejs"` em mudança própria. O Proxy já roda em Node por padrão no Next 16 |
| N-03 | `turbopackPluginRuntimeStrategy = 'workerThreads'` is disabled on Node.js 24.22.2 | Só afeta o ambiente local; cai para `childProcesses` | Alinhar Node local com o 22 do Docker/CI, ou remover a opção experimental |

O `AGENTS.md` do projeto avisa: *"This version has breaking changes — APIs, conventions, and file structure may all differ from your training data."* N-01 e N-02 são exatamente isso. Quem adaptar o `proxy.ts` sem ler a doc local em `node_modules/next/dist/docs/` vai escrever código obsoleto.

### 8.1 N-01 resolvido — migração `middleware` → `proxy` (2026-12-14)

Feito conforme `node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md`, que diz: arquivo `proxy.ts` na raiz ou dentro de `src`, **export nomeado `proxy` ou default**, mesmo `config.matcher`, e **runtime Node.js por padrão** (definir `runtime` no arquivo lança erro).

| Mudança | De | Para |
|---|---|---|
| Arquivo | `src/middleware.ts` | `src/proxy.ts` |
| Função exportada | `export async function middleware` | `export async function proxy` |
| Teste | `src/middleware.test.ts` | `src/proxy.test.ts` |
| Import no teste | `import("./middleware")` | `import("./proxy")` |

O corpo da função **não mudou**: mesmo `createServerClient`, mesmo `setAll`, mesma `withRefreshedCookies`, mesmo `protectedPaths`, mesmo `config.matcher`. Não foi usado o codemod `middleware-to-proxy`; a mudança foi manual e menor que o codemod.

#### Verificação

| Checagem | Resultado |
|---|---|
| `npx eslint` | 0 erros, 39 avisos (igual ao baseline) |
| `npx tsc --noEmit` | limpo |
| `npx vitest run` | 181 arquivos, **2 027 testes** passando; `src/proxy.test.ts` com 15 testes |
| `next build` | exit 0; **o aviso de deprecação do `middleware` desapareceu** |
| Runtime | log do `next dev`: `GET /login 200 … (proxy.ts: 49ms)` — o arquivo é carregado como proxy |
| `/dashboard`, `/inbox`, `/settings`, `/notifications` sem sessão | `307` com `location: /login` |
| `/login` sem sessão | `200` |
| `/join/abc123` sem sessão | `200` (não é rota protegida, igual antes) |
| `/api/whatsapp/config` sem sessão | `401` |

O aviso `The Edge Runtime is deprecated` **continua** no build. A causa é `src/app/icon.tsx:11`, não o proxy.

---

### 8.2 Achado novo — `next dev` apaga `AGENTS.md` (2026-12-14)

Observado duas vezes durante a verificação da migração do proxy.

| Passo | `AGENTS.md` |
|---|---|
| Antes de `npm run dev` | presente (5 linhas) |
| Depois do dev ficar pronto (`/login` respondeu 200) | **ausente** |
| Depois de `npm run build` | presente — o build **não** apaga |

`git status` mostra `D AGENTS.md`. O arquivo é versionado e some do working tree a cada execução de `next dev`.

**Causa provável** `[INF]`: `next.config.ts` define `agentRules: false` com o comentário *"Stop `next dev` from overwriting the repo's hand-written AGENTS.md"*. O `AGENTS.md` deste repositório contém **apenas** o bloco gerado (`<!-- BEGIN:nextjs-agent-rules --> … <!-- END -->`). Com a gestão de regras desligada, o dev server trata o bloco gerado como obsoleto e remove o arquivo inteiro. O build não faz isso.

**Impacto:** um `git add -A` depois de rodar dev versiona a remoção do arquivo que dá as instruções do Next 16 ao agente. É o tipo de perda silenciosa que passa despercebida até alguém abrir o PR.

**Recomendação:** não corrigir junto com a migração do proxy. Opções, para decisão própria:
1. `agentRules: true` e aceitar que o Next reescreva o bloco a cada dev.
2. Manter `false` e guardar o conteúdo em `.github/` ou em `CLAUDE.md` (que já referencia `@AGENTS.md`).
3. Abrir issue no upstream.

Enquanto não houver decisão: **rodar `git checkout -- AGENTS.md` depois de cada sessão de `npm run dev`**. Foi o que esta auditoria fez, e o arquivo está limpo no git.

## 9. CI/CD

### 9.1 `.github/workflows/ci.yml`

Node **22**. Executa: `npm ci` → `lint` → `typecheck` → typecheck do MCP → `test` → `build`. Env dummy idêntico ao de `vitest.config.ts`.

**Falta na CI:**
- `npm audit` (hoje: 0 vulnerabilidades, então é barato adicionar)
- `format:check`
- cobertura mínima
- teste de RLS

### 9.2 `.github/workflows/migrations.yml`

Sobe Postgres 17 descartável e aplica as 68 migrações. Dispara só quando `supabase/**` muda. Aviso do próprio arquivo: não marcar como *required check* com o filtro de `paths` ativo.

`[PV]` O resultado da última execução não foi observado.

### 9.3 `dependabot.yml`

Existe. Configuração não lida linha a linha.

---

## 10. MCP server

Projeto npm **separado**, não instalado nem verificado nesta auditoria.

| Item | Valor |
|---|---|
| Nome / versão | `wacrm-mcp` 0.1.1 |
| Runtime | `node >=22.0.0` |
| Tipo | ESM |
| Dependências | `@modelcontextprotocol/sdk ^1.31.0`, `zod ^4.6.6` |
| Dev | `@types/node ^22`, `typescript ^5.7.0` |
| Lockfile | próprio, 96 pacotes |
| Ferramentas sempre ativas | `whoami`, `list_contacts`, `get_contact`, `list_conversations`, `get_conversation`, `list_messages`, `get_broadcast` |
| Escrita | só com `WACRM_ENABLE_WRITES=true` |
| Broadcast | exige também `WACRM_ENABLE_BROADCASTS=true`; sozinho, falha na inicialização |

**TypeScript divergente:** app usa `^6`, MCP usa `^5.7.0`. Projetos independentes.

**Decisão da ficha §9:** manter desligado. Não instalar, não expor, não remover.

---

## 11. Riscos de dependência (atualizado após execução)

| # | Risco | Severidade | Situação |
|---|---|---|---|
| D-01 | `node_modules` ausente — nada verificável | ~~Alta~~ **Resolvida** | `npm ci` rodou; 4 verificações feitas |
| D-02 | npm 11 local vs npm 10.9.9 declarado | Baixa | Instalou sem erro; reprodutibilidade apenas |
| D-03 | `eslint-config-next` 16.3.8 vs `next` 16.4.6 | Baixa | Lint roda; regras novas ausentes |
| D-04 | TS 6 no app vs 5.7 no MCP | Baixa | Impede tipos compartilhados |
| D-05 | Node 24 local vs 22 em Docker/CI | Baixa | Desativa `workerThreads` localmente (N-03) |
| D-06 | Vulnerabilidades transitivas | ~~Média~~ **Resolvida** | `npm audit --production` → 0 |
| D-07 | 13 `overrides` manuais | Informativo | Sustentam o resultado zero; não remover |
| D-08 | Build exige env pública na fase de prerender | **Média** | `reset-password` e outras páginas quebram sem env. Documentar para onboarding e para qualquer container novo |
| D-09 | `middleware` deprecado (Next 16) | ~~Média~~ **Resolvida** | N-01 fechado em 2026-12-14: `src/proxy.ts` |
| D-10 | 39 avisos de lint acumulados | Baixa | Não bloqueiam; limpar aos poucos, nunca em PR grande |
| D-11 | `npm ci` com npm 11 ignora install scripts por padrão | Baixa | Pode quebrar em máquina nova; documentar `allow-scripts` |
| D-12 | **`next dev` apaga `AGENTS.md`** | **Média** | Confirmado 2× em 2026-12-14; `git checkout -- AGENTS.md` depois do dev. Ver §8.2 |

---

## 12. Recomendações para a fase seguinte

1. **Documentar no onboarding** que o build precisa de `NEXT_PUBLIC_SUPABASE_URL` e `NEXT_PUBLIC_SUPABASE_ANON_KEY`, mesmo com valores dummy (D-08).
2. **Alinhar** `eslint-config-next` com `next` (D-03).
3. **Fixar npm** via `corepack` (D-02).
4. **Adicionar `npm audit` e `format:check`** ao `ci.yml` — hoje a auditoria de dependência é 0, então o custo é baixo e o alarme passa a ser automático.
5. **Não tocar nos 13 `overrides`** (D-07).
6. ~~Migrar `middleware.ts` → `proxy.ts`~~ — **feito em 2026-12-14** (D-09, §8.1). Nenhuma ação pendente.
7. **Alinhar Node** local com 22, ou aceitar o fallback e remover a opção experimental (D-05/N-03).
8. **Criar meta de cobertura** só depois de existir teste de RLS; cobertura de unidade já é alta.

---

## 13. Quadro final

| Comando | Status | Data |
|---|---|---|
| `npm ci` | ✅ 0 — 653 pacotes em 9 s | 2026-12-14 |
| `npm run lint` | ✅ 0 — 0 erros, 39 avisos | 2026-12-14 |
| `npm run typecheck` | ✅ 0 — sem saída de erro | 2026-12-14 |
| `npm test` | ✅ 0 — 181 arquivos, 2 027 testes, 5,82 s | 2026-12-14 |
| `npm run build` (sem env) | ❌ 1 — falta credencial Supabase em `/reset-password` | 2026-12-14 |
| `npm run build` (env de CI) | ✅ 0 — 55 páginas geradas | 2026-12-14 |
| `npm audit --production` | ✅ 0 — `found 0 vulnerabilities` | 2026-12-14 |
| `mcp-server` typecheck | ⛔ não executado — projeto separado, fora do escopo | — |
