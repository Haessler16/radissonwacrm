# ADR-001 — Modelo de papéis e autorização por capacidade

| Campo | Valor |
|---|---|
| **Identificador** | ADR-001 |
| **Data** | 2026-12-14 |
| **Status** | **Aceita** (recomendação técnica). Assinatura do responsável do produto: pendente |
| **Decide** | Modelo de autorização para os cinco papéis hoteleiros |
| **Afeta** | `role_capabilities`, `has_capability`, 12 políticas RLS, `src/lib/auth/roles.ts`, `src/app/api/**`, `src/hooks/use-can.ts` |
| **Relacionado** | `rls-matrix.md` §5 e §6 · `security-report.md` SEC-09 · `adaptation-plan.md` §5 e §12 (Fase 4) |
| **Substitui** | Bloqueio **B-05** de `adaptation-plan.md` §16 |
| **Idioma** | Português, para consistência com os outros sete informes desta pasta |

---

## 1. Contexto

A ficha do projeto (fase 01, §5) fixa cinco papéis:

> Admin > Supervisor > Eventos > Recepcionista > Consulta.

E fixa também a restrição que dá o tom de todo o problema:

> *"Sin embargo, esta jerarquía no debe convertirse en una simple comparación numérica de roles. Los permisos deben definirse por capacidad y ámbito."*

Com uma exigência operacional concreta para **Eventos**:

> *"El rol Eventos debe tener autoridad operativa sobre conversaciones relacionadas con eventos y sobre los recepcionistas que atienden esas solicitudes… No debe recibir automáticamente permisos administrativos globales."*

Hoje o sistema faz exatamente o que a ficha proíbe: compara um número.

```sql
-- supabase/migrations/017_account_sharing.sql
CASE p.account_role WHEN 'owner' THEN 4 WHEN 'admin' THEN 3
                    WHEN 'agent' THEN 2 WHEN 'viewer' THEN 1 END
  >=
CASE min_role       WHEN 'owner' THEN 4 WHEN 'admin' THEN 3
                    WHEN 'agent' THEN 2 WHEN 'viewer' THEN 1 END
```

Esse `CASE` aparece em **165 declarações `CREATE POLICY`** no histórico das migrações e é espelhado em TypeScript por `roleRank()` (`src/lib/auth/roles.ts`). Existem hoje **quatro lugares** que precisam concordar sobre o que um papel pode fazer:

| # | Lugar | Forma |
|---|---|---|
| 1 | `is_account_member` (SQL) | comparação numérica |
| 2 | `roleRank` / `hasMinRole` (`roles.ts`) | comparação numérica |
| 3 | `requireRole(min)` em 36 Route Handlers | comparação numérica |
| 4 | `useCan` / `<RequireRole min>` na UI | comparação numérica |

Acrescentar um quinto papel que precisa de âmbito em um desses lugares não funciona: os quatro precisam mudar juntos, e nenhum deles tem onde guardar o âmbito.

---

## 2. O fato técnico que decide a comparação

**Um trigger do Postgres não consegue restringir `SELECT`.**

Triggers `BEFORE`/`AFTER` disparam em `INSERT`, `UPDATE` e `DELETE`. Não disparam em leitura. RLS é o único mecanismo no Postgres que filtra linhas em `SELECT` para um papel comum.

Isso importa porque **o requisito central de Eventos é de leitura**: ver apenas as conversas de eventos. E **o requisito central de Consulta é de leitura**: ver sem escrever.

Consequência: qualquer opção que tente controlar âmbito com trigger resolve a escrita e **deixa a leitura aberta**. A opção C está tecnicamente morta por esse motivo, e não por preferência de estilo.

Isto não é dedução abstrata: o repositório já usa trigger exatamente para o que trigger serve — `enforce_conversation_assignee_membership` (migração 047) impede atribuir a um não-membro, e `enforce_profile_privilege_columns` (055) impede alterar o próprio papel. Nenhum dos dois filtra leitura.

---

## 3. Critérios de avaliação

Pesos definidos antes da avaliação, para não ajustar a nota ao resultado.

