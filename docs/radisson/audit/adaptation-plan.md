# Plano de Adaptação — Radisson Smart Reception

**Base:** fork local `Haessler16/radissonwacrm` @ `183b310`, branch `dev`.
**Nada neste documento foi implementado.** É proposta técnica para decisão.
**Regra de ouro:** primeiro entender, depois desenhar, finalmente implementar. Nenhuma fase começa antes de os bloqueios da §12 estarem resolvidos.

---

## 1. Princípio orientador

Radisson Smart Reception **não é um CRM comercial com outro nome**. É uma ferramenta de recepção, eventos e supervisão.

Consequência prática: o produto não se mede por pipeline nem por conversão. Mede-se por:

| Objetivo | Indicador |
|---|---|
| Atenção rápida | Tempo até a primeira resposta humana |
| Informação correta | % de respostas do bot com trecho aprovado citado |
| Controle humano | Quantas conversas o bot entregou a uma pessoa, e por quê |
| Segurança | Nenhum documento de hóspede acessível fora da conta |
| Facilidade | Um recepcionista atende sem treinamento longo |
| Rastreabilidade | Quem transferiu o quê, quando e por quê |
| Manutenibilidade | Uma mudança de política não exige caçar 30 arquivos |

---

## 2. Arquitetura alvo

```
┌─────────────────────────────────────────────────────────────┐
│  UI (Next.js 16 App Router, pt-BR)                          │
│  /inbox  /hospedes  /documentos  /conhecimento  /equipe      │
│  /eventos  /painel  /configuracoes                          │
└──────────────────────────┬──────────────────────────────────┘
                           │ sessão Supabase (cookie)
┌──────────────────────────▼──────────────────────────────────┐
│  Route Handlers (autorização explícita, por capacidade)      │
│  requireCapability('conversation.reply', scope)              │
└──────┬───────────────────────┬──────────────────┬───────────┘
       │                       │                  │
┌──────▼─────────┐   ┌─────────▼──────┐  ┌────────▼──────────┐
│ Domínio        │   │ IA / RAG       │  │ Documentos        │
│ conversas      │   │ aprovado only  │  │ storage privado   │
│ filas/SLA      │   │ escopo guest   │  │ + auditoria       │
│ transferência  │   └────────┬───────┘  └────────┬──────────┘
└──────┬─────────┘            │                   │
       │                      │                   │
┌──────▼──────────────────────▼───────────────────▼──────────┐
│  WhatsAppProvider (interface única)                        │
│    ├── MockProvider        (desenvolvimento local)         │
│    └── MetaCloudProvider   (staging e produção)            │
└──────────────────────────┬─────────────────────────────────┘
                           │
                  ┌────────▼────────┐
                  │ Supabase        │
                  │ Postgres + RLS  │
                  │ Auth + Storage  │
                  └─────────────────┘
```

### 2.1 Princípios de arquitetura

1. **O domínio não conhece a Meta.** Nenhum arquivo fora de `src/lib/whatsapp/providers/meta/` importa `meta-api.ts`.
2. **Autorização por capacidade + âmbito**, não por ordinal.
3. **Toda escrita em nome de pessoa é auditável** (quem, quando, o quê).
4. **Documento e conhecimento têm estado.** Nada entra em produção sem aprovação.
5. **O bot nunca fica sem supervisão.** Toda resposta automática é reversível e logada.
6. **Uma instância, um banco, uma conta hoteleira.** Não há multi-hotel no MVP; a multi-tenancy existente é mantida por segurança, não explorada.

---

## 3. Módulos: reutilizar, adaptar, excluir

### 3.1 Reutilizar sem mudança (ou quase)

| Módulo | Arquivos | Por quê |
|---|---|---|
| Autenticação + sessão | `proxy.ts`, `lib/supabase/*`, `lib/auth/callback.ts` | Correto, com correção de rotação de cookie |
| Contas, convites, membros | `accounts`, `account_invitations`, RPCs 018/019, `/api/account/*` | Robustez comprovada por 9 validações |
| Criptografia de segredo | `lib/whatsapp/encryption.ts`, `scripts/reencrypt-secrets.mts` | AES-GCM com rotação |
| Webhook de entrada | `api/whatsapp/webhook/route.ts` | HMAC, idempotência, ordem — o melhor do repositório |
| Guarda SSRF | `lib/webhooks/ssrf.ts` | 250 linhas e testes dedicados |
| Envio de webhook | `lib/webhooks/{deliver,sign,events}.ts` | HMAC de saída |
| Storage privado | `lib/storage/*`, `/api/media/*`, buckets 069 | Path traversal, URL assinada, dono |
| Notificações | `notifications`, trigger 027, `use-browser-notifications` | Já cobre atribuição |
| Presença | `member_presence`, `touch_presence`, `use-presence` | Turno de recepção |
| Quick replies | `quick_replies`, `/api/quick-replies/*` | Resposta rápida |
| Rate limit | `lib/rate-limit.ts` (com troca de backend depois) | API estável |
| i18n pt-BR | `messages/pt.json` (2 568 chaves) | Base pronta |
| Testes | 181 arquivos | Ativo a preservar |

