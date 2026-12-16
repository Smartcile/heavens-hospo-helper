import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { parkingHealthForVenue } from '@/lib/parking-health.server'
import { ftpSharedFrom, resolveFtpContext } from '@/lib/ftp-source.server'

// Dashboard gate: the parking tile appears when guest parking OR staff plates
// are enabled. The health warning only applies to the guest automation.
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.parking.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  // #424: resolve the effective FTP source; fail closed by hiding the tile.
  const resolved = await resolveFtpContext(session.venueId)
  if (!resolved.ok) {
    return NextResponse.json({
      enabled: false,
      staffParkingEnabled: false,
      health: null,
      sharedFrom: null,
    })
  }
  const ctx = resolved.context
  const effectiveVenueId = ctx.effectiveVenueId

  const [config, ftp] = await Promise.all([
    prisma.parkingConfig.findUnique({
      where: { venueId: effectiveVenueId },
      select: { enabled: true, deletedAt: true },
    }),
    prisma.ftpSettings.findUnique({
      where: { venueId: effectiveVenueId },
      select: { staffParkingEnabled: true, deletedAt: true },
    }),
  ])

  const enabled = Boolean(config && config.enabled && !config.deletedAt)
  const staffParkingEnabled = Boolean(ftp && !ftp.deletedAt && ftp.staffParkingEnabled)

  return NextResponse.json({
    enabled,
    staffParkingEnabled,
    health: enabled ? await parkingHealthForVenue(effectiveVenueId) : null,
    sharedFrom: ftpSharedFrom(ctx),
  })
}
