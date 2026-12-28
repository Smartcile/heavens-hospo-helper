import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ftpContextFlags, ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'
import { runParkingHealthCheck, parkingHealthForVenue } from '@/lib/parking-health.server'

// Manual "RUN CHECK NOW" from Settings → Guest Parking.
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  // Manual health runs are owner-only (#424).
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const config = await prisma.parkingConfig.findUnique({
    where: { venueId: effectiveVenueId },
    select: { id: true, enabled: true, deletedAt: true },
  })
  if (!config || !config.enabled || config.deletedAt) {
    return NextResponse.json({ error: 'PARKING IS NOT ENABLED' }, { status: 400 })
  }

  const mode = body.mode === 'FULL' ? 'FULL' : body.mode === 'READINESS' ? 'READINESS' : undefined
  const result = await runParkingHealthCheck({
    venueId: effectiveVenueId,
    mode,
    force: true,
  })

  return NextResponse.json({
    result,
    health: await parkingHealthForVenue(effectiveVenueId),
    ...ftpContextFlags(ctx),
  })
}
