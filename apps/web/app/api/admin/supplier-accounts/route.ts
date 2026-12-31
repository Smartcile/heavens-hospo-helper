import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { createSupplierAccount, listSupplierAccounts } from '@/lib/supplier-accounts.server'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/**
 * GET /api/admin/supplier-accounts?venueId=&supplierId=
 * Metadata (label, sortOrder, hasUsername, hasPassword) is visible to
 * `ops.inventory.view`; URL/username/notes require `ops.inventory.credentials`.
 * Never returns the encrypted envelope or plaintext password.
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

  const canManage = await staffHasPermission(
    session.user.id,
    scoped.venueId,
    'ops.inventory.credentials',
  )
  const supplierId = (req.nextUrl.searchParams.get('supplierId') ?? '').trim() || undefined
  const result = await listSupplierAccounts({
    venueId: scoped.venueId,
    supplierId,
    canSeeCredentials: canManage,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json(
    { items: result.items, canManage },
    { headers: NO_STORE },
  )
}

/** POST /api/admin/supplier-accounts — create an account (requires credentials grant). */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.credentials')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as unknown
  if (!isRecord(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.credentials'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await createSupplierAccount({
    venueId: scoped.venueId,
    input: body,
    canSeeCredentials: true,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ account: result.account }, { status: 201, headers: NO_STORE })
}
