import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess } from '@/lib/permissions'
import { loadParkingLiveBoard } from '@/lib/parking-live.server'
import { resolveScopedVenueId } from '@/lib/venue-scope'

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

  const board = await loadParkingLiveBoard({ venueId: scoped.venueId })

  return NextResponse.json(board, {
    headers: { 'Cache-Control': 'no-store' },
  })
}
