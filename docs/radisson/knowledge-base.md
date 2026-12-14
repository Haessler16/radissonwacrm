# Base de conhecimento

## 1. Metadados novos

`ai_knowledge_documents` (migração 072):

| Coluna | Valores | Regra |
|---|---|---|
| `status` | draft, pending, approved, expired | Só `approved` responde |
| `audience` | guest, staff | `staff` nunca vai ao hóspede |
| `category` | as 15 categorias de conversa | Mesma etiqueta do atendimento |
| `language` | texto, padrão `pt-BR` | — |
| `source` | texto | Origem do conteúdo |
| `valid_from`, `valid_to` | timestamptz | Vigência inclusiva |
| `last_reviewed_at` | timestamptz | Última revisão |
| `approved_by`, `approved_at` | uuid, timestamptz | Quem aprovou e quando |

Documentos existentes foram migrados para `approved`/`guest`: eles já
respondiam aos hóspedes, e marcá-los como rascunho esvaziaria o bot sem aviso.

## 2. Regras implementadas

`src/lib/hotel/knowledge.ts`:

- `isKnowledgeRetrievable` — `approved`, dentro da vigência, e `guest` não
  recebe `staff`.
- `isWithinValidity` — `valid_to` em formato de data cobre o dia inteiro.
- `approveKnowledge` — exige aprovador, recusa documento expirado, grava
  `approved_by`, `approved_at` e `last_reviewed_at`.
- `effectiveKnowledgeStatus` — `approved` com `valid_to` no passado aparece
  como `expired` mesmo sem job de expiração.

## 3. RAG

As RPCs `match_ai_knowledge_fts` e `match_ai_knowledge_semantic` foram
recriadas com filtro obrigatório:

```sql
JOIN ai_knowledge_documents d ON d.id = c.document_id
WHERE d.status = 'approved'
  AND (d.valid_from IS NULL OR d.valid_from <= NOW())
  AND (d.valid_to   IS NULL OR d.valid_to   >= NOW())
  AND (p_audience = 'staff' OR d.audience = 'guest')
```

As versões de 3 argumentos foram **removidas** (não apenas substituídas): um
`CREATE OR REPLACE` com parâmetro novo criaria overload e deixaria a função
sem filtro acessível. `p_audience` tem default `guest`, então um chamador
antigo nunca recebe conteúdo interno.

## 4. RLS

- `SELECT` de documento exige `knowledge.read`; `staff` exige também
  `knowledge.read_internal`.
- `INSERT` exige `knowledge.create` e `created_by = auth.uid()`.
- `UPDATE` exige `knowledge.approve`, ou o autor editando o próprio rascunho.
- `DELETE` exige `knowledge.approve`.
- `ai_knowledge_chunks` segue o documento.

## 5. Pendências

- Tela de revisão/aprovação (Fase 5).
- Registro de `ai_knowledge_uses` (qual trecho sustentou a resposta).
- Delimitadores e validação de saída no prompt.
- Revisão dos textos oficiais do hotel (bloqueio B-07).
