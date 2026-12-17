// Server half of SwiftPOS location → venue ownership (#483).
//
// Loads the shared SwiftPOS family (owner + live receivers), builds the
// ownership map from `Venue.swiftPosLocationIds` and returns the serialisable
// Clocks-tab scope view. Read AFTER the vendor clock cache (same as ignored
// clerks) so mapping edits apply immediately on the next request; never cached.
//
// Prisma — never import from a client component.

import { prisma } from '@hospo-ops/db'
import { venueSharesScope, type SharingVenueLike } from '@/lib/venue-sharing'
import { venueSwiftPosLookupLocations } from '@/lib/swiftpos-location-filter.server'
import {
  normaliseLocationIdList,
  numericLocationKey,
} from '@/lib/swiftpos-location-filter'
import {
  buildSwiftPosLocationOwnership,
  findSwiftPosLocationClaimConflicts,
  swiftPosLocationWarnings,
  type SwiftPosLocationClaimConflict,
  type SwiftPosLocationLabel,
  type SwiftPosLocationMode,
  type SwiftPosLocationOwnership,
  type SwiftPosLocationScopeContext,
  type SwiftPosLocationScopeView,
  type SwiftPosVenueLocationInput,
} from '@/lib/swiftpos-venue-locations'

const VENUE_LOCATION_SELECT = {
  id: true,
  name: true,
  isActive: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedSwiftPosVenueId: true,
  swiftPosLocationIds: true,
  swiftPosLastCheck: true,
} as const

interface VenueLocationRow {
  id: string
  name?: string | null
  isActive?: boolean | null
  deletedAt?: Date | string | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
  swiftPosLocationIds?: unknown
  swiftPosLastCheck?: unknown
}

export interface LoadedSwiftPosLocationScope {
  mode: SwiftPosLocationMode
  ownVenueId: string
  configured: string[]
  ownership: SwiftPosLocationOwnership
  lookupLocations: SwiftPosLocationLabel[]
  venueNames: Record<string, string>
  /** The serialisable scope sent in the timeclock response. */
  view: SwiftPosLocationScopeView
  /** Passed into clock classification. */
  context: SwiftPosLocationScopeContext
}

function sharesSwiftPos(venue: VenueLocationRow | null | undefined): boolean {
  return Boolean(venue && venueSharesScope(venue as SharingVenueLike, 'SWIFTPOS'))
}

function dedupeLookupLocations(rows: readonly VenueLocationRow[]): SwiftPosLocationLabel[] {
  const byKey = new Map<string, SwiftPosLocationLabel>()
  for (const row of rows) {
    for (const option of venueSwiftPosLookupLocations(row)) {
      const key = numericLocationKey(option.id)
      if (!key) continue
      const existing = byKey.get(key)
      const name = typeof option.name === 'string' ? option.name.trim() : ''
      if (!existing) {
        byKey.set(key, { id: key, name })
        continue
      }
      if (!existing.name && name) existing.name = name
    }
  }
  return [...byKey.values()]
}

function buildScope(args: {
  ownVenueId: string
  current: VenueLocationRow
  familyRows: readonly VenueLocationRow[]
  lookupRows: readonly VenueLocationRow[]
}): LoadedSwiftPosLocationScope {
  const { ownVenueId, current, familyRows, lookupRows } = args
  const ownership = buildSwiftPosLocationOwnership(
    familyRows.map((row): SwiftPosVenueLocationInput => ({
      id: row.id,
      name: row.name ?? row.id,
      swiftPosLocationIds: row.swiftPosLocationIds,
    })),
  )
  const mode: SwiftPosLocationMode = familyRows.length >= 2 ? 'SHARED' : 'SINGLE'
  const configured = normaliseLocationIdList(current.swiftPosLocationIds)
  const lookupLocations = dedupeLookupLocations(lookupRows)
  const warnings = swiftPosLocationWarnings({
    mode,
    configured,
    conflicts: ownership.conflicts,
  })
  const ownLocations = configured.map((id) => ({
    id,
    name: lookupLocations.find((label) => numericLocationKey(label.id) === id)?.name ?? '',
  }))
  const venueNames: Record<string, string> = {}
  for (const row of familyRows) venueNames[row.id] = row.name?.trim() || row.id
  const view: SwiftPosLocationScopeView = {
    mode,
    configured,
    ownLocations,
    conflicts: ownership.conflicts,
    warnings,
  }
  const context: SwiftPosLocationScopeContext = {
    mode,
    ownVenueId,
    ownership,
    lookupLocations,
  }
  return {
    mode,
    ownVenueId,
    configured,
    ownership,
    lookupLocations,
    venueNames,
    view,
    context,
  }
}

/**
 * Load the consumer venue's shared SwiftPOS family ownership scope. One venue
 * with no live receivers = SINGLE mode (every clock row behaves as before);
 * owner + live receivers = SHARED mode with strict location ownership.
 */
