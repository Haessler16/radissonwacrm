# Papéis e permissões

## 1. Papéis

| Código | Nome pt-BR | Papel legado equivalente |
|---|---|---|
| `admin` | Administrador | `owner`, `admin` |
| `supervisor` | Supervisor | — |
| `events` | Eventos | — |
| `receptionist` | Recepcionista | `agent` |
| `viewer` | Consulta | `viewer` |

`profiles.hotel_role` (migração 072) guarda o papel novo. Enquanto for `NULL`,
`hotel_role_for(profile)` usa o `account_role` legado. Um `admin` existente
**não** é rebaixado a supervisor.

## 2. Âmbitos

`all` · `department` · `assigned` · `own` · `none`.

O âmbito não é um nível: é o contexto que a permissão exige. `department` só
passa quando o departamento da linha está em `profiles.departments`;
`assigned` só passa para a conversa cujo `assigned_agent_id = auth.uid()`.

## 3. Matriz inicial

| Capacidade | Admin | Supervisor | Eventos | Recepcionista | Consulta |
|---|---|---|---|---|---|
| conversation.read | all | all | department | department | all |
| conversation.reply | all | all | department | department | **none** |
| conversation.assign | all | all | department | assigned | none |
| conversation.transfer | all | all | department | department | none |
| conversation.resolve | all | all | department | department | none |
| conversation.reopen | all | all | department | assigned | none |
| conversation.supervise | all | all | department | **none** | none |
| events.manage | all | all | department | none | none |
| knowledge.read | all | all | all | all | all |
| knowledge.read_internal | all | all | all | all | none |
| knowledge.create | all | own | none | none | none |
| knowledge.approve | all | all | none | none | none |
| documents.read | all | all | department | department | none |
| documents.upload | all | own | own | own | none |
| documents.delete | all | none | none | none | none |
| team.read | all | all | department | department | all |
| team.manage | all | **none** | none | none | none |
| dashboard.read | all | all | department | own | all |
| settings.read | all | all | none | none | none |
| settings.manage | all | **none** | none | none | none |

Fonte única: tabela `role_capabilities` (seed da 072). Espelho de UI:
`src/lib/hotel/capabilities.ts`. `capabilities.test.ts` garante que os dois
lados têm as mesmas 20 capacidades por papel.

## 4. Como a decisão é aplicada

1. **Postgres/RLS** — `has_capability(capability, account_id, department,
   is_assigned, is_owner)`. Identidade vem só de `auth.uid()`; o
   `account_id` passado precisa ser o do próprio perfil, então não há como ler
   outra conta.
2. **Route Handlers / Server Components** — `requireCapability()` e
   `canCapability()` em `src/lib/auth/capabilities.ts`.
3. **UI** — `useAuth().can(permission, context)` apenas esconde botões e
   seções. Nunca é a barreira.

## 5. Comportamento do papel Eventos

Pode: ler, responder, atribuir, transferir, resolver, reabrir e supervisionar
conversas **do departamento `events`**; gerenciar solicitações de evento; ler
conhecimento; ler e enviar documentos do seu departamento.

Não pode: ler conversa da recepção, alterar configuração da conta, gerenciar
usuários, aprovar conhecimento, excluir documento, ler auditoria global.

## 6. Defesas contra elevação de privilégio

- `hotel_role` e `departments` são protegidos pelo trigger
  `enforce_profile_privilege_columns` (034, estendido na 072): um usuário
  `authenticated` que tente gravá-los recebe `insufficient_privilege`.
- `role_capabilities` é somente leitura para `authenticated`.
- `my_capabilities()` é `SECURITY DEFINER` com `search_path = public` e
  `auth.uid()`.

## 7. Pendências

As rotas existentes ainda chamam `requireRole(min)`. A reescrita para
`requireCapability` é a etapa 4.5 do ADR-001; até lá, o limite efetivo das
rotas antigas é a RLS, que já usa `has_capability`.
