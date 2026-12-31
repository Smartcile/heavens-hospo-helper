import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { loadSupplierPortalPayload } from '@/lib/supplier-portal.server'

type Params = { params: { id: string } }

const NO_STORE = { 'Cache-Control': 'no-store' }

/**
 * GET /api/admin/suppliers/[id]/portal-preview — the supplier dashboard the
 * admin previews. Same whitelist builder as the public token route, but no
 * token is needed and the portal can be disabled/not yet generated. Read-only
 * and `no-store`, gated by `ops.inventory.view`.
 */
export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: NO_STORE })
  }
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) {
    denied.headers.set('Cache-Control', 'no-store')
    return denied
  }

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  }

  const supplier = await prisma.supplier.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!supplier) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
  }

  const payload = await loadSupplierPortalPayload(supplier.id, supplier.venueId)
  if (!payload) {
    return NextResponse.json({ error: 'Not found' }, { status: 404, headers: NO_STORE })
  }
  return NextResponse.json(payload, { headers: NO_STORE })
}
