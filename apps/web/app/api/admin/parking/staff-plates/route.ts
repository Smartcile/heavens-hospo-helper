import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ftpContextFlags, resolveFtpContext } from '@/lib/ftp-source.server'

// Single list for the admin: every staff plate submission (pending/reviewed)
// plus the approved plates with their "entered in the system" tick.

const staffSelect = { select: { id: true, firstName: true, lastName: true } }
const areaSelect = { select: { id: true, name: true } }

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const [requests, plates, venue] = await Promise.all([
    prisma.staffParkingPlateRequest.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: { staff: staffSelect, area: areaSelect },
    }),
    prisma.staffParkingPlate.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 500,
      include: { staff: staffSelect, area: areaSelect },
    }),
    prisma.venue.findUnique({
      where: { id: effectiveVenueId },
      select: { timezone: true },
    }),
  ])

  return NextResponse.json({
    requests,
    plates,
    counts: {
      pending: requests.filter((row) => row.status === 'PENDING').length,
      toEnter: plates.filter((row) => row.status === 'ACTIVE' && !row.enteredInSystem).length,
      active: plates.filter((row) => row.status === 'ACTIVE').length,
    },
    timezone: venue?.timezone || ctx.timezone,
    ...ftpContextFlags(ctx),
  })
}