| # | Critério | Peso | Por que importa |
|---|---|---|---|
| K1 | **Cumpre a ficha §5** | 5 | Se não cumpre, o produto nasce divergente do contrato |
| K2 | **Custo de implementação** | 3 | Trabalho e tempo até o primeiro uso real |
| K3 | **Risco de regressão e reversibilidade** | 3 | Autorização errada derruba o atendimento ou vaza dado |
| K4 | **Testabilidade** | 3 | Sem teste, autorização é fé |
| K5 | **Clareza operacional** | 2 | Recepção e eventos precisam entender quem pode o quê |
| K6 | **Custo de manutenção futura** | 2 | 6º papel, mudança de política, auditoria |
| K7 | **Performance** | 1 | Cada política roda em cada linha lida |

Nota de 1 a 5 por critério. Máximo possível: 95.

---

## 4. As três opções

### Opção A — Mapear o ordinal e criar Eventos como variante de `agent`

**Como funciona:** mantém `account_role_enum` e a comparação numérica. Mapeia `owner→admin`, `admin→supervisor`, `agent→recepcionista`, `viewer→consulta`. Cria `eventos` como um `agent` com uma flag (`is_events_team`) que a UI usa para filtrar o que mostra.

**Custo:** baixo. Uma migração de dados, um ajuste em `roles.ts`, nenhuma política reescrita.

**O que cumpre:** a interface mostra os cinco nomes. Consulta vira `viewer` e é realmente somente leitura. Admin e Supervisor cabem razoavelmente no ordinal.

**O que não cumpre:** tudo o que depende de âmbito.
- Eventos com rank de `agent` **lê e responde a todas as conversas da conta**, não apenas as de eventos. A flag só esconde na tela.
- Eventos com rank de `viewer` **não consegue responder**.
- Não existe supervisão: `agent` não reatribui trabalho de outro `agent` de forma alguma.
- A API pública, o MCP e qualquer chamada direta ao PostgREST ignoram a flag. A UI é a única barreira — e UI não é barreira.

### Opção B — Catálogo de capacidades com âmbito

**Como funciona:** tabela `role_capabilities (role, capability, scope_kind)`; coluna `conversations.department`; `profiles.departments`; função `has_capability(capability, account_id, department)`; as políticas passam a chamar essa função em vez de `is_account_member(account_id, 'agent')`.

**Custo:** alto, mas menor do que a estimativa inicial deste informe. Contagem real feita agora:

| Tabela | Políticas efetivas | Precisam de âmbito nesta fase |
|---|---|---|
| `conversations` | 4 | 4 |
| `messages` | 2 (`messages_select` + `messages_insert_own_agent`; `messages_modify` foi removida em 066) | 2 |
| `message_reactions` | 2 | 2 |
| `contact_notes` | 4 | 4 |
| `contacts` | 4 | **0 — mantidas por conta, por decisão** |
| `ai_knowledge_documents` | 4 | 2 (só as de leitura; status/visibility é Fase 5) |
| `ai_knowledge_chunks` | 4 | 2 (só as de leitura) |

**São 12 políticas existentes de conversa e nota que precisam de âmbito, mais 2 de leitura de conhecimento — não as 165 do histórico.** As 4 de `contacts` ficam por conta de propósito: um recepcionista precisa abrir o cadastro do hóspede, mesmo que a conversa seja de eventos. Escrever em contato continua exigindo `agent`+.

Somam-se 4 a 8 políticas novas nas tabelas de fila, transferência e resolução.

**O que cumpre:** a ficha inteira. `conversation.reply` com âmbito `department:eventos` é expressável; `conversation.supervise` idem; Consulta recebe apenas `*` de leitura.

**O que não cumpre:** nada da ficha. Custo e risco são os problemas.

### Opção C — Manter ordinal e limitar Eventos com triggers

**Como funciona:** mantém tudo. Cria triggers que rejeitam escrita em conversa de outro departamento quando o autor é `eventos`.

**Custo:** médio.

**O que cumpre:** impede que Eventos **escreva** fora do escopo.

**O que não cumpre:** **a leitura**, por limitação do Postgres (§2). Eventos continua lendo todas as conversas da conta — inclusive conversa de hóspede sobre assunto pessoal, que é exatamente o dado que a ficha §8 quer proteger. Além disso:
- a regra fica dentro de função de trigger, invisível para quem lê `pg_policies`;
- "por que fulano pode isso?" não se responde com uma consulta;
- cada regra nova é mais um trigger, e triggers se acumulam sem visão de conjunto.

---

## 5. Comparação

