import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { MAX_BULK_LINKS } from '@/lib/swiftpos-link-planner'
import {
  normaliseImportPrice,
  planProductImports,
  type ProductImportConflictRow,
  type ProductImportRowInput,
  type ProductImportTarget,
} from '@/lib/swiftpos-import-planner'
import { ensureBuiltInInventoryCategories } from '@/lib/inventory-category-defaults.server'
import { resolveYieldUnit } from '@/lib/uom-builtins.server'

// Import SwiftPOS products as local recipes, stock items or retail products
// (plus a MenuItem carrying the SwiftPOS code for all three; RETAIL also gets
// a 1:1 EACH serve to the new stock item). Local-only: never calls SwiftDOSnet
// and never pushes to WooCommerce. One transaction, all-or-nothing — any
// conflict 409s `IMPORT CONFLICTS` with zero writes. See MENUS.md §8.

class ImportConflictError extends Error {
  readonly conflicts: ProductImportConflictRow[]

  constructor(conflicts: ProductImportConflictRow[]) {
    super('IMPORT CONFLICTS')
    this.name = 'ImportConflictError'
    this.conflicts = conflicts
  }
}

interface CreatedImportRow {
  inventoryCode: string
  menuItemId: string
  recipeId?: string
  inventoryItemId?: string
  serveId?: string
}

