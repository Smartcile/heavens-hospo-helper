// Room clash detection (#306) — the DB half.
//
// Detection is a batched, family-scoped read: live IVVY calendar rows for a
// venue, the room families those rows anchor, live local bookings/BEOs, and the
// existing clash rows. One scan writes an OPEN row per pair, keeps an
// acknowledgement only while the pair signature is unchanged, revives a
// previously resolved row on a re-clash, and resolves only pairs for a dataset
// fetched cleanly this run. It never touches a Booking, Event or CalendarEvent.
//
// Time passing is NOT a resolution. A past clash stays OPEN until an ADMIN
// acknowledges it (ACK on a past row resolves it with ACKNOWLEDGED_PAST) or the
// conflict genuinely disappears (local record gone/excluded, iVvy row swept,
// room no longer in the family, windows no longer overlap).

import { prisma } from '@hospo-ops/db'
import type { AreaLinkRow } from '@/lib/area-combinations'
import {
  calendarEventRange,
  formatWallClock,
  wallClockDateKey,
} from '@/lib/room-occupancy'
import { wallClockNow } from '@/lib/staff-events'
import {
  bookingEffectiveAreaId,
  buildAreaFamilies,
  buildClashPairs,
  clashKindFromUid,
  eventEffectiveAreaId,
  isClashLocalCandidate,
  localClashRange,
  overlapWindow,
  type ClashBookingRow,
  type ClashEventRow,
  type ClashIvvyRow,
  type RoomClashKind,
  type RoomClashLocalKind,
  type RoomClashWidget,
  type RoomClashWidgetItem,
} from '@/lib/room-clashes'

const OPEN = 'OPEN' as const
const RESOLVED = 'RESOLVED' as const
const IVVY_SOURCE = 'IVVY' as const

export interface ScanRoomClashesOptions {
  reliableKinds: RoomClashKind[]
  now?: Date
}

export interface ScanRoomClashesResult {
  open: number
  created: number
  resolved: number
}

export interface ListRoomClashesOptions {
  now?: Date
  /** Venues the viewer may open; a local record owned elsewhere renders read-only. */
  accessibleVenueIds?: string[]
}

interface FamilyLookup {
  families: Map<string, AreaLinkRow[]>
  areaNames: Map<string, string>
}

function unique(values: Array<string | null | undefined>): string[] {
  return Array.from(new Set(values.filter((v): v is string => !!v)))
}

function rowKey(row: { ivvyEventId: string; localKind: RoomClashLocalKind; localId: string }): string {
  return `${row.ivvyEventId}|${row.localKind}|${row.localId}`
}

function pairKey(pair: { ivvyEventId: string; localKind: RoomClashLocalKind; localId: string }): string {
  return rowKey(pair)
}

async function loadFamilies(areaIds: string[]): Promise<FamilyLookup> {
  if (areaIds.length === 0) return { families: new Map(), areaNames: new Map() }
  const [areas, links] = await Promise.all([
    prisma.area.findMany({
      where: { id: { in: areaIds } },
      select: { id: true, name: true, deletedAt: true },
    }),
    prisma.areaCombinationItem.findMany({
      where: {
        deletedAt: null,
        OR: [{ combinationAreaId: { in: areaIds } }, { componentAreaId: { in: areaIds } }],
      },
      select: {
        combinationAreaId: true,
        componentAreaId: true,
        deletedAt: true,
        combinationArea: { select: { id: true, name: true, deletedAt: true } },
        componentArea: { select: { id: true, name: true, deletedAt: true } },
      },
    }),
  ])
  const allAreas = new Map<string, { id: string; name: string; deletedAt: Date | null }>()
  for (const area of areas) allAreas.set(area.id, area)
  for (const link of links) {
    allAreas.set(link.combinationArea.id, link.combinationArea)
    allAreas.set(link.componentArea.id, link.componentArea)
  }
  const families = buildAreaFamilies([...allAreas.values()], links)
  const areaNames = new Map<string, string>()
  for (const area of allAreas.values()) {
    if (!area.deletedAt) areaNames.set(area.id, area.name)
  }
  return { families, areaNames }
}

