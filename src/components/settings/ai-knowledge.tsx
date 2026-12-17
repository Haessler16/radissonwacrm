'use client'

import Link from 'next/link'
import { BookOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'

/**
 * Legacy settings card. Knowledge management (drafts, review, approval,
 * import and history) now lives only at /knowledge so there is a single
 * lifecycle surface and no parallel write path.
 */
export function AiKnowledgeCard(_props: {
  accountId: string | null
  canEdit: boolean
  hasEmbeddingsKey: boolean
}) {
  void _props
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <BookOpen className="h-4 w-4 text-primary" aria-hidden="true" /> Base de
          conhecimento
        </CardTitle>
        <CardDescription>
          O conteúdo oficial do hotel agora é gerenciado na área Base de
          conhecimento, com rascunho, revisão, aprovação, importação e histórico.
          Só artigos aprovados e vigentes alimentam o chatbot.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" render={<Link href="/knowledge" />}>
          Abrir base de conhecimento
        </Button>
      </CardContent>
    </Card>
  )
}
