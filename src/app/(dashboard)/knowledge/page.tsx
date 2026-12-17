import { redirect } from 'next/navigation'
import { canCapability } from '@/lib/auth/capabilities'
import { KnowledgeManager } from '@/components/knowledge/knowledge-manager'

export const metadata = {
  title: 'Base de conhecimento',
}

export default async function KnowledgePage() {
  const { allowed } = await canCapability('knowledge.read')
  if (!allowed) redirect('/inbox')

  return <KnowledgeManager />
}
