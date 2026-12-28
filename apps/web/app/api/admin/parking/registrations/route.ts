import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ftpContextFlags, resolveFtpContext } from '@/lib/ftp-source.server'

// Recent guest-plate registrations for the admin history list.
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

  const limitRaw = Number(req.nextUrl.searchParams.get('limit') ?? 100)
  const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, Math.round(limitRaw))) : 100

  const [registrations, venue] = await Promise.all([
    prisma.parkingRegistration.findMany({
      where: { venueId: effectiveVenueId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: { staff: { select: { id: true, firstName: true, lastName: true } } },
    }),
    prisma.venue.findUnique({
      where: { id: effectiveVenueId },
      select: { timezone: true },
    }),
  ])

  return NextResponse.json({
    registrations,
    timezone: venue?.timezone || ctx.timezone,
    ...ftpContextFlags(ctx),
  })
}
