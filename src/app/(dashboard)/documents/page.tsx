import { redirect } from 'next/navigation'
import { canCapability } from '@/lib/auth/capabilities'
import {
  DOCUMENT_MIME_TYPES,
  MAX_DOCUMENT_BYTES,
} from '@/lib/hotel/documents'

export const metadata = {
  title: 'Documentos',
}

// Foundation screen only. Upload, preview and print land in Fase 6; the
// rules and paths below already exist in src/lib/hotel/documents.ts.
export default async function DocumentsPage() {
  const { allowed } = await canCapability('documents.read')
  if (!allowed) redirect('/inbox')

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold text-foreground">Documentos</h1>
        <p className="text-sm text-muted-foreground">
          Estrutura preparada. O envio, a visualização e a impressão serão
          construídos na próxima fase.
        </p>
      </header>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">O que já está definido</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>O arquivo fica em bucket privado, separado por conta.</li>
          <li>O tipo real é conferido pelos primeiros bytes, não pelo nome.</li>
          <li>Limite de {Math.round(MAX_DOCUMENT_BYTES / (1024 * 1024))} MB por arquivo.</li>
          <li>Todo acesso gera um registro de auditoria.</li>
          <li>Documento pessoal do hóspede nunca entra na base de conhecimento.</li>
        </ul>
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">Formatos aceitos</h2>
        <ul className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground">
          {Object.entries(DOCUMENT_MIME_TYPES).map(([type, mime]) => (
            <li
              key={type}
              className="rounded-full border border-border px-2 py-1"
            >
              {type.toUpperCase()} · {mime}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
