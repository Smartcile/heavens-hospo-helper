import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params {
  params: { id: string }
}

// Options for the component-target picker in MenuItemOptionsEditor (#461/#467):
// live venue stock items, recipes, products and units. Read-only, narrow fields.
export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.view')
  if (denied) return denied

  const item = await prisma.menuItem.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const venueId = item.venueId
  const [menuItems, recipes, inventoryItems, uoms] = await Promise.all([
    prisma.menuItem.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true, swiftPosId: true },
      orderBy: { name: 'asc' },
    }),
    prisma.recipe.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    prisma.inventoryItem.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true, unit: true },
      orderBy: { name: 'asc' },
    }),
    prisma.unitOfMeasure.findMany({
      where: { OR: [{ venueId: null }, { venueId }], deletedAt: null },
      select: { id: true, name: true, kind: true },
      orderBy: { name: 'asc' },
    }),
  ])

  return NextResponse.json({
    menuItems: menuItems.filter((m) => m.id !== item.id),
    recipes,
    inventoryItems,
    uoms,
  })
}