### 3.2 Adaptar

| Módulo | Mudança | Esforço |
|---|---|---|
| `is_account_member` + 165 políticas | Trocar por `has_capability(cap, account, department)` | **Alto** |
| `lib/inbox/*` | Remover referências a pipeline/deal; adicionar fila, departamento, SLA | Médio |
| `conversations` | `department`, `priority`, `sla_due_at`, `guest_language` | Médio |
| `messages` | `visibility` (`guest`/`internal`) + política | **Alto** (mexe em RLS de leitura) |
| `lib/ai/*` | Estado de aprovação, escopo, citação obrigatória, log de uso de trecho | Alto |
| `ai_knowledge_*` | `status`, `visibility`, `expires_at`, `approved_by/at` | Médio |
| `dashboard` / `dashboard_overview` | Métricas de recepção em vez de vendas | Médio |
| `contacts` | Vira "hóspedes/contatos": `is_guest`, `preferred_language`, `vip_notes` | Baixo |
| `/api/v1` | Manter leitura; revisar escopos | Baixo |
| `whatsapp_config` | `provider` (`mock`/`meta_cloud`) | Baixo |
| `lib/whatsapp/*` | Reorganizar atrás de `WhatsAppProvider` | **Alto** |
| `types/index.ts` | Refletir o novo domínio | Médio |

### 3.3 Excluir do MVP (desativar rota e menu; não apagar tabela)

| Módulo | Motivo | Ação |
|---|---|---|
| `/pipelines`, `deals`, `pipeline_stages` | CRM comercial | Remover item de menu; `ENABLE` flag false |
| `/broadcasts`, `broadcasts`, `broadcast_recipients` | Disparo em massa não é operação de recepção | Remover menu |
| `/automations`, `automations`, `automation_*` | Concorre com Flows e com o bot; complexidade alta | Remover menu |
| `/flows` | Grafo complexo; substituível por resposta rápida + bot | Congelar |
| `mcp-server` | Ficha §9: desligado | Manter código, não executar |
| `/agents` (playground) | Substituído por tela de configuração da IA | Reavaliar |

**Não apagar tabelas na primeira fase.** Apagar é irreversível e a ficha proíbe operação destrutiva. Desativar primeiro, medir, remover depois.

---

## 4. Mudanças de domínio

### 4.1 Entidades novas

| Entidade | Campos essenciais | Por quê |
|---|---|---|
| `departments` | `key` (`recepcao`, `eventos`, `gerencia`), `name` | Âmbito de autorização e fila |
| `conversation_queue` | `conversation_id`, `department`, `entered_at`, `sla_due_at` | Fila de atendimento com SLA |
| `conversation_transfers` | `de`, `para`, `motivo`, `autor`, `at` | Rastreabilidade (hoje inexistente) |
| `conversation_resolutions` | `motivo`, `autor`, `at` | Medir qualidade |
| `guest_profiles` | `contact_id`, `doc_type`, `doc_last4`, `consent_at` | Vínculo com hóspede |
| `stay_references` | `contact_id`, `reservation_code`, `checkin`, `checkout` | Referência de estadia |
| `hotel_documents` | ver §8 | Documentos operacionais |
| `document_access_log` | ver §8 | Auditoria |
| `role_capabilities` | `role`, `capability`, `scope_kind` | Autorização por capacidade |
| `ai_knowledge_uses` | `message_id`, `chunk_id`, `score` | Provar de onde veio a resposta |

### 4.2 Regra de negócio nova: mensagem interna

Hoje, uma nota interna é uma mensagem `sender_type='agent'` com texto. Ela fica **visível para o hóspede?** Não — depende do fluxo de envio; só o que passa por `send-message.ts` chega à Meta. Mas não há garantia estrutural.

Proposta: `messages.visibility` com `'guest'` (padrão) e `'internal'`. A política de SELECT passa a exigir `has_capability('conversation.read_internal', …)` para ler `internal`. Sem isso, "informação interna para empregados" (ficha §7) não é aplicável a mensagens.

### 4.3 Nada de Letsbook, reserva ou pagamento

Fora do MVP, conforme a ficha. `stay_references` é **referência manual** digitada pelo recepcionista, não integração.

---

## 5. Sistema de papéis

Resumo executivo; matriz completa em `rls-matrix.md` §6.

### 5.1 Decisão a tomar antes de codar

| Opção | Custo | Risco | Recomendação |
|---|---|---|---|
| A. Mapear ordinal (`owner→admin`, `admin→supervisor`, `agent→recepcionista`, `viewer→consulta`) e criar `eventos` como um segundo `agent` com flag | Baixo | Não cumpre a ficha; Eventos fica sem âmbito; supervisão impossível | ❌ |
| B. Catálogo `role_capabilities` + `has_capability(cap, account, department)` | Alto — **12 políticas de conteúdo**, não 30 | Alto, mas é o único que cumpre a ficha | ✅ **decidida** |
| C. Manter ordinal e usar triggers para limitar Eventos | Médio | Trigger não filtra `SELECT`; regra invisível | ❌ |

