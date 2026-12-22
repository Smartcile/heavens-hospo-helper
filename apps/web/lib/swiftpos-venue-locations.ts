// SwiftPOS location → venue ownership (#483).
//
// Pure and client-safe. Reuses `Venue.swiftPosLocationIds` as the shared-family
// location-to-venue ownership map (the same config #443/#482 use):
//   - one live venue (no sharing) = SINGLE mode — every clock row behaves
//     exactly as before, all locations imported;
//   - a shared SwiftPOS family (owner + live receivers, 2+ venues) = SHARED
//     mode — strict ownership, and empty `swiftPosLocationIds` claims NOTHING.
//
// A location is matched by its numeric `Location_Number` key first; the vendor
// `locationName` fallback is used only when the row has no usable numeric id,
// and is conservative (an ambiguous name resolves to UNMAPPED, never guessed).
// A location claimed by two venues is AMBIGUOUS and never silently assigned.

import { normaliseLocationIdList, numericLocationKey } from './swiftpos-location-filter'

export type SwiftPosLocationMode = 'SINGLE' | 'SHARED'

export interface SwiftPosVenueLocationInput {
  id: string
  name?: string | null
  swiftPosLocationIds?: unknown
}

export interface SwiftPosLocationOwner {
  venueId: string
  venueName: string
}

export interface SwiftPosLocationConflict {
  locationKey: string
  venueIds: string[]
  venueNames: string[]
}

export interface SwiftPosLocationOwnership {
  /** Locations claimed by exactly ONE family venue. */
  byLocation: Map<string, SwiftPosLocationOwner>
  /** Locations claimed by two or more family venues (never assigned). */
  conflicts: SwiftPosLocationConflict[]
  /** Every family venue id in input order. */
  venueIds: string[]
}

export interface SwiftPosLocationLabel {
  id: string
  name?: string | null
}

export type SwiftPosClockLocationVerdict =
  | 'OWN'
  | 'OTHER'
  | 'AMBIGUOUS'
  | 'UNMAPPED'
  | 'NO_LOCATION'

export interface SwiftPosClockLocationRow {
  location?: string | null
  locationName?: string | null
}

export interface SwiftPosLocationScopeContext {
  mode: SwiftPosLocationMode
  ownVenueId: string
  ownership: SwiftPosLocationOwnership
  lookupLocations?: readonly SwiftPosLocationLabel[]
}

export interface SwiftPosLocationScopeView {
  mode: SwiftPosLocationMode
  configured: string[]
  ownLocations: { id: string; name: string }[]
  conflicts: SwiftPosLocationConflict[]
  warnings: string[]
}

export type SwiftPosLocationSkipVerdict = 'OTHER' | 'AMBIGUOUS' | 'UNMAPPED' | 'NO_LOCATION'
export type SwiftPosLocationSkipSource = 'live' | 'committed' | 'finished'

export interface SwiftPosLocationSkipSample {
  clerk: string | null
  clerkName: string | null
  /** Venue-local `HH:mm` when parseable, else the raw wall-clock string. */
  clockOn: string | null
  source: SwiftPosLocationSkipSource
}

export interface SwiftPosLocationSkipGroup {
  location: string | null
  locationName: string | null
  verdict: SwiftPosLocationSkipVerdict
  /** Owning venue for OTHER; null otherwise (AMBIGUOUS lists `venueNames`). */
  venueId: string | null
  venueName: string | null
  venueNames: string[]
  count: number
  samples: SwiftPosLocationSkipSample[]
}

export interface SwiftPosLocationSkipSummary {
  count: number
  groups: SwiftPosLocationSkipGroup[]
}

/** Cap on sample rows kept per skipped location group. */
export const SWIFTPOS_LOCATION_SAMPLE_LIMIT = 5

export const SWIFTPOS_NO_LOCATIONS_CONFIGURED_WARNING =
  'NO SWIFT POS LOCATIONS CONFIGURED FOR THIS VENUE — SET IN SETTINGS → SWIFT POS → SALES'

