// Worker access profiles (#450) — pure normalisation helpers shared by the
// admin API, the WorkerProfilesPanel and the StaffAccessDrawer. Prisma-free so
// the client components can import it.

import {
  describeWorkerProfileKeys,
  normaliseWorkerPermissionKeys,
  workerKey,
  WORKER_PERMISSION_TREE,
} from '@/lib/worker-permissions/registry'

export const WORKER_PROFILE_NAME_MAX = 80
export const WORKER_PROFILE_DESCRIPTION_MAX = 500

export interface WorkerProfileInput {
  name: string
  description: string | null
  permissionKeys: string[]
}

export interface WorkerProfileByVenueEntry {
  venueId: string
  profileId: string | null
}

export interface WorkerProfileRow {
  id: string
  venueId: string
  venue?: { id: string; name: string } | null
  name: string
  description: string | null
  isActive: boolean
  sortOrder: number
  permissions: { permissionKey: string }[]
  _count?: { assignments: number }
}

export interface WorkerProfileView {
  id: string
  venueId: string
  venueName: string | null
  name: string
  description: string | null
  isActive: boolean
  sortOrder: number
  permissionKeys: string[]
  holderCount: number
}

/** Profile names follow the app convention: trimmed, collapsed, ALL CAPS. */
export function normaliseWorkerProfileName(input: unknown): string {
  if (typeof input !== 'string') return ''
  return input
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
    .slice(0, WORKER_PROFILE_NAME_MAX)
    .trim()
}

/** Optional description: collapsed whitespace, blank becomes null. */
export function normaliseWorkerProfileDescription(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const clean = input
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, WORKER_PROFILE_DESCRIPTION_MAX)
    .trim()
  return clean || null
}

/**
 * Keep only worker registry keys, add implied area `view` keys and return them
 * in registry order. Non-arrays and non-strings are dropped.
 */
export function sanitiseWorkerProfileKeys(input: unknown): string[] {
  if (!Array.isArray(input)) return []
  const keys = input.filter((key): key is string => typeof key === 'string')
  return normaliseWorkerPermissionKeys(keys)
}

/** Validate + normalise a worker profile create/update payload. */
export function validateWorkerProfileInput(input: unknown): {
  error: string | null
  value: WorkerProfileInput
} {
  const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : {}
  const value: WorkerProfileInput = {
    name: normaliseWorkerProfileName(obj.name),
    description: normaliseWorkerProfileDescription(obj.description),
    permissionKeys: sanitiseWorkerProfileKeys(obj.permissionKeys),
  }
  if (!value.name) return { error: 'PROFILE NAME IS REQUIRED', value }
  return { error: null, value }
}

/** Shape a WorkerProfile database row for the admin API/UI. */
export function shapeWorkerProfile(profile: WorkerProfileRow): WorkerProfileView {
  return {
    id: profile.id,
    venueId: profile.venueId,
    venueName: profile.venue?.name ?? null,
    name: profile.name,
    description: profile.description,
    isActive: profile.isActive,
    sortOrder: profile.sortOrder,
    permissionKeys: profile.permissions.map((permission) => permission.permissionKey),
    holderCount: profile._count?.assignments ?? 0,
  }
}

/** Human summary of a profile's keys using the worker registry labels. */
export function describeWorkerProfile(permissionKeys: readonly string[]): string {
  return describeWorkerProfileKeys(permissionKeys)
}

export interface WorkerPermissionAreaGroup {
  key: string
  label: string
  functions: { key: string; label: string }[]
}

/** Grouped function list keyed by the full worker permission key (for the UI). */
export function workerPermissionGroups(): {
  key: string
  label: string
  functions: { key: string; label: string }[]
}[] {
  return WORKER_PERMISSION_TREE.map((area) => ({
    key: area.key,
    label: area.label,
    functions: area.functions.map((fn) => ({
      key: workerKey(area.key, fn.key),
      label: fn.label,
    })),
  }))
}

/**
 * Validate the optional per-venue worker profile assignment list sent by the
 * staff permissions PUT: `[{ venueId, profileId | null }]`. One entry per
 * venue; a null or blank profileId clears the assignment. Database scoping
 * (profile belongs to the venue, venue belongs to the staff member) is checked
 * by the route.
 */
export function parseWorkerProfileByVenue(input: unknown): {
  error: string | null
  entries: WorkerProfileByVenueEntry[]
} {
  if (!Array.isArray(input)) {
    return { error: 'INVALID PROFILE ASSIGNMENTS', entries: [] }
  }
  const seen = new Set<string>()
  const entries: WorkerProfileByVenueEntry[] = []
  for (const raw of input) {
    if (!raw || typeof raw !== 'object') {
      return { error: 'INVALID PROFILE ASSIGNMENTS', entries: [] }
    }
    const obj = raw as Record<string, unknown>
    const venueId = typeof obj.venueId === 'string' ? obj.venueId.trim() : ''
    if (!venueId) return { error: 'PROFILE ASSIGNMENT NEEDS A VENUE', entries: [] }
    if (seen.has(venueId)) return { error: 'DUPLICATE VENUE IN PROFILE ASSIGNMENTS', entries: [] }
    seen.add(venueId)
    const rawProfileId = obj.profileId
    if (rawProfileId !== null && rawProfileId !== undefined && typeof rawProfileId !== 'string') {
      return { error: 'INVALID PROFILE ASSIGNMENTS', entries: [] }
    }
    const profileId =
      typeof rawProfileId === 'string' && rawProfileId.trim() ? rawProfileId.trim() : null
    entries.push({ venueId, profileId })
  }
  return { error: null, entries }
}
