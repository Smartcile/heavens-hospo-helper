// Server half of venue-to-venue sharing (#319/#320/#321/#322).
//
// One resolver decides whether a share is live, one set of writers records the
// append-only audit and performs soft revoke/mute, and one product loader makes
// the effective price (`priceOverride ?? price`) the only price the callers see.
// Routes call these so the checks cannot drift.

import { prisma, Prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import {
  areaWhereForSharing,
  type AreaScopeWhere,
} from '@/lib/area-scope'
import {
  SHARE_SCOPES,
  describeShareGrant,
  effectiveMenuPrice,
  incomingGrantEvents,
  resolveSharingScopes,
  sharingVenueStatus,
  venueSharesScope,
  type IncomingShareGrant,
  type ShareScope,
  type SharingScopes,
} from '@/lib/venue-sharing'
import { operationalStaffWhere } from '@/lib/staff-profile'

type SessionLike =
  | {
      user: {
        id?: string
        name?: string | null
        venueId: string
        availableVenueIds: string[]
      }
    }
  | null

export const SHARING_VENUE_SELECT = {
  id: true,
  name: true,
  isActive: true,
  deletedAt: true,
  sharingEnabled: true,
  sharingScopes: true,
  sharedWooVenueId: true,
  sharedIvvyVenueId: true,
  sharedSwiftPosVenueId: true,
  sharedLocationVenueId: true,
  sharedFtpVenueId: true,
} as const

export type SharingVenueRow = {
  id: string
  name: string
  isActive: boolean
  deletedAt: Date | null
  sharingEnabled: boolean
  sharingScopes: unknown
  sharedWooVenueId: string | null
  sharedIvvyVenueId: string | null
  sharedSwiftPosVenueId: string | null
  sharedLocationVenueId: string | null
  sharedFtpVenueId: string | null
}


export async function loadSharingVenue(venueId: string): Promise<SharingVenueRow | null> {
  return prisma.venue.findFirst({
    where: { id: venueId },
    select: SHARING_VENUE_SELECT,
  })
}

/** The source venue must be live and have this scope enabled. */
export async function canShareFromVenue(
  venueId: string,
  scope: ShareScope,
): Promise<{ ok: true; venue: SharingVenueRow } | { ok: false; status: number; error: string }> {
  const venue = await loadSharingVenue(venueId)
  if (!venue || venue.deletedAt) {
    return { ok: false, status: 422, error: 'VENUE NOT FOUND' }
  }
  if (!venue.isActive) {
    return { ok: false, status: 409, error: `${venue.name} IS INACTIVE — SHARING IS SUSPENDED` }
  }
  if (!venue.sharingEnabled) {
    return {
      ok: false,
      status: 422,
      error: `VENUE SHARING IS DISABLED FOR ${venue.name} — ENABLE IT IN SETTINGS → SHARING`,
    }
  }
  if (!venueSharesScope(venue, scope)) {
    return {
      ok: false,
      status: 422,
      error: `${scope} SHARING IS OFF FOR ${venue.name} — ENABLE IT IN SETTINGS → SHARING`,
    }
  }
  return { ok: true, venue }
}

/**
 * Validate a product share request (#319): every target must exist, be live and
 * be one the acting session can access, and the SOURCE venue must share
 * products. Duplicates are collapsed; a target equal to the source is ignored.
 */
export async function validateProductShareTargets(args: {
  session: SessionLike
  sourceVenueId: string
  targetVenueIds: unknown
}): Promise<{ ok: true; targetIds: string[] } | { ok: false; status: number; error: string }> {
  if (!args.session) return { ok: false, status: 401, error: 'Unauthorized' }

  const ids = [
    ...new Set(
      (Array.isArray(args.targetVenueIds) ? args.targetVenueIds : [])
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id && id !== args.sourceVenueId),
    ),
  ]
  if (ids.length === 0) return { ok: true, targetIds: [] }

  const accessible = getAccessibleVenueIds(args.session)
  if (ids.some((id) => !accessible.includes(id))) {
    return { ok: false, status: 403, error: 'VENUE NOT AVAILABLE TO THIS SESSION' }
  }

  const check = await canShareFromVenue(args.sourceVenueId, 'PRODUCTS')
  if (!check.ok) return check

  const targets = await prisma.venue.findMany({
    where: { id: { in: ids }, deletedAt: null, isActive: true },
    select: { id: true },
  })
  if (targets.length !== ids.length) {
    return { ok: false, status: 422, error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE' }
  }

  return { ok: true, targetIds: ids }
}

/**
 * Alert the receiving venue's admins when another venue shares something with
 * them (#455/#631). Recipient-only Notice rows (no audiences/department) so it
 * reaches only active staff holding a live Access Role at the target venue that
 * grants `settings.sharing.manage`, excluding the acting staff member — a
 * receiver-side integration link must not notify the person who saved it.
 * Skips when nobody is eligible.
 */
export async function notifyVenueShareGrant(args: {
  sourceVenueId: string
  targetVenueId: string
  scope: ShareScope
  itemCount: number
  actorId?: string | null
}): Promise<void> {
  if (!args.sourceVenueId || !args.targetVenueId || args.sourceVenueId === args.targetVenueId) return

  const [sourceVenue, staff] = await Promise.all([
    prisma.venue.findFirst({
      where: { id: args.sourceVenueId },
      select: { name: true },
    }),
    prisma.staff.findMany({
      where: {
        venueId: args.targetVenueId,
        deletedAt: null,
        isActive: true,
        accessRoles: {
          some: {
            deletedAt: null,
            venueId: args.targetVenueId,
            role: {
              deletedAt: null,
              isActive: true,
              permissions: { some: { permissionKey: 'settings.sharing.manage' } },
            },
          },
        },
      },
      select: { id: true },
    }),
  ])

  const actorId = typeof args.actorId === 'string' && args.actorId.trim() ? args.actorId.trim() : null
  const recipientIds = [...new Set(staff.map((row) => row.id))].filter(
    (id): id is string => Boolean(id) && id !== actorId,
  )
  if (recipientIds.length === 0) return

  const title = describeShareGrant({
    scope: args.scope,
    itemCount: args.itemCount,
    sourceVenueName: sourceVenue?.name ?? '',
  }).slice(0, 200)
  await prisma.notice.create({
    data: {
      venueId: args.targetVenueId,
      departmentId: null,
      title,
      body: 'OPEN SETTINGS → SHARING TO SEE WHAT HAS BEEN SHARED WITH THIS VENUE AND FROM WHICH VENUE.',
      priority: 'INFO',
      pinned: false,
      requiresAck: false,
      createdById: actorId,
      recipients: { create: recipientIds.map((staffId) => ({ staffId })) },
    },
  })
}

/** Append one row to the sharing audit. Never throws at the caller. */
export async function recordVenueShareEvent(args: {
  sourceVenueId: string
  targetVenueId: string
  scope: ShareScope | 'MASTER'
  action: 'GRANT' | 'REVOKE' | 'MUTE' | 'UNMUTE' | 'SCOPE' | 'TRANSFER'
  itemCount?: number
  reason?: string | null
  session?: SessionLike
}): Promise<void> {
  try {
    await prisma.venueShareEvent.create({
      data: {
        sourceVenueId: args.sourceVenueId,
        targetVenueId: args.targetVenueId,
        scope: args.scope,
        action: args.action,
        itemCount: Math.max(0, Math.trunc(args.itemCount ?? 0)),
        reason: args.reason?.trim()?.slice(0, 500) || null,
        actorId: args.session?.user?.id ?? null,
        actorName: args.session?.user?.name?.slice(0, 200) ?? null,
      },
    })
  } catch (error) {
    console.error('Venue share audit write failed (non-blocking):', error)
    return
  }

  // #455: notify the receiving venue on a new cross-venue GRANT only (never
  // REVOKE/MUTE/UNMUTE or self-scoped MASTER/SCOPE events). Best-effort — a
  // notice failure must never block the share write.
  if (
    args.action === 'GRANT' &&
    args.sourceVenueId !== args.targetVenueId &&
    (SHARE_SCOPES as readonly string[]).includes(args.scope)
  ) {
    try {
      await notifyVenueShareGrant({
        sourceVenueId: args.sourceVenueId,
        targetVenueId: args.targetVenueId,
        scope: args.scope as ShareScope,
        itemCount: Math.max(0, Math.trunc(args.itemCount ?? 0)),
        actorId: args.session?.user?.id ?? null,
      })
    } catch (error) {
      console.error('Venue share grant notice failed (non-blocking):', error)
    }
  }
}

/**
 * Register (or revive) product share rows for a source venue. Returns the
 * number of live shares created/revived, so the caller can audit it.
 */
export async function grantProductShares(args: {
  sourceVenueId: string
  targetVenueIds: readonly string[]
  menuItemIds: readonly string[]
}): Promise<{ created: number; perTarget: Array<{ targetVenueId: string; itemCount: number }> }> {
  const targetIds = [...new Set(args.targetVenueIds.filter((id) => id && id !== args.sourceVenueId))]
  if (targetIds.length === 0 || args.menuItemIds.length === 0) return { created: 0, perTarget: [] }

  let created = 0
  const perTarget: Array<{ targetVenueId: string; itemCount: number }> = []
  for (const targetVenueId of targetIds) {
    let itemCount = 0
    for (const menuItemId of args.menuItemIds) {
      await prisma.menuItemVenue.upsert({
        where: { menuItemId_venueId: { menuItemId, venueId: targetVenueId } },
        update: { isActive: true, deletedAt: null },
        create: { menuItemId, venueId: targetVenueId },
      })
      itemCount++
    }
    created += itemCount
    perTarget.push({ targetVenueId, itemCount })
  }
  return { created, perTarget }
}

/**
 * Live shared products for a target venue: the ids whose source status/scope
 * still allow the share, plus the effective override for each. One query.
 */
export async function liveProductSharesForVenue(
  venueId: string,
  menuItemIds: readonly string[],
): Promise<{ live: Set<string>; overrides: Map<string, number | null> }> {
  const ids = [...new Set(menuItemIds.filter(Boolean))]
  if (ids.length === 0) return { live: new Set(), overrides: new Map() }
  const rows = await prisma.menuItemVenue.findMany({
    where: {
      venueId,
      menuItemId: { in: ids },
      deletedAt: null,
      isActive: true,
      // A source item that was soft-deleted OR disabled stops being shared
      // (#319): the receiving menu lines are dropped, not shown at a stale price.
      menuItem: { deletedAt: null, isActive: true },
    },
    select: {
      menuItemId: true,
      priceOverride: true,
      menuItem: { select: { venue: { select: SHARING_VENUE_SELECT } } },
    },
  })
  const live = new Set<string>()
  const overrides = new Map<string, number | null>()
  for (const row of rows) {
    if (!venueSharesScope(row.menuItem.venue as SharingVenueRow, 'PRODUCTS')) continue
    live.add(row.menuItemId)
    overrides.set(row.menuItemId, row.priceOverride)
  }
  return { live, overrides }
}

/** Product shares currently live for one target venue (effective prices). */
export async function priceOverridesForVenue(
  venueId: string,
  menuItemIds: readonly string[],
): Promise<Map<string, number | null>> {
  return (await liveProductSharesForVenue(venueId, menuItemIds)).overrides
}

export interface PricedMenuItem {
  id: string
  name: string
  price: number
  pricingMode: string | null
  servesMin: number | null
  servesMax: number | null
  minQty: number | null
  leadTimeDays: number | null
  wooCategoryId: string | null
}

/**
 * Every product an event in this venue can price: its own products plus products
 * shared into it (with the receiving venue's override applied). Source venue
 * status, soft-delete and the PRODUCTS scope are all enforced here (#319/#320).
 */
export async function loadPricedMenuItemsForVenue(venueId: string): Promise<PricedMenuItem[]> {
  const select = {
    id: true,
    name: true,
    price: true,
    pricingMode: true,
    servesMin: true,
    servesMax: true,
    minQty: true,
    leadTimeDays: true,
    wooCategoryId: true,
  } as const

  const [own, shared] = await Promise.all([
    prisma.menuItem.findMany({
      where: { venueId, deletedAt: null },
      select,
    }),
    prisma.menuItemVenue.findMany({
      where: {
        venueId,
        deletedAt: null,
        isActive: true,
        menuItem: { deletedAt: null, isActive: true, venueId: { not: venueId } },
      },
      select: {
        priceOverride: true,
        menuItem: {
          select: {
            ...select,
            venue: { select: SHARING_VENUE_SELECT },
          },
        },
      },
    }),
  ])

  const byId = new Map<string, PricedMenuItem>(own.map((item) => [item.id, item]))
  for (const row of shared) {
    const source = row.menuItem.venue as SharingVenueRow
    if (!venueSharesScope(source, 'PRODUCTS')) continue
    if (byId.has(row.menuItem.id)) continue
    byId.set(row.menuItem.id, {
      id: row.menuItem.id,
      name: row.menuItem.name,
      price: effectiveMenuPrice(row.menuItem.price, row.priceOverride),
      pricingMode: row.menuItem.pricingMode,
      servesMin: row.menuItem.servesMin,
      servesMax: row.menuItem.servesMax,
      minQty: row.menuItem.minQty,
      leadTimeDays: row.menuItem.leadTimeDays,
      wooCategoryId: row.menuItem.wooCategoryId,
    })
  }
  return [...byId.values()]
}

/**
 * Resolve a shared integration link (`sharedWooVenueId` / `sharedIvvyVenueId`)
 * to a usable source. The link is only honoured while the SOURCE venue is live,
 * has the master gate on and still shares that scope (#322); otherwise the
 * consumer falls back to its own integration, so a disabled source can never
 * keep supplying credentials.
 */
export async function resolveSharedIntegrationSource(args: {
  consumerVenueId: string
  field: 'sharedWooVenueId' | 'sharedIvvyVenueId'
  scope: 'WOO' | 'IVVY'
}): Promise<{
  sourceVenueId: string | null
  shared: boolean
  sourceVenue: SharingVenueRow | null
}> {
  const consumer = await prisma.venue.findFirst({
    where: { id: args.consumerVenueId, deletedAt: null },
    select: { sharedWooVenueId: true, sharedIvvyVenueId: true },
  })
  const linkedId = consumer?.[args.field] ?? null
  if (!linkedId) return { sourceVenueId: null, shared: false, sourceVenue: null }

  const source = await loadSharingVenue(linkedId)
  if (!venueSharesScope(source, args.scope)) {
    return { sourceVenueId: null, shared: false, sourceVenue: null }
  }
  return { sourceVenueId: linkedId, shared: true, sourceVenue: source }
}

/** The source venues whose ROOMS scope is currently on for this target venue. */
export async function sharedRoomSourceVenueIds(targetVenueId: string): Promise<string[]> {
  const links = await prisma.areaVenue.findMany({
    where: {
      venueId: targetVenueId,
      deletedAt: null,
      isActive: true,
      isOwner: false,
      area: { deletedAt: null, venueId: { not: targetVenueId } },
    },
    select: { area: { select: { venueId: true } } },
  })
  const sourceIds = [
    ...new Set(
      links
        .map((link) => link.area?.venueId)
        .filter((id): id is string => typeof id === 'string' && id !== targetVenueId),
    ),
  ]
  if (sourceIds.length === 0) return []
  const sources = await prisma.venue.findMany({
    where: { id: { in: sourceIds }, deletedAt: null, isActive: true, sharingEnabled: true },
    select: SHARING_VENUE_SELECT,
  })
  return sources
    .filter((source) => venueSharesScope(source as SharingVenueRow, 'ROOMS'))
    .map((source) => source.id)
}

/**
 * The only Prisma where-fragment for rooms visible to a venue, with the ROOMS
 * scope enforced. All room read paths should use this.
 */
export async function areaScopeWhereForVenue(venueId: string): Promise<AreaScopeWhere> {
  const sharedFromVenueIds = await sharedRoomSourceVenueIds(venueId)
  return areaWhereForSharing({ ownVenueIds: [venueId], sharedFromVenueIds })
}

// ── Sharing summary + revoke/mute ───────────────────────────────────────

export interface VenueShareSummaryRow {
  direction: 'OUTGOING' | 'INCOMING'
  scope: ShareScope
  venueId: string
  venueName: string
  itemCount: number
  activeCount: number
  status: 'ACTIVE' | 'MUTED' | 'SCOPE_OFF' | 'SOURCE_DISABLED' | 'SOURCE_INACTIVE' | 'SOURCE_DELETED'
  lastAction: string | null
  lastActionAt: string | null
  lastActorName: string | null
}

export interface VenueShareAuditRow {
  id: string
  scope: string
  action: string
  sourceVenueId: string
  sourceVenueName: string
  targetVenueId: string
  targetVenueName: string
  itemCount: number
  reason: string | null
  actorName: string | null
  createdAt: string
}

export interface VenueShareSummary {
  venueId: string
  venueName: string
  status: ReturnType<typeof sharingVenueStatus>
  sharingEnabled: boolean
  scopes: SharingScopes
  outgoing: VenueShareSummaryRow[]
  incoming: VenueShareSummaryRow[]
  incomingGrants: IncomingShareGrant[]
  audit: VenueShareAuditRow[]
}

function addCount(
  map: Map<string, { total: number; active: number }>,
  venueId: string,
  active: boolean,
): void {
  const current = map.get(venueId) ?? { total: 0, active: 0 }
  current.total += 1
  if (active) current.active += 1
  map.set(venueId, current)
}

/** Everything the Settings → SHARING page lists for one venue. */
export async function buildVenueShareSummary(venueId: string): Promise<VenueShareSummary> {
  const venue = await loadSharingVenue(venueId)
  if (!venue) throw new Error('VENUE NOT FOUND')
  const scopes = resolveSharingScopes(venue.sharingScopes)

  const [
    outStaff,
    inStaff,
    outProducts,
    inProducts,
    outRooms,
    inRooms,
    wooLinks,
    ivvyLinks,
    swiftPosLinks,
    locationLinks,
    ftpLinks,
    events,
    incomingGrantRows,
  ] = await Promise.all([
      // #421: STAFF share counts cover OPERATIONAL staff only — an ADMIN_ONLY
      // admin-access link is not a staff share.
      prisma.staffVenue.findMany({
        where: {
          deletedAt: null,
          venueId: { not: venueId },
          staff: { venueId, deletedAt: null, ...operationalStaffWhere() },
        },
        select: { venueId: true },
      }),
      prisma.staffVenue.findMany({
        where: {
          deletedAt: null,
          venueId,
          staff: { venueId: { not: venueId }, deletedAt: null, ...operationalStaffWhere() },
        },
        select: { staff: { select: { venueId: true } } },
      }),
      prisma.menuItemVenue.findMany({
        where: { deletedAt: null, menuItem: { venueId, deletedAt: null }, venueId: { not: venueId } },
        select: { venueId: true, isActive: true },
      }),
      prisma.menuItemVenue.findMany({
        where: {
          venueId,
          deletedAt: null,
          menuItem: { venueId: { not: venueId }, deletedAt: null },
        },
        select: { isActive: true, menuItem: { select: { venueId: true } } },
      }),
      prisma.areaVenue.findMany({
        where: { deletedAt: null, isOwner: false, area: { venueId, deletedAt: null }, venueId: { not: venueId } },
        select: { venueId: true, isActive: true },
      }),
      prisma.areaVenue.findMany({
        where: {
          venueId,
          deletedAt: null,
          isOwner: false,
          area: { venueId: { not: venueId }, deletedAt: null },
        },
        select: { isActive: true, area: { select: { venueId: true } } },
      }),
      prisma.venue.findMany({
        where: { deletedAt: null, sharedWooVenueId: venueId },
        select: { id: true },
      }),
      prisma.venue.findMany({
        where: { deletedAt: null, sharedIvvyVenueId: venueId },
        select: { id: true },
      }),
      prisma.venue.findMany({
        where: { deletedAt: null, sharedSwiftPosVenueId: venueId },
        select: { id: true },
      }),
      prisma.venue.findMany({
        where: { deletedAt: null, sharedLocationVenueId: venueId },
        select: { id: true },
      }),
      prisma.venue.findMany({
        where: { deletedAt: null, sharedFtpVenueId: venueId },
        select: { id: true },
      }),
      prisma.venueShareEvent.findMany({
        where: { OR: [{ sourceVenueId: venueId }, { targetVenueId: venueId }] },
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          sourceVenue: { select: { name: true } },
          targetVenue: { select: { name: true } },
        },
      }),
      // #455: recent incoming cross-venue GRANT events from their own query so
      // the mixed audit window cannot push them out of the call-out strip.
      prisma.venueShareEvent.findMany({
        where: {
          targetVenueId: venueId,
          sourceVenueId: { not: venueId },
          action: 'GRANT',
          scope: { in: [...SHARE_SCOPES] },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { sourceVenue: { select: { name: true } } },
      }),
    ])

  const outCounts = new Map<ShareScope, Map<string, { total: number; active: number }>>()
  const inCounts = new Map<ShareScope, Map<string, { total: number; active: number }>>()
  const bucket = (
    store: Map<ShareScope, Map<string, { total: number; active: number }>>,
    scope: ShareScope,
    otherVenueId: string,
  ) => {
    const map = store.get(scope) ?? new Map<string, { total: number; active: number }>()
    store.set(scope, map)
    return map
  }

  for (const row of outStaff) addCount(bucket(outCounts, 'STAFF', row.venueId), row.venueId, true)
  for (const row of inStaff) {
    const sourceId = row.staff.venueId
    addCount(bucket(inCounts, 'STAFF', sourceId), sourceId, true)
  }
  for (const row of outProducts) addCount(bucket(outCounts, 'PRODUCTS', row.venueId), row.venueId, row.isActive)
  for (const row of inProducts) {
    const sourceId = row.menuItem.venueId
    addCount(bucket(inCounts, 'PRODUCTS', sourceId), sourceId, row.isActive)
  }
  for (const row of outRooms) addCount(bucket(outCounts, 'ROOMS', row.venueId), row.venueId, row.isActive)
  for (const row of inRooms) {
    const sourceId = row.area.venueId
    addCount(bucket(inCounts, 'ROOMS', sourceId), sourceId, row.isActive)
  }
  for (const row of wooLinks) addCount(bucket(outCounts, 'WOO', row.id), row.id, true)
  for (const row of ivvyLinks) addCount(bucket(outCounts, 'IVVY', row.id), row.id, true)
  for (const row of swiftPosLinks) addCount(bucket(outCounts, 'SWIFTPOS', row.id), row.id, true)
  for (const row of locationLinks) addCount(bucket(outCounts, 'LOCATION', row.id), row.id, true)
  for (const row of ftpLinks) addCount(bucket(outCounts, 'FTP', row.id), row.id, true)
  if (venue.sharedWooVenueId) addCount(bucket(inCounts, 'WOO', venue.sharedWooVenueId), venue.sharedWooVenueId, true)
  if (venue.sharedIvvyVenueId) addCount(bucket(inCounts, 'IVVY', venue.sharedIvvyVenueId), venue.sharedIvvyVenueId, true)
  if (venue.sharedSwiftPosVenueId) {
    addCount(bucket(inCounts, 'SWIFTPOS', venue.sharedSwiftPosVenueId), venue.sharedSwiftPosVenueId, true)
  }
  if (venue.sharedLocationVenueId) {
    addCount(bucket(inCounts, 'LOCATION', venue.sharedLocationVenueId), venue.sharedLocationVenueId, true)
  }
  if (venue.sharedFtpVenueId) {
    addCount(bucket(inCounts, 'FTP', venue.sharedFtpVenueId), venue.sharedFtpVenueId, true)
  }

  const involvedVenueIds = new Set<string>()
  for (const map of [...outCounts.values(), ...inCounts.values()]) {
    for (const id of map.keys()) involvedVenueIds.add(id)
  }
  const venues = involvedVenueIds.size
    ? await prisma.venue.findMany({ where: { id: { in: [...involvedVenueIds] } }, select: SHARING_VENUE_SELECT })
    : []
  const venueById = new Map(venues.map((row) => [row.id, row as SharingVenueRow]))

  const lastEventByKey = new Map<string, (typeof events)[number]>()
  for (const event of events) {
    const key = `${event.scope}|${event.sourceVenueId}|${event.targetVenueId}`
    if (!lastEventByKey.has(key)) lastEventByKey.set(key, event)
  }

  const sourceStatusFor = (sourceVenueId: string) => sharingVenueStatus(venueById.get(sourceVenueId))
  const statusForScope = (status: ReturnType<typeof sharingVenueStatus>, scopeOn: boolean, activeCount: number, total: number) => {
    if (status === 'DELETED') return 'SOURCE_DELETED' as const
    if (status === 'INACTIVE') return 'SOURCE_INACTIVE' as const
    if (status === 'DISABLED') return 'SOURCE_DISABLED' as const
    if (!scopeOn) return 'SCOPE_OFF' as const
    if (total > 0 && activeCount === 0) return 'MUTED' as const
    return 'ACTIVE' as const
  }

  const rowsFor = (store: Map<ShareScope, Map<string, { total: number; active: number }>>, direction: 'OUTGOING' | 'INCOMING') =>
    [...store.entries()].flatMap(([scope, map]) =>
      [...map.entries()].map(([otherVenueId, counts]) => {
        const other = venueById.get(otherVenueId)
        const sourceVenueId = direction === 'OUTGOING' ? venueId : otherVenueId
        const targetVenueId = direction === 'OUTGOING' ? otherVenueId : venueId
        const sourceStatus = direction === 'OUTGOING'
          ? sharingVenueStatus(venue)
          : sourceStatusFor(otherVenueId)
        const scopeOn = direction === 'OUTGOING'
          ? venueSharesScope(venue, scope)
          : venueSharesScope(other, scope)
        const event = lastEventByKey.get(`${scope}|${sourceVenueId}|${targetVenueId}`)
        return {
          direction,
          scope,
          venueId: otherVenueId,
          venueName: other?.name ?? otherVenueId,
          itemCount: counts.total,
          activeCount: counts.active,
          status: statusForScope(sourceStatus, scopeOn, counts.active, counts.total),
          lastAction: event?.action ?? null,
          lastActionAt: event?.createdAt.toISOString() ?? null,
          lastActorName: event?.actorName ?? null,
        } satisfies VenueShareSummaryRow
      }),
    )

  const scopeOrder = new Map(
    ['STAFF', 'PRODUCTS', 'ROOMS', 'WOO', 'IVVY', 'SWIFTPOS', 'LOCATION', 'FTP'].map((scope, i) => [scope, i]),
  )
  const sortRows = (a: VenueShareSummaryRow, b: VenueShareSummaryRow) =>
    (scopeOrder.get(a.scope) ?? 99) - (scopeOrder.get(b.scope) ?? 99) ||
    a.venueName.localeCompare(b.venueName)

  const audit: VenueShareAuditRow[] = events.slice(0, 50).map((event) => ({
    id: event.id,
    scope: event.scope,
    action: event.action,
    sourceVenueId: event.sourceVenueId,
    sourceVenueName: event.sourceVenue.name,
    targetVenueId: event.targetVenueId,
    targetVenueName: event.targetVenue.name,
    itemCount: event.itemCount,
    reason: event.reason,
    actorName: event.actorName,
    createdAt: event.createdAt.toISOString(),
  }))

  return {
    venueId,
    venueName: venue.name,
    status: sharingVenueStatus(venue),
    sharingEnabled: venue.sharingEnabled,
    scopes,
    outgoing: rowsFor(outCounts, 'OUTGOING').sort(sortRows),
    incoming: rowsFor(inCounts, 'INCOMING').sort(sortRows),
    incomingGrants: incomingGrantEvents(incomingGrantRows, venueId),
    audit,
  }
}

export type VenueShareAction = 'REVOKE' | 'MUTE' | 'UNMUTE'

export type VenueShareActionResult =
  | { ok: true; action: VenueShareAction; scope: ShareScope; itemCount: number }
  | { ok: false; status: number; error: string }

/**
 * Soft revoke (outgoing) or mute/unmute (incoming) one scope for one pair of
 * venues. Nothing is hard-deleted; re-sharing revives the same rows.
 */
export async function applyVenueShareAction(args: {
  session: SessionLike
  venueId: string
  direction: 'OUTGOING' | 'INCOMING'
  scope: ShareScope
  otherVenueId: string
  action: VenueShareAction
  reason?: string | null
  /**
   * Narrow a PRODUCTS action to specific products (#351). Omitted = every
   * product shared with the other venue (the Settings → SHARING behaviour);
   * supplied = only those rows, so editing one product's share list cannot
   * revoke the rest of the venue's shares.
   */
  menuItemIds?: readonly string[]
}): Promise<VenueShareActionResult> {
  const { session, venueId, direction, scope, otherVenueId, action } = args
  if (!session) return { ok: false, status: 401, error: 'Unauthorized' }
  if (!otherVenueId || otherVenueId === venueId) {
    return { ok: false, status: 422, error: 'A DIFFERENT VENUE IS REQUIRED' }
  }

  // The ACTING venue is the anchor and the only venue the session must hold.
  // `POST /api/admin/venue-shares` already resolves it through
  // `requireScopedVenueId` (a MANAGER is locked to their own venue, an ADMIN
  // must be able to access it); keep asserting it as defence in depth. The
  // OTHER venue is deliberately NOT in `availableVenueIds` (#350): a receiving
  // manager mutes/detaches on their own page, and a source manager may revoke
  // towards a venue they can no longer see. A sharing relationship is not a
  // venue assignment (`auth.ts` builds `availableVenueIds` from the home venue
  // plus live `StaffVenue` rows). Every write below is anchored to `venueId`
  // (OUTGOING = source, INCOMING = target), so nothing can reach a third venue;
  // the other venue only has to exist and be live. An INACTIVE target stays
  // revocable — revoke is cleanup. Grants keep the both-venues rule: do NOT
  // copy this relaxed check into `validateProductShareTargets`.
  const accessible = getAccessibleVenueIds(session)
  if (!accessible.includes(venueId)) {
    return { ok: false, status: 403, error: 'VENUE NOT AVAILABLE TO THIS SESSION' }
  }

  const sourceVenueId = direction === 'OUTGOING' ? venueId : otherVenueId
  const targetVenueId = direction === 'OUTGOING' ? otherVenueId : venueId
  const source = await loadSharingVenue(sourceVenueId)
  const target = await loadSharingVenue(targetVenueId)
  if (!source || !target || source.deletedAt || target.deletedAt) {
    return { ok: false, status: 404, error: 'VENUE NOT FOUND' }
  }

  // Outgoing shares are revoked, never muted: the action set is symmetric —
  // OUTGOING has REVOKE only; MUTE/UNMUTE belong to the receiving venue. The
  // UI never sends an outgoing mute.
  if (direction === 'OUTGOING' && action !== 'REVOKE') {
    return { ok: false, status: 422, error: 'OUTGOING SHARES ARE REVOKED, NOT MUTED' }
  }
  // Incoming semantics are explicit (#322 review): STAFF is removed (a share is
  // access, not a mute) and WOO/IVVY are detached. Only PRODUCTS/ROOMS support
  // mute/unmute. Revoke never needs the source scope to be on — it is cleanup.
  if (direction === 'INCOMING') {
    if (
      scope === 'STAFF' ||
      scope === 'WOO' ||
      scope === 'IVVY' ||
      scope === 'SWIFTPOS' ||
      scope === 'LOCATION' ||
      scope === 'FTP'
    ) {
      if (action !== 'REVOKE') {
        return { ok: false, status: 422, error: `${scope} SHARES ARE REMOVED, NOT MUTED` }
      }
    } else if (action === 'REVOKE') {
      return { ok: false, status: 422, error: 'USE MUTE FOR AN INCOMING PRODUCT/ROOM SHARE' }
    }
  }

  const now = new Date()
  let itemCount = 0

  const run = async () => {
    if (scope === 'STAFF') {
      // Staff shares cannot be muted separately from revoked: access is the
      // share. REMOVE clears the extra-venue assignment; re-sharing in the
      // staff editor revives the row.
      if (action === 'REVOKE') {
        // #421: only operational staff shares are revoked; an ADMIN_ONLY link
        // is admin access and must survive a sharing revoke.
        const result = await prisma.staffVenue.updateMany({
          where: {
            venueId: targetVenueId,
            deletedAt: null,
            staff: { venueId: sourceVenueId, deletedAt: null, ...operationalStaffWhere() },
          },
          data: { deletedAt: now },
        })
        itemCount = result.count
      }
      return
    }

    if (scope === 'PRODUCTS') {
      const where = {
        venueId: targetVenueId,
        deletedAt: null,
        menuItem: { venueId: sourceVenueId, deletedAt: null },
        ...(args.menuItemIds !== undefined
          ? { menuItemId: { in: [...args.menuItemIds] } }
          : {}),
      }
      if (action === 'REVOKE') {
        const result = await prisma.menuItemVenue.updateMany({
          where,
          data: { deletedAt: now, isActive: false },
        })
        itemCount = result.count
      } else if (action === 'MUTE') {
        const result = await prisma.menuItemVenue.updateMany({ where, data: { isActive: false } })
        itemCount = result.count
      } else {
        const result = await prisma.menuItemVenue.updateMany({ where, data: { isActive: true } })
        itemCount = result.count
      }
      return
    }

    if (scope === 'ROOMS') {
      const where = {
        venueId: targetVenueId,
        isOwner: false,
        deletedAt: null,
        area: { venueId: sourceVenueId, deletedAt: null },
      }
      if (action === 'REVOKE') {
        const result = await prisma.areaVenue.updateMany({
          where,
          data: { deletedAt: now, isActive: false },
        })
        itemCount = result.count
      } else if (action === 'MUTE') {
        const result = await prisma.areaVenue.updateMany({ where, data: { isActive: false } })
        itemCount = result.count
      } else {
        const result = await prisma.areaVenue.updateMany({ where, data: { isActive: true } })
        itemCount = result.count
      }
      return
    }

    // WOO / IVVY / SWIFTPOS / LOCATION / FTP are a single link on the receiving
    // venue; revoke (source side) and detach (receiver side) both clear it.
    // FTP never deletes the receiver's own legacy rows — clearing the pointer
    // simply lets its own configuration resume.
    const field =
      scope === 'WOO'
        ? 'sharedWooVenueId'
        : scope === 'IVVY'
          ? 'sharedIvvyVenueId'
          : scope === 'SWIFTPOS'
            ? 'sharedSwiftPosVenueId'
            : scope === 'FTP'
              ? 'sharedFtpVenueId'
              : 'sharedLocationVenueId'
    const linkedToSource =
      scope === 'WOO'
        ? target.sharedWooVenueId === sourceVenueId
        : scope === 'IVVY'
          ? target.sharedIvvyVenueId === sourceVenueId
          : scope === 'SWIFTPOS'
            ? target.sharedSwiftPosVenueId === sourceVenueId
            : scope === 'FTP'
              ? target.sharedFtpVenueId === sourceVenueId
              : target.sharedLocationVenueId === sourceVenueId
    if (action === 'UNMUTE') {
      itemCount = linkedToSource ? 1 : 0
      return
    }
    if (linkedToSource) {
      const result = await prisma.venue.updateMany({
        where: { id: targetVenueId, [field]: sourceVenueId },
        data:
          scope === 'LOCATION'
            ? ({ [field]: null, weatherLastFetchedAt: null } as Record<string, unknown>)
            : scope === 'SWIFTPOS'
              ? ({
                  [field]: null,
                  swiftPosLastCheckAt: null,
                  swiftPosLastCheckOk: null,
                  swiftPosLastCheck: Prisma.DbNull,
                } as Record<string, unknown>)
              : { [field]: null },
      })
      itemCount = result.count
      if (scope === 'LOCATION' && result.count > 0) {
        // The receiver's cached forecast belongs to the old (shared) point.
        await prisma.weatherCache
          .updateMany({
            where: { venueId: targetVenueId, deletedAt: null },
            data: { deletedAt: now },
          })
          .catch(() => undefined)
      }
    }
  }

  await run()
  if (itemCount === 0) {
    // A repeated revoke is a no-op, not an error — the audit already records
    // the original action and nothing changed.
    if (action === 'REVOKE') return { ok: true, action, scope, itemCount: 0 }
    return { ok: false, status: 409, error: `NO LIVE ${scope} SHARE WITH ${(direction === 'OUTGOING' ? target : source).name}` }
  }

  await recordVenueShareEvent({
    sourceVenueId,
    targetVenueId,
    scope,
    action,
    itemCount,
    reason: args.reason ?? null,
    session,
  })

  return { ok: true, action, scope, itemCount }
}
