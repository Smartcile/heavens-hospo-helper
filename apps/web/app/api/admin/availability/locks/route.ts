import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId, resolveScopedVenueId, isVenueLocked } from '@/lib/venue-scope'
import { isAvailabilityDateKey } from '@/lib/availability-comments'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { shiftDay } from '@/lib/date-nav'
import { loadSeriesSummaries, mapAvailabilityEntry } from '@/lib/availability.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import {
  LOCKED_ROWS_CAP,
  LOCK_EVENTS_CAP,
  capLockEvents,
  capLockedRows,
  lockCounts,
  normaliseLockedStatus,
  type AvailabilityLockEventRow,
  type LockedAvailabilityRow,
} from '@/lib/availability-locks'

type SessionLike = {
  user: { id: string; venueId: string; availableVenueIds: string[] }
}

const utcDay = (key: string) => new Date(`${key}T00:00:00Z`)
const LOCKED_WINDOW_DAYS = 90

/** ADMIN works in the cookie's active venue; MANAGER is locked to their own. */
function activeVenueId(session: SessionLike, req: NextRequest): string {
  if (isVenueLocked(session)) return getManagerVenueId(session, req) ?? session.user.venueId
  const cookieVenueId = req.cookies.get('admin-active-venue')?.value
  return cookieVenueId && getAccessibleVenueIds(session).includes(cookieVenueId)
    ? cookieVenueId
    : session.user.venueId
}

function nameOf(row: { firstName: string; lastName: string }): string {
  return `${row.firstName} ${row.lastName}`.trim()
}

/**
 * GET /api/admin/availability/locks — the locked-days pop-up (#264 PR 2).
 *
 * Locking is day-level only. Returns every currently locked, non-deleted
 * availability row in the window, its person + who locked it, its series
 * context (information only, never a series lock), the lock/unlock audit
 * events, and counts. Caps: 500 rows / 1000 events, reported as `truncated`.
 *
 * Query: `venueId` (ADMIN only), `from`, `to` (YYYY-MM-DD, default venue-local
 * today → +90 days), `status` (ALL | PENDING | APPROVED | DECLINED), `staffId`.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.availability.view')
  if (denied) return denied

  const requested = req.nextUrl.searchParams.get('venueId') ?? activeVenueId(session, req)
  const scoped = resolveScopedVenueId(session, req, requested)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.availability.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const params = req.nextUrl.searchParams
  const fromParam = params.get('from')
  const toParam = params.get('to')
  if (fromParam && !isAvailabilityDateKey(fromParam)) {
    return NextResponse.json({ error: 'PICK A VALID START DATE' }, { status: 400 })
  }
  if (toParam && !isAvailabilityDateKey(toParam)) {
    return NextResponse.json({ error: 'PICK A VALID END DATE' }, { status: 400 })
  }

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  const timezone = venue?.timezone || 'Pacific/Auckland'
  const today = formatDateKey(getTodayDate(timezone))
  const from = fromParam ?? today
  const to = toParam ?? shiftDay(today, LOCKED_WINDOW_DAYS)
  if (from > to) {
    return NextResponse.json({ error: 'START DATE MUST BE BEFORE THE END DATE' }, { status: 400 })
  }

  const staffId = params.get('staffId')
  if (staffId) {
    const staff = await prisma.staff.findFirst({
      where: { id: staffId, venueId, deletedAt: null },
      select: { id: true },
    })
    if (!staff) return NextResponse.json({ error: 'STAFF NOT FOUND' }, { status: 404 })
  }

  const status = normaliseLockedStatus(params.get('status'))
  const window = { gte: utcDay(from), lte: utcDay(to) }
  const staffScope = staffId ? { staffId } : {}

  const [venueStaff, rawRows, rawEvents] = await Promise.all([
    prisma.staff.findMany({
      where: { venueId, deletedAt: null, ...operationalStaffWhere() },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    }),
    prisma.staffAvailability.findMany({
      where: {
        venueId,
        deletedAt: null,
        lockedAt: { not: null },
        date: window,
        ...staffScope,
        ...(status === 'ALL' ? {} : { status }),
      },
      orderBy: [{ date: 'asc' }, { staffId: 'asc' }],
      take: LOCKED_ROWS_CAP + 1,
    }),
    prisma.availabilityLockEvent.findMany({
      where: { venueId, deletedAt: null, date: window, ...staffScope },
      orderBy: [{ createdAt: 'desc' }],
      take: LOCK_EVENTS_CAP + 1,
    }),
  ])

  const rowsCapped = capLockedRows(rawRows, LOCKED_ROWS_CAP)
  const eventsCapped = capLockEvents(rawEvents, LOCK_EVENTS_CAP)

  // Names for staff rows, lock actors and event actors — one lookup each, never
  // a per-row query.
  const actorIds = [...new Set([
    ...rawRows.map((row) => row.staffId),
    ...rawRows.map((row) => row.lockedById).filter((id): id is string => !!id),
    ...rawEvents.map((event) => event.staffId),
    ...rawEvents.map((event) => event.actorId).filter((id): id is string => !!id),
  ])]
  const actorRows = actorIds.length > 0
    ? await prisma.staff.findMany({
        where: { id: { in: actorIds } },
        select: { id: true, firstName: true, lastName: true },
      })
    : []
  const nameById = new Map(venueStaff.map((row) => [row.id, nameOf(row)]))
  for (const actor of actorRows) nameById.set(actor.id, nameOf(actor))

  const seriesRows = await loadSeriesSummaries(
    [...new Set(rawRows.map((row) => row.staffId))],
    rawRows.map((row) => row.seriesId).filter((id): id is string => !!id),
  )
  const seriesByKey = new Map(seriesRows.map((s) => [`${s.staffId}:${s.id}`, s]))

  const rows: LockedAvailabilityRow[] = rowsCapped.rows.map((row) => {
    const entry = mapAvailabilityEntry(row)
    const series = row.seriesId ? seriesByKey.get(`${row.staffId}:${row.seriesId}`) ?? null : null
    return {
      ...entry,
      id: row.id,
      staffId: row.staffId,
      status: row.status,
      type: row.type,
      staffName: nameById.get(row.staffId) ?? null,
      lockedByName: row.lockedById ? nameById.get(row.lockedById) ?? null : null,
      seriesId: row.seriesId,
      seriesStartDate: series?.startDate ?? null,
      seriesEndDate: series?.endDate ?? entry.seriesEndDate,
    }
  })

  const events: AvailabilityLockEventRow[] = eventsCapped.events.map((event) => ({
    id: event.id,
    staffId: event.staffId,
    staffName: nameById.get(event.staffId) ?? null,
    date: formatDateKey(event.date),
    action: event.action,
    actorId: event.actorId,
    actorName: event.actorId ? nameById.get(event.actorId) ?? null : null,
    reason: event.reason,
    createdAt: event.createdAt.toISOString(),
  }))

  const eventCounts = {
    total: events.length,
    locks: events.filter((event) => event.action === 'LOCK').length,
    unlocks: events.filter((event) => event.action === 'UNLOCK').length,
  }

  return NextResponse.json({
    venueId,
    today,
    timezone,
    from,
    to,
    status,
    staff: venueStaff.map((row) => ({ id: row.id, name: nameOf(row) })),
    rows,
    series: seriesRows,
    events,
    counts: lockCounts(rows),
    eventCounts,
    truncated: rowsCapped.truncated || eventsCapped.truncated,
  })
}
