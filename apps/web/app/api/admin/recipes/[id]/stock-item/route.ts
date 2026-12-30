// #666 Phase 2a — made products can be stocked and counted.
//
// "STOCK THIS RECIPE" creates (or reuses) an ordinary InventoryItem backing the
// recipe and links it through the `@unique` `Recipe.stockItemId`:
//   POST   /api/admin/recipes/[id]/stock-item  create/reuse/revive + link
//   DELETE /api/admin/recipes/[id]/stock-item  unlink (blocked while in use)
//
// The backing item counts, stocks, sells and serves like any other item; the
// drawdown twin (`explodeRecipeForDrawdown`) stops at a stocked recipe and draws
// this item in yield units instead of exploding its ingredients.
//
// Lifecycle (`@unique` spans soft-deleted rows):
//   - a recipe already linked to a LIVE item is a 409 (never silently re-link)
//   - a recipe linked to a SOFT-DELETED item revives that item in place
//   - an unlinked recipe reuses a same-name item when it is unlinked, or when it
//     is still referenced by a SOFT-DELETED recipe (that stale link is cleared
//     first); a live same-name item tied to another live recipe is skipped
//   - a soft-deleted same-name item is revived with the submitted stock fields
//   - inventory delete/purge is blocked by `findInventoryBlockers` (RECIPE_STOCK)
//     while any recipe still points at the item; recipe delete is blocked while
//     it is stocked — unstock first
//   - UNSTOCK only blocks on live authoring/structural references
//     (`unstockBlockers`): historical rows such as stocktake lines never block.

import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { ensureMadePrepCategory } from '@/lib/inventory-category-defaults.server'
import { findInventoryBlockers } from '@/lib/inventory-usage.server'
import { INVENTORY_IN_USE_ERROR, unstockBlockers } from '@/lib/inventory-usage'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

interface Params {
  params: { id: string }
}

interface StockBody {
  venueId?: unknown
  categoryId?: unknown
  totalQty?: unknown
  costPrice?: unknown
}

const STOCK_ITEM_SELECT = {
  id: true,
  name: true,
  unit: true,
  totalQty: true,
  costPrice: true,
  countingUnitId: true,
  categoryId: true,
  deletedAt: true,
  category: { select: { id: true, name: true, tab: true } },
  stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
} as const

function parseOpeningQty(value: unknown): number | null {
  if (value === undefined || value === null || value === '') return 0
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return null
  return n
}

function parseOptionalCost(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null || value === '') return { ok: true, value: null }
  const n = typeof value === 'number' ? value : Number(String(value).trim())
  if (!Number.isFinite(n) || n < 0) return { ok: false }
  return { ok: true, value: n }
}

function bodyFrom(raw: unknown): StockBody {
  return raw && typeof raw === 'object' ? (raw as StockBody) : {}
}

/**
 * Same-name reuse is only safe when the existing item is COUNT/EA-compatible:
 * a KG/L item has no sensible meaning as a make-stock backing product in v1.
 */
function isCountCompatible(item: {
  countingUnitId: string | null
  countingUnit: { kind: string } | null
  unit: string | null
}): boolean {
  if (item.countingUnitId) return item.countingUnit?.kind === 'COUNT'
  const unit = (item.unit || '').trim().toUpperCase()
  return unit === '' || ['EA', 'EACH', 'SET', 'PAIR', 'UNIT'].includes(unit)
}

function requestedVenueId(req: NextRequest, body: StockBody): string | null {
  if (typeof body.venueId === 'string' && body.venueId.trim()) return body.venueId
  const q = req.nextUrl?.searchParams?.get('venueId')
  return q ? q : null
}

