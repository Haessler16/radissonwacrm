# Eventos de auditoria

## 1. Tabela

`hotel_audit_events` (migração 072):

| Coluna | Conteúdo |
|---|---|
| `id` | uuid |
| `account_id` | conta da operação |
| `actor_user_id` | quem agiu — vem da sessão, nunca do corpo da requisição |
| `action` | ver lista abaixo |
| `entity_type` | conversation, document, knowledge, member |
| `entity_id` | uuid da entidade, quando houver |
| `metadata` | jsonb pequeno, sem conteúdo sensível |
| `created_at` | default `now()` |

Índices: `(account_id, created_at desc)` e `(entity_type, entity_id)`.

## 2. Ações

`conversation.assigned`, `.transferred`, `.status_changed`, `.resolved`,
`.reopened`, `.ai_disabled`, `.ai_enabled`; `document.uploaded`,
`.deleted`, `.approved`; `knowledge.approved`, `.rejected`;
`permissions.changed`; `member.department_changed`.

## 3. Regras

- **Somente inserção.** `authenticated` tem apenas `SELECT`; não há política de
  INSERT, UPDATE ou DELETE. A gravação é feita pelo servidor com service role.
- **Identidade do servidor.** `buildAuditEvent` exige `actorUserId`; os
  chamadores passam `ctx.userId`. O cliente não escolhe autor nem data.
- **Sem conteúdo.** `sanitizeMetadata` remove chaves com `token`, `secret`,
  `password`, `api_key`, `content`, `message_text` e corta valores em 500
  caracteres.
- **Leitura.** `SELECT` exige `conversation.supervise` na conta. Eventos e
  Consulta não leem auditoria.

## 4. Estado

Tabela, RLS, construtor e testes prontos. Os call sites (atribuição,
transferência, aprovação, upload) ainda não gravam eventos — eles chegam com
os endpoints das Fases 3, 5 e 6. O teste local confirma que um usuário de
Eventos vê 0 linhas e um admin vê as linhas da própria conta.