function isReliable(kind: RoomClashKind | null, reliableKinds: RoomClashKind[]): kind is RoomClashKind {
  return kind !== null && reliableKinds.includes(kind)
}

function ivvyRowFromDb(row: {
  id: string
  uid: string
  title: string
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
  areaId: string | null
}): ClashIvvyRow {
  return row
}

function bookingFromDb(row: {
  id: string
  contactName: string
  date: Date
  startTime: string
  endTime: string
  status: string
  areaId: string | null
  venueId: string
  seatingSetup?: { areaId: string | null; deletedAt: Date | null } | null
  service?: { tablePlanSetup?: { areaId: string | null; deletedAt: Date | null } | null } | null
}): ClashBookingRow {
  return row
}

/**
 * A Booking stores only `seatingSetupId` (no relation), so the effective room
 * fallback needs one batched setup read.
 */
async function seatingSetupsById(ids: Array<string | null>): Promise<
  Map<string, { areaId: string | null; deletedAt: Date | null }>
> {
  const setupIds = unique(ids)
  if (setupIds.length === 0) return new Map()
  const setups = await prisma.floorPlanSetup.findMany({
    where: { id: { in: setupIds } },
    select: { id: true, areaId: true, deletedAt: true },
  })
  return new Map(setups.map((setup) => [setup.id, setup] as const))
}

function eventFromDb(row: {
  id: string
  name: string
  eventDate: Date
  startTime: string | null
  endTime: string | null
  status: string
  areaId: string | null
  venueId: string
  bookingId: string | null
  ivvyBookingId: number | null
  setup?: { areaId: string | null; deletedAt: Date | null } | null
}): ClashEventRow {
  return row
}

/** Resolve why a current pair disappeared — never PAST. */
function resolutionReason(input: {
  row: { ivvyEventId: string; localKind: RoomClashLocalKind; localId: string }
  ivvyById: Map<string, ClashIvvyRow>
  bookingById: Map<string, ClashBookingRow>
  eventById: Map<string, ClashEventRow>
}): string {
  const ivvy = input.ivvyById.get(input.row.ivvyEventId)
  if (!ivvy || !ivvy.areaId) return 'IVVY_GONE'
  const local =
    input.row.localKind === 'BOOKING'
      ? input.bookingById.get(input.row.localId)
      : input.eventById.get(input.row.localId)
  if (!local) return 'LOCAL_GONE'
  if (!isClashLocalCandidate(input.row.localKind, local)) return 'LOCAL_EXCLUDED'
  // The live records remain but no longer pair: one side moved room/time out of
  // the family. Time passing is deliberately not a reason.
  return 'NO_OVERLAP'
}

/**
 * Full detection scan after a sync (or from RESCAN). `reliableKinds` gates both
 * creation and resolution: a dataset that failed to fetch leaves its existing
 * rows untouched.
 */
