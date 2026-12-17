# Teste de navegador — `/knowledge` (Ficha 04B)

**Data:** 2026-12-17  
**Branch:** `dev` (sem commit, sem push, sem deploy)  
**Ambiente:** Supabase local + dev server local  
**URL testada:** `http://localhost:50983/knowledge`  
**Documento de referência:** `docs/radisson/ficha-04b-implementation.md`

## 1. Ambiente e dados de teste

- Supabase local iniciado com `npx supabase db reset --local`.
- Dev server iniciado com `npm run dev` e `NEXT_PUBLIC_APP_LOCALE=pt`.
- Usuários locais de teste:
  - `qa-04b-admin@local.test` (hotel_role `admin`)
  - `qa-04b-supervisor@local.test` (hotel_role `supervisor`, departamentos `{reception}`)
- Senha local de teste: `TestPass1234!`
- Seed local inicial: 6 artigos (aprovados, pendentes, rascunho, rejeitado, arquivado e vencido/vencendo).
- Durante o teste foram criados mais 4 artigos locais:
  - `Horário da piscina — teste navegador` (rascunho → pendente)
  - `Feijoada — edição confirmada` v2 (rascunho, com v1 aprovado preservado)
  - `Wi-Fi — senha de hóspedes` (rascunho, via importação)
  - `Sala de reuniões — capacidade` (rascunho → pendente → rejeitado)

## 2. Método

- Ferramenta de navegador local (`preview`, `preview_page`, `preview_debug`).
- Leitura de snapshot, medição de `scrollWidth`/`innerWidth`, inspeção de diálogos e rede/console.
- Larguras testadas:
  - desktop: `1440x900`
  - tablet: `820x1180`
  - móvel: `390x844`
- Carga, erro, vazio, listado, filtros, busca, formulário, aprovação, rejeição, histórico e importação foram exercidos. A maior parte dos fluxos mutáveis foi validada em desktop; tablet e móvel validaram layout e pelo menos um fluxo real por área.

## 3. Resultados por fluxo

| Fluxo | Desktop | Tablet | Móvel | Resultado real |
|---|---|---|---|---|
| Listado inicial | ✅ | ✅ | ✅ | 6 a 10 artigos visíveis conforme mutações; métricas e badges corretos |
| Busca por texto | ✅ | ✅ | ✅ | Filtra por título/pergunta/conteúdo; estado vazio aparece |
| Filtros (estado, categoria, departamento, audiência, idioma) | ✅ | ✅ | ✅ | Combinações testadas; contagem e títulos esperados |
| Estado de carga | ✅ | não testado | não testado | Texto `Carregando artigos…` aparece durante `load()` |
| Estado de erro | ✅ | não testado | não testado | Mensagem da API e botão `Tentar novamente` aparecem; recuperação testada |
| Estado vazio | ✅ | ✅ | ✅ | `Nenhum artigo encontrado com estes filtros.` |
| Criar rascunho | ✅ | layout | ✅ | Validações obrigatórias e criação confirmada |
| Validações do formulário | ✅ | layout | ✅ | Título, conteúdo, audiência, fonte, datas testados |
| Editar rascunho | ✅ | não testado | não testado | Conteúdo atualizado sem criar nova versão |
| Editar aprovado | ✅ | não testado | não testado | Cria v2 em rascunho e preserva v1 aprovado |
| Aprovação | ✅ | ✅ | ✅ | Advertência visível antes e dentro do diálogo; v anterior arquivada |
| Rejeição | ✅ | ✅ | ✅ | Motivo obrigatório; status `rejected` confirmado |
| Guarda de autoaprovação | ✅ | ✅ | ✅ | Artigo criado pelo próprio usuário fica com confirmação desabilitada |
| Histórico | ✅ | ✅ | ✅ | Versões e eventos de auditoria carregam |
| Histórico: erro | ✅ | não testado | não testado | Mensagem de erro e fechamento funcionam |
| Importação: JSON inválido | ✅ | não testado | não testado | `Arquivo JSON inválido.` |
| Importação: preview misto | ✅ | ✅ | ✅ | Inválido, duplicado e válido no mesmo lote |
| Importação: cancelar | ✅ | não testado | não testado | Nenhum registro criado |
| Importação: confirmar | ✅ | não testado | ✅ | Apenas o item válido vira rascunho; duplicado omitido; inválido rejeitado |
| Importação: campos de servidor ignorados | ✅ | não testado | ✅ | `status`, `account_id`, `approved_by` não alteram a criação |

## 4. Responsividade

| Largura | Resultado |
|---|---|
| `1440x900` | Sem rolagem horizontal da página; filtros em 5 colunas; diálogos dentro da viewport |
| `820x1180` | Sem rolagem horizontal da página; filtros em 2 colunas; diálogos dentro da viewport |
| `390x844` | Sem rolagem horizontal da página; cards e filtros empilhados; diálogos dentro da viewport |

Observação: a aba de preview do navegador local pausa animações/transições enquanto está oculta. Por isso, após fechar diálogos, o elemento permanecia visível até recarregar a página. Isso não foi tratado como defeito do produto; o estado final foi conferido após recarga.

## 5. Achados e correções feitas durante o teste

1. **CTAs ocultos para supervisor**  
   - Sintoma: `Importar FAQs` e `Novo artigo` não apareciam para supervisor.  
   - Causa: `can('knowledge.create')` usava contexto vazio; para escopo `own` isso retorna `false`.  
   - Correção: `can('knowledge.create', { createdByCaller: true })` em `knowledge-manager.tsx`.  
   - Verificação: supervisor passou a ver os botões e criar/importar artigos.

2. **Rolagem horizontal do modal de importação no móvel**  
   - Sintoma: com JSON longo em uma linha, o modal de importação ficava mais largo que a tela no móvel.  
   - Causa: o contêiner `space-y-3` não tinha `min-w-0`, permitindo que o textarea crescesse com o conteúdo.  
   - Correção: `min-w-0` no contêiner e no bloco do arquivo em `knowledge-manager.tsx`.  
   - Verificação: `scrollWidth` do modal voltou a `358` e nenhum elemento ultrapassou a viewport.

3. **Advertência de publicação unificada**  
   - Verificado no diálogo `Revisar artigo`: a advertência é a mesma da tarjeta junto a `Revisar`, inclusive o texto da versão anterior (`A versão aprovada anterior será arquivada e substituída por esta.`).

4. **Autoaprovação bloqueada**  
   - Verificado: o autor não consegue aprovar o próprio artigo; o botão `Confirmar aprovação` fica desabilitado e aparece a mensagem `Você criou este artigo. Outra pessoa com capacidade de aprovação deve revisá-lo.`

## 6. Estados observados

- **Carga:** `Carregando artigos…`
- **Erro:** mensagem da API (`Falha forçada de teste.`) e botão `Tentar novamente`
- **Vazio:** `Nenhum artigo encontrado com estes filtros.`
- **Histórico:** `Carregando histórico…`
- **Importação:** `Validar arquivo`, `Importar N rascunho(s)`, resumo e status final

## 7. Limpeza ao final

- Restaurar `window.fetch` após os testes de carga/erro.
- Remover usuários, conta e documentos de teste do Supabase local com reset da base.
- Parar o dev server local e o Supabase local.
- As correções de código permanecem no repositório para validação posterior.