**Decisão: opção B.** Registro completo em `adr-001-role-model.md` (ADR-001, 2026-12-14), com comparação por critérios, plano em etapas e critérios de aceite. Fase própria, com suíte de RLS antes.

### 5.2 Passos da fase de papéis

1. Criar `role_capabilities` e `has_capability`.
2. Adicionar `profiles.departments TEXT[]` (ou tabela).
3. Adicionar `conversations.department`.
4. Reescrever políticas de `conversations`, `messages`, `contact_notes`, `ai_knowledge_documents`.
5. Trigger: atribuição só para membro do mesmo departamento (estende `enforce_conversation_assignee_membership`).
6. Reescrever `requireRole(min)` para `requireCapability(cap, scope)` lendo um perfil de capacidades.
7. Migrar dados dos quatro papéis atuais.
8. Manter `account_role_enum` como legado durante uma versão.
9. Testar com duas contas e cinco papéis: 25 combinações de acesso cruzado.

### 5.3 Critério de aceite da fase

- Um usuário `eventos` da conta A **não** consegue ler conversa da recepção.
- Um usuário `eventos` da conta A **não** consegue ler nada da conta B.
- Um usuário `recepcionista` **não** consegue alterar `settings`, `team` nem `documents.manage`.
- Um usuário `consulta` **não** consegue enviar mensagem nem por API.
- Um `supervisor` **não** consegue promover ninguém a `admin`.
- Nenhuma capacidade global concedida a `eventos` além de `events.manage`, `conversation.read` e `knowledge.read`.

---

## 6. Provider de WhatsApp

### 6.1 Situação atual — a separação não existe

`[VC]` A dependência da Meta está espalhada:

- `src/lib/whatsapp/meta-api.ts` (47 KB, 30+ funções) é importado por:
  - `src/app/api/whatsapp/webhook/route.ts` (`getMediaUrl`, `downloadMedia`)
  - `src/lib/whatsapp/send-message.ts`
  - `src/lib/flows/meta-send.ts`
  - `src/lib/automations/meta-send.ts`
  - `src/lib/ai/auto-reply.ts` (`sendTypingIndicator`)
  - `src/app/api/whatsapp/media/[mediaId]/route.ts`
  - `src/app/api/whatsapp/send/route.ts`, `broadcast`, `templates/*`, `config/verify-registration`, `health`
- O webhook desserializa o **envelope cru da Meta** (`entry`, `changes`, `value`, `messages`, `statuses`, `contacts`, `metadata.phone_number_id`).

Não há interface, nem factory, nem variável de ambiente que escolha provider. A ficha §6 pergunta se a separação existe: **não existe**.

### 6.2 Interface proposta

```ts
export interface WhatsAppProvider {
  readonly kind: 'mock' | 'meta_cloud';

  // ciclo de vida
  verifyRegistration(input: VerifyInput): Promise<VerifyResult>;
  health(): Promise<ProviderHealth>;

  // entrada
  parseWebhook(raw: RawWebhook): Promise<NormalizedEvent[]>;
  verifyWebhookSignature(raw: RawWebhook): SignatureResult;

  // saída
  sendText(to: string, text: string, opts: SendOpts): Promise<SendResult>;
  sendMedia(to: string, media: MediaRef, opts: SendOpts): Promise<SendResult>;
  sendTemplate(to: string, tpl: TemplateRef, opts: SendOpts): Promise<SendResult>;
  sendInteractive(to: string, payload: InteractivePayload): Promise<SendResult>;
  sendReaction(to: string, targetWamid: string, emoji: string | null): Promise<SendResult>;
  markRead(wamid: string): Promise<void>;
  sendTypingIndicator(wamid: string): Promise<void>;

  // mídia
  fetchMedia(mediaId: string): Promise<MediaDownload>;
  uploadMedia(file: UploadRef): Promise<MediaHandle>;
}

export type NormalizedEvent =
  | { kind: 'message'; direction: 'inbound'; wamid: string; from: WaIdentity;
      at: string; content: NormalizedContent; replyTo?: string
      errors?: ProviderError[] }
  | { kind: 'status'; wamid: string; status: DeliveryStatus; at: string
      failure?: ProviderError }
  | { kind: 'template_update'; templateId: string; change: TemplateChange }
  | { kind: 'reaction'; targetWamid: string; actor: WaIdentity; emoji: string | null };
```

Pontos fundamentais:

- `NormalizedEvent` é **o contrato do domínio**. O webhook passa a chamar `provider.parseWebhook` e o resto do código nunca vê `entry[]`.
- `WaIdentity` já existe (`src/lib/whatsapp/wa-identity.ts`) e cobre telefone **ou** BSUID. Reutilizar.
- `sendMessageToConversation` passa a receber o provider por injeção (ou resolver por `account.provider`).
- O `MetaCloudProvider` é um **wrapper fino** de `meta-api.ts`. Não reescrever `meta-api.ts`; envolvê-lo. Isso mantém 47 KB de lógica testada.

### 6.3 `MockProvider`

Requisitos:

