import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  certificateTodayForVenue,
  getSupplierCertificate,
  softDeleteSupplierCertificate,
  updateSupplierCertificate,
} from '@/lib/supplier-certificates.server'

function requestedVenue(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const value = (body as Record<string, unknown>).venueId
  return typeof value === 'string' ? value : null
}

/** GET /api/admin/supplier-certificates/[id]?venueId= */
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await getSupplierCertificate({
    id: params.id,
    venueId: scoped.venueId,
    today: await certificateTodayForVenue(scoped.venueId),
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ certificate: result.certificate })
}

/** PUT /api/admin/supplier-certificates/[id] */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })
  }

  const scoped = resolveScopedVenueId(session, req, requestedVenue(body))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const today = await certificateTodayForVenue(scoped.venueId)
  const result = await updateSupplierCertificate({
    id: params.id,
    venueId: scoped.venueId,
    input: body,
    actorId: session.user.id,
    today,
  })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ certificate: result.certificate })
}

/** DELETE /api/admin/supplier-certificates/[id] — soft delete (the stored file is kept). */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const result = await softDeleteSupplierCertificate({ id: params.id, venueId: scoped.venueId })
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  return NextResponse.json({ ok: true })
}