export function emptySwiftPosLocationSkipSummary(): SwiftPosLocationSkipSummary {
  return { count: 0, groups: [] }
}

/**
 * Build the family ownership map from venue rows. Each venue contributes its
 * normalised configured location ids; duplicate claims become conflicts and are
 * never placed in `byLocation`.
 */
export function buildSwiftPosLocationOwnership(
  venues: readonly SwiftPosVenueLocationInput[],
): SwiftPosLocationOwnership {
  const venueIds: string[] = []
  const seenVenue = new Set<string>()
  const claimants = new Map<string, SwiftPosLocationOwner[]>()
  for (const venue of venues ?? []) {
    if (!venue || typeof venue.id !== 'string' || !venue.id.trim()) continue
    if (seenVenue.has(venue.id)) continue
    seenVenue.add(venue.id)
    venueIds.push(venue.id)
    const venueName = typeof venue.name === 'string' && venue.name.trim() ? venue.name.trim() : venue.id
    for (const locationKey of normaliseLocationIdList(venue.swiftPosLocationIds)) {
      const list = claimants.get(locationKey) ?? []
      if (!list.some((owner) => owner.venueId === venue.id)) {
        list.push({ venueId: venue.id, venueName })
      }
      claimants.set(locationKey, list)
    }
  }
  const byLocation = new Map<string, SwiftPosLocationOwner>()
  const conflicts: SwiftPosLocationConflict[] = []
  const keys = [...claimants.keys()].sort((a, b) => {
    if (/^\d+$/.test(a) && /^\d+$/.test(b)) return Number(a) - Number(b)
    return a.localeCompare(b)
  })
  for (const locationKey of keys) {
    const owners = claimants.get(locationKey) ?? []
    if (owners.length === 0) continue
    if (owners.length === 1) {
      byLocation.set(locationKey, owners[0])
      continue
    }
    conflicts.push({
      locationKey,
      venueIds: owners.map((owner) => owner.venueId),
      venueNames: owners.map((owner) => owner.venueName),
    })
  }
  return { byLocation, conflicts, venueIds }
}

function usableNumericKey(raw: string): string | null {
  if (!/^\d+$/.test(raw)) return null
  const key = numericLocationKey(raw)
  return key || null
}

function uppercaseName(raw: unknown): string {
  return typeof raw === 'string' ? raw.trim().toUpperCase() : ''
}

/**
 * Resolve which family venue owns a vendor clock row's location.
 * - `OWN` / `OTHER` walk the numeric id first, then the conservative name map.
 * - `AMBIGUOUS` = the location is claimed by two family venues.
 * - `UNMAPPED` = a location id/name was present but no family venue claims it.
 * - `NO_LOCATION` = the row carries neither `location` nor `locationName`.
 */
export function resolveClockLocation(
  row: SwiftPosClockLocationRow,
  ownership: SwiftPosLocationOwnership,
  ownVenueId: string,
  lookupLocations?: readonly SwiftPosLocationLabel[],
): SwiftPosClockLocationVerdict {
  const rawLocation = typeof row.location === 'string' ? row.location.trim() : ''
  const rawLocationName = typeof row.locationName === 'string' ? row.locationName.trim() : ''
  if (!rawLocation && !rawLocationName) return 'NO_LOCATION'

  const conflictKeys = new Set(ownership.conflicts.map((conflict) => conflict.locationKey))
  const verdictFor = (key: string): SwiftPosClockLocationVerdict => {
    if (conflictKeys.has(key)) return 'AMBIGUOUS'
    const owner = ownership.byLocation.get(key)
    if (!owner) return 'UNMAPPED'
    return owner.venueId === ownVenueId ? 'OWN' : 'OTHER'
  }

  const idKey = rawLocation ? usableNumericKey(rawLocation) : null
  if (idKey) return verdictFor(idKey)
  if (!rawLocation && !rawLocationName) return 'NO_LOCATION'

  // Name fallback — only when there is no usable numeric id. Conservative:
  // one matching location key across all candidate names, else UNMAPPED.
  const nameKeys = new Map<string, Set<string>>()
  for (const option of lookupLocations ?? []) {
    const key = typeof option?.id === 'string' || typeof option?.id === 'number'
      ? numericLocationKey(option.id)
      : ''
    const name = uppercaseName(option?.name)
    if (!key || !name) continue
    const set = nameKeys.get(name) ?? new Set<string>()
    set.add(key)
    nameKeys.set(name, set)
  }
  const candidates: string[] = []
  if (rawLocation) {
    const asName = uppercaseName(rawLocation)
    if (asName) candidates.push(asName)
  }
  if (rawLocationName) {
    const asName = uppercaseName(rawLocationName)
    if (asName) candidates.push(asName)
  }
  const matchedKeys = new Set<string>()
  for (const candidate of candidates) {
    for (const key of nameKeys.get(candidate) ?? []) matchedKeys.add(key)
  }
  if (matchedKeys.size !== 1) return 'UNMAPPED'
  return verdictFor([...matchedKeys][0])
}

