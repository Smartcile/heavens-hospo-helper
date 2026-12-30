import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  COLLECTION_PARTNER_INCLUDE,
  parseCollectionPartnerInput,
  serializeCollectionPartner,
} from '@/lib/collection-pickups.server'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as unknown
  if (!isRecord(body)) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const existing = await prisma.collectionPartner.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return NextResponse.json({ error: 'COLLECTION PARTNER NOT FOUND' }, { status: 404 })

  const parsed = parseCollectionPartnerInput(body, { partial: true })
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const fields = parsed.value

  if (fields.supplierId) {
    const supplier = await prisma.supplier.findFirst({
      where: { id: fields.supplierId, venueId, deletedAt: null },
      select: { id: true },
    })
    if (!supplier) {
      return NextResponse.json(
        { error: 'SUPPLIER MUST BE A LIVE SUPPLIER IN THIS VENUE' },
        { status: 400 },
      )
    }
  }
  if (fields.guideId) {
    const guide = await prisma.guide.findFirst({
      where: { id: fields.guideId, venueId, deletedAt: null, guideType: 'SUPPLIER_INFO' },
      select: { id: true },
    })
    if (!guide) {
      return NextResponse.json(
        { error: 'GUIDE MUST BE A LIVE SUPPLIER INFO GUIDE IN THIS VENUE' },
        { status: 400 },
      )
    }
  }

  const partner = await prisma.collectionPartner.update({
    where: { id: params.id },
    data: fields,
    include: COLLECTION_PARTNER_INCLUDE,
  })
  return NextResponse.json(serializeCollectionPartner(partner, req))
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const scoped = requireScopedVenueId(
    session,
    req,
    req.nextUrl.searchParams.get('venueId'),
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const existing = await prisma.collectionPartner.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return NextResponse.json({ error: 'COLLECTION PARTNER NOT FOUND' }, { status: 404 })

  const livePickups = await prisma.collectionPickup.count({
    where: { partnerId: params.id, venueId, deletedAt: null },
  })
  if (livePickups > 0) {
    return NextResponse.json(
      { error: 'PARTNER HAS LIVE PICKUPS — CANCEL OR DELETE THEM FIRST' },
      { status: 409 },
    )
  }

  await prisma.collectionPartner.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })
  return NextResponse.json({ ok: true })
}
