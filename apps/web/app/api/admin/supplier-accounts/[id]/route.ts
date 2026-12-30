import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { softDeleteSupplierAccount, updateSupplierAccount } from '@/lib/supplier-accounts.server'

const NO_STORE = { 'Cache-Control': 'no-store' } as const

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** PUT /api/admin/supplier-accounts/[id] — patch (write-only password semantics). */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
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

  const result = await updateSupplierAccount({
    id: params.id,
    venueId: scoped.venueId,
    input: body,
    canSeeCredentials: true,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ account: result.account }, { headers: NO_STORE })
}

/** DELETE /api/admin/supplier-accounts/[id] — soft delete. */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.credentials')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.credentials'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await softDeleteSupplierAccount({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true }, { headers: NO_STORE })
}
