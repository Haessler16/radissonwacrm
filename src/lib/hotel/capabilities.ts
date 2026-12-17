// ============================================================
// Capability catalogue and matrix (Ficha 02 §7).
//
// The database (`role_capabilities` + `has_capability`, migration
// 072) is the authority: it is what filters `SELECT` through RLS.
// This module is the UI mirror — it answers "should this button
// render?" and it is what tests exercise without a database.
//
// Both sides seed the same matrix. `capabilities.test.ts` asserts
// the acceptance criteria from ADR-001 §11 so a drift between UI and
// SQL shows up as a failing test rather than a security hole.
// ============================================================

import type { AccountRole } from '@/lib/auth/roles'
import type {
  HotelDepartment,
  HotelPermission,
  HotelRole,
  PermissionScope,
} from './types'

export const HOTEL_ROLES: readonly HotelRole[] = [
  'admin',
  'supervisor',
  'events',
  'receptionist',
  'viewer',
] as const

/** pt-BR names shown in the roster and in the sidebar chip. */
export const ROLE_LABELS: Record<HotelRole, string> = {
  admin: 'Administrador',
  supervisor: 'Supervisor',
  events: 'Eventos',
  receptionist: 'Recepcionista',
  viewer: 'Consulta',
}

/** Organisational order, highest responsibility first. Never used as a guard. */
export const ROLE_HIERARCHY: readonly HotelRole[] = [
  'admin',
  'supervisor',
  'events',
  'receptionist',
  'viewer',
] as const

export const HOTEL_PERMISSIONS: readonly HotelPermission[] = [
  'conversation.read',
  'conversation.reply',
  'conversation.assign',
  'conversation.transfer',
  'conversation.resolve',
  'conversation.reopen',
  'conversation.supervise',
  'events.manage',
  'knowledge.read',
  'knowledge.read_internal',
  'knowledge.create',
  'knowledge.update',
  'knowledge.submit',
  'knowledge.approve',
  'knowledge.archive',
  'documents.read',
  'documents.upload',
  'documents.delete',
  'team.read',
  'team.manage',
  'dashboard.read',
  'settings.read',
  'settings.manage',
] as const

type Matrix = Record<HotelRole, Record<HotelPermission, PermissionScope>>

const DENY_ALL = Object.fromEntries(
  HOTEL_PERMISSIONS.map((p) => [p, 'none']),
) as Record<HotelPermission, PermissionScope>

function row(
  grants: Partial<Record<HotelPermission, PermissionScope>>,
): Record<HotelPermission, PermissionScope> {
  return { ...DENY_ALL, ...grants }
}

/**
 * Initial matrix (Ficha 02 §7.4), tightened to the Ficha 01 findings.
 *
 * Notes on the deliberate denials:
 * - `events` gets `conversation.*` only at `department` scope, so an
 *   events user never reads a reception thread.
 * - `receptionist` assigns/transfers within reception and reopens only
 *   threads assigned to them. `conversation.supervise` is denied.
 * - `viewer` has read-only access. `conversation.reply` is an explicit
 *   `none` row so the denial is visible in `effective_capabilities`.
 * - `supervisor` cannot manage the team or global settings.
 */