/**
 * Mode-aware wrapper used by clock classification: SINGLE behaves exactly as
 * today (every row is OWN), SHARED resolves strict family ownership.
 */
export function resolveScopedClockLocation(
  row: SwiftPosClockLocationRow,
  scope: SwiftPosLocationScopeContext,
): SwiftPosClockLocationVerdict {
  if (scope.mode === 'SINGLE') return 'OWN'
  return resolveClockLocation(row, scope.ownership, scope.ownVenueId, scope.lookupLocations)
}

/** Operator warnings for the Clocks tab (empty config in a shared family, conflicts). */
export function swiftPosLocationWarnings(input: {
  mode: SwiftPosLocationMode
  configured: readonly unknown[]
  conflicts: readonly SwiftPosLocationConflict[]
}): string[] {
  const warnings: string[] = []
  const configured = normaliseLocationIdList(input.configured)
  if (input.mode === 'SHARED' && configured.length === 0) {
    warnings.push(SWIFTPOS_NO_LOCATIONS_CONFIGURED_WARNING)
  }
  for (const conflict of input.conflicts ?? []) {
    const names =
      conflict.venueNames && conflict.venueNames.length > 0
        ? conflict.venueNames
        : conflict.venueIds
    if (names.length === 0) continue
    warnings.push(
      `LOCATION ${conflict.locationKey} CLAIMED BY ${names.join(' AND ')} — CLOCKS NOT IMPORTED`,
    )
  }
  return warnings
}

export interface SwiftPosLocationSaveVenue {
  id: string
  name?: string | null
  swiftPosLocationIds?: unknown
}

export interface SwiftPosLocationClaimConflict {
  locationKey: string
  venueId: string
  venueName: string
}

/**
 * Save-time conflict check for `swiftPosLocationIds` in a shared family: any
 * selected location already claimed by ANOTHER family venue is a conflict
 * (single-venue saves return []).
 */
