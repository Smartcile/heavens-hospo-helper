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
import {
  filterLeaveRows,
  summariseLeaveProcessing,
  type LeaveProcessedFilter,
} from '@/lib/availability-leave'
import { mapAvailabilityEntry } from '@/lib/availability.server'
import { isOperationalWorkProfile } from '@/lib/staff-profile'

/** Default window: last 90 → next 90 days, venue-local today. */
const LEAVE_WINDOW_PAST_DAYS = 90
const LEAVE_WINDOW_FUTURE_DAYS = 90
/** Payload cap; `truncated` tells the popup to narrow the window. */
const LEAVE_ROW_CAP = 500

const utcDay = (key: string) => new Date(`${key}T00:00:00Z`)

type SessionLike = {
  user: { id: string; venueId: string; availableVenueIds: string[] }
}

/**
 * ADMIN works in the venue selected by the `admin-active-venue` cookie
 * (falling back to home); MANAGER is locked to their effective venue.
 */
function activeVenueId(session: SessionLike, req: NextRequest): string {
  if (isVenueLocked(session)) return getManagerVenueId(session, req) ?? session.user.venueId
  const cookieVenueId = req.cookies.get('admin-active-venue')?.value
  return cookieVenueId && getAccessibleVenueIds(session).includes(cookieVenueId)
    ? cookieVenueId
    : session.user.venueId
}

function parseProcessed(raw: string | null): LeaveProcessedFilter {
  if (raw === 'ALL') return 'ALL'
  if (raw === 'PROCESSED') return 'PROCESSED'
  return 'TO_PROCESS'
}

/**
 * GET /api/admin/availability/time-off — the approved time off still awaiting
 * pay or an external entry (#270).
 *
 * Lists APPROVED, non-deleted time-off days in an inclusive window with the
 * per-day processed marker (`leaveProcessedAt/ById/Note`), the person and who
 * marked it. Read-only: MARK PROCESSED / UNDO go through the day PATCH.
 *
 * Query: `venueId` (ADMIN only), `from`, `to` (YYYY-MM-DD, default last 90 →
 * next 90 days from the venue-local today), `staffId`, `processed`
 * (TO_PROCESS default | PROCESSED | ALL).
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
  const from = fromParam ?? shiftDay(today, -(LEAVE_WINDOW_PAST_DAYS - 1))
  const to = toParam ?? shiftDay(today, LEAVE_WINDOW_FUTURE_DAYS)
  if (from > to) {
    return NextResponse.json({ error: 'START DATE MUST BE BEFORE THE END DATE' }, { status: 400 })
  }

  const staffId = params.get('staffId')
  if (staffId) {
    // Venue scope is the gate — a departed person's leave record stays readable.
    const staff = await prisma.staff.findFirst({
      where: { id: staffId, venueId },
      select: { id: true },
    })
    if (!staff) return NextResponse.json({ error: 'STAFF NOT FOUND' }, { status: 404 })
  }

  const [staffRows, leaveRows] = await Promise.all([
    prisma.staff.findMany({
      where: { venueId },
      select: { id: true, firstName: true, lastName: true, isActive: true, deletedAt: true, workProfile: true },
    }),
    prisma.staffAvailability.findMany({
      where: {
        venueId,
        deletedAt: null,
        timeOff: true,
        status: 'APPROVED',
        date: { gte: utcDay(from), lte: utcDay(to) },
        ...(staffId ? { staffId } : {}),
      },
      orderBy: [{ date: 'asc' }, { staffId: 'asc' }],
      take: LEAVE_ROW_CAP + 1,
    }),
  ])

  const truncated = leaveRows.length > LEAVE_ROW_CAP
  const windowRows = truncated ? leaveRows.slice(0, LEAVE_ROW_CAP) : leaveRows
  const nameById = new Map(staffRows.map((row) => [row.id, `${row.firstName} ${row.lastName}`.trim()]))
  const referencedStaff = new Set(windowRows.map((row) => row.staffId))
  // #421: ADMIN_ONLY staff are not a picker option unless they are already
  // referenced by existing leave history (historical names stay readable).
  const staff = staffRows
    .filter(
      (row) =>
        (row.isActive && !row.deletedAt && isOperationalWorkProfile(row.workProfile)) ||
        referencedStaff.has(row.id),
    )
    .map((row) => ({ id: row.id, name: nameById.get(row.id) ?? '' }))
    .sort((a, b) => a.name.localeCompare(b.name))

  // Counts cover the whole window so the list header can show both sides while
  // the TO PROCESS default narrows what is displayed.
  const counts = summariseLeaveProcessing(
    windowRows.map((row) => ({ timeOff: row.timeOff, status: row.status, leaveProcessedAt: row.leaveProcessedAt ? row.leaveProcessedAt.toISOString() : null })),
  )
  const rows = windowRows.map((row) => ({
    ...mapAvailabilityEntry(row),
    staffName: nameById.get(row.staffId) ?? 'REMOVED STAFF',
    processedByName: row.leaveProcessedById ? nameById.get(row.leaveProcessedById) ?? 'REMOVED STAFF' : null,
  }))

  const processed = parseProcessed(params.get('processed'))
  return NextResponse.json({
    venueId,
    today,
    timezone,
    from,
    to,
    staff,
    rows: filterLeaveRows(rows, { processed }),
    counts,
    truncated,
  })
}
