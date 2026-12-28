import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { loadParkingLiveBoard } from '@/lib/parking-live.server'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { ftpContextFlags, resolveFtpContext } from '@/lib/ftp-source.server'

// LIVE parking board: the cars parked right now per FTP 4-hour type, used vs
// the type's soft slot limit, the next free slot, and today's SLOT_LIMIT /
// EXHAUSTED counts. The 90-minute Scan2Pay path has no FtpClaim row and is
// deliberately excluded.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const denied = await guardAccess(session, req, 'performance.parking.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.parking.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const ctx = resolved.context
  const board = await loadParkingLiveBoard({ venueId: ctx.effectiveVenueId })

  return NextResponse.json(
    { ...board, ...ftpContextFlags(ctx) },
    {
      headers: { 'Cache-Control': 'no-store' },
    },
  )
}
