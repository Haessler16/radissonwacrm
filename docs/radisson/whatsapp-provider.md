# Provider de WhatsApp

Código: `src/lib/whatsapp/providers/`.

## 1. Contrato

```ts
interface WhatsAppProvider {
  readonly kind: 'mock' | 'meta'
  sendText(input: SendTextInput): Promise<SendResult>
  verifyWebhookSignature(input: WebhookVerificationInput): boolean
  normalizeWebhook(payload: unknown): NormalizedEvent[]
}
```

`NormalizedEvent` cobre:

- `message` — wamid, identidade (`WaIdentity`, telefone **ou** BSUID),
  data, conteúdo (`text`, `media`, `interactive`, `unsupported`) e `replyTo`.
- `status` — `sent`, `delivered`, `read`, `failed`.
- `reaction` — wamid alvo, autor, emoji.

Payload desconhecido devolve `[]`, nunca lança: o webhook responde 200 e a
Meta não fica em retry infinito.

## 2. Configuração

```env
WHATSAPP_PROVIDER=mock   # ou meta
```

- Ausente ou vazio → `meta` (um deploy existente não muda de comportamento).
- Qualquer outro valor → `ProviderConfigurationError`.
- `mock` em `NODE_ENV=production` → erro em dois pontos independentes
  (`createWhatsAppProvider` e o construtor do mock). Testado.

## 3. Mock

`MockWhatsAppProvider`:

- `sendText` guarda em memória e devolve `wamid.mock.<n>`.
- `idempotencyKey` repetida devolve o mesmo wamid e não duplica o registro.
- `failWith` simula erro tipado (`WhatsAppProviderError` com `code`).
- `deliveryTimeline()` devolve `sent → delivered → read`.
- `MockWhatsAppProvider.inboundPayload()` monta um envelope no formato Meta,
  que `normalizeWebhook` lê — o mesmo normalizador do provider real.
- Nenhum `fetch`, nenhuma credencial.

## 4. Meta

`MetaCloudProvider` é um **wrapper fino**:

- `sendText` → `sendTextMessage` de `meta-api.ts`.
- `verifyWebhookSignature` → `verifyMetaWebhookSignature` (HMAC-SHA256,
  fail-closed sem `META_APP_SECRET`).
- `normalizeWebhook` → `normalizeMetaWebhook`.

Nenhum número real é configurado por este módulo. Tokens chegam por chamada,
a partir de `whatsapp_config` (lido com service role desde a 071).

## 5. O que ainda não está ligado

O envio de texto (`src/lib/whatsapp/send-message.ts`) já resolve o provider via
`getWhatsAppProvider()`; os demais tipos (mídia, template, interativo) ainda
chamam `meta-api.ts` diretamente. A rota de desenvolvimento
`/api/dev/mock/inbound` alimenta o inbox com o mock. O webhook ainda
processa o envelope Meta cru; sua migração para `parseWebhook` é a etapa 2.4.

Isso é intencional: trocar o caminho de envio é uma mudança de
comportamento que merece teste de equivalência próprio, e a ficha pede
"não conectar WhatsApp real", não "reescrever o envio".