export async function scanRoomClashes(
  venueId: string,
  options: ScanRoomClashesOptions,
): Promise<ScanRoomClashesResult> {
  const now = options.now ?? new Date()
  const reliableKinds = options.reliableKinds

  const [ivvyRaw, existing] = await Promise.all([
    prisma.calendarEvent.findMany({
      where: { venueId, deletedAt: null, source: IVVY_SOURCE, areaId: { not: null } },
      select: {
        id: true,
        uid: true,
        title: true,
        startsAt: true,
        endsAt: true,
        allDay: true,
        areaId: true,
      },
    }),
    prisma.roomClash.findMany({ where: { venueId } }),
  ])

  const unreliableOpen = existing.filter(
    (row) => row.status === OPEN && !row.deletedAt && !isReliable(row.ivvyKind as RoomClashKind, reliableKinds),
  ).length

  if (reliableKinds.length === 0) {
    return {
      open: existing.filter((row) => row.status === OPEN && !row.deletedAt).length,
      created: 0,
      resolved: 0,
    }
  }

  const ivvyRows = ivvyRaw
    .map((row) => ivvyRowFromDb(row))
    .filter((row) => isReliable(clashKindFromUid(row.uid), reliableKinds))
  const ivvyById = new Map(
    ivvyRaw.map((row) => [row.id, ivvyRowFromDb(row)] as const),
  )
  const areaIds = unique(ivvyRows.map((row) => row.areaId))
  const { families } = await loadFamilies(areaIds)
  const familyAreaIds = unique([...families.values()].flat().map((room) => room.id))

  let bookings: ClashBookingRow[] = []
  let events: ClashEventRow[] = []
  if (ivvyRows.length > 0 && familyAreaIds.length > 0) {
    const ranges = ivvyRows.map((row) => calendarEventRange(row))
    const minDay = new Date(`${wallClockDateKey(Math.min(...ranges.map((r) => r.startMs)))}T00:00:00.000Z`)
    const maxDay = new Date(
      `${wallClockDateKey(Math.max(...ranges.map((r) => r.endMs)) - 1)}T00:00:00.000Z`,
    )
    // A local row dated the PREVIOUS day can still roll overnight into the
    // first iVvy day (Sat 22:00→01:00 vs a Sunday 00:00 session). Mirror #305's
    // candidate window: start one day early. @db.Date arithmetic is date-only.
    const candidateStartDay = new Date(minDay.getTime() - 86_400_000)
    const [bookingRows, eventRows] = await Promise.all([
      prisma.booking.findMany({
        where: {
          deletedAt: null,
          date: { gte: candidateStartDay, lte: maxDay },
          OR: [
            { areaId: { in: familyAreaIds } },
            { seatingSetupId: { not: null } },
            { service: { tablePlanSetup: { deletedAt: null, areaId: { in: familyAreaIds } } } },
          ],
        },
        select: {
          id: true,
          contactName: true,
          date: true,
          startTime: true,
          endTime: true,
          status: true,
          areaId: true,
          venueId: true,
          seatingSetupId: true,
          service: { select: { tablePlanSetup: { select: { areaId: true, deletedAt: true } } } },
        },
      }),
      prisma.event.findMany({
        where: {
          deletedAt: null,
          eventDate: { gte: candidateStartDay, lte: maxDay },
          OR: [
            { areaId: { in: familyAreaIds } },
            { areaId: null, setup: { deletedAt: null, areaId: { in: familyAreaIds } } },
          ],
        },
        select: {
          id: true,
          name: true,
          eventDate: true,
          startTime: true,
          endTime: true,
          status: true,
          areaId: true,
          venueId: true,
          bookingId: true,
          ivvyBookingId: true,
          setup: { select: { areaId: true, deletedAt: true } },
        },
      }),
    ])
    const setupById = await seatingSetupsById(bookingRows.map((row) => row.seatingSetupId))
    bookings = bookingRows.map((row) =>
      bookingFromDb({
        ...row,
        seatingSetup: row.seatingSetupId
          ? setupById.get(row.seatingSetupId) ?? null
          : null,
      }),
    )
    events = eventRows.map((row) => eventFromDb(row))
  }
  const pairs = buildClashPairs({
    ivvyEvents: ivvyRows,
    bookings,
    events,
    families,
  })
  const pairKeys = new Set(pairs.map((pair) => pairKey(pair)))
  const existingByKey = new Map(existing.map((row) => [rowKey(row), row] as const))
  const bookingById = new Map(bookings.map((row) => [row.id, row] as const))
  const eventById = new Map(events.map((row) => [row.id, row] as const))

  let created = 0
  let resolved = 0
  let suppressedPast = 0

  await prisma.$transaction(async (tx) => {
    for (const pair of pairs) {
      const current = existingByKey.get(pairKey(pair))
      const snapshot = {
        ivvyKind: pair.ivvyKind,
        ivvyBookingId: pair.ivvyBookingId,
        localVenueId: pair.localVenueId,
        ivvyAreaId: pair.ivvyAreaId,
        localAreaId: pair.localAreaId,
        startsAt: pair.startsAt,
        endsAt: pair.endsAt,
        signature: pair.signature,
      }
      if (!current) {
        created++
        try {
          await tx.roomClash.create({
            data: {
              venueId,
              ivvyEventId: pair.ivvyEventId,
              localKind: pair.localKind,
              localId: pair.localId,
              ...snapshot,
              status: OPEN,
              detectedAt: now,
              lastSeenAt: now,
            },
          })
        } catch (e) {
          if ((e as { code?: string })?.code !== 'P2002') throw e
          await tx.roomClash.update({
            where: {
              venueId_ivvyEventId_localKind_localId: {
                venueId,
                ivvyEventId: pair.ivvyEventId,
                localKind: pair.localKind,
                localId: pair.localId,
              },
            },
            data: { lastSeenAt: now, deletedAt: null },
          })
        }
        continue
      }
      if (
        current.status === RESOLVED &&
        current.resolution === 'ACKNOWLEDGED_PAST' &&
        current.signature === pair.signature &&
        !current.deletedAt
      ) {
        // A past clash acknowledged by an admin is closed for good while the
        // compared facts are unchanged. Time passing alone never reopened it;
        // a re-sync/scan must not resurrect it. Keep the audit row.
        suppressedPast++
        await tx.roomClash.update({
          where: { id: current.id },
          data: { lastSeenAt: now },
        })
        continue
      }
      if (current.status !== OPEN || current.deletedAt || current.signature !== pair.signature) {
        created++
        await tx.roomClash.update({
          where: { id: current.id },
          data: {
            ...snapshot,
            status: OPEN,
            detectedAt: now,
            lastSeenAt: now,
            acknowledgedAt: null,
            acknowledgedById: null,
            acknowledgedByName: null,
            resolvedAt: null,
            resolution: null,
            deletedAt: null,
          },
        })
        continue
      }
      await tx.roomClash.update({
        where: { id: current.id },
        data: { lastSeenAt: now, deletedAt: null },
      })
    }

    for (const row of existing) {
      if (row.status !== OPEN || row.deletedAt) continue
      if (!isReliable(row.ivvyKind as RoomClashKind, reliableKinds)) continue
      if (pairKeys.has(rowKey(row))) continue
      resolved++
      await tx.roomClash.update({
        where: { id: row.id },
        data: {
          status: RESOLVED,
          resolvedAt: now,
          resolution: resolutionReason({
            row,
            ivvyById,
            bookingById,
            eventById,
          }),
        },
      })
    }
  })

  return { open: pairs.length - suppressedPast + unreliableOpen, created, resolved }
}