| Requisito | Como |
|---|---|
| Sem rede | Nenhum `fetch`; tudo em memória |
| Persistência local | Escrever mensagens no banco real, sim; a Meta é que é falsa |
| Entrada simulada | `POST /api/dev/mock/inbound` (só em `NODE_ENV=development` ou flag) |
| Estados de entrega | Emitir `sent → delivered → read` em sequência, com atraso configurável |
| Erro simulável | Código de erro fixo por env (`MOCK_FAIL_CODE`) |
| Mídia | Devolver um arquivo fixture de `public/` |

**Regra de segurança:** o mock **jamais** pode ser ativado em produção. `MockProvider` deve lançar se `NODE_ENV === 'production'`, e a rota `/api/dev/mock/*` deve retornar 404 fora de desenvolvimento. Isso precisa de teste.

### 6.4 Escolha do provider

```
if (config.provider === 'mock')  → MockProvider   (proibido em production)
if (config.provider === 'meta_cloud') → MetaCloudProvider
```

`whatsapp_config.provider TEXT NOT NULL DEFAULT 'meta_cloud'` (migração 080), com CHECK. Staging e produção usam `meta_cloud` com número de teste da Meta; local usa `mock`.

### 6.5 Passos da fase

1. Congelar `meta-api.ts` (sem novas features).
2. Criar a interface e o `NormalizedEvent` **sem mudar comportamento**.
3. Adaptar o webhook para usar `parseWebhook`. Testar equivalência com fixtures reais de payload.
4. Adaptar `send-message.ts`, `flows/meta-send.ts`, `automations/meta-send.ts`, `ai/auto-reply.ts` para receber o provider.
5. Criar `MockProvider` e a rota de dev.
6. Teste de contrato: os mesmos casos rodam contra mock e contra um `MetaCloudProvider` com `fetch` mockado.

### 6.6 Critério de aceite

- `grep -r "meta-api" src --exclude-dir=providers` retorna **zero** (ou só o wrapper).
- Nenhum arquivo fora de `providers/meta/` menciona `phone_number_id` como conceito do domínio.
- Fluxo completo de conversa real funciona em local com mock, sem credencial Meta.
- Mock é impossível em produção (teste automatizado).

---

## 7. IA e RAG

### 7.1 O que existe

`[VC]` `lib/ai/`: config por conta (BYO key cifrada), 3 providers (OpenAI, Anthropic, OpenAI-compatible), prompt com scaffold fixo + contexto do negócio, RAG híbrido (pgvector + full-text), auto-reply com limite por conversa e handoff, log de uso, rate limit por usuário e por conta.

O prompt já tem instrução anti-injection explícita e o bot **não tem ferramentas** — não executa ação, só escreve.

### 7.2 O que falta (ficha §7)

Verificado item a item:

| Requisito da ficha | Situação | Ação |
|---|---|---|
| Recupera da conta correta | ✅ *se* as RPCs validarem (SEC-03) | Confirmar corpo |
| Respeita RLS | ⚠️ retrieval usa service role | Filtrar por capability no código + teste |
| Isolamento entre clientes | ⚠️ depende de `p_account_id` | Idem |
| Pode responder sem evidência | ⚠️ prompt manda não inventar, mas não obriga citar | Exigir citação ou handoff |
| Usa documento não aprovado | ❌ **sim, hoje usa tudo** | `status='approved'` nas RPCs |
| Proteção contra prompt injection | ⚠️ só instrução | Delimitadores + validação de saída |
| Evita dado pessoal desnecessário | ❌ não há filtro | Não indexar `guest_profiles`/`stay_references` |
| Para quando humano assume | ✅ `assigned_agent_id` e `ai_autoreply_disabled` | Manter |
| Controle para retomar IA | ✅ `POST /api/ai/autoreply/[conversationId]` | Manter e expor na UI |
| Limite por conversa e conta | ✅ `auto_reply_max_per_conversation` + rate limit | Manter |

### 7.3 Ciclo de vida do conhecimento

```
draft ──► pending ──► approved ──► expired
  │           │            │
  └─ editor   └─ revisor   └─ uso em resposta
```

Regras:

1. Só `approved` **e** dentro da vigência alimenta resposta.
2. `visibility = 'guest'` é o único que pode citar em mensagem ao hóspede.
3. `visibility = 'internal'` só aparece em rascunho para funcionário, com aviso.
4. Expiração é **data explícita**, não inferida.
5. Toda resposta factual deve registrar qual `chunk_id` foi usado (`ai_knowledge_uses`).
6. Documento pessoal de hóspede **nunca** entra na base. Bloquear no upload, não só na instrução.

### 7.4 Prompt e segurança

1. Empacotar mensagens do cliente em delimitadores estruturais.
2. Proibir markdown/HTML na saída (WhatsApp não renderiza).
3. Limitar comprimento (já em `MAX_OUTPUT_TOKENS = 1024`).
4. Se a resposta não citar nenhum trecho quando a pergunta é factual, forçar handoff.
5. Nunca colocar política interna no system prompt.
6. Logar `provider`, `model`, tokens, `chunk_ids` — já existe `ai_usage_log`; estender.

### 7.5 Critério de aceite

