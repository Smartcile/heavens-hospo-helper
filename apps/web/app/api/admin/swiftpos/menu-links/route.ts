import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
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
import { ensureBuiltInUoms } from '@/lib/uom-builtins.server'
import { normaliseImportKey } from '@/lib/import/similarity'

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
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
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
    select: {
      id: true,
      name: true,
      swiftPosId: true,
      ledgerCategory: true,
      // Serve codes are reported alongside product codes (#666 Phase 5).
      serves: {
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: { id: true, label: true, swiftPosId: true },
      },
    },
    orderBy: { name: 'asc' },
  })

  // Additive product-import context (#379): fresh built-in categories plus the
  // venue's live recipes / inventory items for conflict preview, and whether
  // this session may create each target kind at this venue.
  await ensureBuiltInInventoryCategories(prisma)
  await ensureBuiltInUoms(prisma)
  const recipes = await prisma.recipe.findMany({
    where: { venueId, deletedAt: null },
    select: { id: true, name: true, yieldUnit: { select: { kind: true } } },
    orderBy: { name: 'asc' },
  })
  const inventoryItems = await prisma.inventoryItem.findMany({
    where: { venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      unit: true,
      densityGramsPerMl: true,
      weightPerUnitGrams: true,
      allergyInfo: true,
    },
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
  // Additive recipe-create references (#420): units, pantry entries and
  // recipe yields so the CREATE RECIPE modal can offer the same line editor
  // options as the Recipes page without extra requests.
  const uomRows = await prisma.unitOfMeasure.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      OR: [{ venueId: null, isBuiltIn: true }, { venueId }],
    },
    select: {
      id: true,
      name: true,
      baseUnit: true,
      conversionRatio: true,
      kind: true,
      venueId: true,
    },
    orderBy: { name: 'asc' },
  })
  const pantryRows = await prisma.ingredientReference.findMany({
    where: { deletedAt: null, OR: [{ venueId }, { venueId: null }] },
    select: {
      id: true,
      name: true,
      densityGramsPerMl: true,
      weightPerUnitGrams: true,
      notes: true,
      venueId: true,
    },
    orderBy: { name: 'asc' },
  })
  const uoms = dedupeByName(uomRows, venueId, (u) => ({
    id: u.id,
    name: u.name,
    baseUnit: u.baseUnit,
    conversionRatio: u.conversionRatio,
    kind: u.kind,
  }))
  const ingredientReferences = dedupeByName(pantryRows, venueId, (p) => ({
    id: p.id,
    name: p.name,
    densityGramsPerMl: p.densityGramsPerMl,
    weightPerUnitGrams: p.weightPerUnitGrams,
    notes: p.notes,
  }))
  const [canMenusCreate, canMenusEdit, canRecipesCreate, canInventoryCreate] = await Promise.all([
    canAccessAtVenue(session, venueId, 'ops.menus.create'),
    canAccessAtVenue(session, venueId, 'ops.menus.edit'),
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
    // Linking grant for the per-row CREATE PRODUCT / CREATE RECIPE actions.
    canLink: canMenusEdit,
    import: {
      canCreateRecipe: canMenusCreate && canRecipesCreate,
      canCreateStock: canMenusCreate && canInventoryCreate,
      // RETAIL also links the new product to its stock item (like the per-row
      // product modal), so it needs the linking grant too (#465).
      canCreateRetail: canMenusCreate && canInventoryCreate && canMenusEdit,
      canCreateProduct: canMenusCreate,
      recipes,
      inventoryItems,
      categories,
      uoms,
      ingredientReferences,
    },
  })
}

/**
 * Venue-scoped rows override a global row with the same normalised name (a
 * venue EACH unit wins over the built-in one). Stable order preserved.
 */
function dedupeByName<T extends { name: string; venueId?: string | null }, R>(
  rows: T[],
  venueId: string,
  map: (row: T) => R,
): R[] {
  const byName = new Map<string, T>()
  for (const row of rows) {
    const key = normaliseImportKey(row.name)
    if (!key) continue
    const existing = byName.get(key)
    if (!existing || (row.venueId === venueId && existing.venueId !== venueId)) {
      byName.set(key, row)
    }
  }
  return [...byName.values()].map(map)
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
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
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
