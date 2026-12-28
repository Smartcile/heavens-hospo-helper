import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { cleanCashCounts } from '@/lib/tips'
import { buildTipsPeriodPayload } from '@/lib/tips.server'

/** "YYYY-MM-DD" (or a full ISO string) → a UTC-midnight Date for a @db.Date column. */
function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value) return null
  const date = new Date(value.length === 10 ? `${value}T00:00:00.000Z` : value)
  return Number.isNaN(date.getTime()) ? null : date
}

const SHARES_INCLUDE = {
  shares: {
    where: { deletedAt: null },
    orderBy: [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }],
    include: {
      _count: { select: { notes: { where: { deletedAt: null } } } },
      staff: { select: { department: { select: { name: true } } } },
    },
  },
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.tips.view')
  if (denied) return denied

  const requested = new URL(req.url).searchParams.get('venueId')
  const scope = resolveVenueScopeIds(session, requested)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'performance.tips.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const periods = await prisma.tipsPeriod.findMany({
    where: { deletedAt: null, venueId: venueIdFilter(scope.venueIds) },
    orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
    include: SHARES_INCLUDE,
  })

  return NextResponse.json(periods.map(buildTipsPeriodPayload))
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.tips.create')
  if (denied) return denied

  const body = await req.json()
  const fromDate = parseDate(body.fromDate)
  const toDate = parseDate(body.toDate)
  if (!fromDate || !toDate) {
    return NextResponse.json({ error: 'fromDate and toDate are required' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.tips.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  // Every active staff member starts on the period with zero hours and a full
  // weight. Manual (non-system) people are added on the edit screen.
  const staff = await prisma.staff.findMany({
    where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    select: { id: true, firstName: true, lastName: true },
  })

  const period = await prisma.tipsPeriod.create({
    data: {
      venueId,
      label: typeof body.label === 'string' && body.label.trim() ? body.label.trim().toUpperCase() : null,
      fromDate,
      toDate,
      cashCounts: cleanCashCounts(body.cashCounts) as unknown as Prisma.InputJsonValue,
      posTotal: Number(body.posTotal) || 0,
      notes: typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null,
      shares: {
        create: staff.map((s, index) => ({
          staffId: s.id,
          name: `${s.firstName} ${s.lastName}`.trim().toUpperCase(),
          hours: 0,
          shareWeight: 1,
          sortOrder: index,
        })),
      },
    },
    include: SHARES_INCLUDE,
  })

  return NextResponse.json(buildTipsPeriodPayload(period), { status: 201 })
}
