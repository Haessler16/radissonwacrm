import { redirect } from 'next/navigation'
import { canCapability } from '@/lib/auth/capabilities'
import { CONVERSATION_CATEGORIES } from '@/lib/hotel/categories'
import { HOTEL_CONVERSATION_STATUSES } from '@/lib/hotel/conversations'

export const metadata = {
  title: 'Base de conhecimento',
}

// Foundation screen only. The review/approval workflow lands in Fase 5;
// this page proves the navigation, the capability guard and the domain
// vocabulary exist (Ficha 02 §13: "no construir todavía todas las
// pantallas definitivas").
export default async function KnowledgePage() {
  const { allowed } = await canCapability('knowledge.read')
  if (!allowed) redirect('/inbox')

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold text-foreground">Base de conhecimento</h1>
        <p className="text-sm text-muted-foreground">
          Estrutura preparada. O fluxo de revisão e aprovação será construído na
          próxima fase.
        </p>
      </header>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">Regras já ativas</h2>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          <li>Só documento aprovado e dentro da vigência alimenta a resposta automática.</li>
          <li>Conteúdo interno nunca é enviado ao hóspede.</li>
          <li>A aprovação registra quem aprovou e quando.</li>
          <li>Documento vencido é excluído da recuperação.</li>
        </ul>
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">Situações do documento</h2>
        <div className="mt-2 flex flex-wrap gap-2">
          {HOTEL_CONVERSATION_STATUSES.length > 0
            ? ['draft', 'pending', 'approved', 'expired'].map((status) => (
                <span
                  key={status}
                  className="rounded-full border border-border px-2 py-1 text-xs text-muted-foreground"
                >
                  {status === 'draft' && 'Rascunho'}
                  {status === 'pending' && 'Aguardando revisão'}
                  {status === 'approved' && 'Aprovado'}
                  {status === 'expired' && 'Vencido'}
                </span>
              ))
            : null}
        </div>
      </section>

      <section className="rounded-lg border border-border bg-card p-4">
        <h2 className="text-sm font-semibold text-foreground">Categorias de atendimento</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          A base usa as mesmas categorias das conversas, para que a resposta e a
          solicitação do hóspede falem a mesma língua.
        </p>
        <ul className="mt-3 grid grid-cols-1 gap-1 text-sm text-muted-foreground sm:grid-cols-2">
          {CONVERSATION_CATEGORIES.map((category) => (
            <li key={category.key}>{category.label}</li>
          ))}
        </ul>
      </section>
    </div>
  )
}
