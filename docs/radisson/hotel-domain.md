# Domínio hoteleiro

Código: `src/lib/hotel/` (puro, sem I/O) e colunas novas em `conversations`,
`profiles` e `ai_knowledge_documents`.

## 1. Departamentos

| Código | Nome pt-BR | Uso |
|---|---|---|
| `reception` | Recepção | Atendimento diário ao hóspede |
| `events` | Eventos | Solicitações e contratos de eventos |
| `management` | Gerência | Supervisão da operação |

Um funcionário tem **um papel** e **um ou mais departamentos**
(`profiles.departments TEXT[]`, migração 072). Departamento não substitui papel.

## 2. Categorias de atendimento

15 categorias em `CONVERSATION_CATEGORIES`, com etiqueta pt-BR e departamento
sugerido:

| Código | Etiqueta | Departamento |
|---|---|---|
| reservations | Reservas | reception |
| availability | Disponibilidade | reception |
| rates | Tarifas | reception |
| breakfast | Café da manhã | reception |
| invoice | Nota fiscal | reception |
| location | Localização | reception |
| parking | Estacionamento | reception |
| hotel_services | Serviços do hotel | reception |
| modifications | Alterações | reception |
| cancellations | Cancelamentos | reception |
| **events** | **Eventos** | **events** |
| documents | Documentos | reception |
| complaints | Reclamações | reception |
| human_support | Atendimento humano | reception |
| other | Outros | reception |

`events` é a única categoria marcada `eventsOnly`. A coluna
`conversations.category` tem CHECK com exatamente esses 15 valores.

## 3. Estados da conversa

| Código | Etiqueta | Coluna legada `status` |
|---|---|---|
| new | Nova conversa | open |
| in_progress | Em atendimento | open |
| waiting_guest | Aguardando hóspede | pending |
| waiting_team | Aguardando equipe | pending |
| resolved | Resolvida | closed |

`open` não distingue `new` de `in_progress`, por isso `hotel_status` é a coluna
que a UI lê. Um trigger mantém as duas coerentes nas duas direções:
`status='closed'` vira `hotel_status='resolved'`; `hotel_status='waiting_guest'`
vira `status='pending'`.

Regras em `canTransitionConversation`:

- resolver exige `conversation.resolve`;
- reabrir exige `conversation.reopen` e só vai para `new` ou `in_progress`;
- gravar o mesmo estado é no-op.

## 4. Concorrência

`buildAssignmentUpdate` devolve o `updated_at` que o cliente leu. O envio deve
usar `.eq('updated_at', expectedUpdatedAt)`: o segundo recepcionista recebe
zero linhas em vez de sobrescrever o primeiro. Ainda não há endpoint de
transferência — isso é Fase 3.

## 5. O que ficou para depois

- Fila, SLA e `sla_due_at` (Fase 3).
- `conversation_transfers` e `conversation_resolutions`.
- Atribuição automática por categoria na criação da conversa.
