import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { staffDirectoryForVenue } from '@/lib/staff-directory.server'

export const dynamic = 'force-dynamic'

const NO_STORE = { 'Cache-Control': 'no-store' }

// Manager-only worker staff directory tiles (operational staff at the session
// venue, home + live shared-in). Served by a worker-session route so a manager
// logged in by PIN needs no NextAuth cookie.
export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.team.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  // Role double-check: a profile can never open the directory for floor STAFF.
  if (session.role !== 'ADMIN' && session.role !== 'MANAGER') {
    return NextResponse.json(
      { error: 'ACCESS DENIED', requiredKey: 'worker.team.view' },
      { status: 403, headers: NO_STORE },
    )
  }

  const data = await staffDirectoryForVenue(session.venueId)
  if (!data) {
    return NextResponse.json({ error: 'VENUE NOT FOUND' }, { status: 404, headers: NO_STORE })
  }
  return NextResponse.json(data, { headers: NO_STORE })
}