function invalid(error: string) {
  return NextResponse.json({ error }, { status: 422 })
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const deniedMenus = await guardAccess(session, req, 'ops.menus.create')
  if (deniedMenus) return deniedMenus

  const body = (await req.json().catch(() => null)) as
    | { venueId?: unknown; rows?: unknown }
    | null

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return invalid('INVALID REQUEST BODY')
  }
  if (!Array.isArray(body.rows)) return invalid('ROWS REQUIRED')
  if (body.rows.length === 0) return invalid('NO PRODUCTS TO IMPORT')
  if (body.rows.length > MAX_BULK_LINKS) {
    return invalid(`TOO MANY PRODUCTS — MAX ${MAX_BULK_LINKS} PER BATCH`)
  }

  const rows: ProductImportRowInput[] = []
  let anyRecipe = false
  let anyStock = false
  let anyRetail = false
  for (const raw of body.rows) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return invalid('INVALID ROW')
    }
    const entry = raw as Record<string, unknown>
    const inventoryCode = typeof entry.inventoryCode === 'string' ? entry.inventoryCode.trim() : ''
    if (!inventoryCode) return invalid('SWIFTPOS CODE REQUIRED')
    const target = entry.target
    if (target !== 'RECIPE' && target !== 'STOCK' && target !== 'RETAIL') {
      return invalid('INVALID IMPORT TARGET')
    }
    const typedTarget: ProductImportTarget = target
    if (typedTarget === 'RECIPE') anyRecipe = true
    else anyStock = true
    if (typedTarget === 'RETAIL') anyRetail = true

    const categoryId = typeof entry.categoryId === 'string' ? entry.categoryId.trim() : ''
    if (typedTarget !== 'RECIPE' && !categoryId) {
      return invalid('INVENTORY CATEGORY REQUIRED')
    }

    rows.push({
      inventoryCode,
      description: optionalString(entry.description),
      localName: typeof entry.localName === 'string' ? entry.localName : null,
      price: normaliseImportPrice(entry.price),
      category: optionalString(entry.category),
      masterGroupName: optionalString(entry.masterGroupName),
      printGroupName: optionalString(entry.printGroupName),
      active: typeof entry.active === 'boolean' ? entry.active : undefined,
      discontinued: typeof entry.discontinued === 'boolean' ? entry.discontinued : undefined,
      target: typedTarget,
      categoryId: typedTarget !== 'RECIPE' ? categoryId : null,
    })
  }

  if (anyRecipe) {
    const deniedRecipes = await guardAccess(session, req, 'ops.recipes.create')
    if (deniedRecipes) return deniedRecipes
  }
  if (anyStock) {
    const deniedInventory = await guardAccess(session, req, 'ops.inventory.create')
    if (deniedInventory) return deniedInventory
  }
  // RETAIL creates the product + stock link like the per-row product modal, so
  // it also requires the linking grant (`ops.menus.edit`, owner decision #465).
  if (anyRetail) {
    const deniedMenusEdit = await guardAccess(session, req, 'ops.menus.edit')
    if (deniedMenusEdit) return deniedMenusEdit
  }

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.menus.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (
    anyRecipe &&
    !(await staffHasPermission(session.user.id, venueId, 'ops.recipes.create'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (
    anyStock &&
    !(await staffHasPermission(session.user.id, venueId, 'ops.inventory.create'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (
    anyRetail &&
    !(await staffHasPermission(session.user.id, venueId, 'ops.menus.edit'))
  ) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Fresh read + planner against live rows inside the transaction.
      await ensureBuiltInInventoryCategories(tx)

      const menuItems = await tx.menuItem.findMany({
        where: { venueId, deletedAt: null },
        select: { id: true, name: true, swiftPosId: true },
      })
      const recipes = await tx.recipe.findMany({
        where: { venueId, deletedAt: null },
        select: { id: true, name: true },
      })
      const inventoryItems = await tx.inventoryItem.findMany({
        where: { venueId, deletedAt: null },
        select: { id: true, name: true },
      })
      const categories = await tx.inventoryCategory.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          OR: [{ venueId: null, isBuiltIn: true }, { venueId }],
        },
        select: { id: true, name: true, isActive: true },
      })

      const plan = planProductImports(rows, {
        menuItems,
        recipes,
        inventoryItems,
        categories,
      })
      if (!plan.canApply) throw new ImportConflictError(plan.conflicts)

      const needsYieldUnit = plan.rows.some(
        (row) => row.target === 'RECIPE' || row.target === 'RETAIL',
      )
      const yieldUnitId = needsYieldUnit ? (await resolveYieldUnit(tx, venueId)).id : null

      const createdRows: CreatedImportRow[] = []
      let recipeCount = 0
      let inventoryCount = 0
      let menuItemCount = 0
      let serveCount = 0

      for (const row of plan.rows) {
        if (row.target === 'RECIPE') {
          if (!yieldUnitId) throw new Error('EACH YIELD UNIT COULD NOT BE CREATED')
          const recipe = await tx.recipe.create({
            data: {
              venueId,
              name: row.localName,
              yieldQty: 1,
              yieldUnitId,
              instructions: null,
              prepTime: null,
              isActive: true,
            },
            select: { id: true },
          })
          const menuItem = await tx.menuItem.create({
            data: {
              venueId,
              name: row.localName,
              price: row.price,
              recipeId: recipe.id,
              swiftPosId: row.inventoryCode,
              wooProductId: null,
              isActive: true,
            },
            select: { id: true },
          })
          recipeCount += 1
          menuItemCount += 1
          createdRows.push({
            inventoryCode: row.inventoryCode,
            menuItemId: menuItem.id,
            recipeId: recipe.id,
          })
        } else {
          const categoryId = row.categoryId
          if (!categoryId) throw new Error('INVENTORY CATEGORY REQUIRED')
          const inventoryItem = await tx.inventoryItem.create({
            data: {
              venueId,
              name: row.localName,
              categoryId,
              unit: 'EA',
              defaultParLevel: 0,
              totalQty: 0,
              isActive: true,
            },
            select: { id: true },
          })
          const menuItem = await tx.menuItem.create({
            data: {
              venueId,
              name: row.localName,
              price: row.price,
              recipeId: null,
              swiftPosId: row.inventoryCode,
              wooProductId: null,
              isActive: true,
            },
            select: { id: true },
          })
          inventoryCount += 1
          menuItemCount += 1
          let serveId: string | undefined
          if (row.target === 'RETAIL') {
            if (!yieldUnitId) throw new Error('EACH YIELD UNIT COULD NOT BE CREATED')
            const serve = await tx.menuItemServe.create({
              data: {
                menuItemId: menuItem.id,
                venueId,
                label: null,
                method: 'OTHER',
                recipeId: null,
                inventoryItemId: inventoryItem.id,
                qty: 1,
                uomId: yieldUnitId,
                sortOrder: 0,
              },
              select: { id: true },
            })
            serveId = serve.id
            serveCount += 1
          }
          createdRows.push({
            inventoryCode: row.inventoryCode,
            menuItemId: menuItem.id,
            inventoryItemId: inventoryItem.id,
            ...(serveId ? { serveId } : {}),
          })
        }
      }

      return {
        created: {
          recipes: recipeCount,
          inventoryItems: inventoryCount,
          menuItems: menuItemCount,
          serves: serveCount,
        },
        rows: createdRows,
      }
    })

    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof ImportConflictError) {
      return NextResponse.json(
        { error: 'IMPORT CONFLICTS', conflicts: e.conflicts },
        { status: 409 },
      )
    }
    throw e
  }
}