export async function loadVenueLocationScope(
  consumerVenueId: string,
): Promise<LoadedSwiftPosLocationScope> {
  const currentRows = await prisma.venue.findMany({
    where: { id: consumerVenueId, deletedAt: null },
    select: VENUE_LOCATION_SELECT,
    take: 1,
  })
  const current = (Array.isArray(currentRows) ? currentRows : [])[0] as VenueLocationRow | undefined
  if (!current) {
    const ownership = buildSwiftPosLocationOwnership([])
    const view: SwiftPosLocationScopeView = {
      mode: 'SINGLE',
      configured: [],
      ownLocations: [],
      conflicts: [],
      warnings: [],
    }
    return {
      mode: 'SINGLE',
      ownVenueId: consumerVenueId,
      configured: [],
      ownership,
      lookupLocations: [],
      venueNames: {},
      view,
      context: { mode: 'SINGLE', ownVenueId: consumerVenueId, ownership, lookupLocations: [] },
    }
  }

  const sourceVenueId = current.sharedSwiftPosVenueId ?? consumerVenueId
  const familyQueryRows = await prisma.venue.findMany({
    where: {
      deletedAt: null,
      OR: [
        { id: sourceVenueId },
        {
          sharedSwiftPosVenueId: sourceVenueId,
          isActive: true,
          sharingEnabled: true,
        },
      ],
    },
    select: VENUE_LOCATION_SELECT,
  })
  const rows = (Array.isArray(familyQueryRows) ? familyQueryRows : []) as VenueLocationRow[]
  const source = rows.find((row) => row.id === sourceVenueId) ?? null
  const sourceShares =
    Boolean(source) &&
    source?.deletedAt == null &&
    source?.isActive !== false &&
    source?.sharingEnabled === true &&
    sharesSwiftPos(source)
  const receivers = sourceShares
    ? rows.filter(
        (row) =>
          row.id !== sourceVenueId &&
          row.deletedAt == null &&
          row.isActive !== false &&
          row.sharingEnabled === true &&
          row.sharedSwiftPosVenueId === sourceVenueId &&
          sharesSwiftPos(row),
      )
    : []
  let familyRows: VenueLocationRow[] = source ? [source, ...receivers] : []
  if (
    source &&
    sourceShares &&
    current.sharedSwiftPosVenueId === sourceVenueId &&
    !familyRows.some((row) => row.id === current.id)
  ) {
    familyRows = [...familyRows, current]
  }
  if (familyRows.length === 0) familyRows = [current]
  const lookupRows = familyRows.some((row) => row.id === current.id)
    ? familyRows
    : [...familyRows, current]
  return buildScope({ ownVenueId: consumerVenueId, current, familyRows, lookupRows })
}

export interface VenueLocationSaveConflictResult {
  inSharedFamily: boolean
  conflicts: SwiftPosLocationClaimConflict[]
}

/**
 * Save-time check for `PUT /api/admin/venues/[id]` when `swiftPosLocationIds`
 * is saved on a venue in a live shared SwiftPOS family (owner + receivers, 2+
 * live venues): a selected location already claimed by another family venue is
 * a 409. Single-venue saves are unchanged.
 */
export async function findSwiftPosLocationSaveConflict(
  venueId: string,
  nextIds: unknown,
): Promise<VenueLocationSaveConflictResult> {
  const currentRows = await prisma.venue.findMany({
    where: { id: venueId, deletedAt: null },
    select: VENUE_LOCATION_SELECT,
    take: 1,
  })
  const current = (Array.isArray(currentRows) ? currentRows : [])[0] as VenueLocationRow | undefined
  if (!current) return { inSharedFamily: false, conflicts: [] }

  let familyRows: VenueLocationRow[] = []
  if (current.sharedSwiftPosVenueId) {
    // Receiver: the family is only live when the consumer's master sharing is
    // on and the owner is live/active/sharing SWIFTPOS (mirror resolveSwiftPosVenue).
    if (current.sharingEnabled !== true) return { inSharedFamily: false, conflicts: [] }
    const sourceVenueId = current.sharedSwiftPosVenueId
    const rows = (await prisma.venue.findMany({
      where: {
        deletedAt: null,
        OR: [
          { id: sourceVenueId },
          {
            sharedSwiftPosVenueId: sourceVenueId,
            isActive: true,
            sharingEnabled: true,
          },
        ],
      },
      select: VENUE_LOCATION_SELECT,
    })) as VenueLocationRow[] | null
    const list = Array.isArray(rows) ? rows : []
    const source = list.find((row) => row.id === sourceVenueId) ?? null
    if (
      !source ||
      source.deletedAt != null ||
      source.isActive === false ||
      source.sharingEnabled !== true ||
      !sharesSwiftPos(source) ||
      source.sharedSwiftPosVenueId
    ) {
      return { inSharedFamily: false, conflicts: [] }
    }
    const receivers = list.filter(
      (row) =>
        row.id !== sourceVenueId &&
        row.deletedAt == null &&
        row.isActive !== false &&
        row.sharingEnabled === true &&
        row.sharedSwiftPosVenueId === sourceVenueId &&
        sharesSwiftPos(row),
    )
    const byId = new Map<string, VenueLocationRow>()
    byId.set(source.id, source)
    for (const receiver of receivers) byId.set(receiver.id, receiver)
    byId.set(current.id, current)
    familyRows = [...byId.values()]
  } else {
    if (current.sharingEnabled !== true || !sharesSwiftPos(current)) {
      return { inSharedFamily: false, conflicts: [] }
    }
    const receivers = (await prisma.venue.findMany({
      where: {
        deletedAt: null,
        sharedSwiftPosVenueId: venueId,
        isActive: true,
        sharingEnabled: true,
      },
      select: VENUE_LOCATION_SELECT,
    })) as VenueLocationRow[] | null
    const liveReceivers = (Array.isArray(receivers) ? receivers : []).filter(
      (row) =>
        row.id !== venueId &&
        row.deletedAt == null &&
        row.isActive !== false &&
        row.sharingEnabled === true &&
        row.sharedSwiftPosVenueId === venueId &&
        sharesSwiftPos(row),
    )
    familyRows = [current, ...liveReceivers]
  }
  if (familyRows.length < 2) return { inSharedFamily: false, conflicts: [] }
  const conflicts = findSwiftPosLocationClaimConflicts({
    targetVenueId: venueId,
    selectedIds: nextIds,
    familyVenues: familyRows.map((row) => ({
      id: row.id,
      name: row.name ?? row.id,
      swiftPosLocationIds: row.swiftPosLocationIds,
    })),
  })
  return { inSharedFamily: true, conflicts }
}