- Documento `draft` na KB não aparece em resposta automática (teste com duas perguntas iguais, antes e depois de aprovar).
- Documento `internal` não é citado em mensagem ao hóspede.
- Documento expirado não é usado.
- Bot responde "não sei, vou chamar alguém" (handoff) quando não há trecho.
- Tentativa de prompt injection não altera papel nem vaza o system prompt.
- Toda resposta automática tem registro de `chunk_id`.

---

## 8. Documentos

### 8.1 O que existe para reutilizar

`[VC]` bucket privado `chat-media` (16 MB), `parseMediaObject` com path traversal bloqueado, `accountOwnsMedia`, URL assinada 15 min, proxy `/api/media`, upload canônico, `MEDIA_MAX_BYTES_BY_KIND`.

**Isso é 70% do necessário.** O que falta é o documento como entidade de negócio, não como anexo de mensagem.

### 8.2 Entidade proposta

```
hotel_documents
  id, account_id
  category        -- 'politica' | 'procedimento' | 'contrato' | 'menu' | 'evento'
  title, description
  storage_path    -- account-<id>/documents/<uuid>.<ext>
  mime, size_bytes, checksum_sha256
  status          -- draft | pending | approved | expired | rejected
  visibility      -- guest | internal | staff
  approved_by, approved_at, expires_at
  uploaded_by, created_at, updated_at

document_access_log
  id, account_id, document_id, user_id, action,  -- view | download | print
  at, ip_hash, user_agent_hash
```

### 8.3 Requisitos da ficha §8 e como atender

| Requisito | Como |
|---|---|
| Acesso privado | Bucket privado (já) + rota que exige sessão + checagem de capability |
| Validação de tipo real | **Não confiar no `Content-Type`.** Ler os primeiros bytes (magic number) no servidor: `%PDF`, `FF D8 FF`, `89 50 4E 47` |
| Limite de tamanho | 16 MB por bucket hoje; documento PDF pode exigir 25 MB. Definir e replicar em `file_size_limit` e validação de app |
| Autorização por usuário e conta | `has_capability('documents.read', account, department)` |
| Previsualização segura | PDF no navegador com `Content-Disposition: inline` e **sem** permite script. Alternativa: renderizar miniatura no servidor |
| Download controlado | URL assinada de curta duração + log |
| Impressão | Front controla; log de `print` |
| Registro de atividade | `document_access_log` |
| Nunca indexar documento pessoal em RAG | Categoria `guest` bloqueada de indexação no código, com teste |

### 8.4 Riscos específicos

1. **PDF malicioso.** Servir PDF de terceiro a partir do domínio do hotel é vetor de phishing. Mitigação: `X-Content-Type-Options: nosniff`, `Content-Disposition` fixo, `Content-Security-Policy: sandbox` na rota do documento.
2. **Impressão silenciosa.** Não implementar impressão automática. Só `window.print()` acionado por pessoa.
3. **Retenção.** Definir prazo (ex.: 24 meses) e rotina de expurgo. Documento de hóspede deve ter prazo curto.
4. **OCR / extração de texto.** Se for extrair texto de PDF para RAG, isso é processamento de dado pessoal. Só para categoria `staff`/`guest` pública, nunca para documento de hóspede.

### 8.5 Critério de aceite

- Um `recepcionista` da conta A não consegue abrir URL de documento da conta B.
- Arquivo `.exe` renomeado para `.pdf` é rejeitado (magic number).
- Um `consulta` não consegue fazer download.
- Todo download gera linha em `document_access_log`.
- Documento `guest` não aparece na base de conhecimento.

---

## 9. Notificações

### 9.1 O que existe

`notifications` + trigger `notify_conversation_assigned` (`SECURITY DEFINER`, migração 027), `use-browser-notifications`, `use-unread-notifications`, `use-total-unread`, `notification-text.ts`.

### 9.2 O que falta

| Necessidade hoteleira | Hoje | Ação |
|---|---|---|
| Novo hóspede na fila | Só atribuição gera | Trigger em `conversation_queue` insert |
| SLA estourando | Não existe | Cron + notificação |
| Transferência recebida | Não existe | Trigger em `conversation_transfers` |
| Documento aguardando aprovação | Não existe | Trigger em `hotel_documents` status `pending` |
| Notificação por e-mail | Não existe | Fora do MVP; só in-app |
| Preferências por usuário | Não existe | `notification_preferences` (tipo × canal) |

### 9.3 Regra

Notificação in-app é suficiente para o MVP. E-mail e push ficam para depois, porque exigem serviço externo e a ficha pede simplicidade operativa.

---

## 10. Dashboard

### 10.1 O que existe

RPC `dashboard_overview` (646 linhas, migração 059) com volume diário, tempo de resposta, valor de pipeline e feed de atividade.

### 10.2 O que a recepção precisa

