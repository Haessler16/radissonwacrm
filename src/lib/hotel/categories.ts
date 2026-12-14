import type { ConversationCategory, HotelDepartment } from './types'
import { DEFAULT_DEPARTMENT } from './departments'

export interface ConversationCategoryDefinition {
  readonly key: ConversationCategory
  /** pt-BR label — the only text shown to staff. */
  readonly label: string
  /**
   * Department that should own this category by default. A category is
   * NOT a department: the same department handles many categories, and
   * a category can be moved between departments later.
   */
  readonly department: HotelDepartment
  /** True when the request may only be handled by the events team. */
  readonly eventsOnly?: boolean
}

export const CONVERSATION_CATEGORIES: readonly ConversationCategoryDefinition[] = [
  { key: 'reservations', label: 'Reservas', department: 'reception' },
  { key: 'availability', label: 'Disponibilidade', department: 'reception' },
  { key: 'rates', label: 'Tarifas', department: 'reception' },
  { key: 'breakfast', label: 'Café da manhã', department: 'reception' },
  { key: 'invoice', label: 'Nota fiscal', department: 'reception' },
  { key: 'location', label: 'Localização', department: 'reception' },
  { key: 'parking', label: 'Estacionamento', department: 'reception' },
  { key: 'hotel_services', label: 'Serviços do hotel', department: 'reception' },
  { key: 'modifications', label: 'Alterações', department: 'reception' },
  { key: 'cancellations', label: 'Cancelamentos', department: 'reception' },
  { key: 'events', label: 'Eventos', department: 'events', eventsOnly: true },
  { key: 'documents', label: 'Documentos', department: 'reception' },
  { key: 'complaints', label: 'Reclamações', department: 'reception' },
  { key: 'human_support', label: 'Atendimento humano', department: 'reception' },
  { key: 'other', label: 'Outros', department: 'reception' },
] as const

const BY_KEY = new Map(CONVERSATION_CATEGORIES.map((c) => [c.key, c]))

export function isConversationCategory(
  value: unknown,
): value is ConversationCategory {
  return typeof value === 'string' && BY_KEY.has(value as ConversationCategory)
}

export function categoryLabel(key: ConversationCategory): string {
  return BY_KEY.get(key)?.label ?? key
}

export function categoryDepartment(key: ConversationCategory): HotelDepartment {
  return BY_KEY.get(key)?.department ?? DEFAULT_DEPARTMENT
}

/** Event requests need the events team and its supervisor, not reception. */
export function isEventCategory(key: ConversationCategory): boolean {
  return BY_KEY.get(key)?.eventsOnly === true
}

/** The category used when an inbound message cannot be classified yet. */
export const DEFAULT_CATEGORY: ConversationCategory = 'other'