interface LiveClashContext {
  ivvyById: Map<string, ClashIvvyRow>
  bookingById: Map<
    string,
    ClashBookingRow & { deletedAt: Date | null; venue: { name: string } | null }
  >
  eventById: Map<string, ClashEventRow & { deletedAt: Date | null; venue: { name: string } | null }>
  families: Map<string, AreaLinkRow[]>
  areaNames: Map<string, string>
}

async function loadLiveClashContext(rows: Array<{
  ivvyEventId: string
  localKind: RoomClashLocalKind
  localId: string
}>): Promise<LiveClashContext> {
  const bookingIds = unique(rows.filter((r) => r.localKind === 'BOOKING').map((r) => r.localId))
  const eventIds = unique(rows.filter((r) => r.localKind === 'EVENT').map((r) => r.localId))
  const [ivvyRaw, bookingRows, eventRows] = await Promise.all([
    prisma.calendarEvent.findMany({
      where: { id: { in: unique(rows.map((r) => r.ivvyEventId)) } },
      select: {
        id: true,
        uid: true,
        title: true,
        startsAt: true,
        endsAt: true,
        allDay: true,
        areaId: true,
        source: true,
        deletedAt: true,
        area: { select: { id: true, name: true } },
      },
    }),
    prisma.booking.findMany({
      where: { id: { in: bookingIds } },
      select: {
        id: true,
        contactName: true,
        date: true,
        startTime: true,
        endTime: true,
        status: true,
        areaId: true,
        venueId: true,
        deletedAt: true,
        seatingSetupId: true,
        service: { select: { tablePlanSetup: { select: { areaId: true, deletedAt: true } } } },
        venue: { select: { name: true } },
      },
    }),
    prisma.event.findMany({
      where: { id: { in: eventIds } },
      select: {
        id: true,
        name: true,
        eventDate: true,
        startTime: true,
        endTime: true,
        status: true,
        areaId: true,
        venueId: true,
        bookingId: true,
        ivvyBookingId: true,
        deletedAt: true,
        setup: { select: { areaId: true, deletedAt: true } },
        venue: { select: { name: true } },
      },
    }),
  ])

  const liveIvvy = ivvyRaw.filter(
    (row) => row.source === IVVY_SOURCE && !row.deletedAt && row.areaId,
  )
  const areaIds = unique(liveIvvy.map((row) => row.areaId))
  const [familiesLookup, setupById] = await Promise.all([
    loadFamilies(areaIds),
    seatingSetupsById(bookingRows.map((row) => row.seatingSetupId)),
  ])
  const { families, areaNames } = familiesLookup

  const ivvyById = new Map<string, ClashIvvyRow>()
  for (const row of liveIvvy) ivvyById.set(row.id, ivvyRowFromDb(row))

  const bookingById = new Map<
    string,
    ClashBookingRow & { deletedAt: Date | null; venue: { name: string } | null }
  >()
  for (const row of bookingRows) {
    bookingById.set(row.id, {
      ...bookingFromDb({
        ...row,
        seatingSetup: row.seatingSetupId
          ? setupById.get(row.seatingSetupId) ?? null
          : null,
      }),
      deletedAt: row.deletedAt,
      venue: row.venue,
    })
  }
  const eventById = new Map<
    string,
    ClashEventRow & { deletedAt: Date | null; venue: { name: string } | null }
  >()
  for (const row of eventRows) {
    eventById.set(row.id, { ...eventFromDb(row), deletedAt: row.deletedAt, venue: row.venue })
  }
  return { ivvyById, bookingById, eventById, families, areaNames }
}

