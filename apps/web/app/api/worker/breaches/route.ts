import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { parseBreachFilters } from '@/lib/staff-breach'
import { createStaffBreach, listStaffBreaches, staffBreachPickers } from '@/lib/staff-breach.server'
import { workerStaffBreachAccess } from '@/lib/worker-staff-breach-access.server'

/**
 * GET /api/worker/breaches — the phone view of the staff CONDUCT register.
 *
 * A manager/admins sees the venue; floor staff see ONLY their own rows, whatever
 * the query string says. The session venue is the only venue.
 */
export async function GET(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.breaches.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerStaffBreachAccess(session)
  if (!access.allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const filters = parseBreachFilters(req.nextUrl.searchParams)
  // Never widen the scope for a floor staff member.
  if (!access.canViewAll) filters.staffId = session.staffId

  const [items, pickers, venue] = await Promise.all([
    listStaffBreaches(session.venueId, filters),
    access.canCreate
      ? staffBreachPickers(session.venueId, { excludeStaffId: session.staffId })
      : Promise.resolve({ staffOptions: [], guideOptions: [] }),
    prisma.venue.findUnique({ where: { id: session.venueId }, select: { timezone: true } }),
  ])

  return NextResponse.json({
    access,
    items,
    ...pickers,
    // The client renders ACK only on a row that names this person.
    ownStaffId: session.staffId,
    // ACK / RESOLVE instants are formatted in the venue's zone by the client.
    timezone: venue?.timezone ?? 'Pacific/Auckland',
  })
}

/** POST /api/worker/breaches — record a breach against another person. */
export async function POST(req: NextRequest) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.breaches.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const access = await workerStaffBreachAccess(session)
  if (!access.canCreate) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const venue = await prisma.venue.findUnique({
    where: { id: session.venueId },
    select: { timezone: true },
  })

  const result = await createStaffBreach({
    venueId: session.venueId,
    // Stamped from the session — a body `source` / `reportedById` is ignored.
    reportedById: session.staffId,
    source: 'WORKER',
    input: body,
    today: formatDateKey(getTodayDate(venue?.timezone)),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(
    { breach: result.breach, duplicate: result.duplicate },
    { status: 201 },
  )
}