| Critério | Peso | **A** | **B** | **C** |
|---|---|---|---|---|
| K1 Cumpre a ficha §5 | 5 | 1 → 5 | **5 → 25** | 1 → 5 |
| K2 Custo | 3 | **5 → 15** | 2 → 6 | 3 → 9 |
| K3 Risco / reversibilidade | 3 | **4 → 12** | 3 → 9 | 2 → 6 |
| K4 Testabilidade | 3 | 2 → 6 | **5 → 15** | 1 → 3 |
| K5 Clareza operacional | 2 | 2 → 4 | **5 → 10** | 1 → 2 |
| K6 Manutenção futura | 2 | 1 → 2 | **4 → 8** | 1 → 2 |
| K7 Performance | 1 | **5 → 5** | 4 → 4 | **5 → 5** |
| **Total** | | **49 / 95** | **77 / 95** | **32 / 95** |

Comentários das notas:

- **A: K1 = 1.** Não é "cumpre parcialmente". O requisito é âmbito, e a opção não tem onde guardar âmbito. A nota 5 em custo é justa e é a razão pela qual A parece atraente no começo.
- **A: K6 = 1.** No dia em que o hotel pedir "supervisor de eventos", a opção A precisa ser desfeita inteira.
- **B: K2 = 2.** É o custo real: 12 políticas, 1 função, 3 migrações, 1 suíte de teste. Não é 30 políticas, como o informe estimou antes da contagem.
- **B: K3 = 3.** O risco não é a nota máxima porque o desenho permite migração em paralelo: manter `account_role` funcionando enquanto `role_key` é preenchido e validado. Reversível com flag.
- **C: K1 = 1.** Filtra escrita, não leitura. Metade do requisito não existe.
- **C: K7 = 5.** Performance é o único ponto em que C ganha. Não compensa.

B vence em 4 dos 7 critérios (K1 cumpre, K4 testabilidade, K5 clareza, K6 manutenção) e perde em 3 (K2 custo, K3 risco, K7 performance). C não vence nenhum — empata só em performance com A.

A diferença de 28 pontos sobre A e 45 sobre C não se fecha com reajuste pequeno de pesos. Teste de sensibilidade: **zerando K1** (o critério mais favorável a B), sobre 70 pontos possíveis, B fica com 52, A com 44 e C com 27. B ainda vence. Para A passar, seria preciso inverter o sentido do critério, não só o peso.

---

## 6. Decisão

**Adotar a opção B: autorização por capacidade e âmbito, com catálogo em banco.**

Com um corte inicial deliberado, para reduzir custo sem perder a propriedade:

1. **Três âmbitos, não quatro.** `account`, `department`, `self`. O âmbito `queue` da proposta original fica para depois; fila é um detalhe de organização de trabalho, não de autorização, e pode ser derivada de `department` na primeira versão.
2. **Doze capacidades, não dezoito.** Só as que a operação usa: `conversation.read`, `conversation.reply`, `conversation.assign`, `conversation.transfer`, `conversation.resolve`, `conversation.supervise`, `events.manage`, `knowledge.read`, `knowledge.read_internal`, `knowledge.manage`, `documents.manage`, `team.manage`, `settings.manage`. As demais nascem quando houver tela que as use.
3. **Catálogo em tabela, não em código.** `role_capabilities` é dado, não deploy. Mudar o que Supervisor pode fazer é um `INSERT`, não uma migração de política.
4. **`has_capability` como única fonte.** A UI lê o resultado por uma RPC, não recalcula. Isso elimina o problema dos quatro lugares (§1) de uma vez: sobra um.

---

## 7. Motivos, em ordem de peso

1. **É a única opção que atende ao requisito.** A ficha diz "capacidade e âmbito". B tem os dois. A tem capacidade sem âmbito. C tem âmbito sem leitura.
2. **Resolve o futuro, não só Eventos.** Um sexto papel (Manutenção, Gerência noturna, Auditoria) entra como linhas no catálogo. Em A e C, cada papel novo é uma migração de política.
3. **Reduz de quatro para um o número de fontes de verdade.** Hoje SQL, TS, handlers e UI precisam concordar. Com B, a regra vive no banco, e o resto consome.
4. **É auditável.** "Por que o usuário X pode transferir conversa de eventos?" é uma consulta de três linhas. Em C, é leitura de código de trigger.
5. **É testável.** Com o catálogo em tabela, o teste monta cinco papéis e verifica matriz de acesso. Com C, o teste precisa exercitar caminhos de trigger, um por operação.
6. **O custo é menor do que parecia.** 12 políticas de conversa e nota, não 165. A estimativa anterior neste diretório estava inflada; a contagem real está no §4.
7. **O risco é administrável.** Migração em paralelo, com `account_role` vivo até a validação. Nenhum `DROP` de coluna na primeira versão.