/**
 * The dashboard payload. Revalidates only OPEN rows (no full scan): a local fix
 * clears the alert without waiting for the next sync. Past rows stay visible.
 */
export async function listRoomClashes(
  venueId: string,
  options: ListRoomClashesOptions = {},
): Promise<RoomClashWidget> {
  const now = options.now ?? new Date()
  const accessible = new Set(options.accessibleVenueIds ?? [venueId])

  const rows = await prisma.roomClash.findMany({
    where: { venueId, status: OPEN, deletedAt: null },
    select: {
      id: true,
      ivvyEventId: true,
      ivvyKind: true,
      localKind: true,
      localId: true,
      localVenueId: true,
      ivvyAreaId: true,
      localAreaId: true,
      detectedAt: true,
      acknowledgedAt: true,
    },
  })
  if (rows.length === 0) {
    return { count: 0, unacknowledged: 0, truncated: false, items: [] }
  }

  const context = await loadLiveClashContext(rows)
  const keep: Array<{
    row: (typeof rows)[number]
    ivvy: ClashIvvyRow
    local: ClashBookingRow | ClashEventRow
    localVenueName: string | null
    localAreaId: string
  }> = []

  for (const row of rows) {
    const ivvy = context.ivvyById.get(row.ivvyEventId)
    if (!ivvy || !ivvy.areaId) {
      await prisma.roomClash.updateMany({
        where: { id: row.id, status: OPEN },
        data: { status: RESOLVED, resolvedAt: now, resolution: 'IVVY_GONE' },
      })
      continue
    }
    const local =
      row.localKind === 'BOOKING'
        ? context.bookingById.get(row.localId)
        : context.eventById.get(row.localId)
    if (!local || local.deletedAt) {
      await prisma.roomClash.updateMany({
        where: { id: row.id, status: OPEN },
        data: { status: RESOLVED, resolvedAt: now, resolution: 'LOCAL_GONE' },
      })
      continue
    }
    if (!isClashLocalCandidate(row.localKind, local)) {
      await prisma.roomClash.updateMany({
        where: { id: row.id, status: OPEN },
        data: { status: RESOLVED, resolvedAt: now, resolution: 'LOCAL_EXCLUDED' },
      })
      continue
    }
    const localAreaId =
      row.localKind === 'BOOKING'
        ? bookingEffectiveAreaId(local as ClashBookingRow)
        : eventEffectiveAreaId(local as ClashEventRow)
    const family = context.families.get(ivvy.areaId)
    if (!localAreaId || !family?.some((room) => room.id === localAreaId)) {
      await prisma.roomClash.updateMany({
        where: { id: row.id, status: OPEN },
        data: { status: RESOLVED, resolvedAt: now, resolution: 'NO_OVERLAP' },
      })
      continue
    }
    if (!overlapWindow(ivvy, row.localKind, local)) {
      await prisma.roomClash.updateMany({
        where: { id: row.id, status: OPEN },
        data: { status: RESOLVED, resolvedAt: now, resolution: 'NO_OVERLAP' },
      })
      continue
    }
    keep.push({
      row,
      ivvy,
      local,
      localVenueName: (local as { venue?: { name: string } | null }).venue?.name ?? null,
      localAreaId,
    })
  }

  const items: Array<{ sortStart: number; item: RoomClashWidgetItem }> = keep.map((entry) => {
    const ivvyRange = calendarEventRange(entry.ivvy)
    const localRange = localClashRange(entry.row.localKind, entry.local)
    const ivvyAreaName = entry.ivvy.areaId
      ? context.areaNames.get(entry.ivvy.areaId) ?? null
      : null
    const localAreaName = context.areaNames.get(entry.localAreaId) ?? null
    const booking = entry.row.localKind === 'BOOKING' ? (entry.local as ClashBookingRow) : null
    const localAllDay =
      entry.row.localKind === 'EVENT'
        ? !(entry.local as ClashEventRow).startTime && !(entry.local as ClashEventRow).endTime
        : false
    const localVenueId =
      (entry.local as { venueId?: string | null }).venueId ?? entry.row.localVenueId
    const canOpenLocal = !localVenueId || accessible.has(localVenueId)
    const localStartDay = wallClockDateKey(localRange.startMs)
    return {
      sortStart: ivvyRange.startMs,
      item: {
        id: entry.row.id,
        roomName: ivvyAreaName ?? localAreaName ?? 'ROOM',
        ivvy: {
          title: entry.ivvy.title,
          startsAt: formatWallClock(ivvyRange.startMs),
          endsAt: formatWallClock(ivvyRange.endMs),
          allDay: entry.ivvy.allDay,
          areaName: ivvyAreaName,
          href: `/admin/calendar?month=${localStartDay.slice(0, 7)}&day=${wallClockDateKey(ivvyRange.startMs)}`,
        },
        local: {
          kind: entry.row.localKind,
          title: booking ? booking.contactName : (entry.local as ClashEventRow).name,
          startsAt: formatWallClock(localRange.startMs),
          endsAt: formatWallClock(localRange.endMs),
          allDay: localAllDay,
          areaName: localAreaName,
          venueName: entry.localVenueName,
          canOpen: canOpenLocal,
          href: booking
            ? `/admin/ops?tab=bookings&date=${wallClockDateKey(localRange.startMs)}`
            : `/admin/events?tab=events&event=${entry.row.localId}`,
        },
        detectedAt: entry.row.detectedAt.toISOString(),
        acknowledgedAt: entry.row.acknowledgedAt ? entry.row.acknowledgedAt.toISOString() : null,
      },
    }
  })

  items.sort(
    (a, b) =>
      Number(a.item.acknowledgedAt !== null) - Number(b.item.acknowledgedAt !== null) ||
      a.sortStart - b.sortStart ||
      a.item.id.localeCompare(b.item.id),
  )

  const openCount = items.length
  return {
    count: openCount,
    unacknowledged: items.filter((entry) => entry.item.acknowledgedAt === null).length,
    truncated: openCount > 50,
    items: items.slice(0, 50).map((entry) => entry.item),
  }
}

