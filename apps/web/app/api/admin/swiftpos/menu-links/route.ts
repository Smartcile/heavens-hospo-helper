import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { fetchProducts, swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { buildProductLinks } from '@/lib/swiftpos-products'
import { codeConflictMessage, findCodeHolder } from '@/lib/swiftpos-link-planner'
import { ensureBuiltInInventoryCategories } from '@/lib/inventory-category-defaults.server'

// The SwiftPOS ↔ product mapping view. Reads the SwiftDOSnet product master and
// joins each `InventoryCode` to a local product via `MenuItem.swiftPosId`.
// Read-only against SwiftDOSnet; PUT only writes the local mapping column and
// deliberately does NOT push to WooCommerce (a POS code is not a Woo field).
// See MENUS.md §8.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }
  if (!resolved.context.connection || !resolved.context.baseUrl) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const identity = await resolveSwiftPosIdentity(resolved.context.connection)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  let products
  try {
    products = await fetchProducts(resolved.context.connection)
  } catch (e) {
    const failure = swiftPosFailureResponse(e)
    return NextResponse.json(failure.body, { status: failure.status })
  }

  const menuItems = await prisma.menuItem.findMany({
    where: { venueId, deletedAt: null },
    select: { id: true, name: true, swiftPosId: true },
    orderBy: { name: 'asc' },
  })

  // Additive product-import context (#379): fresh built-in categories plus the
  // venue's live recipes / inventory items for conflict preview, and whether
  // this session may create each target kind at this venue.
  await ensureBuiltInInventoryCategories(prisma)
  const recipes = await prisma.recipe.findMany({
    where: { venueId, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  })
  const inventoryItems = await prisma.inventoryItem.findMany({
    where: { venueId, deletedAt: null },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  })
  const categories = await prisma.inventoryCategory.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      OR: [{ venueId: null, isBuiltIn: true }, { venueId }],
    },
    select: { id: true, name: true, isActive: true },
    orderBy: [{ isBuiltIn: 'desc' }, { name: 'asc' }],
  })
  const [canMenusCreate, canRecipesCreate, canInventoryCreate] = await Promise.all([
    canAccessAtVenue(session, venueId, 'ops.menus.create'),
    canAccessAtVenue(session, venueId, 'ops.recipes.create'),
    canAccessAtVenue(session, venueId, 'ops.inventory.create'),
  ])

  return NextResponse.json({
    venueId,
    venueName: venue.name,
    baseUrl: resolved.context.baseUrl,
    total: products.total,
    truncated: products.truncated,
    menuItems,
    ...buildProductLinks(products.rows, menuItems, { truncated: products.truncated }),
    import: {
      canCreateRecipe: canMenusCreate && canRecipesCreate,
      canCreateStock: canMenusCreate && canInventoryCreate,
      recipes,
      inventoryItems,
      categories,
    },
  })
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const body = (await req.json().catch(() => null)) as {
    venueId?: string
    menuItemId?: string
    swiftPosId?: string | null
  } | null

  const menuItemId = String(body?.menuItemId ?? '').trim()
  if (!menuItemId) return NextResponse.json({ error: 'PRODUCT REQUIRED' }, { status: 400 })

  const item = await prisma.menuItem.findFirst({
    where: { id: menuItemId, deletedAt: null },
    select: { id: true, name: true, venueId: true },
  })
  if (!item) return NextResponse.json({ error: 'PRODUCT NOT FOUND' }, { status: 404 })

  const scoped = resolveScopedVenueId(session, req, body?.venueId ?? item.venueId)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (item.venueId !== scoped.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const raw = typeof body?.swiftPosId === 'string' ? body.swiftPosId.trim() : ''
  const swiftPosId = raw || null

  if (swiftPosId) {
    const linked = await prisma.menuItem.findMany({
      where: { venueId: item.venueId, deletedAt: null, swiftPosId: { not: null } },
      select: { id: true, name: true, swiftPosId: true },
    })
    const conflict = findCodeHolder(linked, item.id, swiftPosId)
    if (conflict) {
      return NextResponse.json(
        { error: codeConflictMessage(conflict.name, swiftPosId) },
        { status: 409 },
      )
    }
  }

  const updated = await prisma.menuItem.update({
    where: { id: item.id },
    data: { swiftPosId },
    select: { id: true, name: true, swiftPosId: true },
  })

  return NextResponse.json({ ok: true, menuItem: updated })
}
