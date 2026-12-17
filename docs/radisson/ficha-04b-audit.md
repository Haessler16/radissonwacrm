# Ficha 04B — Auditoria da base de conhecimento (pré-implementação)

**Data:** 2026-12-17  
**Branch:** `dev`  
**Escopo:** auditoria da Ficha 04A antes de implementar a Ficha 04B.

## 1. O que já está implementado e funciona

- Tabelas `ai_knowledge_documents` e `ai_knowledge_chunks` (migração 030), com
  FTS e `vector(1536)`.
- Metadados hoteleiros em `ai_knowledge_documents` (migração 072):
  `category`, `audience`, `status`, `language`, `source`, `valid_from`,
  `valid_to`, `last_reviewed_at`, `approved_by`, `approved_at`.
- RLS de leitura em documentos e chunks por `knowledge.read` e
  `knowledge.read_internal`; `staff` invisível para quem não tem leitura
  interna.
- Funções puras em `src/lib/hotel/knowledge.ts`: `isKnowledgeRetrievable`,
  `isWithinValidity`, `approveKnowledge`, `effectiveKnowledgeStatus`.
- RPCs de RAG (`match_ai_knowledge_fts` e `match_ai_knowledge_semantic`)
  recriadas na 072 com `p_audience` padrão `guest`, filtrando
  `status = 'approved'` e vigência; continuam `SECURITY INVOKER` (032).
- Matriz de capacidades TS/SQL com `knowledge.read`, `knowledge.read_internal`,
  `knowledge.create` e `knowledge.approve`; helper `has_capability`.
- Auditoria `hotel_audit_events` (insert-only, leitura por supervisão) e
  `src/lib/hotel/audit.ts`.
- Página `/knowledge` com guarda `knowledge.read` e rota de navegação.

## 2. O que existe parcialmente

- **Ciclo de vida:** apenas `draft`, `pending`, `approved`, `expired`. Faltam
  `rejected` e `archived`.
- **Audiência:** apenas `guest` e `staff`. Falta `both`.
- **Modelo funcional:** faltam `question`, `department`, `next_review_at`,
  `version`, histórico por versões e motivo de rejeição. O responsável pode ser
  mapeado para `created_by` e o aprovador já existe (`approved_by`).
- **Permissões de escrita:** a policy de `UPDATE` permite ao autor alterar o
  próprio documento e a aprovação não exige aprovador diferente do autor. O
  `INSERT` direto também aceita `status = 'approved'` no corpo.
- **APIs `/api/ai/knowledge*`:** CRUD legado com `requireRole('admin')`,
  `account_id`/`created_by` definidos no servidor (bom), mas sem ciclo de vida,
  sem auditoria, sem versionamento e com `DELETE` físico.
- **RAG:** `retrieveKnowledge` usa as RPCs sem `p_audience`, sem idioma, sem
  departamento, sem versão e devolve apenas `string[]`. Não há
  `ai_knowledge_uses` nem registro de fonte/score/versão/handoff.
- **Sem evidência:** o prompt já manda fazer handoff, mas o caminho automático
  não responde de forma determinística em pt-BR nem registra o handoff.
- **Ingestão:** indexa qualquer documento (inclusive rascunho); a segurança
  depende só do filtro SQL, mas não há versão nem reindexação ligada à
  aprovação.
- **UI real:** `/knowledge` é apenas tela de fundação. Existe ainda o card
  legado `AiKnowledgeCard` nas configurações de IA, que usa o CRUD antigo.

## 3. O que falta

- Modelo com `rejected`, `archived`, `both`, `question`, `department`,
  `next_review_at`, `version`, `root_id` e histórico.
- Edição de aprovado criando nova versão `draft` sem sobrescrever a versão
  publicada.
- Capacidades `knowledge.update`, `knowledge.submit`, `knowledge.archive` em
  TS e SQL.
- Escrita exclusivamente por RPCs auditadas (criação, edição, envio, revisão,
  arquivamento, expiração).
- Repositório de importação JSON/CSV com pré-visualização, validação,
  duplicados e criação apenas `draft`.
- Tela de gestão em `/knowledge`: listagem, busca, filtros, editor, aprovação,
  rejeição com motivo, arquivamento com confirmação e histórico.
- Filtros RAG por conta, estado, vigência, audiência (`both`), idioma,
  departamento (contexto interno) e versão; retorno estruturado com fonte.
- Tabela `ai_knowledge_uses` e registro em respostas assistidas/handoff.
- Seed de rascunhos com dados confirmados do Radisson, sem publicar.
- Testes de domínio, importação, RAG, segurança/RLS e documentação final.

## 4. O que pode ser reutilizado

