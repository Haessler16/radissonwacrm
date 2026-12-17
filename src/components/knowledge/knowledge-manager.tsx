'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  Archive,
  BookOpen,
  Check,
  ChevronLeft,
  ChevronRight,
  History,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Upload,
  X,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { CONVERSATION_CATEGORIES, categoryLabel } from '@/lib/hotel/categories'
import { HOTEL_DEPARTMENTS, departmentLabel } from '@/lib/hotel/departments'
import {
  KNOWLEDGE_AUDIENCE_LABELS,
  KNOWLEDGE_STATUS_LABELS,
  effectiveKnowledgeStatus,
  findDuplicateKnowledge,
  findRelatedApproved,
  validateKnowledgeInput,
  type ExistingKnowledgeEntry,
} from '@/lib/hotel/knowledge'
import { useAuth } from '@/hooks/use-auth'
import { KnowledgePublishWarning } from '@/components/knowledge/publish-warning'
import type { KnowledgeAudience, KnowledgeStatus } from '@/lib/hotel/types'

interface KnowledgeDoc {
  id: string
  title: string
  question: string | null
  content: string
  category: string
  department: string
  audience: KnowledgeAudience
  language: string
  source: string | null
  internal_notes: string | null
  status: KnowledgeStatus
  valid_from: string | null
  valid_to: string | null
  next_review_at: string | null
  version: number
  root_id: string | null
  created_by: string | null
  approved_by: string | null
  approved_at: string | null
  last_reviewed_at: string | null
  rejection_reason: string | null
  archived_at: string | null
  created_at: string
  updated_at: string
}

interface FormState {
  title: string
  question: string
  content: string
  category: string
  department: string
  audience: string
  language: string
  source: string
  internal_notes: string
  valid_from: string
  valid_to: string
  next_review_at: string
}

const EMPTY_FORM: FormState = {
  title: '',
  question: '',
  content: '',
  category: 'other',
  department: 'reception',
  audience: '',
  language: 'pt-BR',
  source: '',
  internal_notes: '',
  valid_from: '',
  valid_to: '',
  next_review_at: '',
}

const PAGE_SIZE = 12

const STATUS_STYLES: Record<KnowledgeStatus, string> = {
  draft: 'border-muted-foreground/40 bg-muted/50 text-foreground',
  pending: 'border-amber-500/60 bg-amber-500/10 text-amber-800 dark:text-amber-300',
  approved: 'border-emerald-600/50 bg-emerald-500/10 text-emerald-800 dark:text-emerald-300',
  rejected: 'border-destructive/60 bg-destructive/10 text-destructive',
  expired: 'border-orange-500/60 bg-orange-500/10 text-orange-800 dark:text-orange-300',
  archived: 'border-border bg-muted text-muted-foreground',
}

const REVIEW_WINDOW_MS = 30 * 24 * 60 * 60 * 1000

function dateInput(value: string | null): string {
  if (!value) return ''
  return value.slice(0, 10)
}

function fmtDate(value: string | null): string {
  if (!value) return '—'
  const parsed = new Date(value)
  if (Number.isNaN(parsed.getTime())) return value
  return parsed.toLocaleDateString('pt-BR')
}

function shortId(value: string | null): string {
  if (!value) return '—'
  return value.slice(0, 8)
}

function isExpiringSoon(doc: KnowledgeDoc, now: Date): boolean {
  if (doc.status !== 'approved' || !doc.valid_to) return false
  const end = Date.parse(doc.valid_to)
  if (Number.isNaN(end)) return false
  return end >= now.getTime() && end - now.getTime() <= REVIEW_WINDOW_MS
}

function isReviewDue(doc: KnowledgeDoc, now: Date): boolean {
  if (!doc.next_review_at) return false
  const at = Date.parse(doc.next_review_at)
  return !Number.isNaN(at) && at <= now.getTime()
}

function docToForm(doc: KnowledgeDoc): FormState {
  return {
    title: doc.title ?? '',
    question: doc.question ?? '',
    content: doc.content ?? '',
    category: doc.category ?? 'other',
    department: doc.department ?? 'reception',
    audience: doc.audience ?? '',
    language: doc.language ?? 'pt-BR',
    source: doc.source ?? '',
    internal_notes: doc.internal_notes ?? '',
    valid_from: dateInput(doc.valid_from),
    valid_to: dateInput(doc.valid_to),
    next_review_at: dateInput(doc.next_review_at),
  }
}

function toPayload(form: FormState) {
  return {
    title: form.title,
    question: form.question || null,
    content: form.content,
    category: form.category,
    department: form.department,
    audience: form.audience,
    language: form.language,
    source: form.source || null,
    internal_notes: form.internal_notes || null,
    valid_from: form.valid_from || null,
    valid_to: form.valid_to || null,
    next_review_at: form.next_review_at || null,
  }
}

