import { AlertTriangle } from 'lucide-react'
import { cn } from '@/lib/utils'

export const PUBLISH_WARNING_BODY =
  'Ao aprovar, este conteúdo passa a ser usado pelo chatbot quando estiver vigente e compatível com a audiência e o idioma. Confirme fonte, preço, horário e política antes de publicar.'

export const PUBLISH_WARNING_PREVIOUS =
  'A versão aprovada anterior será arquivada e substituída por esta.'

export const PUBLISH_WARNING_NO_PREVIOUS =
  'Se houver uma versão aprovada anterior, ela será arquivada e substituída por esta.'

export function publishWarningText(hasPreviousVersion: boolean): string {
  return `${PUBLISH_WARNING_BODY} ${
    hasPreviousVersion ? PUBLISH_WARNING_PREVIOUS : PUBLISH_WARNING_NO_PREVIOUS
  }`
}

/**
 * Single warning shared by the list card (before the Revisar button is
 * opened) and the approval dialog, so the operator sees the same
 * pre-publish contract in both places.
 */
export function KnowledgePublishWarning({
  hasPreviousVersion,
  className,
}: {
  hasPreviousVersion: boolean
  className?: string
}) {
  return (
    <div
      role="note"
      className={cn(
        'flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200',
        className,
      )}
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <span>{publishWarningText(hasPreviousVersion)}</span>
    </div>
  )
}
