import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { parsePickupDate, parsePickupLines } from '@/lib/collection-pickups'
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

async function validateLiveItems(
  venueId: string,
  itemIds: readonly string[],
): Promise<boolean> {
  const ids = [...new Set(itemIds)]
  if (ids.length === 0) return false
  const rows = await prisma.inventoryItem.findMany({
    where: { id: { in: ids }, venueId, deletedAt: null },
    select: { id: true },
  })
  return rows.length === ids.length
}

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

  const pickups = await prisma.collectionPickup.findMany({
    where: { venueId: scoped.venueId, deletedAt: null },
    include: COLLECTION_PICKUP_INCLUDE,
    orderBy: { createdAt: 'desc' },
  })
  return NextResponse.json(pickups.map((pickup) => serializeCollectionPickup(pickup, req)))
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.create')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as unknown
  if (!isRecord(body)) return NextResponse.json({ error: 'INVALID REQUEST' }, { status: 400 })

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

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

  const pickupDate = parsePickupDate(body.pickupDate)
  if (!pickupDate.ok) return NextResponse.json({ error: pickupDate.error }, { status: 400 })

  const lines = parsePickupLines(body.lines)
  if (!lines.ok) return NextResponse.json({ error: lines.error }, { status: 400 })

  const validItems = await validateLiveItems(
    venueId,
    lines.value.map((line) => line.inventoryItemId),
  )
  if (!validItems) {
    return NextResponse.json(
      { error: 'PICKUP LINES MUST BE LIVE ITEMS IN THIS VENUE' },
      { status: 400 },
    )
  }

  const pickup = await prisma.collectionPickup.create({
    data: {
      venueId,
      partnerId: partner.id,
      pickupDate: pickupDate.value,
      reference: cleanText(body.reference),
      notes: cleanText(body.notes),
      createdById: session.user.id ?? null,
      lines: {
        create: lines.value.map((line) => ({
          inventoryItemId: line.inventoryItemId,
          qty: line.qty,
          note: line.note,
        })),
      },
    },
    include: COLLECTION_PICKUP_INCLUDE,
  })
  return NextResponse.json(serializeCollectionPickup(pickup, req), { status: 201 })
}
