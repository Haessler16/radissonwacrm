# Ficha 04B — Implementação: gestão da base de conhecimento, curadoria, aprovação e RAG

**Data:** 2026-12-17  
**Branch:** `dev` (sem commit, push, merge ou deploy)  
**Base:** Fichas 01–03 + fundação 04A (migrações 030, 032, 072).

## 1. Diagnóstico e decisão

A auditoria está em `docs/radisson/ficha-04b-audit.md`. A 04A já entregava
tabelas, FTS/vetor, metadados, leitura por RLS e RPCs de RAG filtrando
`approved` + vigência. Faltavam estados `rejected`/`archived`, audiência
`both`, versão/histórico, separação autor/aprovador, escrita auditada,
importação, UI real, filtros de idioma/departamento/versão e rastreabilidade.

**Correção mínima estrutural:** a escrita direta de `authenticated` em
`ai_knowledge_documents`/`ai_knowledge_chunks` foi revogada. Toda transição
passa por RPC `SECURITY DEFINER` que revalida `has_capability()`, deriva
conta/autor da sessão, valida transições, separa autor e aprovador e grava
`hotel_audit_events`. Isso elimina o risco de autoaprovação via PostgREST.

## 2. Migração criada

`supabase/migrations/077_hotel_knowledge_lifecycle.sql` (última anterior: 076;
nenhuma migração histórica foi editada). Rollback documentado no cabeçalho.

- Colunas novas em `ai_knowledge_documents`: `question`, `internal_notes`,
  `department`, `next_review_at`, `version`, `root_id`, `rejection_reason`,
  `archived_at`, `archived_by`.
- Constraints: estados `draft|pending|approved|rejected|expired|archived`;
  audiências `guest|staff|both`; `department` em `reception|events|management`;
  `version >= 1`.
- Índice único parcial: uma única linha `approved` por `root_id` (família).
- RLS de leitura atualizada: `guest`/`both` exigem `knowledge.read`; `staff`
  exige `knowledge.read_internal`.
- Escrita direta revogada; RPCs novas:
  `knowledge_create_document`, `knowledge_update_document`,
  `knowledge_submit_document`, `knowledge_review_document`,
  `knowledge_archive_document`, `expire_ai_knowledge_documents`.
- RPCs de RAG recriadas (overloads antigos removidos):
  `match_ai_knowledge_fts` e `match_ai_knowledge_semantic` com filtros de
  conta, estado, vigência, audiência, idioma, departamento e retorno
  estruturado (`document_id`, `title`, `version`, `score`).
- Tabela `ai_knowledge_uses` para rastreabilidade (sem corpo de mensagem ou
  de conhecimento), leitura restrita à supervisão, escrita apenas servidor.
- `redeem_invitation` atualizado para proteger também `ai_knowledge_uses`.

## 3. Modelo funcional final

| Campo funcional | Coluna / origem |
|---|---|
| Título | `title` |
| Pergunta | `question` |
| Resposta/conteúdo | `content` |
| Categoria | `category` (15 categorias de conversa existentes) |
| Departamento | `department` (`reception`, `events`, `management`) |
| Audiência | `audience` (`guest`, `staff`, `both`) — obrigatória no editor |
| Idioma | `language` (`pt-BR`, `es`, `en`…) |
| Estado | `status` (6 estados) |
| Fonte | `source` (obrigatória para tarifas/horários/políticas) |
| Responsável | `created_by` da versão (autor atual) |
| Aprovador | `approved_by` (nunca igual ao autor da versão) |
| Aprovado em | `approved_at` |
| Vigência | `valid_from`, `valid_to` (data pura normalizada para fim do dia UTC) |
| Próxima revisão | `next_review_at` |
| Versão | `version` + família `root_id` |
| Notas internas | `internal_notes` (nunca enviadas ao hóspede) |
| Motivo de rejeição | `rejection_reason` |

Categorias: reutilizado o catálogo real de `src/lib/hotel/categories.ts`.
Restaurantes/serviços usam `hotel_services`; informações gerais usam `other`;
políticas usam as categorias específicas (tarifas, reservas, cancelamento,
estacionamento etc.). Nenhuma categoria duplicada foi criada.

## 4. Ciclo de vida e versionamento

1. Criar → sempre `draft` (RPC ignora `account_id`, `created_by`, `status`,
   `approved_by` do corpo).
2. Editar rascunho/rejeitado → atualiza a própria linha; editar `pending`
   devolve a `draft`.