| Métrica | Definição | Fonte |
|---|---|---|
| Conversas abertas agora | `status='open'` por departamento | `conversations` |
| Tempo até primeira resposta humana | `first_agent_reply_at − first_inbound_at` | precisa de coluna nova |
| Conversas sem resposta > 15 min | fila vencida | `conversation_queue.sla_due_at` |
| Resolvidas hoje / por pessoa | `conversation_resolutions` | tabela nova |
| Transferências hoje | `conversation_transfers` | tabela nova |
| Bot: respostas, handoffs, taxa de acerto | `ai_usage_log` + `ai_knowledge_uses` | existente + novo |
| Documentos pendentes de aprovação | `hotel_documents.status='pending'` | novo |
| Perguntas sem resposta na KB | conversas com handoff e pergunta repetida | derivado |

### 10.3 Regra

**Nenhum valor de pipeline, negócio ou receita.** O dashboard hoteleiro mede tempo, volume e qualidade — não dinheiro.

---

## 11. MCP futuro

### 11.1 Situação

`mcp-server/` existe, é um projeto npm independente, read-only por padrão (`whoami`, contatos, conversas, mensagens, broadcast status), com write e broadcast atrás de env.

### 11.2 Decisão para o MVP

**Desligado.** Não executar `npm ci` nele, não expor, não remover o diretório. Custo zero, opção preservada.

### 11.3 Direção futura (quando ligar)

Ferramentas de **leitura apenas**:

| Ferramenta | Fonte |
|---|---|
| `get_conversation_status` | `conversations` |
| `list_departments` | `departments` |
| `get_operational_stats` | `dashboard_overview` |
| `search_approved_knowledge` | `ai_knowledge_documents` com `status='approved'` |

**Nunca** habilitar `send` nem `write` no MCP do MVP. A ficha §9 é explícita. Se um dia habilitar, a API key deve ter escopo restrito e o MCP deve operar com uma conta de serviço própria, com log.

---

## 12. Fases de implementação

Cada fase termina com critério de aceite verificável. Nenhuma fase começa sem a anterior aceita.

### Fase 0 — Desbloqueio (pré-requisito)

**Objetivo:** poder verificar o código. **Status: CONCLUÍDA em 2026-12-14.**

| Passo | Comando / ação | Resultado |
|---|---|---|
| 0.1 | `npm ci` | ✅ 653 pacotes, exit 0 |
| 0.2 | `npm run lint` | ✅ 0 erros, 39 avisos |
| 0.3 | `npm run typecheck` | ✅ limpo |
| 0.4 | `npm test` | ✅ 181 arquivos, 2 027 testes |
| 0.5 | `npm run build` | ⚠️ falha sem env; ✅ com as dummy da CI |
| 0.6 | `npm audit --production` | ✅ 0 vulnerabilidades |

**Aceite cumprido:** as verificações rodaram e a saída literal está em `dependency-report.md` §7. Nenhum arquivo de aplicação foi alterado.

### Fase 1 — Fechar buracos de autorização conhecidos

**Objetivo:** eliminar risco antes de construir por cima.

| Passo | Escopo |
|---|---|
| 1.1 | ~~Ler o corpo das 5 funções~~ — **feito nesta auditoria.** Todas validam; ver `security-report.md` §2.6 |
| 1.2 | Confirmar quais migrações estão aplicadas no banco alvo, em especial a 032 — o cabeçalho dela diz que nunca rodou em banco vivo |
| 1.3 | ~~Grants por coluna em `whatsapp_config` e `ai_configs`~~ — **feito em 2026-12-14**, migração 071, verificada na stack local: viewer recebe 42501 e o formulário continua lendo |
| 1.4 | ~~Suíte de teste de RLS com duas contas~~ — **feito em 2026-12-14**: `npm run test:rls`, 30 testes, duas execuções verdes. Ver `security-report.md` SEC-12

**Aceite:** teste prova que conta A não lê recurso de conta B em todas as rotas e RPCs. Grants por coluna aplicados. Suíte de RLS verde.

**Depende de:** Fase 0.

### Fase 2 — Provider de WhatsApp

**Objetivo:** desenvolver sem tocar na Meta.

| Passo | Escopo |
|---|---|
| 2.1 | Interface `WhatsAppProvider` + `NormalizedEvent` |
| 2.2 | `MetaCloudProvider` envolvendo `meta-api.ts` |
| 2.3 | `MockProvider` + rota `/api/dev/mock/*` |
| 2.4 | Migrar webhook para `parseWebhook` |
| 2.5 | Migrar os três caminhos de envio |
| 2.6 | Trava: mock proibido em produção |

**Aceite:** `grep` mostra dependência Meta só em `providers/meta/`. Conversa completa em local, sem credencial. Teste automatizado confirma que mock está desligado em produção.

**Depende de:** Fase 0. Não depende de Fase 1 — pode rodar em paralelo se houver duas pessoas.

### Fase 3 — Domínio de recepção

**Objetivo:** a conversa passa a ter fila, departamento, SLA e transferência.

| Passo | Escopo |
|---|---|
| 3.1 | `departments`, `conversation_queue`, `conversation_transfers`, `conversation_resolutions` |
| 3.2 | `conversations.department`, `priority`, `sla_due_at` |
| 3.3 | Endpoint de transferência + UI |
| 3.4 | Motivo de resolução + UI |
| 3.5 | Notificações de fila e transferência |

