import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { prisma } from '@hospo-ops/db'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { parseBreachFilters } from '@/lib/staff-breach'
import {
  createStaffBreach,
  listStaffBreaches,
  staffBreachPickers,
} from '@/lib/staff-breach.server'

/**
 * GET /api/admin/staff-breaches?venueId=&status=&kind=&severity=&staffId=&from=&to=
 *
 * The staff CONDUCT register for one venue (MANAGER venue-locked). Returns the
 * rows, the person picker (needed for the STAFF filter) and the guide picker
 * (only when the viewer can record). Not to be confused with
 * `/api/admin/breach-notices` — that is the parking/vehicle ticket queue.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staffbreaches.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staffbreaches.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [items, canCreate, canResolve, venue] = await Promise.all([
    listStaffBreaches(scoped.venueId, parseBreachFilters(req.nextUrl.searchParams)),
    canAccess(session, req, 'team.staffbreaches.create'),
    canAccess(session, req, 'team.staffbreaches.resolve'),
    prisma.venue.findUnique({ where: { id: scoped.venueId }, select: { timezone: true } }),
  ])

  const pickers = await staffBreachPickers(scoped.venueId, {
    // Self-recording is refused server-side; keep the session person out of the
    // picker so the admin form cannot offer it.
    excludeStaffId: session.user.id,
  })
  return NextResponse.json({
    items,
    staffOptions: pickers.staffOptions,
    // A viewer who cannot record never needs the correction-guide picker.
    guideOptions: canCreate ? pickers.guideOptions : [],
    canCreate,
    canResolve,
    // ACK / RESOLVE instants are formatted in the venue's zone by the client.
    timezone: venue?.timezone ?? 'Pacific/Auckland',
  })
}

/** POST /api/admin/staff-breaches — record a breach against another person. */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staffbreaches.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staffbreaches.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const venue = await prisma.venue.findUnique({
    where: { id: scoped.venueId },
    select: { timezone: true },
  })

  const result = await createStaffBreach({
    venueId: scoped.venueId,
    // Stamped from the session — never trusted from the body.
    reportedById: session.user.id,
    source: 'ADMIN',
    input: body,
    today: formatDateKey(getTodayDate(venue?.timezone)),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(
    { breach: result.breach, duplicate: result.duplicate },
    { status: 201 },
  )
}
