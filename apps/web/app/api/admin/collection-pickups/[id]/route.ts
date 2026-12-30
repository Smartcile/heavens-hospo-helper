import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  canTransitionPickup,
  isCollectionPickupStatus,
  nextPickupStamps,
  parsePickupDate,
  parsePickupLines,
  type CollectionPickupStatus,
} from '@/lib/collection-pickups'
import {
  COLLECTION_PICKUP_INCLUDE,
  serializeCollectionPickup,
} from '@/lib/collection-pickups.server'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean ? clean : null
}

const ACTION_TARGET: Record<string, CollectionPickupStatus> = {
  BOOK: 'BOOKED',
  COLLECT: 'COLLECTED',
  CANCEL: 'CANCELLED',
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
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

  const existing = await prisma.collectionPickup.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true, status: true },
  })
  if (!existing) return NextResponse.json({ error: 'PICKUP NOT FOUND' }, { status: 404 })

  const data: Record<string, unknown> = {}

  if (body.action !== undefined) {
    const action = typeof body.action === 'string' ? body.action.trim().toUpperCase() : ''
    const target = ACTION_TARGET[action]
    if (!target) {
      return NextResponse.json(
        { error: 'ACTION MUST BE BOOK, COLLECT OR CANCEL' },
        { status: 400 },
      )
    }
    if (
      !isCollectionPickupStatus(existing.status) ||
      !canTransitionPickup(existing.status, target)
    ) {
      return NextResponse.json(
        { error: `CANNOT CHANGE A ${String(existing.status).toUpperCase()} PICKUP TO ${target}` },
        { status: 409 },
      )
    }
    data.status = target
    Object.assign(data, nextPickupStamps(target, new Date()))
  }

  if (body.partnerId !== undefined) {
    const partnerId = typeof body.partnerId === 'string' ? body.partnerId.trim() : ''
    if (!partnerId) {
      return NextResponse.json({ error: 'PARTNER IS REQUIRED' }, { status: 400 })
    }
    const partner = await prisma.collectionPartner.findFirst({
      where: { id: partnerId, venueId, deletedAt: null },
      select: { id: true },
    })
    if (!partner) {
      return NextResponse.json(
        { error: 'PARTNER MUST BE A LIVE COLLECTION PARTNER IN THIS VENUE' },
        { status: 400 },
      )
    }
    data.partnerId = partner.id
  }

  if (body.pickupDate !== undefined) {
    const pickupDate = parsePickupDate(body.pickupDate)
    if (!pickupDate.ok) return NextResponse.json({ error: pickupDate.error }, { status: 400 })
    data.pickupDate = pickupDate.value
  }

  if (body.reference !== undefined) data.reference = cleanText(body.reference)
  if (body.notes !== undefined) data.notes = cleanText(body.notes)

  if (body.lines !== undefined) {
    const lines = parsePickupLines(body.lines)
    if (!lines.ok) return NextResponse.json({ error: lines.error }, { status: 400 })
    const ids = [...new Set(lines.value.map((line) => line.inventoryItemId))]
    const liveItems = await prisma.inventoryItem.findMany({
      where: { id: { in: ids }, venueId, deletedAt: null },
      select: { id: true },
    })
    if (liveItems.length !== ids.length) {
      return NextResponse.json(
        { error: 'PICKUP LINES MUST BE LIVE ITEMS IN THIS VENUE' },
        { status: 400 },
      )
    }
    data.lines = {
      deleteMany: {},
      create: lines.value.map((line) => ({
        inventoryItemId: line.inventoryItemId,
        qty: line.qty,
        note: line.note,
      })),
    }
  }

  const pickup = await prisma.collectionPickup.update({
    where: { id: params.id },
    data,
    include: COLLECTION_PICKUP_INCLUDE,
  })
  return NextResponse.json(serializeCollectionPickup(pickup, req))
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

  const existing = await prisma.collectionPickup.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true, status: true },
  })
  if (!existing) return NextResponse.json({ error: 'PICKUP NOT FOUND' }, { status: 404 })
  if (existing.status !== 'REQUESTED') {
    return NextResponse.json(
      { error: 'ONLY REQUESTED PICKUPS CAN BE DELETED' },
      { status: 409 },
    )
  }

  await prisma.collectionPickup.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })
  return NextResponse.json({ ok: true })
}
