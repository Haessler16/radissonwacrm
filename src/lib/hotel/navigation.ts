import type { HotelPermission, HotelRole } from './types'

export interface HotelNavSection {
  key: 'attendance' | 'dashboard' | 'knowledge' | 'documents' | 'settings'
  href: string
  /** Key under the `Sidebar` namespace in messages/pt.json. */
  labelKey: string
  /** Icon name resolved by the sidebar (kept as a string so this file stays framework-free). */
  icon: string
  /** Capability required to see the section. */
  permission: HotelPermission
  /** Recepcionista sees a smaller label: the queue, not an admin panel. */
  description: string
}

/** Main navigation, in operational order (Ficha 02 §13). */
export const HOTEL_NAV_SECTIONS: readonly HotelNavSection[] = [
  {
    key: 'attendance',
    href: '/inbox',
    labelKey: 'attendance',
    icon: 'MessageSquare',
    permission: 'conversation.read',
    description: 'Fila de atendimento ao hóspede',
  },
  {
    key: 'dashboard',
    href: '/dashboard',
    labelKey: 'dashboard',
    icon: 'LayoutDashboard',
    permission: 'dashboard.read',
    description: 'Indicadores da operação',
  },
  {
    key: 'knowledge',
    href: '/knowledge',
    labelKey: 'knowledge',
    icon: 'BookOpen',
    permission: 'knowledge.read',
    description: 'Respostas aprovadas para o hóspede',
  },
  {
    key: 'documents',
    href: '/documents',
    labelKey: 'documents',
    icon: 'FolderOpen',
    permission: 'documents.read',
    description: 'Documentos operacionais',
  },
  {
    key: 'settings',
    href: '/settings',
    labelKey: 'settings',
    icon: 'Settings',
    permission: 'settings.read',
    description: 'Configuração do hotel',
  },
] as const

/**
 * Sections the role may see. Visibility only — the real guard is the
 * server (`requireCapability`) and RLS. Hiding a link is not security.
 */
export function visibleNavigation(
  role: HotelRole,
  check: (permission: HotelPermission) => boolean,
): HotelNavSection[] {
  return HOTEL_NAV_SECTIONS.filter((section) => check(section.permission))
}

/** Route → required capability, for a server-side page guard. */
export function permissionForPath(pathname: string): HotelPermission | null {
  const match = HOTEL_NAV_SECTIONS.find(
    (section) => pathname === section.href || pathname.startsWith(`${section.href}/`),
  )
  return match?.permission ?? null
}
