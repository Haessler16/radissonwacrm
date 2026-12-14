// ============================================================
// Server-side capability guard.
//
// `getCurrentAccount` reads the legacy `account_role`. This module adds
// the hotel role and departments, then answers `requireCapability`.
//
// Rollout safety: migration 072 adds `profiles.hotel_role` and
// `profiles.departments`. Until it runs, the select fails; we then fall
// back to the legacy mapping instead of breaking every route. That is the
// "migrate in parallel" plan from ADR-001 §10.
// ============================================================

import {
  ForbiddenError,
  getCurrentAccount,
  type AccountContext,
} from '@/lib/auth/account'
import {
  hasCapability,
  resolveHotelRole,
  type CapabilityContext,
} from '@/lib/hotel/capabilities'
import type { HotelDepartment, HotelPermission, HotelRole } from '@/lib/hotel/types'
import { isHotelDepartment } from '@/lib/hotel/departments'

export interface HotelContext extends AccountContext {
  hotelRole: HotelRole
  departments: HotelDepartment[]
}

function parseDepartments(value: unknown): HotelDepartment[] {
  if (!Array.isArray(value)) return []
  return value.filter(isHotelDepartment)
}

/**
 * Load the caller's hotel role + departments.
 *
 * A missing column (migration not applied yet) is not an error: the
 * legacy role mapping yields a usable role. Any other error is also
 * downgraded to the legacy role, because a broken read must not lock the
 * whole reception out of the inbox.
 */
export async function getHotelContext(): Promise<HotelContext> {
  const ctx = await getCurrentAccount()

  let hotelRole: HotelRole | null = null
  let departments: HotelDepartment[] = []

  const { data, error } = await ctx.supabase
    .from('profiles')
    .select('hotel_role, departments')
    .eq('user_id', ctx.userId)
    .maybeSingle()

  if (!error && data) {
    hotelRole = typeof data.hotel_role === 'string' ? (data.hotel_role as HotelRole) : null
    departments = parseDepartments(data.departments)
  } else if (error) {
    console.warn(
      '[auth/capabilities] hotel columns unavailable, using legacy role:',
      error.message,
    )
  }

  return {
    ...ctx,
    hotelRole: resolveHotelRole(hotelRole, ctx.role),
    departments,
  }
}

/**
 * Enforce one capability. Throws `ForbiddenError` when the role lacks it
 * or the resource is outside its scope.
 *
 * `resource` is the department/assignment context of the target. Pass it
 * whenever the operation touches a specific conversation or document —
 * without it, `department`/`assigned`/`own` scopes correctly deny.
 */
export async function requireCapability(
  permission: HotelPermission,
  resource: CapabilityContext = {},
): Promise<HotelContext> {
  const ctx = await getHotelContext()
  if (
    !hasCapability(ctx.hotelRole, permission, {
      ...resource,
      departments: ctx.departments,
    })
  ) {
    throw new ForbiddenError(
      `A função ${ctx.hotelRole} não permite ${permission} neste recurso.`,
    )
  }
  return ctx
}

/** Non-throwing variant for pages that render differently when denied. */
export async function canCapability(
  permission: HotelPermission,
  resource: CapabilityContext = {},
): Promise<{ allowed: boolean; context: HotelContext }> {
  const ctx = await getHotelContext()
  return {
    allowed: hasCapability(ctx.hotelRole, permission, {
      ...resource,
      departments: ctx.departments,
    }),
    context: ctx,
  }
}