---

## 8. Consequências

### Positivas

- Eventos ganha autoridade sobre eventos sem ganhar poder administrativo.
- Consulta é somente leitura por construção, não por disciplina de UI.
- A regra de negócio fica legível em uma tabela de ~30 linhas.
- Fases seguintes (conhecimento aprovado, documentos) reutilizam `has_capability` em vez de inventar guarda própria.
- O teste de RLS que a Fase 1 vai criar passa a ser usado por todas as fases.

### Negativas (aceitas)

- **Custo inicial alto.** Doze políticas reescritas e uma função nova. É a maior migração de autorização do projeto.
- **Segunda função `SECURITY DEFINER`** no caminho de cada política. Mitigação: `STABLE`, `search_path = public`, dono `postgres`, e o catálogo tem dezenas de linhas — o planner trata como tabela pequena.
- **Duas colunas de papel convivem por um tempo.** `account_role` (legado) e `role_key` (novo). Exige disciplina para não ler a errada. Mitigação: comentário na coluna legada e remoção em migração posterior.
- **Debug fica menos óbvio.** Ver a política não basta; é preciso ver o catálogo. Mitigação: uma view `effective_capabilities` para consulta humana.

### Dívida criada

- Remover `account_role_enum` e `role` (legado) depois de estabilizar.
- Implementar âmbito `queue` se a operação pedir filas separadas por turno.

---

## 9. O que esta decisão NÃO decide

Registro explícito para não haver ambiguidade depois.

| Assunto | Fica para |
|---|---|
| Quem aprova conhecimento | ADR-002 (Fase 5) — a capacidade existe, o fluxo não |
| Regra de SLA por departamento | Definição do hotel (bloqueio B-09) |
| Se `Supervisor` pode aprovar documento | Decisão do hotel; hoje a proposta é `documents.manage` só para Admin |
| Como o usuário entra em um departamento | `profiles.departments`; convite continua criando membro sem departamento |
| Se Eventos vê conversa de recepção encerrada | Proposta: não. Confirmar com a operação |
| Visualização de conversa por papel | UI da Fase 3 |
| Migração de dados dos usuários reais | Fase 4, com snapshot antes |

---

## 10. Plano de implementação

Só começa depois de a **suíte de teste de RLS** existir (Fase 1, item 1.4). Sem ela, esta decisão é aposta.

| Etapa | O que faz | Reversível? |
|---|---|---|
| 4.0 | Teste de RLS com 2 contas e 5 papéis, contra o modelo atual. Prova o ponto de partida | Sim |
| 4.1 | `role_capabilities` + seed + `has_capability()` + view `effective_capabilities` | Sim (`DROP`) |
| 4.2 | `profiles.departments`, `conversations.department`; backfill para `recepcao` | Sim |
| 4.3 | Reescrever as 4 políticas de `conversations` e 4 de `contact_notes` | Sim (recriar política antiga) |
| 4.4 | Reescrever as 2 de `messages` e 2 de `message_reactions` | Sim |
| 4.5 | RPC `my_capabilities()`; trocar `requireRole` por `requireCapability` nas rotas de conversa | Sim (flag) |
| 4.6 | UI: `useCan` lê a RPC; `<RequireRole>` vira `<RequireCapability>` | Sim |
| 4.7 | Migrar `owner→admin`, `admin→supervisor`, `agent→recepcionista`, `viewer→consulta`; criar `eventos` por convite | **Não** — snapshot antes |
| 4.8 | Rodar a matriz completa; só então permitir criar `eventos` em produção | — |

**Gate obrigatório entre 4.2 e 4.3:** as políticas antigas e novas precisam produzir o mesmo resultado para os quatro papéis existentes. Se divergirem, para e investiga.

---

## 11. Critérios de aceite

Todos verificáveis por teste automatizado. Repetidos de `rls-matrix.md` §5.3, com a redação final.