export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.recipes.edit')
  if (denied) return denied

  const rawBody = await req.json().catch(() => ({}))
  const body = bodyFrom(rawBody)
  const scoped = requireScopedVenueId(session, req, requestedVenueId(req, body))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId

  const recipe = await prisma.recipe.findFirst({
    where: { id: params.id, deletedAt: null },
    select: {
      id: true,
      venueId: true,
      name: true,
      yieldQty: true,
      yieldUnitId: true,
      stockItemId: true,
      yieldUnit: { select: { id: true, name: true, baseUnit: true, kind: true, conversionRatio: true } },
      stockItem: { select: { id: true, deletedAt: true } },
    },
  })
  if (!recipe) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (recipe.venueId !== venueId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.recipes.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // v1 restriction (open question 3): stocktake counts are whole numbers, so a
  // stocked made product must yield in a COUNT unit (EA). L/kg made stock is
  // rejected rather than silently truncated.
  if (recipe.yieldUnit.kind !== 'COUNT') {
    return NextResponse.json(
      { error: 'ONLY COUNT (EA) YIELD UNITS CAN BE STOCKED IN V1' },
      { status: 400 },
    )
  }
  if (recipe.stockItemId && recipe.stockItem && !recipe.stockItem.deletedAt) {
    return NextResponse.json({ error: 'THIS RECIPE IS ALREADY STOCKED' }, { status: 409 })
  }

  const totalQty = parseOpeningQty(body.totalQty)
  if (totalQty === null) {
    return NextResponse.json(
      { error: 'OPENING QUANTITY MUST BE A WHOLE NUMBER ZERO OR MORE' },
      { status: 400 },
    )
  }
  const cost = parseOptionalCost(body.costPrice)
  if (!cost.ok) {
    return NextResponse.json(
      { error: 'COST PRICE MUST BE A FINITE NUMBER ZERO OR MORE' },
      { status: 400 },
    )
  }

  let chosenCategoryId: string | null = null
  if (typeof body.categoryId === 'string' && body.categoryId.trim()) {
    const wanted = body.categoryId.trim()
    const category = await prisma.inventoryCategory.findFirst({
      where: {
        id: wanted,
        deletedAt: null,
        OR: [{ venueId }, { venueId: null, isBuiltIn: true }],
      },
      select: { id: true },
    })
    if (!category) return NextResponse.json({ error: 'CATEGORY NOT FOUND' }, { status: 400 })
    chosenCategoryId = category.id
  } else if (body.categoryId !== undefined && body.categoryId !== null && body.categoryId !== '') {
    return NextResponse.json({ error: 'CATEGORY NOT FOUND' }, { status: 400 })
  }

  const stockFields = {
    name: recipe.name.trim().toUpperCase(),
    // `unit` is the display fallback; countingUnitId drives the canonical kind.
    unit: (recipe.yieldUnit.baseUnit || 'ea').toUpperCase(),
    countingUnitId: recipe.yieldUnitId,
    totalQty,
    costPrice: cost.value,
  }

  type TxResult =
    | { ok: true; stockItemId: string; created: boolean }
    | { ok: false; status: number; error: string }

  const result = await prisma.$transaction(async (tx): Promise<TxResult> => {
    const resolveCategory = async (): Promise<string> => {
      if (chosenCategoryId) return chosenCategoryId
      const made = await ensureMadePrepCategory(tx)
      return made.id
    }

    if (recipe.stockItemId) {
      const existing = recipe.stockItem
      if (existing && !existing.deletedAt) {
        return { ok: false, status: 409, error: 'THIS RECIPE IS ALREADY STOCKED' }
      }
      if (existing && existing.deletedAt) {
        // Revive the recipe's own soft-deleted backing item in place.
        const categoryId = await resolveCategory()
        await tx.inventoryItem.update({
          where: { id: existing.id },
          data: { ...stockFields, categoryId, deletedAt: null },
        })
        return { ok: true, stockItemId: existing.id, created: false }
      }
      // Defensive: a dangling link (the FK normally prevents this) is cleared
      // so a fresh backing item can be linked.
      await tx.recipe.update({ where: { id: recipe.id }, data: { stockItemId: null } })
    }

    const candidates = await tx.inventoryItem.findMany({
      where: { venueId, name: stockFields.name },
      select: {
        id: true,
        name: true,
        unit: true,
        deletedAt: true,
        countingUnitId: true,
        countingUnit: { select: { kind: true } },
        recipeStock: { select: { id: true, deletedAt: true } },
      },
      orderBy: { createdAt: 'asc' },
    })
    // Reusable = not currently backing another LIVE recipe. A stale link from a
    // soft-deleted recipe is cleared below before re-linking (@unique).
    const reusable = candidates.filter((c) => !c.recipeStock || c.recipeStock.deletedAt)
    const live = reusable.find((c) => !c.deletedAt)
    const dead = reusable.find((c) => c.deletedAt)

    if (live) {
      if (!isCountCompatible(live)) {
        return {
          ok: false,
          status: 409,
          error: `THE EXISTING STOCK ITEM ${live.name} IS NOT COUNTED IN EACH — EDIT IT BEFORE STOCKING`,
        }
      }
      if (live.recipeStock) {
        await tx.recipe.update({ where: { id: live.recipeStock.id }, data: { stockItemId: null } })
      }
      await tx.recipe.update({ where: { id: recipe.id }, data: { stockItemId: live.id } })
      return { ok: true, stockItemId: live.id, created: false }
    }

    if (dead) {
      const categoryId = await resolveCategory()
      if (dead.recipeStock) {
        await tx.recipe.update({ where: { id: dead.recipeStock.id }, data: { stockItemId: null } })
      }
      await tx.inventoryItem.update({
        where: { id: dead.id },
        data: { ...stockFields, categoryId, deletedAt: null },
      })
      await tx.recipe.update({ where: { id: recipe.id }, data: { stockItemId: dead.id } })
      return { ok: true, stockItemId: dead.id, created: false }
    }

    const categoryId = await resolveCategory()
    const created = await tx.inventoryItem.create({
      data: {
        venueId,
        name: stockFields.name,
        categoryId,
        unit: stockFields.unit,
        countingUnitId: stockFields.countingUnitId,
        totalQty: stockFields.totalQty,
        costPrice: stockFields.costPrice,
      },
      select: { id: true },
    })
    await tx.recipe.update({ where: { id: recipe.id }, data: { stockItemId: created.id } })
    return { ok: true, stockItemId: created.id, created: true }
  })

  if (!result.ok) {
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  const stockItem = await prisma.inventoryItem.findUnique({
    where: { id: result.stockItemId },
    select: STOCK_ITEM_SELECT,
  })
  return NextResponse.json(
    { recipeId: recipe.id, created: result.created, stockItem },
    { status: result.created ? 201 : 200 },
  )
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.recipes.edit')
  if (denied) return denied

  const rawBody = await req.json().catch(() => ({}))
  const body = bodyFrom(rawBody)
  const scoped = requireScopedVenueId(session, req, requestedVenueId(req, body))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId

  const recipe = await prisma.recipe.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true, stockItemId: true },
  })
  if (!recipe) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (recipe.venueId !== venueId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.recipes.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!recipe.stockItemId) {
    return NextResponse.json({ error: 'THIS RECIPE IS NOT STOCKED' }, { status: 409 })
  }

  // Unlinking is blocked only by live authoring/structural references
  // (serves, recipe lines, option choices, menu links, ...). Historical /
  // append-only rows (stocktakes, purchases, invoices, deliveries, price
  // history, ...) and the recipe's own RECIPE_STOCK link never block — every
  // stocktake auto-includes the item, so those must not lock it out forever.
  const blockers = unstockBlockers(await findInventoryBlockers(recipe.stockItemId))
  if (blockers.length > 0) {
    return NextResponse.json({ error: INVENTORY_IN_USE_ERROR, blockers }, { status: 409 })
  }

  await prisma.recipe.update({ where: { id: recipe.id }, data: { stockItemId: null } })
  return NextResponse.json({ ok: true })
}
