import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { generatePayPeriod } from '@/lib/payroll'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { isPayHiddenFromViewer, stripPayrollEntryPay } from '@/lib/pay-visibility'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'team.payroll.view')
  if (denied) return denied

  const period = await prisma.payPeriod.findUnique({
    where: { id: params.id },
    include: { alternativeDays: { select: { id: true, staffId: true, accruedOn: true, takenOn: true } } },
  })
  if (!period || period.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  // The period must belong to the manager's active venue / an admin's
  // accessible venue (#326).
  const scoped = requireScopedVenueId(session, _req, period.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const canSeeHiddenPay = await canViewHiddenPay(session, period.venueId)
  const entries = await prisma.payrollEntry.findMany({
    where: { payPeriodId: params.id, deletedAt: null },
    include: {
      staff: {
        select: {
          firstName: true,
          lastName: true,
          employmentType: true,
          taxCode: true,
          kiwiSaverRate: true,
          studentLoan: true,
          hourlyRate: true,
          payHidden: true,
          positions: { select: { position: { select: { id: true, name: true, colour: true } } } },
        },
      },
    },
    orderBy: { totalPay: 'desc' },
  })

  // Period totals are computed from the REAL entries before any per-person
  // stripping, so a hidden person still counts in the grand total (#453).
  const sum = entries.reduce(
    (t, e) => ({
      gross: t.gross + (e.grossPay ?? e.totalPay ?? 0),
      paye: t.paye + (e.paye ?? 0),
      kiwi: t.kiwi + (e.kiwiSaverEmployee ?? 0),
      net: t.net + (e.netPay ?? 0),
      cost: t.cost + (e.employerCost ?? 0),
      hours: t.hours + e.totalHours,
    }),
    { gross: 0, paye: 0, kiwi: 0, net: 0, cost: 0, hours: 0 },
  )
  const round2 = (n: number) => Math.round(n * 100) / 100
  const totals = {
    gross: round2(sum.gross),
    paye: round2(sum.paye),
    kiwi: round2(sum.kiwi),
    net: round2(sum.net),
    cost: round2(sum.cost),
    hours: round2(sum.hours),
  }

  const visibleEntries = entries.map((entry) =>
    stripPayrollEntryPay(
      entry,
      isPayHiddenFromViewer(entry.staff.payHidden === true, canSeeHiddenPay),
    ),
  )

  return NextResponse.json({ period, entries: visibleEntries, totals })
}

export async function PUT(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'team.payroll.close')
  if (denied) return denied

  const period = await prisma.payPeriod.findUnique({ where: { id: params.id } })
  if (!period || period.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const scoped = requireScopedVenueId(session, _req, period.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.close'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const startDate = new Date(period.startDate)
  const endDate = new Date(period.endDate)

  const count = await generatePayPeriod(params.id, period.venueId, startDate, endDate, session.user.id)

  return NextResponse.json({ success: true, entryCount: count })
}

// Mark a CLOSED period as PAID (the final stamp in the workflow).
export async function POST(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'team.payroll.markpaid')
  if (denied) return denied

  const period = await prisma.payPeriod.findUnique({ where: { id: params.id } })
  if (!period || period.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const scoped = requireScopedVenueId(session, _req, period.venueId)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.markpaid'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (period.status !== 'CLOSED') return NextResponse.json({ error: 'CLOSE THE PERIOD FIRST' }, { status: 409 })

  const updated = await prisma.payPeriod.update({
    where: { id: params.id },
    data: { paidAt: new Date() },
  })

  return NextResponse.json(updated)
}
