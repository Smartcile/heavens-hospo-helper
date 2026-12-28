import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseRegisterKeyword } from '@/lib/mpi-register'
import { lookupMpiRegister } from '@/lib/mpi-register.server'

/**
 * GET /api/admin/food-safety/mpi-lookup?q=&venueId=
 * Live lookup of the two MPI public registers (Food Importers + FCP/NP).
 * Guarded on ops.inventory.view (supplier register data lives with suppliers),
 * MANAGER venue-locked. Requires a keyword of at least 2 characters.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const keyword = normaliseRegisterKeyword(req.nextUrl.searchParams.get('q'))
  if (!keyword) {
    return NextResponse.json(
      { error: 'ENTER AT LEAST 2 CHARACTERS TO SEARCH THE MPI REGISTERS' },
      { status: 400 },
    )
  }

  const result = await lookupMpiRegister(keyword)
  return NextResponse.json(result, { headers: { 'Cache-Control': 'private, no-store' } })
}
