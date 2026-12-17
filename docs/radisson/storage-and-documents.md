# Documentos e armazenamento

## 1. Entidades

`hotel_documents` (migração 073):

- `account_id`, `uploaded_by`, `department`, `category`, `document_class`
  (`knowledge`, `operational`, `guest_personal`), `title`, `description`,
  `storage_path`, `mime`, `size_bytes`, `checksum_sha256`, `status`,
  `visibility`, `valid_from`, `valid_to`, `approved_by`, `approved_at`.

`document_access_log`:

- `account_id`, `document_id`, `user_id`, `action` (`view`, `download`,
  `print`), `ip_hash`, `user_agent_hash`, `created_at`.
- Só supervisão lê. Não existe política de INSERT: a rota grava com service
  role depois de autenticar e conferir a conta.

## 2. Bucket

`hotel-documents`, **privado**, 25 MB, MIME `application/pdf`, `image/jpeg`,
`image/png`, `image/webp`.

Caminho: `account-<account_id>/documents/<timestamp>-<nome>.<ext>`.
`buildDocumentPath` é o único construtor de caminho.

Política de storage: leitura/escrita direta só para admin (checa
`documents.delete` na conta). Todo o resto passa pela rota da aplicação, que
confere a tabela e grava o log.

## 3. Validação

`src/lib/hotel/documents.ts`:

- `detectDocumentType` lê os primeiros bytes (`%PDF`, `FF D8 FF`, `89 50 4E 47`,
  `RIFF…WEBP`). Extensão e `Content-Type` não são confiáveis.
- `validateDocumentFile` rejeita: vazio, acima de 25 MB, tipo fora da lista,
  conteúdo que não bate com o tipo declarado. Um `.exe` renomeado para `.pdf`
  retorna `content_mismatch`.
- `isIndexableInKnowledgeBase` só aceita `document_class='knowledge'` com
  `status='approved'`; `guest_personal` nunca é indexado.
- `DOCUMENT_RESPONSE_HEADERS` fixa `nosniff`, `Content-Disposition: inline`,
  `CSP sandbox` e `Cache-Control: private`.

## 4. RLS

- `SELECT` exige `documents.read` no departamento do documento; documento
  `guest_personal` exige também supervisão em nível de conta
  (`conversation.supervise` sem departamento — apenas admin e supervisor),
  e não apenas no departamento do documento.
- `INSERT` exige `documents.upload` e `uploaded_by = auth.uid()`.
- `UPDATE` exige `documents.delete` ou o autor ainda em rascunho/pendente.
- `DELETE` exige `documents.delete`.

## 5. Pendências

- Rota de upload/download com checksum e log (Fase 6).
- Tela de listagem, pré-visualização e impressão.
- Retenção e expurgo — depende da decisão jurídica do Radisson (B-06).