**Aceite:** transferir uma conversa de recepção para eventos grava linha, notifica o destino e aparece no histórico. Resolver exige motivo. Dashboard mede tempo até primeira resposta.

**Depende de:** Fase 2 (o mock permite testar sem número real).

### Fase 4 — Papéis e capacidades

**Objetivo:** cinco papéis com âmbito.

| Passo | Escopo |
|---|---|
| 4.1 | `role_capabilities`, `has_capability`, `profiles.departments` |
| 4.2 | Reescrever políticas de conversa/mensagem/conhecimento |
| 4.3 | `requireCapability` nas rotas |
| 4.4 | Migrar os quatro papéis atuais |
| 4.5 | Teste das 25 combinações |

**Aceite:** ver §5.3.

**Depende de:** Fases 1 e 3. **É a fase mais perigosa do projeto.** Só começa com a suíte de RLS da Fase 1 verde.

### Fase 5 — Conhecimento aprovado e IA controlada

**Objetivo:** o bot só responde do que foi aprovado, e cita a fonte.

| Passo | Escopo |
|---|---|
| 5.1 | `status`, `visibility`, `expires_at`, `approved_*` em `ai_knowledge_documents` |
| 5.2 | RPCs filtram `approved` + vigência + `guest` |
| 5.3 | Delimitadores de mensagem e validação de saída |
| 5.4 | `ai_knowledge_uses` |
| 5.5 | UI de aprovação (revisor) |

**Aceite:** ver §7.5.

**Depende de:** Fase 4 (a aprovação é uma capability).

### Fase 6 — Documentos

**Objetivo:** documento como entidade de negócio.

| Passo | Escopo |
|---|---|
| 6.1 | `hotel_documents`, `document_access_log` |
| 6.2 | Validação de magic number, limite, checksum |
| 6.3 | Previsualização e impressão com headers restritivos |
| 6.4 | UI de aprovação e de listagem por categoria |
| 6.5 | Bloqueio de indexação de documento `guest` no RAG |

**Aceite:** ver §8.5.

**Depende de:** Fases 4 e 5.

### Fase 7 — Limpeza do CRM comercial

**Objetivo:** o produto deixa de parecer CRM.

| Passo | Escopo |
|---|---|
| 7.1 | Remover itens de menu: pipelines, broadcasts, automations, flows |
| 7.2 | Feature flag `ENABLE_CRM_MODULES=false` |
| 7.3 | Dashboard só com métricas de recepção |
| 7.4 | Textos pt-BR revisados (2568 chaves) |

**Aceite:** um usuário novo vê apenas inbox, hóspedes, documentos, conhecimento, equipe, painel, configurações. Nenhuma rota de CRM acessível por URL direta.

**Depende de:** Fase 6.

### Fase 8 — Staging com número de teste

**Objetivo:** validar com Meta real.

| Passo | Escopo |
|---|---|
| 8.1 | Projeto Supabase de staging |
| 8.2 | Aplicar as 68 + novas migrações |
| 8.3 | Número de teste oficial da Meta |
| 8.4 | Webhook apontando para staging |
| 8.5 | Checklist de aceite com a equipe do hotel |

**Aceite:** conversa real entra e sai. Nenhum documento vaza. Bot entrega ao humano. Notificações chegam.

**Depende de:** todas as anteriores.

### Fase 9 — Produção

Fora do escopo desta ficha. Exige processo de migração de dados, plano de rollback e treinamento.

---

## 13. Dependências entre fases

```
Fase 0 ──┬──► Fase 1 ──┐
         └──► Fase 2 ──┴──► Fase 3 ──► Fase 4 ──► Fase 5 ──► Fase 6 ──► Fase 7 ──► Fase 8
```

- Fase 1 e 2 podem rodar em paralelo (uma é segurança de banco, outra é arquitetura de provider).
- Fase 3 pode começar com a Fase 2 em andamento, desde que o mock exista o suficiente para testar.
- **Fase 4 não pode começar antes de Fase 1 e 3.** Ela reescreve políticas que dependem de `department`.
- Fase 5 não pode começar antes de Fase 4, porque aprovação é capability.
- Fase 6 depende de 4 e 5.
- Fase 7 é cosmética em relação às outras, mas só faz sentido depois de 6.

**Caminho crítico:** 0 → 1 → 3 → 4 → 5 → 6 → 8.

---

## 14. Riscos

