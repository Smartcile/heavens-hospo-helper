import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { revealSupplierAccountPassword } from '@/lib/supplier-accounts.server'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * POST /api/admin/supplier-accounts/[id]/reveal
 * Decrypt one password, write the append-only reveal audit row, then return
 * `{ password }` with `Cache-Control: no-store`. Gated on the dedicated
 * `ops.inventory.credentials` grant at the account's venue.
 */
export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.credentials')
  if (denied) return denied

  const raw = (await req.json().catch(() => null)) as unknown
  const body = isRecord(raw) ? raw : {}
  const requestedVenue =
    typeof body.venueId === 'string'
      ? body.venueId
      : req.nextUrl.searchParams.get('venueId')

  const scoped = resolveScopedVenueId(session, req, requestedVenue)
  if ('error' in scoped) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.credentials'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403, headers: NO_STORE })
  }

  const result = await revealSupplierAccountPassword({
    id: params.id,
    venueId: scoped.venueId,
    actorId: session.user.id,
  })
  if (!result.ok) {
    return NextResponse.json(
      { error: result.error },
      { status: result.status, headers: NO_STORE },
    )
  }
  return NextResponse.json({ password: result.password }, { headers: NO_STORE })
}