1. `eventos` da conta A **não** lê conversa de `recepcao` da conta A.
2. `eventos` da conta A **não** lê nada da conta B.
3. `eventos` **lê, responde, transfere e resolve** conversa de `eventos`.
4. `eventos` **não** altera `settings`, `team`, `documents.manage` nem a config de WhatsApp.
5. `recepcionista` **não** altera configuração da conta.
6. `consulta` **não** envia mensagem — nem pela UI, nem por `/api/v1/messages`, nem por PostgREST direto.
7. `supervisor` **não** promove ninguém a `admin`.
8. Nenhuma capacidade com âmbito `account` concedida a `eventos` além de `events.manage`, `conversation.read` e `knowledge.read`.
9. As 12 políticas antigas e novas dão o mesmo resultado para os 4 papéis legados (gate de 4.2).
10. Consulta direta a `pg_policies` mostra que nenhuma política de conversa ainda usa `is_account_member(…,'agent')`.

---

## 12. Gatilhos de revisão

Reabrir esta decisão se qualquer um ocorrer:

1. O hotel decidir que **não existe** departamento — toda conversa é da recepção. Nesse caso o âmbito vira `self` e `null` e o custo cai muito.
2. Eventos precisar de autoridade sobre **todos** os recepcionistas da conta. Isso contraria a ficha §5 e exige renegociar o requisito, não a implementação.
3. Aparecer um sexto papel com âmbito em **recurso que não é conversa** (por exemplo, documentos por categoria). Aí a tabela precisa de `resource_id`, e o desenho muda.
4. A performance das políticas cair abaixo do aceitável em volume real. Só então considerar cachear capacidades no JWT.
5. O banco provar que a migração 032 não está aplicada. Isso antecede tudo: corrigir primeiro.

---

## 13. Opções rejeitadas — registro

| Opção | Rejeitada por | Quem pode querer reabrir |
|---|---|---|
| **A** — ordinal mapeado | Não tem âmbito; Eventos leria tudo. API e PostgREST ignoram a flag de UI | Quem quiser economizar as duas primeiras semanas |
| **C** — triggers | Trigger não filtra `SELECT`; regra invisível e não auditável | Quem achar B caro demais |
| **D (não avaliada formalmente)** — manter ordinal e criar uma conta separada para eventos | Isolaria os dados, mas parte a operação em duas caixas e duplica contatos e número de WhatsApp. `whatsapp_config` tem `UNIQUE(account_id)` desde a migração 017, então dois números = duas contas = dois inboxes | — |
| **E (não avaliada formalmente)** — permissões por usuário, sem papel | Não escala para equipe com rotatividade de recepção, e não há tela para administrar 20 exceções | — |

---

## 14. Evidência usada

| Afirmação | Fonte |
|---|---|
| Comparação ordinal em 165 políticas | `supabase/migrations/*.sql`, contagem por `grep -ci "create policy"` |
| `is_account_member` compara `CASE` numérico | `017_account_sharing.sql` |
| Trigger não filtra `SELECT` | Limitação do Postgres; corroborada pelo uso no repo (`047`, `055`), que só cobre escrita |
| 12 políticas de conteúdo precisam de âmbito | Contagem por arquivo: `conversations` 4, `messages` 2 efetivas (`066` removeu `messages_modify`), `message_reactions` 2, `contact_notes` 4 |
| `contacts` fica por conta | Requisito de o recepcionista abrir o cadastro do hóspede; política atual em `017` |
| 36 handlers usam `requireRole` | Varredura de `src/app/api/**` |
| Quatro fontes de verdade em TS/UI | `lib/auth/roles.ts`, `hooks/use-can.ts`, `components/auth/require-role.tsx`, `lib/auth/account.ts` |
| `whatsapp_config` tem `UNIQUE(account_id)` | `017_account_sharing.sql` |

---

## 15. Aprovação

| Papel | Nome | Data | Assinatura |
|---|---|---|---|
| Responsável técnico | — | 2026-12-14 | Proposta registrada |
| Responsável do produto (Radisson) | — | — | **Pendente** |
| Operação (recepção e eventos) | — | — | **Pendente** |

A decisão está registrada como aceita do ponto de vista técnico. A assinatura do Radisson é necessária principalmente para o item §9 ("o que esta decisão não decide") e para o âmbito padrão de `conversations.department`.
