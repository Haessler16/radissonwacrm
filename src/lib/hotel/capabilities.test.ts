import { describe, expect, it } from 'vitest'
import {
  HOTEL_PERMISSIONS,
  HOTEL_ROLES,
  LEGACY_ROLE_MAP,
  ROLE_CAPABILITIES,
  capabilityScope,
  effectiveCapabilities,
  grantedPermissions,
  hasCapability,
  isHotelPermission,
  isHotelRole,
  resolveHotelRole,
} from './capabilities'
import { HOTEL_NAV_SECTIONS, visibleNavigation } from './navigation'
import { departmentLabel, isHotelDepartment } from './departments'
import {
  CONVERSATION_CATEGORIES,
  categoryDepartment,
  categoryLabel,
  isEventCategory,
} from './categories'

// ============================================================
// Acceptance criteria from ADR-001 §11 and Ficha 02 §15.
// ============================================================

describe('hotel roles', () => {
  it('defines exactly the five roles from the ficha', () => {
    expect(HOTEL_ROLES).toEqual([
      'admin',
      'supervisor',
      'events',
      'receptionist',
      'viewer',
    ])
    expect(HOTEL_ROLES.every(isHotelRole)).toBe(true)
    expect(isHotelRole('owner')).toBe(false)
  })

  it('maps the legacy roles without demoting an existing admin', () => {
    expect(LEGACY_ROLE_MAP).toEqual({
      owner: 'admin',
      admin: 'admin',
      agent: 'receptionist',
      viewer: 'viewer',
    })
    expect(resolveHotelRole(null, 'agent')).toBe('receptionist')
    expect(resolveHotelRole('events', 'admin')).toBe('events')
    expect(resolveHotelRole(null, null)).toBe('viewer')
  })

  it('has an explicit scope for every capability of every role', () => {
    for (const role of HOTEL_ROLES) {
      const matrix = ROLE_CAPABILITIES[role]
      expect(Object.keys(matrix).sort()).toEqual([...HOTEL_PERMISSIONS].sort())
    }
    expect(isHotelPermission('conversation.reply')).toBe(true)
    expect(isHotelPermission('conversation.fly')).toBe(false)
  })
})

describe('capability matrix', () => {
  it('gives admin every capability', () => {
    expect(grantedPermissions('admin')).toEqual([...HOTEL_PERMISSIONS])
  })

  it('gives viewer read-only access and no reply', () => {
    expect(capabilityScope('viewer', 'conversation.read')).toBe('all')
    expect(capabilityScope('viewer', 'conversation.reply')).toBe('none')
    expect(capabilityScope('viewer', 'conversation.resolve')).toBe('none')
    expect(hasCapability('viewer', 'conversation.reply')).toBe(false)
  })

  it('restricts events to its own department for conversation work', () => {
    const events = 'events'
    expect(
      hasCapability(events, 'conversation.read', {
        department: 'events',
        departments: ['events'],
      }),
    ).toBe(true)
    // Same role, a reception thread: denied. This is the core requirement.
    expect(
      hasCapability(events, 'conversation.read', {
        department: 'reception',
        departments: ['events'],
      }),
    ).toBe(false)
    expect(
      hasCapability(events, 'conversation.reply', {
        department: 'reception',
        departments: ['events'],
      }),
    ).toBe(false)
  })

  it('gives events no global setting, team or documents.delete power', () => {
    for (const cap of [
      'settings.manage',
      'settings.read',
      'team.manage',
      'documents.delete',
      'knowledge.approve',
      'knowledge.create',
    ] as const) {
      expect(capabilityScope('events', cap)).toBe('none')
      expect(
        hasCapability('events', cap, {
          department: 'events',
          departments: ['events'],
        }),
      ).toBe(false)
    }
  })

  it('prevents a receptionist from supervising the operation', () => {
    expect(capabilityScope('receptionist', 'conversation.supervise')).toBe('none')
    expect(
      hasCapability('receptionist', 'conversation.supervise', {
        department: 'reception',
        departments: ['reception'],
      }),
    ).toBe(false)
  })

  it('lets a receptionist assign only what is assigned to them', () => {
    expect(
      hasCapability('receptionist', 'conversation.assign', {
        department: 'reception',
        departments: ['reception'],
        assignedToCaller: false,
      }),
    ).toBe(false)
    expect(
      hasCapability('receptionist', 'conversation.assign', {
        department: 'reception',
        departments: ['reception'],
        assignedToCaller: true,
      }),
    ).toBe(true)
  })

  it('prevents a supervisor from managing the team or settings', () => {
    expect(capabilityScope('supervisor', 'team.manage')).toBe('none')
    expect(capabilityScope('supervisor', 'settings.manage')).toBe('none')
    expect(capabilityScope('supervisor', 'conversation.supervise')).toBe('all')
  })

  it('does not treat a higher role as automatic access: supervisor keeps account scope only where granted', () => {
    expect(effectiveCapabilities('events')['conversation.read']).toBe('department')
    expect(effectiveCapabilities('supervisor')['conversation.read']).toBe('all')
  })
})

describe('departments and categories', () => {
  it('defines the three departments with pt-BR labels', () => {
    expect(isHotelDepartment('reception')).toBe(true)
    expect(isHotelDepartment('events')).toBe(true)
    expect(isHotelDepartment('management')).toBe(true)
    expect(isHotelDepartment('vendas')).toBe(false)
    expect(departmentLabel('reception')).toBe('Recepção')
  })

  it('defines the fifteen categories with pt-BR labels', () => {
    expect(CONVERSATION_CATEGORIES).toHaveLength(15)
    expect(categoryLabel('reservations')).toBe('Reservas')
    expect(categoryLabel('breakfast')).toBe('Café da manhã')
    expect(categoryLabel('other')).toBe('Outros')
  })

  it('routes events requests to the events department only', () => {
    expect(isEventCategory('events')).toBe(true)
    expect(categoryDepartment('events')).toBe('events')
    expect(isEventCategory('reservations')).toBe(false)
    expect(categoryDepartment('reservations')).toBe('reception')
  })
})

describe('navigation by capability', () => {
  it('exposes the five sections of the ficha', () => {
    expect(HOTEL_NAV_SECTIONS.map((s) => s.key)).toEqual([
      'attendance',
      'dashboard',
      'knowledge',
      'documents',
      'settings',
    ])
  })

  it('hides settings and documents from a viewer', () => {
    const role = 'viewer'
    const visible = visibleNavigation(role, (permission) =>
      hasCapability(role, permission),
    )
    const keys = visible.map((s) => s.key)
    expect(keys).toContain('attendance')
    expect(keys).toContain('knowledge')
    expect(keys).not.toContain('documents')
    expect(keys).not.toContain('settings')
  })

  it('hides global settings from events but keeps attendance', () => {
    const role = 'events'
    const visible = visibleNavigation(role, (permission) =>
      hasCapability(role, permission, {
        department: 'events',
        departments: ['events'],
      }),
    )
    const keys = visible.map((s) => s.key)
    expect(keys).toContain('attendance')
    expect(keys).toContain('documents')
    expect(keys).not.toContain('settings')
  })
})