export const ROLE_CAPABILITIES: Matrix = {
  admin: row({
    'conversation.read': 'all',
    'conversation.reply': 'all',
    'conversation.assign': 'all',
    'conversation.transfer': 'all',
    'conversation.resolve': 'all',
    'conversation.reopen': 'all',
    'conversation.supervise': 'all',
    'events.manage': 'all',
    'knowledge.read': 'all',
    'knowledge.read_internal': 'all',
    'knowledge.create': 'all',
    'knowledge.update': 'all',
    'knowledge.submit': 'all',
    'knowledge.approve': 'all',
    'knowledge.archive': 'all',
    'documents.read': 'all',
    'documents.upload': 'all',
    'documents.delete': 'all',
    'team.read': 'all',
    'team.manage': 'all',
    'dashboard.read': 'all',
    'settings.read': 'all',
    'settings.manage': 'all',
  }),
  supervisor: row({
    'conversation.read': 'all',
    'conversation.reply': 'all',
    'conversation.assign': 'all',
    'conversation.transfer': 'all',
    'conversation.resolve': 'all',
    'conversation.reopen': 'all',
    'conversation.supervise': 'all',
    'events.manage': 'all',
    'knowledge.read': 'all',
    'knowledge.read_internal': 'all',
    'knowledge.create': 'own',
    'knowledge.update': 'all',
    'knowledge.submit': 'all',
    'knowledge.approve': 'all',
    'knowledge.archive': 'all',
    'documents.read': 'all',
    'documents.upload': 'own',
    'team.read': 'all',
    'dashboard.read': 'all',
    'settings.read': 'all',
  }),
  events: row({
    'conversation.read': 'department',
    'conversation.reply': 'department',
    'conversation.assign': 'department',
    'conversation.transfer': 'department',
    'conversation.resolve': 'department',
    'conversation.reopen': 'department',
    'conversation.supervise': 'department',
    'events.manage': 'department',
    'knowledge.read': 'all',
    'knowledge.read_internal': 'all',
    'documents.read': 'department',
    'documents.upload': 'own',
    'team.read': 'department',
    'dashboard.read': 'department',
  }),
  receptionist: row({
    'conversation.read': 'department',
    'conversation.reply': 'department',
    'conversation.assign': 'assigned',
    'conversation.transfer': 'department',
    'conversation.resolve': 'department',
    'conversation.reopen': 'assigned',
    'knowledge.read': 'all',
    'knowledge.read_internal': 'all',
    'documents.read': 'department',
    'documents.upload': 'own',
    'team.read': 'department',
    'dashboard.read': 'own',
  }),
  viewer: row({
    'conversation.read': 'all',
    'conversation.reply': 'none',
    'knowledge.read': 'all',
    'team.read': 'all',
    'dashboard.read': 'all',
  }),
}

function denied(): Record<HotelPermission, PermissionScope> {
  return { ...DENY_ALL }
}

export function isHotelRole(value: unknown): value is HotelRole {
  return (
    typeof value === 'string' && (HOTEL_ROLES as readonly string[]).includes(value)
  )
}

export function isHotelPermission(value: unknown): value is HotelPermission {
  return (
    typeof value === 'string' &&
    (HOTEL_PERMISSIONS as readonly string[]).includes(value)
  )
}

export function roleLabel(role: HotelRole): string {
  return ROLE_LABELS[role]
}

/**
 * Legacy → hotel role. `owner` and `admin` both become `admin`: WACRM's
 * admin already had global powers, so demoting them to `supervisor`
 * would be a silent regression. `agent` becomes `receptionist`.
 */
export const LEGACY_ROLE_MAP: Record<AccountRole, HotelRole> = {
  owner: 'admin',
  admin: 'admin',
  agent: 'receptionist',
  viewer: 'viewer',
}

export function resolveHotelRole(
  hotelRole: HotelRole | null | undefined,
  accountRole: AccountRole | null | undefined,
): HotelRole {
  if (hotelRole) return hotelRole
  if (accountRole) return LEGACY_ROLE_MAP[accountRole]
  return 'viewer'
}

/** The scope a role has for a permission. `none` when not granted. */
export function capabilityScope(
  role: HotelRole,
  permission: HotelPermission,
): PermissionScope {
  return ROLE_CAPABILITIES[role]?.[permission] ?? 'none'
}

export interface CapabilityContext {
  /** Department of the resource being touched. */
  department?: HotelDepartment | null
  /** Departments the caller belongs to. */
  departments?: readonly HotelDepartment[]
  /** True when the resource is assigned to the caller. */
  assignedToCaller?: boolean
  /** True when the caller created the resource. */
  createdByCaller?: boolean
}

/**
 * Pure capability check. Same semantics as the SQL `has_capability`:
 * the scope decides whether the resource context is enough.
 */
export function hasCapability(
  role: HotelRole,
  permission: HotelPermission,
  context: CapabilityContext = {},
): boolean {
  const scope = capabilityScope(role, permission)
  switch (scope) {
    case 'all':
      return true
    case 'department':
      return (
        context.department != null &&
        (context.departments ?? []).includes(context.department)
      )
    case 'assigned':
      return context.assignedToCaller === true
    case 'own':
      return context.createdByCaller === true
    case 'none':
      return false
  }
}

/** Every permission the role holds at least partly. */
export function grantedPermissions(role: HotelRole): HotelPermission[] {
  return HOTEL_PERMISSIONS.filter((p) => capabilityScope(role, p) !== 'none')
}

/** Plain map for serialising to the client / comparing with the DB seed. */
export function effectiveCapabilities(
  role: HotelRole,
): Record<HotelPermission, PermissionScope> {
  return { ...(ROLE_CAPABILITIES[role] ?? denied()) }
}