- Tabelas e chunks existentes; não recriar.
- `hotel_role_for`, `has_capability`, `role_capabilities`, RLS de leitura e
  `hotel_audit_events`.
- Helpers de vigência em `src/lib/hotel/knowledge.ts` (estender, sem quebrar).
- `chunkText`, `embedTexts` e o fluxo híbrido FTS + semântica.
- `buildSystemPrompt`, `generateReply`, handoff e envio existentes no
  auto-reply.
- Categorias de conversa e departamentos existentes; categorias faltantes
  (“Restaurantes e serviços”, “Políticas do hotel”, “Informações gerais”) podem
  ser acomodadas sem duplicar: `hotel_services` cobre restaurantes/serviços e
  `other` cobre informações gerais; políticas usam as categorias específicas
  (tarifas, cancelamentos, reservas, estacionamento). Documentar no editor.

## 5. Riscos de segurança e consistência

1. **Autoaprovação / bypass de RLS:** autor com `knowledge.create` pode hoje
   inserir/atualizar `status = 'approved'` via PostgREST. Correção: revogar
   escrita direta de `authenticated` e centralizar em RPCs `SECURITY DEFINER`
   com `has_capability`, validação de transição e auditoria; aprovação exige
   `approved_by <> created_by`.
2. **Publicação silenciosa:** editar aprovado no próprio registro alteraria o
   conteúdo oficial. Correção: nova linha `draft` na mesma família (`root_id`)
   com `version + 1`; a aprovada permanece até a nova aprovação.
3. **Chunks de versão antiga:** ao aprovar uma nova versão, arquivar a anterior
   na mesma transação; o filtro RAG por `status = 'approved'` exclui os chunks
   antigos.
4. **Filtro RAG incompleto:** 072 não conhece `both`, idioma, departamento,
   versão nem retorna fonte. Correção: novas RPCs (dropar as antigas, sem
   overload) e retorno estruturado.
5. **Vigência `date`:** `valid_to` como data era meia-noite no banco. A API
   normalizará data pura para o fim do dia UTC; RAG sempre filtra por data,
   independentemente do estado persistido.
6. **Sem evidência:** modelo poderia inventar. Correção: short-circuit em
   pt-BR + handoff registrado em `ai_knowledge_uses`.
7. **Prompt injection:** conteúdo importado é dado não confiável. Reforçar
   delimitadores no prompt e não indexar ou elevar instruções.
8. **Exposição de conteúdo:** moderar `ai_knowledge_uses` (sem texto), RLS de
   leitura por supervisão e nenhuma exposição ao hóspede.

## 6. Arquivos e migrações que realmente precisam mudar

- **Nova migração:** `supabase/migrations/077_hotel_knowledge_lifecycle.sql`
  (última existente confirmada: `076`).
- **Domínio:** `src/lib/hotel/{types,capabilities,audit,knowledge}.ts`.
- **IA/RAG:** `src/lib/ai/{knowledge,defaults,auto-reply}.ts`,
  `src/app/api/ai/{draft,playground}/route.ts` e novos helpers de
  idioma/traço.
- **APIs:** substituir `src/app/api/ai/knowledge/route.ts`,
  `src/app/api/ai/knowledge/[id]/route.ts`,
  `src/app/api/ai/knowledge/reindex/route.ts`; adicionar rotas de transição e
  importação.
- **UI:** `src/app/(dashboard)/knowledge/page.tsx` + componentes novos de
  conhecimento; card legado de configurações passa a apontar para `/knowledge`
  ou permanece somente leitura (sem escrita antiga).
- **Seeds:** `supabase/seed/knowledge-radisson-drafts.json` e/ou
  `docs/radisson/knowledge-import-template.csv`.
- **Testes/CI:** testes de domínio/importação/RAG e
  `supabase/ci/hotel-rls-checks.sql`, `src/lib/security/rls-suite.test.ts`.
- **Documentação:** este arquivo, `ficha-04b-implementation.md`,
  `implementation-status.md` e `knowledge-base.md`.

## 7. Plano mínimo de implementação

1. Migração 077 incremental: colunas, constraints, capacidades, RPCs de ciclo
   de vida, RPCs RAG com filtros, `ai_knowledge_uses`, índice de versão
   aprovada única e rollback documentado.
2. Estender tipos, matriz TS, auditoria e funções puras de domínio.
3. APIs de conhecimento sobre as RPCs; importação JSON/CSV com preview e
   criação em `draft`; reindexação apenas de aprovados.
4. RAG com opções de audiência/idioma/departamento, hits estruturados e
   registro de uso; resposta sem evidência + handoff.
5. UI `/knowledge` completa e acessível, com estados textuais e confirmações.
6. Seed de rascunhos do Radisson e testes.
