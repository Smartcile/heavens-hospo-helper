import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'

const FIELDS = [
  'payFrequency', 'minimumWage', 'accRate', 'kiwiSaverEmployerRate', 'studentLoanRate',
  'holidayPayPct', 'defaultTaxCode', 'overtimeEnabled', 'overtimeHoursPerWeek', 'overtimeRate',
] as const

function forbidden() {
  return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.payroll.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return forbidden()
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const settings = await prisma.payrollSettings.findUnique({ where: { venueId } })

  return NextResponse.json(settings ?? { venueId, payFrequency: 'WEEKLY', minimumWage: 23.5, accRate: 1.47, kiwiSaverEmployerRate: 3, studentLoanRate: 12, holidayPayPct: 8, defaultTaxCode: 'M', overtimeEnabled: false, overtimeHoursPerWeek: 40, overtimeRate: 1.5 })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.payroll.view')
  if (denied) return denied

  const body = await req.json()
  // A manager writes only their validated active venue; ADMIN only a venue they
  // can access (#326). An arbitrary body venueId is never trusted.
  const scoped = requireScopedVenueId(session, req, typeof body.venueId === 'string' ? body.venueId : null)
  if ('error' in scoped) {
    return NextResponse.json(
      { error: scoped.error === 'VENUE_REQUIRED' ? 'VENUE IS REQUIRED' : 'Forbidden' },
      { status: scoped.error === 'VENUE_REQUIRED' ? 400 : 403 },
    )
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.payroll.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const data: Record<string, unknown> = {}
  for (const f of FIELDS) {
    if (body[f] !== undefined) data[f] = body[f]
  }

  const settings = await prisma.payrollSettings.upsert({
    where: { venueId },
    update: data,
    create: { venueId, ...data },
  })

  return NextResponse.json(settings)
}