| # | Risco | Probabilidade | Impacto | Mitigação |
|---|---|---|---|---|
| RP-01 | Migração de papéis quebra acesso em produção | Média | **Alto** | Teste de RLS antes; deploy com flag; manter coluna legada |
| RP-02 | Abstração de provider fica "vazada" (código novo importa `meta-api` direto) | **Alta** | Alto | Regra de lint (import restrito) + revisão |
| RP-03 | Mock usado por engano em produção | Baixa | **Crítico** | Lançar em `NODE_ENV=production`; teste automatizado |
| RP-04 | Documento de hóspede indexado no RAG | Média | **Alto** | Bloqueio por categoria, com teste |
| RP-05 | Bot responde com política interna | Média | Alto | `visibility` + handoff obrigatório |
| RP-06 | Duplicação de regra entre TS e SQL (rank hoje, capability amanhã) | **Alta** | Médio | Uma fonte só (`has_capability`), TS só chama |
| RP-07 | Crescimento de código de serviço sem `WHERE account_id` | Média | Alto | Helper único + teste de isolamento |
| RP-08 | Performance das políticas com `EXISTS` aninhado ao crescer o volume | Média | Médio | Índices em `account_id`, `department`; medir antes de otimizar |
| RP-09 | Excluir CRM e quebrar import de algo usado pelo inbox | Média | Médio | Desativar por flag, não apagar código primeiro |
| RP-10 | Rotatividade de funcionário deixa acesso ativo | Média | Alto | `remove_account_member` já existe; criar rotina de revisão trimestral |
| RP-11 | IA gera resposta errada sobre preço e hóspede reclama | Média | Alto | Citação obrigatória; handoff quando sem trecho; revisão semanal de logs |
| RP-12 | Dependência de uma única pessoa no código | Alta | Alto | Documentação (este diretório) + testes |

---

## 15. Critérios de aceitação do MVP

### Funcionais

1. Recepcionista vê a fila, abre conversa, responde, transfere e resolve — sem sair da tela.
2. Cinco papéis funcionam com âmbito; Eventos supervisiona só eventos.
3. Bot responde só de documento aprovado e vigente, e cita a fonte.
4. Bot entrega ao humano quando não tem evidência ou quando alguém assume.
5. Documento PDF pode ser enviado, previsualizado, baixado e impresso, com log.
6. Notificação chega quando conversa é atribuída, transferida ou SLA estoura.
7. Dashboard mostra fila, tempo de resposta, handoffs e pendências de aprovação.
8. Interface inteira em pt-BR.

### Não funcionais

9. Local funciona **sem** credencial Meta (mock).
10. Nenhuma conta acessa dado de outra — provado por teste.
11. Nenhuma credencial legível em claro no cliente.
12. Nenhum documento acessível por URL adivinhada.
13. `lint`, `typecheck`, `test`, `build` verdes.
14. Migrações aplicam do zero em Postgres limpo.
15. CSP em modo enforcing.
16. Nenhum achado Critical ou High aberto.

### De processo

17. Toda mudança de esquema é migração nova; nenhuma migração antiga editada.
18. Toda fase tem saída literal de comando no informe correspondente.
19. Nenhum commit direto em `main`.

---

## 16. Bloqueios antes de começar

| # | Bloqueio | Quem resolve | Impacto |
|---|---|---|---|
| B-01 | ~~`node_modules` ausente~~ — resolvido; 4 verificações rodaram | — | Nenhum impacto |
| B-02 | ~~Corpos das funções SQL não lidos~~ — resolvido; todas validam | — | Nenhum impacto |
| B-03 | Histórico de migrações (`050`/`056`) desconhecido | Consultar upstream | Para a Fase 8 |
| B-04 | Estado do banco alvo desconhecido | Acesso a staging | Para a Fase 8 |
| B-05 | ~~Decisão sobre o modelo de papéis~~ — decidida em `adr-001-role-model.md`: opção B. Falta só a assinatura do Radisson | Radisson | Nenhum impacto técnico |
| B-06 | Política de retenção de documento e de dado pessoal | Radisson / jurídico | Para a Fase 6 |
| B-07 | Textos oficiais aprovados do hotel (tom, política, FAQ) | Radisson | Para a Fase 5 |
| B-08 | Número de teste Meta e app de staging | Radisson + Meta | Para a Fase 8 |
| B-09 | Definição de SLA por departamento | Radisson | Para a Fase 3 |

**Nenhum bloqueio trava o código agora.** B-01 e B-05 estão resolvidos. B-03 e B-04 travam só a Fase 8 (staging). B-06, B-07, B-08 e B-09 dependem do Radisson e correm em paralelo. A Fase 4 continua condicionada à suíte de RLS da Fase 1, que é trabalho, não bloqueio.

---

## 17. Próximo passo recomendado

**Um só:** abrir a Fase 1 (grants por coluna + suíte de RLS) e, em paralelo, a Fase 2 (provider).

A Fase 0 está concluída: `npm ci` rodou, lint deu 0 erros, typecheck está limpo, **2 027 testes passaram** e o build passa com as variáveis dummy da CI. A leitura das cinco funções SQL pendentes também está feita, e todas validam.

A decisão de papéis também está tomada: **opção B**, registrada em `adr-001-role-model.md`. Nenhuma assinatura do Radisson bloqueia o início — só afeta o âmbito padrão e as regras de aprovação.

Sequência recomendada:
1. ~~Migrar `middleware.ts` para `proxy.ts`~~ — **feito em 2026-12-14**. O arquivo é `src/proxy.ts` e o build não mostra mais o aviso de deprecação (`dependency-report.md` §8.1).
2. Fase 2 (provider) em paralelo com Fase 1 (grants por coluna + suíte de RLS).
3. Fase 3 (domínio de recepção) com o mock já funcionando.
