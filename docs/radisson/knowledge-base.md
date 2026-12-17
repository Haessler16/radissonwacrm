# Base de conhecimento

## 1. Modelo atual (migração 077, Ficha 04B)

`ai_knowledge_documents` mantém os metadados da 072 e acrescenta:

| Coluna | Valores / regra |
|---|---|
| `status` | `draft`, `pending`, `approved`, `rejected`, `expired`, `archived` — só `approved` vigente responde |
| `audience` | `guest`, `staff`, `both` — obrigatória; `staff` nunca vai ao hóspede |
| `question` | pergunta frequente opcional |
| `internal_notes` | observação interna, nunca enviada ao hóspede |
| `department` | `reception`, `events`, `management` |
| `language` | `pt-BR` (padrão), `es`, `en`… |
| `source` | obrigatória para tarifas, horários e políticas |
| `valid_from`, `valid_to` | vigência; data pura normalizada ao fim do dia UTC |
| `next_review_at` | próxima revisão recomendada |
| `version`, `root_id` | versão e família (uma única versão `approved` por família) |
| `rejection_reason`, `archived_at`, `archived_by` | rejeição/arquivamento |
| `created_by` / `approved_by`, `approved_at`, `last_reviewed_at` | responsável/autor, aprovador e datas |

Categorias: as 15 categorias de conversa existentes. Restaurantes/serviços →
`hotel_services`; informações gerais → `other`; políticas → categorias
específicas.

## 2. Ciclo de vida e escrita

- Escrita direta de `authenticated` em documentos/chunks foi revogada.
- RPCs auditadas: `knowledge_create_document`, `knowledge_update_document`,
  `knowledge_submit_document`, `knowledge_review_document`,
  `knowledge_archive_document`, `expire_ai_knowledge_documents`.
- Editar aprovado cria nova linha `draft` (`version + 1`) no mesmo `root_id`;
  a aprovada continua publicada até a aprovação da nova, quando é arquivada.
- O autor não aprova/rejeita a própria versão; rejeição exige motivo.
- Eventos auditados: `knowledge.created`, `.updated`, `.submitted`,
  `.version_created`, `.approved`, `.rejected`, `.archived`, `.expired`,
  `.imported`.

## 3. RAG

`match_ai_knowledge_fts` e `match_ai_knowledge_semantic` (migração 077) filtram
antes do prompt: conta, `status = 'approved'`, `valid_from <= NOW() <=
valid_to`, audiência (`guest`/`both` para hóspedes; equipe inclui `staff`),
idioma (`p_language`, padrão `pt-BR`) e departamento (`p_department`, usado no
contexto interno). Retornam `document_id`, `title`, `version` e `score`.

Sem evidência aprovada, o auto-reply não chama o modelo: envia mensagem curta
em pt-BR dizendo que a equipe confirmará, pausa o bot, encaminha ao Inbox e
registra handoff em `ai_knowledge_uses`.

`ai_knowledge_uses` guarda conta, conversa, mensagem, documento/chunk, versão,
score, audiência, idioma, handoff e data — sem corpo de mensagem/conhecimento.
Leitura por supervisão; escrita apenas servidor.

## 4. RLS

- `SELECT` de documento/chunk: `knowledge.read` e (`guest`/`both` ou
  `knowledge.read_internal` para `staff`).
- `INSERT/UPDATE/DELETE` diretos: negados; somente RPCs `SECURITY DEFINER`.
- `ai_knowledge_uses`: `SELECT` exige `conversation.supervise`; escrita
  exclusiva do servidor.

## 5. Gestão, importação e seed

- Tela `/knowledge`: listagem, filtros, editor, revisão/aprovação, rejeição
  com motivo, arquivamento confirmado, histórico e importação.
- Importação JSON: somente `dry_run: true` explícito pré-visualiza sem gravar;
  ausente/false/outro valor cria apenas `draft` e devolve `dry_run: false`.
  Ignora campos de conta/autor/status/permissões. Ver
  `docs/radisson/ficha-04b-implementation.md` §7.
- Seed de rascunhos: `supabase/seed/knowledge-radisson-drafts.json`.
- Pendente: revisão oficial do hotel dos dados do seed antes de aprovar.
