import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  BUILT_IN_INVENTORY_CATEGORY_NAMES,
  ensureBuiltInInventoryCategories,
} from '@/lib/inventory-category-defaults.server'
import { isVenueLocked, sessionCanAccessVenue } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  // Auto-seed any missing built-in categories
  await ensureBuiltInInventoryCategories(prisma)

  const where: any = { deletedAt: null }
  const venueId = isVenueLocked(session)
    ? session.user.venueId
    : (req.nextUrl.searchParams.get('venueId') || session.user.venueId)

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }  where.OR = [{ venueId: null, isBuiltIn: true }, { venueId }]

  const categories = await prisma.inventoryCategory.findMany({
    where,
    orderBy: [{ isBuiltIn: 'desc' }, { name: 'asc' }],
  })
  return NextResponse.json(categories)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.edit')
  if (denied) return denied

  const { name, tab, showDeepFields, showEquipmentFields, venueId: bodyVenueId } = await req.json()
  if (!name) return NextResponse.json({ error: 'name is required' }, { status: 400 })

  const venueId = isVenueLocked(session) ? session.user.venueId : (bodyVenueId || session.user.venueId)

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const upper = name.toUpperCase().trim()
  if (BUILT_IN_INVENTORY_CATEGORY_NAMES.includes(upper)) {
    return NextResponse.json({ error: 'BUILT-IN CATEGORIES ARE SEEDED AUTOMATICALLY' }, { status: 400 })
  }

  const existing = await prisma.inventoryCategory.findFirst({
    where: { venueId, name: upper, deletedAt: null },
  })
  if (existing) {
    return NextResponse.json({ error: 'CATEGORY ALREADY EXISTS' }, { status: 409 })
  }

  const cat = await prisma.inventoryCategory.create({
    data: {
      venueId,
      name: upper,
      tab: tab || null,
      showDeepFields: !!showDeepFields,
      showEquipmentFields: !!showEquipmentFields,
      isBuiltIn: false,
    },
  })
  return NextResponse.json(cat, { status: 201 })
}