export function KnowledgeManager() {
  const { user, can } = useAuth()
  const [docs, setDocs] = useState<KnowledgeDoc[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [departmentFilter, setDepartmentFilter] = useState('all')
  const [audienceFilter, setAudienceFilter] = useState('all')
  const [languageFilter, setLanguageFilter] = useState('all')
  const [page, setPage] = useState(1)

  const [editorOpen, setEditorOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingStatus, setEditingStatus] = useState<KnowledgeStatus | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formErrors, setFormErrors] = useState<string[]>([])
  const [saving, setSaving] = useState(false)

  const [reviewDoc, setReviewDoc] = useState<KnowledgeDoc | null>(null)
  const [reviewAction, setReviewAction] = useState<'approve' | 'reject'>('approve')
  const [reviewReason, setReviewReason] = useState('')
  const [reviewBusy, setReviewBusy] = useState(false)

  const [archiveDoc, setArchiveDoc] = useState<KnowledgeDoc | null>(null)
  const [archiveBusy, setArchiveBusy] = useState(false)

  const [historyDoc, setHistoryDoc] = useState<KnowledgeDoc | null>(null)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState<string | null>(null)
  const [historyVersions, setHistoryVersions] = useState<KnowledgeDoc[]>([])
  const [historyEvents, setHistoryEvents] = useState<
    { id: string; action: string; entity_id: string | null; actor_user_id: string | null; metadata: Record<string, unknown>; created_at: string }[]
  >([])

  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importPreview, setImportPreview] = useState<{
    summary: { total: number; valid: number; invalid: number; duplicates: number; ignoredServerFields?: string[] }
    items: { index: number; status: string; title?: string | null; errors?: string[]; duplicateOf?: { title?: string; where: string } | null }[]
  } | null>(null)
  const [importResult, setImportResult] = useState<{
    summary: { total: number; created: number; skipped_duplicates: number; rejected: number; failed: number }
  } | null>(null)
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)

  const [reindexing, setReindexing] = useState(false)

  // Route-level gate: any non-'none' scope may create (own rows are enforced
  // by RLS/API). The default empty context would hide the CTAs for 'own'.
  const canCreate = can('knowledge.create', { createdByCaller: true })
  const canUpdate = can('knowledge.update')
  const canSubmit = can('knowledge.submit')
  const canApprove = can('knowledge.approve')
  const canArchive = can('knowledge.archive')

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/ai/knowledge')
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'Não foi possível carregar a base de conhecimento.')
        return
      }
      setDocs(Array.isArray(data.documents) ? data.documents : [])
    } catch {
      setError('Não foi possível carregar a base de conhecimento.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    setPage(1)
  }, [query, statusFilter, categoryFilter, departmentFilter, audienceFilter, languageFilter])

  const now = useMemo(() => new Date(), [])

  const languages = useMemo(
    () => Array.from(new Set(docs.map((d) => d.language).filter(Boolean))).sort(),
    [docs],
  )

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return docs.filter((doc) => {
      const effective = effectiveKnowledgeStatus(
        { status: doc.status, validTo: doc.valid_to },
        now,
      )
      if (statusFilter !== 'all' && effective !== statusFilter) return false
      if (categoryFilter !== 'all' && doc.category !== categoryFilter) return false
      if (departmentFilter !== 'all' && doc.department !== departmentFilter) return false
      if (audienceFilter !== 'all' && doc.audience !== audienceFilter) return false
      if (languageFilter !== 'all' && doc.language !== languageFilter) return false
      if (q) {
        const haystack = `${doc.title} ${doc.question ?? ''} ${doc.content}`.toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [docs, query, statusFilter, categoryFilter, departmentFilter, audienceFilter, languageFilter, now])

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)

  const expiringCount = docs.filter(
    (d) => effectiveKnowledgeStatus({ status: d.status, validTo: d.valid_to }, now) === 'expired' || isExpiringSoon(d, now),
  ).length
  const reviewDueCount = docs.filter((d) => isReviewDue(d, now)).length

  const openCreate = () => {
    setEditingId(null)
    setEditingStatus(null)
    setForm(EMPTY_FORM)
    setFormErrors([])
    setEditorOpen(true)
  }

  const openEdit = (doc: KnowledgeDoc) => {
    setEditingId(doc.id)
    setEditingStatus(doc.status)
    setForm(docToForm(doc))
    setFormErrors([])
    setEditorOpen(true)
  }

  const existingForWarnings: ExistingKnowledgeEntry[] = useMemo(
    () =>
      docs.map((d) => ({
        id: d.id,
        title: d.title,
        question: d.question,
        content: d.content,
        category: d.category,
        status: d.status,
      })),
    [docs],
  )

  const duplicateWarning = useMemo(() => {
    if (!form.title.trim() && !form.question.trim()) return null
    return findDuplicateKnowledge(
      { title: form.title, question: form.question },
      existingForWarnings,
      editingId ?? undefined,
    )
  }, [form.title, form.question, existingForWarnings, editingId])

  const relatedApproved = useMemo(() => {
    if (!form.category) return []
    return findRelatedApproved(
      { category: form.category, title: form.title, department: form.department },
      docs.map((d) => ({
        id: d.id,
        title: d.title,
        question: d.question,
        content: d.content,
        category: d.category,
        status: d.status,
        department: d.department,
      })),
      editingId ?? undefined,
    )
  }, [form.category, form.title, form.department, docs, editingId])

  const saveDraft = async () => {
    const errors = validateKnowledgeInput(form)
    if (errors.length > 0) {
      setFormErrors(errors)
      return
    }
    setFormErrors([])
    if (duplicateWarning) {
      toast.error(`Já existe um artigo semelhante: "${duplicateWarning.title}".`)
      return
    }
    setSaving(true)
    try {
      const isNew = !editingId
      const res = await fetch(
        isNew ? '/api/ai/knowledge' : `/api/ai/knowledge/${editingId}`,
        {
          method: isNew ? 'POST' : 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(toPayload(form)),
        },
      )
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setFormErrors(Array.isArray(data.errors) && data.errors.length ? data.errors : [data.error ?? 'Não foi possível salvar.'])
        return
      }
      if (data.new_version) {
        toast.success(
          'Nova versão em rascunho criada. A versão aprovada continua publicada até a aprovação da nova versão.',
        )
      } else {
        toast.success(isNew ? 'Rascunho criado.' : 'Rascunho atualizado.')
      }
      setEditorOpen(false)
      await load()
      if (data.new_version && data.id) {
        const resDoc = await fetch(`/api/ai/knowledge/${data.id}`)
        if (resDoc.ok) {
          const fresh = (await resDoc.json()) as KnowledgeDoc
          openEdit(fresh)
        }
      }
    } catch {
      setFormErrors(['Não foi possível salvar.'])
    } finally {
      setSaving(false)
    }
  }

  const runTransition = async (
    id: string,
    action: 'submit' | 'approve' | 'reject' | 'archive',
    reason?: string,
  ): Promise<boolean> => {
    try {
      const res = await fetch(`/api/ai/knowledge/${id}/transition`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, reason }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        toast.error(data.error ?? 'Não foi possível concluir a ação.')
        return false
      }
      if (data.warning) toast.warning(data.warning)
      else toast.success(
        action === 'submit'
          ? 'Enviado para aprovação.'
          : action === 'approve'
            ? 'Artigo aprovado.'
            : action === 'reject'
              ? 'Artigo rejeitado.'
              : 'Artigo arquivado.',
      )
      await load()
      return true
    } catch {
      toast.error('Não foi possível concluir a ação.')
      return false
    }
  }

  const submitForReview = async (doc: KnowledgeDoc) => {
    await runTransition(doc.id, 'submit')
  }

  const confirmReview = async () => {
    if (!reviewDoc) return
    if (reviewAction === 'reject' && !reviewReason.trim()) {
      toast.error('Informe o motivo da rejeição.')
      return
    }
    setReviewBusy(true)
    const ok = await runTransition(
      reviewDoc.id,
      reviewAction === 'approve' ? 'approve' : 'reject',
      reviewAction === 'reject' ? reviewReason : undefined,
    )
    setReviewBusy(false)
    if (ok) {
      setReviewDoc(null)
      setReviewReason('')
    }
  }

  const confirmArchive = async () => {
    if (!archiveDoc) return
    setArchiveBusy(true)
    const ok = await runTransition(archiveDoc.id, 'archive')
    setArchiveBusy(false)
    if (ok) setArchiveDoc(null)
  }

  const hasPreviousApprovedVersion = useCallback(
    (doc: KnowledgeDoc) => {
      const rootId = doc.root_id ?? doc.id
      return docs.some(
        (other) =>
          other.id !== doc.id &&
          (other.root_id ?? other.id) === rootId &&
          other.status === 'approved',
      )
    },
    [docs],
  )

  const openHistory = async (doc: KnowledgeDoc) => {
    setHistoryDoc(doc)
    setHistoryLoading(true)
    setHistoryError(null)
    setHistoryVersions([])
    setHistoryEvents([])
    try {
      const res = await fetch(`/api/ai/knowledge/${doc.id}/history`)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setHistoryError(data.error ?? 'Não foi possível carregar o histórico.')
        return
      }
      setHistoryVersions(Array.isArray(data.versions) ? data.versions : [])
      setHistoryEvents(Array.isArray(data.events) ? data.events : [])
    } catch {
      setHistoryError('Não foi possível carregar o histórico.')
    } finally {
      setHistoryLoading(false)
    }
  }

  const reindex = async () => {
    setReindexing(true)
    try {
      const res = await fetch('/api/ai/knowledge/reindex', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok || data.success === false) {
        toast.error(data.error ?? 'Não foi possível reindexar.')
        return
      }
      if (data.keyword_only?.length) {
        toast.warning(`Reindexado ${data.reindexed}/${data.total} sem busca semântica completa.`)
      } else {
        toast.success(`Reindexado ${data.reindexed}/${data.total} artigo(s) aprovado(s).`)
      }
      await load()
    } catch {
      toast.error('Não foi possível reindexar.')
    } finally {
      setReindexing(false)
    }
  }

  const validateImport = async () => {
    setImportError(null)
    setImportResult(null)
    setImportPreview(null)
    if (!importText.trim()) {
      setImportError('Escolha ou cole um arquivo JSON.')
      return
    }
    setImportBusy(true)
    try {
      const res = await fetch('/api/ai/knowledge/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: importText, dry_run: true }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setImportError(data.error ?? 'Arquivo inválido.')
        return
      }
      setImportPreview(data)
    } catch {
      setImportError('Não foi possível validar o arquivo.')
    } finally {
      setImportBusy(false)
    }
  }

  const confirmImport = async () => {
    if (!importPreview || importPreview.summary.valid === 0) return
    setImportBusy(true)
    setImportError(null)
    try {
      const res = await fetch('/api/ai/knowledge/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: importText, dry_run: false }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setImportError(data.error ?? 'Não foi possível importar.')
        return
      }
      setImportResult(data)
      setImportPreview(null)
      setImportText('')
      await load()
    } catch {
      setImportError('Não foi possível importar.')
    } finally {
      setImportBusy(false)
    }
  }

  const onImportFile = async (file: File | null) => {
    if (!file) return
    setImportError(null)
    setImportPreview(null)
    setImportResult(null)
    try {
      setImportText(await file.text())
    } catch {
      setImportError('Não foi possível ler o arquivo.')
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-xl font-semibold text-foreground">
            <BookOpen className="h-5 w-5 text-primary" aria-hidden="true" />
            Base de conhecimento
          </h1>
          <p className="text-sm text-muted-foreground">
            Conteúdo oficial do hotel. Só artigos aprovados e vigentes alimentam o chatbot.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canUpdate && (
            <Button variant="outline" onClick={() => void reindex()} disabled={reindexing}>
              {reindexing ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
              )}
              Reindexar aprovados
            </Button>
          )}
          {canCreate && (
            <Button variant="outline" onClick={() => setImportOpen(true)}>
              <Upload className="h-4 w-4" aria-hidden="true" />
              Importar FAQs
            </Button>
          )}
          {canCreate && (
            <Button onClick={openCreate}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              Novo artigo
            </Button>
          )}
        </div>
      </header>

      <section className="grid grid-cols-2 gap-2 sm:grid-cols-4" aria-label="Resumo">
        <SummaryCard label="Artigos visíveis" value={docs.length} />
        <SummaryCard
          label="Aprovados"
          value={docs.filter((d) => effectiveKnowledgeStatus({ status: d.status, validTo: d.valid_to }, now) === 'approved').length}
        />
        <SummaryCard label="Aguardando aprovação" value={docs.filter((d) => d.status === 'pending').length} />
        <SummaryCard label="Vencidos ou vencendo" value={expiringCount} />
      </section>

      {reviewDueCount > 0 && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-sm text-amber-900 dark:text-amber-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{reviewDueCount} artigo(s) com revisão recomendada vencida. Revise o conteúdo e atualize a data.</span>
        </div>
      )}

      <section className="space-y-3 rounded-lg border border-border bg-card p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
          <Input
            aria-label="Buscar por título, pergunta ou conteúdo"
            placeholder="Buscar por título, pergunta ou conteúdo"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-8"
          />
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
          <FilterSelect
            label="Estado"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              { value: 'all', label: 'Todos os estados' },
              ...Object.entries(KNOWLEDGE_STATUS_LABELS).map(([value, label]) => ({ value, label })),
            ]}
          />
          <FilterSelect
            label="Categoria"
            value={categoryFilter}
            onChange={setCategoryFilter}
            options={[
              { value: 'all', label: 'Todas as categorias' },
              ...CONVERSATION_CATEGORIES.map((c) => ({ value: c.key, label: c.label })),
            ]}
          />
          <FilterSelect
            label="Departamento"
            value={departmentFilter}
            onChange={setDepartmentFilter}
            options={[
              { value: 'all', label: 'Todos os departamentos' },
              ...HOTEL_DEPARTMENTS.map((d) => ({ value: d.key, label: d.label })),
            ]}
          />
          <FilterSelect
            label="Audiência"
            value={audienceFilter}
            onChange={setAudienceFilter}
            options={[
              { value: 'all', label: 'Todas as audiências' },
              ...Object.entries(KNOWLEDGE_AUDIENCE_LABELS).map(([value, label]) => ({ value, label })),
            ]}
          />
          <FilterSelect
            label="Idioma"
            value={languageFilter}
            onChange={setLanguageFilter}
            options={[
              { value: 'all', label: 'Todos os idiomas' },
              ...languages.map((l) => ({ value: l, label: l })),
            ]}
          />
        </div>
      </section>

      {loading ? (
        <div className="flex items-center justify-center gap-2 rounded-lg border border-border bg-card py-14 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          Carregando artigos…
        </div>
      ) : error ? (
        <div role="alert" className="space-y-3 rounded-lg border border-destructive/50 bg-destructive/5 p-6 text-center">
          <p className="text-sm text-destructive">{error}</p>
          <Button variant="outline" onClick={() => void load()}>
            Tentar novamente
          </Button>
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border bg-card px-4 py-12 text-center">
          <p className="text-sm font-medium text-foreground">
            {docs.length === 0 ? 'Nenhum artigo de conhecimento ainda.' : 'Nenhum artigo encontrado com estes filtros.'}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {docs.length === 0
              ? 'Crie um rascunho ou importe FAQs para começar.'
              : 'Ajuste a busca ou limpe os filtros.'}
          </p>
        </div>
      ) : (
        <ul className="space-y-3">
          {visible.map((doc) => {
            const effective = effectiveKnowledgeStatus(
              { status: doc.status, validTo: doc.valid_to },
              now,
            )
            const ownContent = doc.created_by === user?.id
            return (
              <li key={doc.id} className="rounded-lg border border-border bg-card p-4">
                <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[effective]}`}
                      >
                        {KNOWLEDGE_STATUS_LABELS[effective]}
                      </span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                        {KNOWLEDGE_AUDIENCE_LABELS[doc.audience] ?? doc.audience}
                      </span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                        {categoryLabel(doc.category as never)}
                      </span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                        {departmentLabel(doc.department as never)}
                      </span>
                      <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                        {doc.language} · v{doc.version}
                      </span>
                      {isExpiringSoon(doc, now) && (
                        <span className="rounded-full border border-orange-500/60 px-2 py-0.5 text-xs text-orange-800 dark:text-orange-300">
                          Vence em até 30 dias
                        </span>
                      )}
                      {isReviewDue(doc, now) && (
                        <span className="rounded-full border border-amber-500/60 px-2 py-0.5 text-xs text-amber-800 dark:text-amber-300">
                          Revisão pendente
                        </span>
                      )}
                    </div>
                    <h2 className="text-base font-semibold break-words text-foreground">{doc.title}</h2>
                    {doc.question && (
                      <p className="text-sm font-medium text-muted-foreground">{doc.question}</p>
                    )}
                    <p className="line-clamp-3 text-sm whitespace-pre-wrap text-muted-foreground">{doc.content}</p>
                    {effective === 'rejected' && doc.rejection_reason && (
                      <p className="rounded-md border border-destructive/40 bg-destructive/5 px-2 py-1 text-xs text-destructive">
                        Motivo da rejeição: {doc.rejection_reason}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      Responsável: {ownContent ? 'Você' : shortId(doc.created_by)} · Atualizado em {fmtDate(doc.updated_at)}
                      {doc.valid_to ? ` · Vigente até ${fmtDate(doc.valid_to)}` : ''}
                      {doc.approved_at ? ` · Aprovado em ${fmtDate(doc.approved_at)}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-col gap-2 lg:max-w-sm lg:shrink-0 lg:items-end">
                    {canApprove && doc.status === 'pending' && (
                      <KnowledgePublishWarning
                        hasPreviousVersion={hasPreviousApprovedVersion(doc)}
                        className="w-full"
                      />
                    )}
                    <div className="flex flex-wrap gap-2 lg:justify-end">
                    <Button
                      variant="ghost"
                      size="sm"
                      aria-label={`Histórico de ${doc.title}`}
                      onClick={() => void openHistory(doc)}
                    >
                      <History className="h-4 w-4" aria-hidden="true" />
                      Histórico
                    </Button>
                    {canUpdate && doc.status !== 'archived' && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Editar ${doc.title}`}
                        onClick={() => openEdit(doc)}
                      >
                        <Pencil className="h-4 w-4" aria-hidden="true" />
                        {doc.status === 'approved' ? 'Nova versão' : 'Editar'}
                      </Button>
                    )}
                    {canSubmit && (doc.status === 'draft' || doc.status === 'rejected') && (
                      <Button
                        variant="outline"
                        size="sm"
                        aria-label={`Enviar ${doc.title} para aprovação`}
                        onClick={() => void submitForReview(doc)}
                      >
                        <Send className="h-4 w-4" aria-hidden="true" />
                        Enviar para aprovação
                      </Button>
                    )}
                    {canApprove && doc.status === 'pending' && (
                      <Button
                        size="sm"
                        aria-label={`Revisar ${doc.title}`}
                        onClick={() => {
                          setReviewDoc(doc)
                          setReviewAction('approve')
                          setReviewReason('')
                        }}
                      >
                        <Check className="h-4 w-4" aria-hidden="true" />
                        Revisar
                      </Button>
                    )}
                    {canArchive && doc.status !== 'archived' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="text-destructive hover:text-destructive"
                        aria-label={`Arquivar ${doc.title}`}
                        onClick={() => setArchiveDoc(doc)}
                      >
                        <Archive className="h-4 w-4" aria-hidden="true" />
                        Arquivar
                      </Button>
                    )}
                    </div>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      )}

      {filtered.length > PAGE_SIZE && (
        <nav className="flex items-center justify-between gap-2" aria-label="Paginação">
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage <= 1}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            Anterior
          </Button>
          <span className="text-xs text-muted-foreground">
            Página {currentPage} de {totalPages} · {filtered.length} artigo(s)
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={currentPage >= totalPages}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
          >
            Próxima
            <ChevronRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </nav>
      )}

      {/* Editor */}
      <Dialog open={editorOpen} onOpenChange={(open) => !saving && setEditorOpen(open)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>
              {editingId
                ? editingStatus === 'approved'
                  ? 'Editar artigo aprovado (nova versão)'
                  : 'Editar artigo'
                : 'Novo artigo'}
            </DialogTitle>
            <DialogDescription>
              Salvar como rascunho não publica nem libera o uso pelo chatbot.
            </DialogDescription>
          </DialogHeader>

          {editingStatus === 'approved' && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-900 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Ao salvar, será criada uma nova versão em rascunho. A versão aprovada atual continua publicada e disponível para o chatbot até a aprovação da nova versão.
              </span>
            </div>
          )}

          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="kb-title">Título *</Label>
              <Input
                id="kb-title"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                disabled={saving}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kb-question">Pergunta frequente (opcional)</Label>
              <Input
                id="kb-question"
                value={form.question}
                onChange={(e) => setForm({ ...form, question: e.target.value })}
                disabled={saving}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kb-content">Resposta / conteúdo oficial *</Label>
              <Textarea
                id="kb-content"
                rows={7}
                value={form.content}
                onChange={(e) => setForm({ ...form, content: e.target.value })}
                disabled={saving}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="kb-category">Categoria *</Label>
                <select
                  id="kb-category"
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  disabled={saving}
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
                >
                  {CONVERSATION_CATEGORIES.map((c) => (
                    <option key={c.key} value={c.key}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-department">Departamento *</Label>
                <select
                  id="kb-department"
                  value={form.department}
                  onChange={(e) => setForm({ ...form, department: e.target.value })}
                  disabled={saving}
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
                >
                  {HOTEL_DEPARTMENTS.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-audience">Audiência *</Label>
                <select
                  id="kb-audience"
                  value={form.audience}
                  onChange={(e) => setForm({ ...form, audience: e.target.value })}
                  disabled={saving}
                  aria-required="true"
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
                >
                  <option value="">Selecione…</option>
                  <option value="guest">Hóspedes</option>
                  <option value="staff">Equipe interna</option>
                  <option value="both">Hóspedes e equipe</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-language">Idioma *</Label>
                <select
                  id="kb-language"
                  value={form.language}
                  onChange={(e) => setForm({ ...form, language: e.target.value })}
                  disabled={saving}
                  className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm"
                >
                  <option value="pt-BR">pt-BR</option>
                  <option value="es">es</option>
                  <option value="en">en</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kb-source">Fonte (obrigatória para tarifas, horários e políticas)</Label>
              <Input
                id="kb-source"
                value={form.source}
                onChange={(e) => setForm({ ...form, source: e.target.value })}
                disabled={saving}
                placeholder="Ex.: documento oficial do hotel, e-mail da gerência…"
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="kb-valid-from">Vigente desde</Label>
                <Input
                  id="kb-valid-from"
                  type="date"
                  value={form.valid_from}
                  onChange={(e) => setForm({ ...form, valid_from: e.target.value })}
                  disabled={saving}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-valid-to">Vigente até</Label>
                <Input
                  id="kb-valid-to"
                  type="date"
                  value={form.valid_to}
                  onChange={(e) => setForm({ ...form, valid_to: e.target.value })}
                  disabled={saving}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="kb-review">Próxima revisão</Label>
                <Input
                  id="kb-review"
                  type="date"
                  value={form.next_review_at}
                  onChange={(e) => setForm({ ...form, next_review_at: e.target.value })}
                  disabled={saving}
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="kb-notes">Notas internas para a equipe</Label>
              <Textarea
                id="kb-notes"
                rows={3}
                value={form.internal_notes}
                onChange={(e) => setForm({ ...form, internal_notes: e.target.value })}
                disabled={saving}
                placeholder="Observações internas. Nunca são enviadas ao hóspede."
              />
            </div>

            {formErrors.length > 0 && (
              <div role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-2 text-xs text-destructive">
                <ul className="list-disc space-y-0.5 pl-4">
                  {formErrors.map((err) => (
                    <li key={err}>{err}</li>
                  ))}
                </ul>
              </div>
            )}
            {duplicateWarning && (
              <div className="rounded-md border border-amber-500/50 bg-amber-500/10 p-2 text-xs text-amber-900 dark:text-amber-200">
                Possível duplicado: já existe “{duplicateWarning.title}”. Ajuste o título ou a pergunta.
              </div>
            )}
            {relatedApproved.length > 0 && (
              <div className="rounded-md border border-border bg-muted/40 p-2 text-xs text-muted-foreground">
                Artigos aprovados na mesma categoria (verifique contradições):{' '}
                {relatedApproved.map((r) => r.title).join(', ')}.
              </div>
            )}
          </div>

          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setEditorOpen(false)} disabled={saving}>
              Cancelar
            </Button>
            <Button onClick={() => void saveDraft()} disabled={saving}>
              {saving && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Salvar rascunho
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Revisão / aprovação */}
      <Dialog open={reviewDoc !== null} onOpenChange={(open) => !reviewBusy && !open && setReviewDoc(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Revisar artigo</DialogTitle>
            <DialogDescription>
              Aprovação e edição são ações separadas. O autor não pode aprovar o próprio conteúdo.
            </DialogDescription>
          </DialogHeader>
          {reviewDoc && (
            <div className="space-y-3">
              <div className="rounded-md border border-border bg-muted/30 p-3">
                <p className="text-xs text-muted-foreground">
                  {categoryLabel(reviewDoc.category as never)} · {KNOWLEDGE_AUDIENCE_LABELS[reviewDoc.audience] ?? reviewDoc.audience} · v{reviewDoc.version}
                </p>
                <h3 className="mt-1 text-sm font-semibold text-foreground">{reviewDoc.title}</h3>
                {reviewDoc.question && <p className="text-xs text-muted-foreground">{reviewDoc.question}</p>}
                <p className="mt-2 text-sm whitespace-pre-wrap text-foreground">{reviewDoc.content}</p>
                <p className="mt-2 text-xs text-muted-foreground">
                  Fonte: {reviewDoc.source || 'não informada'} · Vigência: {fmtDate(reviewDoc.valid_from)} a {fmtDate(reviewDoc.valid_to)}
                </p>
              </div>
              <KnowledgePublishWarning
                hasPreviousVersion={hasPreviousApprovedVersion(reviewDoc)}
              />
              {reviewDoc.created_by === user?.id && (
                <p className="rounded-md border border-destructive/40 bg-destructive/5 p-2 text-xs text-destructive">
                  Você criou este artigo. Outra pessoa com capacidade de aprovação deve revisá-lo.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button
                  variant={reviewAction === 'approve' ? 'default' : 'outline'}
                  size="sm"
                  onClick={() => setReviewAction('approve')}
                >
                  <Check className="h-4 w-4" aria-hidden="true" />
                  Aprovar
                </Button>
                <Button
                  variant={reviewAction === 'reject' ? 'destructive' : 'outline'}
                  size="sm"
                  onClick={() => setReviewAction('reject')}
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  Rejeitar
                </Button>
              </div>
              {reviewAction === 'reject' && (
                <div className="space-y-1.5">
                  <Label htmlFor="kb-reject-reason">Motivo da rejeição *</Label>
                  <Textarea
                    id="kb-reject-reason"
                    rows={3}
                    value={reviewReason}
                    onChange={(e) => setReviewReason(e.target.value)}
                    disabled={reviewBusy}
                  />
                </div>
              )}
            </div>
          )}
          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setReviewDoc(null)} disabled={reviewBusy}>
              Cancelar
            </Button>
            <Button
              variant={reviewAction === 'reject' ? 'destructive' : 'default'}
              onClick={() => void confirmReview()}
              disabled={reviewBusy || (reviewDoc?.created_by === user?.id)}
            >
              {reviewBusy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {reviewAction === 'approve' ? 'Confirmar aprovação' : 'Confirmar rejeição'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Arquivo */}
      <Dialog open={archiveDoc !== null} onOpenChange={(open) => !archiveBusy && !open && setArchiveDoc(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Arquivar artigo?</DialogTitle>
            <DialogDescription>
              O conteúdo sai imediatamente da base usada pelo chatbot e não pode ser editado depois. O histórico é preservado.
            </DialogDescription>
          </DialogHeader>
          {archiveDoc && (
            <p className="rounded-md border border-border bg-muted/30 p-3 text-sm text-foreground">
              {archiveDoc.title}
            </p>
          )}
          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" onClick={() => setArchiveDoc(null)} disabled={archiveBusy}>
              Cancelar
            </Button>
            <Button variant="destructive" onClick={() => void confirmArchive()} disabled={archiveBusy}>
              {archiveBusy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Arquivar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Histórico */}
      <Dialog open={historyDoc !== null} onOpenChange={(open) => !open && setHistoryDoc(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Histórico do artigo</DialogTitle>
            <DialogDescription>{historyDoc?.title}</DialogDescription>
          </DialogHeader>
          {historyLoading ? (
            <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              Carregando histórico…
            </div>
          ) : historyError ? (
            <p role="alert" className="text-sm text-destructive">{historyError}</p>
          ) : (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-foreground">Versões</h3>
                <ul className="mt-2 space-y-2">
                  {historyVersions.map((v) => (
                    <li key={v.id} className="rounded-md border border-border p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-foreground">v{v.version}</span>
                        <span className={`rounded-full border px-2 py-0.5 text-xs ${STATUS_STYLES[v.status]}`}>
                          {KNOWLEDGE_STATUS_LABELS[v.status] ?? v.status}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          Criado em {fmtDate(v.created_at)}
                          {v.approved_at ? ` · Aprovado em ${fmtDate(v.approved_at)}` : ''}
                        </span>
                      </div>
                      <p className="mt-1 break-words text-foreground">{v.title}</p>
                      {v.rejection_reason && (
                        <p className="mt-1 text-xs text-destructive">Motivo: {v.rejection_reason}</p>
                      )}
                      {canUpdate && v.status !== 'archived' && (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="mt-2"
                          onClick={() => {
                            setHistoryDoc(null)
                            openEdit(v)
                          }}
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          Abrir no editor
                        </Button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <h3 className="text-sm font-semibold text-foreground">Eventos de auditoria</h3>
                {historyEvents.length === 0 ? (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Sem eventos visíveis (a auditoria é restrita à supervisão).
                  </p>
                ) : (
                  <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                    {historyEvents.map((ev) => (
                      <li key={ev.id} className="rounded border border-border px-2 py-1">
                        <span className="font-medium text-foreground">{ev.action}</span> · {new Date(ev.created_at).toLocaleString('pt-BR')} · por {shortId(ev.actor_user_id)}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setHistoryDoc(null)}>
              Fechar
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Importação */}
      <Dialog open={importOpen} onOpenChange={(open) => !importBusy && setImportOpen(open)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Importar FAQs (JSON)</DialogTitle>
            <DialogDescription>
              Valide antes de salvar. Os artigos importados são criados como rascunho e nunca são aprovados automaticamente.
            </DialogDescription>
          </DialogHeader>
          <div className="min-w-0 space-y-3">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="kb-import-file">Arquivo JSON</Label>
              <Input
                id="kb-import-file"
                type="file"
                accept="application/json,.json"
                onChange={(e) => void onImportFile(e.target.files?.[0] ?? null)}
                disabled={importBusy}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kb-import-text">Ou cole o conteúdo JSON</Label>
              <Textarea
                id="kb-import-text"
                rows={6}
                value={importText}
                onChange={(e) => {
                  setImportText(e.target.value)
                  setImportPreview(null)
                  setImportResult(null)
                }}
                disabled={importBusy}
                placeholder='[{"title":"...","content":"...","category":"breakfast","department":"reception","audience":"guest","language":"pt-BR","source":"..."}]'
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Esquema: lista JSON ou {'{ "items": [...] }'} com title, question?, content, category, department, audience, language, source, internal_notes?, valid_from?, valid_to?, next_review_at?. Campos como account_id, created_by, approved_by e status são ignorados.
            </p>

            {importError && (
              <p role="alert" className="rounded-md border border-destructive/50 bg-destructive/5 p-2 text-xs text-destructive">
                {importError}
              </p>
            )}

            {importPreview && (
              <div className="space-y-2 rounded-md border border-border p-3">
                <p className="text-sm font-medium text-foreground">
                  Resumo: {importPreview.summary.total} registro(s) · {importPreview.summary.valid} válido(s) · {importPreview.summary.invalid} inválido(s) · {importPreview.summary.duplicates} duplicado(s)
                </p>
                {importPreview.items.length > 0 && (
                  <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
                    {importPreview.items.map((item) => (
                      <li key={item.index} className="flex flex-wrap items-start gap-1 rounded border border-border px-2 py-1">
                        <span className="font-medium text-foreground">#{item.index + 1}</span>
                        <span className="text-muted-foreground">{item.title || '(sem título)'}</span>
                        <span
                          className={
                            item.status === 'valid'
                              ? 'text-emerald-700 dark:text-emerald-300'
                              : 'text-destructive'
                          }
                        >
                          {item.status === 'valid'
                            ? 'válido'
                            : item.status === 'duplicate'
                              ? `duplicado${item.duplicateOf?.title ? ` de “${item.duplicateOf.title}”` : ''}`
                              : `inválido: ${(item.errors ?? []).join(' ')}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {importResult && (
              <div role="status" className="rounded-md border border-emerald-600/40 bg-emerald-500/10 p-3 text-sm text-emerald-900 dark:text-emerald-200">
                Importação concluída: {importResult.summary.created} criado(s), {importResult.summary.skipped_duplicates} duplicado(s) omitido(s), {importResult.summary.rejected} inválido(s) rejeitado(s), {importResult.summary.failed} falha(s).
              </div>
            )}
          </div>
          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
            <Button variant="outline" onClick={() => setImportOpen(false)} disabled={importBusy}>
              Cancelar
            </Button>
            <Button variant="outline" onClick={() => void validateImport()} disabled={importBusy || !importText.trim()}>
              {importBusy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Validar arquivo
            </Button>
            <Button
              onClick={() => void confirmImport()}
              disabled={importBusy || !importPreview || importPreview.summary.valid === 0}
            >
              Importar {importPreview ? `${importPreview.summary.valid} rascunho(s)` : 'rascunhos'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function SummaryCard({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold text-foreground">{value}</p>
    </div>
  )
}

function FilterSelect({
  label,
  value,
  onChange,
  options,
}: {
  label: string
  value: string
  onChange: (value: string) => void
  options: { value: string; label: string }[]
}) {
  return (
    <label className="space-y-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <select
        aria-label={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-8 w-full rounded-lg border border-input bg-transparent px-2.5 text-sm text-foreground"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
}