export type RoomClashAckAction = 'ACK' | 'UNACK'

export interface RoomClashActor {
  id?: string | null
  name?: string | null
}

export type AcknowledgeRoomClashResult =
  | {
      ok: true
      action: RoomClashAckAction
      resolvedPast: boolean
      clash: {
        id: string
        status: string
        acknowledgedAt: Date | null
        acknowledgedById: string | null
        acknowledgedByName: string | null
        resolvedAt: Date | null
        resolution: string | null
      }
    }
  | { ok: false; reason: 'NOT_FOUND' | 'RESOLVED' }

/**
 * ACK is a stamp on a live/future clash; on a past clash it resolves with
 * ACKNOWLEDGED_PAST (the row is retained for history). UNACK clears the stamp
 * on an OPEN row. A resolved row is a 409.
 */
export async function acknowledgeRoomClash(
  venueId: string,
  id: string,
  action: RoomClashAckAction,
  actor: RoomClashActor = {},
  now = new Date(),
): Promise<AcknowledgeRoomClashResult> {
  const row = await prisma.roomClash.findFirst({
    where: { id, venueId, deletedAt: null },
    select: {
      id: true,
      status: true,
      startsAt: true,
      endsAt: true,
    },
  })
  if (!row) return { ok: false, reason: 'NOT_FOUND' }
  if (row.status === RESOLVED) return { ok: false, reason: 'RESOLVED' }

  if (action === 'UNACK') {
    const updated = await prisma.roomClash.updateMany({
      where: { id, venueId, status: OPEN },
      data: {
        acknowledgedAt: null,
        acknowledgedById: null,
        acknowledgedByName: null,
      },
    })
    if (updated.count === 0) return { ok: false, reason: 'RESOLVED' }
    return {
      ok: true,
      action: 'UNACK',
      resolvedPast: false,
      clash: {
        id,
        status: OPEN,
        acknowledgedAt: null,
        acknowledgedById: null,
        acknowledgedByName: null,
        resolvedAt: null,
        resolution: null,
      },
    }
  }

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  const venueNow = wallClockNow(now, venue?.timezone ?? null)
  const clashEndMs = row.endsAt ? row.endsAt.getTime() : row.startsAt.getTime() + 86_400_000
  const resolvedPast = clashEndMs <= venueNow.getTime()
  const ack = {
    acknowledgedAt: now,
    acknowledgedById: actor.id ?? null,
    acknowledgedByName: actor.name ?? null,
  }

  if (resolvedPast) {
    const updated = await prisma.roomClash.updateMany({
      where: { id, venueId, status: OPEN },
      data: {
        ...ack,
        status: RESOLVED,
        resolvedAt: now,
        resolution: 'ACKNOWLEDGED_PAST',
      },
    })
    if (updated.count === 0) return { ok: false, reason: 'RESOLVED' }
    return {
      ok: true,
      action: 'ACK',
      resolvedPast: true,
      clash: {
        id,
        status: RESOLVED,
        acknowledgedAt: now,
        acknowledgedById: actor.id ?? null,
        acknowledgedByName: actor.name ?? null,
        resolvedAt: now,
        resolution: 'ACKNOWLEDGED_PAST',
      },
    }
  }

  const updated = await prisma.roomClash.updateMany({
    where: { id, venueId, status: OPEN },
    data: ack,
  })
  if (updated.count === 0) return { ok: false, reason: 'RESOLVED' }
  return {
    ok: true,
    action: 'ACK',
    resolvedPast: false,
    clash: {
      id,
      status: OPEN,
      acknowledgedAt: now,
      acknowledgedById: actor.id ?? null,
      acknowledgedByName: actor.name ?? null,
      resolvedAt: null,
      resolution: null,
    },
  }
}

// Typed shape used by the scan callers (kept here so the result is additive).
export type { RoomClashWidget, RoomClashWidgetItem }
