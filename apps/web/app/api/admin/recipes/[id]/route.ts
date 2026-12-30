import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { checkRecipeLineUnits } from '@/lib/recipe-line-kinds.server'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.recipes.edit')
  if (denied) return denied

  const recipe = await prisma.recipe.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true, yieldUnitId: true, stockItemId: true },
  })
  if (!recipe) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, recipe.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, recipe.venueId, 'ops.recipes.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { name, yieldQty, yieldUnitId, instructions, prepTime, lineItems, linkToMenu, price, wooProductId, wooCategoryId, imageUrl, shortDescription, isVariable, variations, dietaryInfo, swiftPosId, tastingNotes, vintage, howToServe } = await req.json()

  // #666 Phase 2a: a stocked recipe's backing item is counted in yield units,
  // so its yield unit must stay COUNT (EA). Count→count edits are allowed; a
  // change to MASS/VOLUME (or a blank/unknown unit) is a 400 — same rule and
  // message as STOCK THIS RECIPE.
  if (recipe.stockItemId && yieldUnitId !== undefined) {
    const nextYieldUnitId = typeof yieldUnitId === 'string' ? yieldUnitId.trim() : ''
    if (!nextYieldUnitId || (nextYieldUnitId !== recipe.yieldUnitId)) {
      const uom = nextYieldUnitId
        ? await prisma.unitOfMeasure.findUnique({ where: { id: nextYieldUnitId }, select: { kind: true } })
        : null
      if (!uom || uom.kind !== 'COUNT') {
        return NextResponse.json(
          { error: 'ONLY COUNT (EA) YIELD UNITS CAN BE STOCKED IN V1' },
          { status: 400 },
        )
      }
    }
  }

  const data: Record<string, unknown> = {}
  if (name !== undefined) data.name = String(name).toUpperCase().trim()
  if (yieldQty !== undefined) data.yieldQty = parseFloat(String(yieldQty)) || 1
  if (yieldUnitId !== undefined) data.yieldUnitId = yieldUnitId
  if (instructions !== undefined) data.instructions = instructions || null
  if (prepTime !== undefined) data.prepTime = prepTime ? parseInt(String(prepTime)) : null

  if (lineItems !== undefined) {
    const lineError = await checkRecipeLineUnits(lineItems)
    if (lineError) return NextResponse.json({ error: lineError }, { status: 400 })
  }

  const txResult = await prisma.$transaction(async (tx) => {
    const r = await tx.recipe.update({ where: { id: params.id }, data })

    if (lineItems !== undefined) {
      await tx.recipeLineItem.deleteMany({ where: { recipeId: params.id } })
      if (Array.isArray(lineItems) && lineItems.length > 0) {
        for (let idx = 0; idx < lineItems.length; idx++) {
          const li = lineItems[idx]
          await tx.recipeLineItem.create({
            data: {
              recipeId: params.id,
              qty: parseFloat(String(li.qty)) || 1,
              uomId: li.uomId,
              inventoryItemId: li.inventoryItemId || null,
              childRecipeId: li.childRecipeId || null,
              ingredientReferenceId: li.ingredientReferenceId || null,
              sortOrder: idx,
            },
          })
        }
      }
    }

    // Recipes are prep/BOM only. Menu items (the sold products) are authored
    // separately in INVENTORY -> MENU ITEMS.
    const updated = await tx.recipe.findUnique({
      where: { id: params.id },
      include: {
        yieldUnit: { select: { id: true, name: true, kind: true } },
        lineItems: {
          include: {
            inventoryItem: { select: { id: true, name: true, unit: true } },
            childRecipe: { select: { id: true, name: true } },
            ingredientReference: { select: { id: true, name: true, densityGramsPerMl: true, weightPerUnitGrams: true, notes: true } },
            uom: { select: { id: true, name: true } },
          },
          orderBy: { sortOrder: 'asc' },
        },
        menuItems: {
          select: { id: true, price: true, wooProductId: true, wooCategoryId: true, imageUrl: true, shortDescription: true, isVariable: true, variations: true, dietaryInfo: true, swiftPosId: true, tastingNotes: true, vintage: true, howToServe: true },
          where: { deletedAt: null },
        },
        stockItem: {
          select: {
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
          },
        },
      },
    })
    return { updated }
  })

  const result = { ...(txResult.updated as any), menuItem: (txResult.updated as any)?.menuItems?.[0] ?? null }

  return NextResponse.json(result)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.recipes.delete')
  if (denied) return denied

  const recipe = await prisma.recipe.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true, stockItemId: true },
  })
  if (!recipe) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, recipe.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, recipe.venueId, 'ops.recipes.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  // #666 Phase 2a: a stocked recipe owns a `@unique` backing InventoryItem.
  // Unstock it first (DELETE .../stock-item) so the link is never orphaned.
  if (recipe.stockItemId) {
    return NextResponse.json(
      { error: 'THIS RECIPE IS STOCKED — UNSTOCK IT BEFORE DELETING' },
      { status: 409 },
    )
  }

  await prisma.recipe.update({ where: { id: params.id }, data: { deletedAt: new Date() } })
  return NextResponse.json({ success: true })
}