export function findSwiftPosLocationClaimConflicts(args: {
  targetVenueId: string
  selectedIds: unknown
  familyVenues: readonly SwiftPosLocationSaveVenue[]
}): SwiftPosLocationClaimConflict[] {
  const selected = normaliseLocationIdList(args.selectedIds)
  if (selected.length === 0) return []
  const selectedKeys = new Set(selected)
  const conflicts: SwiftPosLocationClaimConflict[] = []
  const seen = new Set<string>()
  for (const venue of args.familyVenues ?? []) {
    if (!venue || venue.id === args.targetVenueId) continue
    const venueName =
      typeof venue.name === 'string' && venue.name.trim() ? venue.name.trim() : venue.id
    for (const key of normaliseLocationIdList(venue.swiftPosLocationIds)) {
      if (!selectedKeys.has(key)) continue
      const dedupeKey = `${key}|${venue.id}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
      conflicts.push({ locationKey: key, venueId: venue.id, venueName })
    }
  }
  conflicts.sort((a, b) =>
    /^\d+$/.test(a.locationKey) && /^\d+$/.test(b.locationKey)
      ? Number(a.locationKey) - Number(b.locationKey) || a.venueName.localeCompare(b.venueName)
      : a.locationKey.localeCompare(b.locationKey),
  )
  return conflicts
}

/** 409 operator copy naming the claiming venue(s). */
export function formatSwiftPosLocationConflictError(
  conflicts: readonly SwiftPosLocationClaimConflict[],
): string {
  const parts = [...new Map(conflicts.map((c) => [`${c.locationKey}|${c.venueId}`, c])).values()]
    .map((conflict) => `LOCATION ${conflict.locationKey} ALREADY CLAIMED BY ${conflict.venueName}`)
  if (parts.length === 0) return 'SWIFT POS LOCATION CONFLICT'
  return `SWIFT POS LOCATION CONFLICT — ${parts.join('; ')}`
}

// ── Clock SwiftPOS location options (#580) ─────────────────────────────

export interface SwiftPosLocationOption {
  id: string
  name: string
}

/**
 * SwiftPOS locations a clock at this venue can be stamped with, in numeric id
 * order. SHARED mode lists live-family locations claimed by exactly one venue
 * (conflicts and unclaimed locations are never offered); SINGLE mode honours
 * configured locations, or every cached lookup when unconfigured (legacy).
 */
export function swiftPosLocationOptionsForScope(args: {
  mode: SwiftPosLocationMode
  lookupLocations?: readonly SwiftPosLocationLabel[]
  ownership?: SwiftPosLocationOwnership
  ownLocations?: readonly SwiftPosLocationLabel[]
}): SwiftPosLocationOption[] {
  const options = new Map<string, SwiftPosLocationOption>()
  const add = (rawId: unknown, rawName: unknown) => {
    const key = numericLocationKey(rawId)
    if (!key) return
    const name = typeof rawName === 'string' ? rawName.trim() : ''
    const existing = options.get(key)
    if (!existing) {
      options.set(key, { id: key, name })
      return
    }
    if (!existing.name && name) existing.name = name
  }

  const ownership = args.ownership
  const conflicts = new Set((ownership?.conflicts ?? []).map((conflict) => conflict.locationKey))
  const configuredKeys =
    args.mode === 'SINGLE'
      ? new Set(
          (args.ownLocations ?? [])
            .map((option) => numericLocationKey(option.id))
            .filter(Boolean),
        )
      : null
  const allowed = (key: string): boolean => {
    if (args.mode === 'SHARED') {
      if (conflicts.has(key)) return false
      return Boolean(ownership?.byLocation.has(key))
    }
    if (configuredKeys && configuredKeys.size > 0) return configuredKeys.has(key)
    return true
  }

  for (const label of args.lookupLocations ?? []) {
    const key = numericLocationKey(label?.id)
    if (!key || !allowed(key)) continue
    add(key, label.name)
  }
  for (const label of args.ownLocations ?? []) {
    const key = numericLocationKey(label?.id)
    if (!key || !allowed(key)) continue
    add(key, label.name)
  }
  if (ownership) {
    for (const key of ownership.byLocation.keys()) {
      if (!allowed(key) || options.has(key)) continue
      options.set(key, { id: key, name: '' })
    }
  }
  return [...options.values()].sort((a, b) => {
    if (/^\d+$/.test(a.id) && /^\d+$/.test(b.id)) return Number(a.id) - Number(b.id)
    return a.id.localeCompare(b.id)
  })
}

// ── Client-safe payload normalisers (older/cached payloads tolerated) ──────

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function parseSwiftPosLocationScopeView(raw: unknown): SwiftPosLocationScopeView {
  if (!isRecord(raw)) {
    return { mode: 'SINGLE', configured: [], ownLocations: [], conflicts: [], warnings: [] }
  }
  const mode: SwiftPosLocationMode = raw.mode === 'SHARED' ? 'SHARED' : 'SINGLE'
  const configured = normaliseLocationIdList(raw.configured)
  const ownLocations = Array.isArray(raw.ownLocations)
    ? raw.ownLocations.flatMap((entry) => {
        if (!isRecord(entry)) return []
        const id = typeof entry.id === 'string' || typeof entry.id === 'number' ? String(entry.id) : ''
        if (!id) return []
        const name = typeof entry.name === 'string' ? entry.name : ''
        return [{ id, name }]
      })
    : []
  const conflicts = Array.isArray(raw.conflicts)
    ? raw.conflicts.flatMap((entry) => {
        if (!isRecord(entry)) return []
        const locationKey = typeof entry.locationKey === 'string' ? entry.locationKey.trim() : ''
        if (!locationKey) return []
        const venueIds = Array.isArray(entry.venueIds)
          ? entry.venueIds.filter((id): id is string => typeof id === 'string' && id.trim() !== '')
          : []
        const venueNames = Array.isArray(entry.venueNames)
          ? entry.venueNames.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
          : []
        return [{ locationKey, venueIds, venueNames }]
      })
    : []
  const warnings = Array.isArray(raw.warnings)
    ? raw.warnings.filter((warning): warning is string => typeof warning === 'string' && warning.trim() !== '')
    : []
  return { mode, configured, ownLocations, conflicts, warnings }
}

export function parseSwiftPosLocationSkipSummary(raw: unknown): SwiftPosLocationSkipSummary {
  if (!isRecord(raw)) return emptySwiftPosLocationSkipSummary()
  const groups = Array.isArray(raw.groups)
    ? raw.groups.flatMap((entry) => {
        if (!isRecord(entry)) return []
        const verdictRaw = typeof entry.verdict === 'string' ? entry.verdict.toUpperCase() : ''
        const verdict: SwiftPosLocationSkipVerdict =
          verdictRaw === 'OTHER' ||
          verdictRaw === 'AMBIGUOUS' ||
          verdictRaw === 'UNMAPPED' ||
          verdictRaw === 'NO_LOCATION'
            ? verdictRaw
            : 'UNMAPPED'
        const location =
          typeof entry.location === 'string' && entry.location.trim() ? entry.location.trim() : null
        const locationName =
          typeof entry.locationName === 'string' && entry.locationName.trim()
            ? entry.locationName.trim()
            : null
        const venueId =
          typeof entry.venueId === 'string' && entry.venueId.trim() ? entry.venueId.trim() : null
        const venueName =
          typeof entry.venueName === 'string' && entry.venueName.trim()
            ? entry.venueName.trim()
            : null
        const venueNames = Array.isArray(entry.venueNames)
          ? entry.venueNames.filter((name): name is string => typeof name === 'string' && name.trim() !== '')
          : []
        const samples = Array.isArray(entry.samples)
          ? entry.samples.flatMap((sample) => {
              if (!isRecord(sample)) return []
              const sourceRaw = typeof sample.source === 'string' ? sample.source.toLowerCase() : ''
              const source: SwiftPosLocationSkipSource =
                sourceRaw === 'committed' || sourceRaw === 'finished' ? sourceRaw : 'live'
              return [
                {
                  clerk:
                    typeof sample.clerk === 'string' && sample.clerk.trim() ? sample.clerk.trim() : null,
                  clerkName:
                    typeof sample.clerkName === 'string' && sample.clerkName.trim()
                      ? sample.clerkName.trim()
                      : null,
                  clockOn:
                    typeof sample.clockOn === 'string' && sample.clockOn.trim()
                      ? sample.clockOn.trim()
                      : null,
                  source,
                },
              ]
            })
          : []
        const count =
          typeof entry.count === 'number' && Number.isFinite(entry.count) && entry.count > 0
            ? Math.trunc(entry.count)
            : samples.length
        return [
          {
            location,
            locationName,
            verdict,
            venueId,
            venueName,
            venueNames,
            count,
            samples,
          },
        ]
      })
    : []
  const count =
    typeof raw.count === 'number' && Number.isFinite(raw.count) && raw.count >= 0
      ? Math.trunc(raw.count)
      : groups.reduce((sum, group) => sum + group.count, 0)
  return { count, groups }
}