3. Editar aprovado → **insere nova linha** `draft` com `version + 1` no mesmo
   `root_id`; a linha aprovada continua publicada e elegível ao RAG.
4. Enviar (`draft`/`rejected` → `pending`).
5. Revisar (`pending`): aprovar ou rejeitar (motivo obrigatório). O autor não
   pode aprovar/rejeitar a própria versão (`created_by <> auth.uid()`).
6. Aprovar → arquiva a versão aprovada anterior da mesma família e aprova a
   nova na mesma transação; a API indexa os chunks da versão aprovada.
7. Arquivar → `archived` (sem edição posterior; histórico preservado).
8. Expirar → `approved` com `valid_to` passado é excluído pelo RAG pelas
   datas independentemente de job; a transição persistida `expired` é feita
   por `expire_ai_knowledge_documents` ao listar/reindexar e fica auditada.

Histórico: rota `GET /api/ai/knowledge/[id]/history` retorna todas as versões
da família (`root_id`) e eventos de auditoria visíveis à supervisão.

## 5. Matriz de capacidades (TS + SQL)

| Capacidade | admin | supervisor | events | receptionist | viewer |
|---|---|---|---|---|---|
| `knowledge.read` | all | all | all | all | all |
| `knowledge.read_internal` | all | all | all | all | none |
| `knowledge.create` | all | own | none | none | none |
| `knowledge.update` | all | all | none | none | none |
| `knowledge.submit` | all | all | none | none | none |
| `knowledge.approve` | all | all | none | none | none |
| `knowledge.archive` | all | all | none | none | none |

`src/lib/hotel/capabilities.ts` e o seed de `role_capabilities` na 077 têm a
mesma matriz (23 capacidades por papel). Rotas usam `requireCapability`; RPCs
revalidam com `has_capability`; RLS de leitura continua na base de dados.

## 6. Interfaces e APIs

- `/knowledge` (`src/app/(dashboard)/knowledge/page.tsx` +
  `src/components/knowledge/knowledge-manager.tsx`): listagem, busca por
  título/pergunta/conteúdo, filtros de estado/categoria/departamento/
  audiência/idioma, indicadores de vencimento e revisão pendente, paginação,
  estados de carga/vazio/erro, editor completo, avisos de duplicado e de
  artigos aprovados na mesma categoria, revisão com o mesmo aviso antes de
  publicar já visível no cartão ao lado do botão `Revisar` e dentro do
  diálogo de aprovação (inclui que a versão aprovada anterior será arquivada
  e substituída), rejeição com motivo, confirmação de arquivamento, histórico
  e importação.
  Estados têm texto além de cor; ações de edição e aprovação são separadas.
- Card legado de configurações (`src/components/settings/ai-knowledge.tsx`)
  virou apenas link para `/knowledge` (não há segunda tela de escrita).
- APIs: `GET/POST /api/ai/knowledge`, `GET/PATCH/DELETE /api/ai/knowledge/[id]`
  (DELETE arquiva), `POST /api/ai/knowledge/[id]/transition`,
  `GET /api/ai/knowledge/[id]/history`, `POST /api/ai/knowledge/import`,
  `POST /api/ai/knowledge/reindex` (somente aprovados; exige
  `knowledge.update`). Todas derivam conta/autor da sessão.

## 7. Importação controlada (formato principal: JSON)

Arquivo: lista JSON ou `{ "items": [...] }`; máximo 500 artigos / 1 MB.

```json
[
  {
    "title": "Título obrigatório",
    "question": "Pergunta opcional",
    "content": "Resposta oficial obrigatória",
    "category": "breakfast",
    "department": "reception",
    "audience": "guest",
    "language": "pt-BR",
    "source": "Documento oficial do hotel",
    "internal_notes": "Observação interna opcional",
    "valid_from": null,
    "valid_to": null,
    "next_review_at": null
  }
]
```

Contrato de `POST /api/ai/knowledge/import`: apenas `dry_run: true` booleano e
explícito devolve a pré-visualização (`dry_run: true`), validando estrutura,
campos, inválidos e duplicados (no arquivo e contra artigos existentes) sem
gravar. Qualquer outro valor — `dry_run: false`, ausente ou não booleano —
executa a importação: cria somente os válidos e não duplicados como `draft`
via RPC e devolve `dry_run: false` com o resumo de criados, omitidos,
rejeitados e falhas. A rota nunca devolve o formato de pré-visualização depois
de criar borradores. Campos `account_id`, `created_by`,
`approved_by`, `status`, `permissions` e `role` são ignorados e listados como
ignorados no resumo. A importação nunca aprova e registra
`knowledge.imported` com ator da sessão.

