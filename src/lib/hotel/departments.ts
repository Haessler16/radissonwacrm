import type { HotelDepartment } from './types'

export interface HotelDepartmentDefinition {
  readonly key: HotelDepartment
  /** pt-BR label used in every screen. */
  readonly label: string
  readonly description: string
}

export const HOTEL_DEPARTMENTS: readonly HotelDepartmentDefinition[] = [
  {
    key: 'reception',
    label: 'Recepção',
    description: 'Atendimento diário ao hóspede: reservas, dúvidas e solicitações.',
  },
  {
    key: 'events',
    label: 'Eventos',
    description: 'Solicitações de eventos, orçamentos e acompanhamento.',
  },
  {
    key: 'management',
    label: 'Gerência',
    description: 'Supervisão da operação e configuração do hotel.',
  },
] as const

const BY_KEY = new Map(HOTEL_DEPARTMENTS.map((d) => [d.key, d]))

export function isHotelDepartment(value: unknown): value is HotelDepartment {
  return typeof value === 'string' && BY_KEY.has(value as HotelDepartment)
}

export function departmentLabel(key: HotelDepartment): string {
  return BY_KEY.get(key)?.label ?? key
}

/** Default department for a new conversation created without a category. */
export const DEFAULT_DEPARTMENT: HotelDepartment = 'reception'
