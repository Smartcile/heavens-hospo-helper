// Custom admin access roles (#451). Pure and Prisma-free: the route handlers
// do the DB writes; this file owns name/description/key normalisation and the
// small helpers shared by the API, the Access drawer and the roles panel.

import { allPermissionKeys, completeGrantSet, PERMISSION_TREE } from '@/lib/permissions/registry'

export const ACCESS_ROLE_NAME_MAX = 80
export const ACCESS_ROLE_DESCRIPTION_MAX = 500

export interface AccessRoleInput {
  name: string
  description: string | null
  permissionKeys: string[]
}

export interface RoleByVenueEntry {
  venueId: string
  roleId: string | null
}

/** Role names follow the app convention: trimmed, collapsed, ALL CAPS. */
export function normaliseRoleName(input: unknown): string {
  if (typeof input !== 'string') return ''
  return input.trim().replace(/\s+/g, ' ').toUpperCase().slice(0, ACCESS_ROLE_NAME_MAX).trim()
}

/** Optional description: collapsed whitespace, blank becomes null. */
export function normaliseRoleDescription(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const clean = input.trim().replace(/\s+/g, ' ').slice(0, ACCESS_ROLE_DESCRIPTION_MAX).trim()
  return clean || null
}

/**
 * Keep only registry keys and bring implied sub-area views along via
 * `completeGrantSet`. Non-arrays and non-strings are dropped.
 */
export function sanitiseRolePermissionKeys(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const keys = input.filter((key): key is string => typeof key === 'string')
  return completeGrantSet(keys)
}

/** Validate + normalise a role create/update payload. */
export function validateAccessRoleInput(input: unknown): {
  error: string | null
  value: AccessRoleInput
} {
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const value: AccessRoleInput = {
    name: normaliseRoleName(obj.name),
    description: normaliseRoleDescription(obj.description),
    permissionKeys: sanitiseRolePermissionKeys(obj.permissionKeys),
  }
  if (!value.name) return { error: 'ROLE NAME IS REQUIRED', value }
  return { error: null, value }
}

/** Human summary of a role's keys, e.g. "2 PERMISSIONS: CALENDAR + PERFORMANCE". */
export function describeAccessRole(permissionKeys: readonly string[]): string {
  const known = new Set(allPermissionKeys())
  const valid = [...new Set(permissionKeys.filter((key) => known.has(key)))]
  if (valid.length === 0) return 'NO PERMISSIONS'
  const areaKeys = new Set(valid.map((key) => key.split('.')[0]))
  const labels = PERMISSION_TREE.filter((area) => areaKeys.has(area.key)).map((area) => area.label)
  return `${valid.length} PERMISSION${valid.length === 1 ? '' : 'S'}: ${labels.join(' + ')}`
}

/**
 * Validate the optional per-venue role assignment list sent by the staff
 * permissions PUT: `[{ venueId, roleId | null }]`. One entry per venue; a null
 * or blank roleId clears the assignment. Database scoping (role belongs to the
 * venue, venue belongs to the staff member) is checked by the route.
 */
export function parseRoleByVenue(input: unknown): {
  error: string | null
  entries: RoleByVenueEntry[]
} {
  if (!Array.isArray(input)) return { error: 'INVALID ROLE ASSIGNMENTS', entries: [] }
  const seen = new Set<string>()
  const entries: RoleByVenueEntry[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') return { error: 'INVALID ROLE ASSIGNMENTS', entries: [] }
    const obj = raw as Record<string, unknown>
    const venueId = typeof obj.venueId === 'string' ? obj.venueId.trim() : ''
    if (!venueId) return { error: 'ROLE ASSIGNMENT NEEDS A VENUE', entries: [] }
    if (seen.has(venueId)) return { error: 'DUPLICATE VENUE IN ROLE ASSIGNMENTS', entries: [] }
    seen.add(venueId)
    const rawRoleId = obj.roleId
    if (rawRoleId !== null && rawRoleId !== undefined && typeof rawRoleId !== 'string') {
      return { error: 'INVALID ROLE ASSIGNMENTS', entries: [] }
    }
    const roleId = typeof rawRoleId === 'string' && rawRoleId.trim() ? rawRoleId.trim() : null
    entries.push({ venueId, roleId })
  }
  return { error: null, entries }
}