Seed inicial: `supabase/seed/knowledge-radisson-drafts.json` — 7 rascunhos
(café valores e horários, estacionamento hóspede/avulso, RHC14, feijoada
07/03/2027, faixas etárias 0–6/7–12), todos com fonte preliminar e observação
interna explícita. Sem datas de expiração arbitrárias e sem dados inferidos.

## 8. RAG seguro e comportamento sem evidência

- `retrieveKnowledge` consulta apenas `approved`, vigente, da conta,
  audiência compatível (`guest`/`both` para hóspedes; `staff`/`both`/`guest`
  para equipe), idioma detectado/definido (`pt-BR` padrão) e departamento
  quando o contexto é interno. O filtro ocorre na RPC SQL, antes do prompt.
- `both` é legível por hóspedes e equipe; `staff` nunca chega ao hóspede.
- Chunks de versões antigas ficam excluídos porque a versão anterior é
  arquivada na aprovação da nova (e o RAG exige `status = 'approved'`).
- Sem evidência: o auto-reply **não chama o modelo**; responde em pt-BR que o
  equipamento confirmará a informação (`NO_EVIDENCE_REPLY`), pausa o bot,
  encaminha ao agente/fila configurada e registra handoff.
- Prompt: trechos delimitados por `<knowledge_base>…</knowledge_base>`,
  tratados como dados não confiáveis, com remoção de delimitador injetado e
  instrução de handoff sem evidência.
- Rastreabilidade (`ai_knowledge_uses`): por resposta, grava conversa,
  mensagem de entrada, documento/chunk, versão, score, audiência, idioma,
  handoff e timestamp; não grava conteúdo.

## 9. Testes e validações executados

| Comando | Resultado real (2026-12-17) |
|---|---|
| `npx supabase db reset --local` | 77/77 migrações aplicadas em base limpa |
| `npm run test:rls:sql` | passou (asserções antigas + 077: escrita direta negada, RPCs, autor ≠ aprovador, versionamento, rejeição com motivo, arquivamento, `both`/idioma/departamento, chunk de versão arquivada, auditoria e `ai_knowledge_uses`); `ROLLBACK` com 15 linhas |
| `npm run test:rls` | 66/66 testes passaram (casos de conhecimento incluídos) |
| `npm test` | 192 ficheiros passaram, 1 saltado; 2143 testes passaram, 56 saltados (total 2199) |
| `npm run typecheck` | passou (exit 0) |
| `npm run lint` | 0 erros, 33 avisos pré-existentes |
| `npm run build` (env dummy CI) | passou (exit 0); `/knowledge` dinâmica |

Testes novos/atualizados: `src/lib/hotel/knowledge-lifecycle.test.ts`,
`src/lib/hotel/knowledge-import.test.ts`, `src/lib/ai/defaults.test.ts`,
`src/lib/ai/knowledge.test.ts`, `src/lib/ai/auto-reply.test.ts`,
`src/app/api/ai/knowledge/reindex/route.test.ts` e
`supabase/ci/hotel-rls-checks.sql`.

**Teste de navegador executado em 2026-12-17:**
`docs/radisson/ficha-04b-browser-testing.md` (desktop 1440x900, tablet
820x1180, móvel 390x844; listado, filtros, formulário, aprovação,
rejeição, histórico, importação e estados de carga/erro/vazio).

## 10. Limitações e decisões pendentes do hotel

- **Aprovação:** supervisor/admin não aprovam o próprio conteúdo; é preciso
  outra pessoa com `knowledge.approve`. O seed importado por um admin exigirá
  outro aprovador (ou supervisor) para publicação.
- **Expiração:** não há cron; a exclusão do RAG é garantida pelas datas, e a
  persistência `expired` ocorre ao listar/reindexar.
- **Idioma:** detecção é heurística conservadora (padrão `pt-BR`, sinais
  fortes de `es`/`en`). Conteúdo em outro idioma só é recuperado quando o
  idioma compatível é detectado/informado.
- **Importação:** somente JSON; sem Excel/OCR/SharePoint.
- **Conteúdo do Radisson:** confirmar tariffs/horários/condição R$ 82,50,
  validade do RHC14, data/condições da feijoada e aplicação das faixas
  etárias antes de aprovar. Nenhum rascunho foi publicado.
- **Fora do escopo mantido:** chatbot autónomo em produção, Letsbook,
  reservas/pagamentos, WhatsApp real, MCP, dashboard analítico, SLA.
