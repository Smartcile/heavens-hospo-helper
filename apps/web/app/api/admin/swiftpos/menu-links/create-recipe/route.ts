import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { checkRecipeLineUnits } from '@/lib/recipe-line-kinds.server'
import { resolveYieldUnit } from '@/lib/uom-builtins.server'
import { defaultMadeServe } from '@/lib/menu-serves'
import { normaliseImportKey } from '@/lib/import/similarity'
import {
  validateRecipeCreate,
  type RecipeCreateInput,
  type RecipeCreateLineInput,
} from '@/lib/swiftpos-create'

// Create a Recipe (with ingredient lines), the linked MenuItem carrying the
// SwiftPOS code and its MADE serve in one transaction (#420, #667). Dedicated
// route because POST /api/admin/recipes is deliberately prep-only and two
// calls would risk a half-created recipe. Local-only: never calls SwiftDOSnet
// and never pushes to WooCommerce. See MENUS.md §8.

class CreateRecipeConflictError extends Error {}
class CreateRecipeValidationError extends Error {}

function invalid(error: string) {
  return NextResponse.json({ error }, { status: 422 })
}

function optionalString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function optionalId(value: unknown): string | null {
  const trimmed = optionalString(value).trim()
  return trimmed || null
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const deniedMenus = await guardAccess(session, req, 'ops.menus.create')
  if (deniedMenus) return deniedMenus
  const deniedRecipes = await guardAccess(session, req, 'ops.recipes.create')
  if (deniedRecipes) return deniedRecipes
  const deniedLink = await guardAccess(session, req, 'ops.menus.edit')
  if (deniedLink) return deniedLink

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return invalid('INVALID REQUEST BODY')
  }

  const swiftPosId = optionalString(body.swiftPosId).trim()
  if (!swiftPosId) return invalid('SWIFTPOS CODE REQUIRED')

  const name = optionalString(body.name).trim()
  if (!name) return invalid('LOCAL NAME REQUIRED')

  const rawLines = body.lineItems
  if (rawLines !== undefined && !Array.isArray(rawLines)) {
    return invalid('LINE ITEMS MUST BE A LIST')
  }
  const lineItems: RecipeCreateLineInput[] = (Array.isArray(rawLines) ? rawLines : []).map(
    (raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
      const entry = raw as Record<string, unknown>
      return {
        qty: entry.qty,
        uomId: optionalString(entry.uomId).trim(),
        inventoryItemId: optionalId(entry.inventoryItemId),
        childRecipeId: optionalId(entry.childRecipeId),
        ingredientReferenceId: optionalId(entry.ingredientReferenceId),
      }
    },
  )

  const rawPrice =
    body.price === undefined || body.price === null || body.price === ''
      ? 0
      : body.price
  const rawYieldQty =
    body.yieldQty === undefined || body.yieldQty === null || body.yieldQty === ''
      ? 1
      : body.yieldQty

  const input: RecipeCreateInput = {
    name,
    price: rawPrice,
    swiftPosId,
    yieldQty: rawYieldQty,
    yieldUnitId: optionalString(body.yieldUnitId).trim(),
    prepTime: body.prepTime ?? null,
    lineItems,
  }

  // Field validation before touching the DB (conflicts need the live rows and
  // are checked again inside the transaction).
  const fieldCheck = validateRecipeCreate(input, { menuItems: [], recipes: [] })
  if (!fieldCheck.ok) return invalid(fieldCheck.errors[0])

  const lineError = await checkRecipeLineUnits(lineItems)
  if (lineError) return invalid(lineError)

  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  for (const key of ['ops.menus.create', 'ops.recipes.create', 'ops.menus.edit']) {
    if (!(await staffHasPermission(session.user.id, venueId, key))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  const storedName = normaliseImportKey(name)
  const instructions = optionalString(body.instructions).trim()
    ? optionalString(body.instructions)
    : null
  const shortDescription = optionalString(body.shortDescription).trim()
    ? optionalString(body.shortDescription)
    : null
  const description = optionalString(body.description).trim()
    ? optionalString(body.description)
    : null
  const dietaryInfo = optionalString(body.dietaryInfo).trim()
    ? optionalString(body.dietaryInfo)
    : null
  const prepTime =
    body.prepTime === undefined ||
    body.prepTime === null ||
    String(body.prepTime).trim() === ''
      ? null
      : Number(body.prepTime)

  try {
    const result = await prisma.$transaction(async (tx) => {
      // Fresh read of live rows inside the transaction.
      const menuItems = await tx.menuItem.findMany({
        where: { venueId, deletedAt: null },
        select: { id: true, name: true, swiftPosId: true },
      })
      const recipes = await tx.recipe.findMany({
        where: { venueId, deletedAt: null },
        select: { id: true, name: true },
      })
      const uoms = await tx.unitOfMeasure.findMany({
        where: {
          deletedAt: null,
          isActive: true,
          OR: [{ venueId: null, isBuiltIn: true }, { venueId }],
        },
        select: { id: true, name: true, baseUnit: true, conversionRatio: true, kind: true },
      })

      const check = validateRecipeCreate(input, { menuItems, recipes, uoms })
      if (!check.ok) {
        const conflict = check.issues.find(
          (issue) =>
            issue.code === 'CODE_TAKEN' ||
            issue.code === 'MENU_ITEM_NAME_EXISTS' ||
            issue.code === 'RECIPE_NAME_EXISTS',
        )
        if (conflict) throw new CreateRecipeConflictError(conflict.message)
        throw new CreateRecipeValidationError(check.errors[0] ?? 'INVALID RECIPE')
      }

      const yieldUnitId = input.yieldUnitId
        ? String(input.yieldUnitId).trim()
        : (await resolveYieldUnit(tx, venueId)).id

      const recipe = await tx.recipe.create({
        data: {
          venueId,
          name: storedName,
          yieldQty: Number(input.yieldQty),
          yieldUnitId,
          instructions,
          prepTime,
          isActive: true,
          ...(lineItems.length > 0
            ? {
                lineItems: {
                  create: lineItems.map((line, index) => ({
                    qty: Number(line.qty),
                    uomId: String(line.uomId),
                    inventoryItemId: line.inventoryItemId || null,
                    childRecipeId: line.childRecipeId || null,
                    ingredientReferenceId: line.ingredientReferenceId || null,
                    sortOrder: index,
                  })),
                },
              }
            : {}),
        },
        select: { id: true },
      })

      const menuItem = await tx.menuItem.create({
        data: {
          venueId,
          name: storedName,
          price: Number(input.price),
          recipeId: recipe.id,
          swiftPosId,
          wooProductId: null,
          isActive: true,
          description,
          shortDescription,
          dietaryInfo,
        },
        select: { id: true },
      })

      const serve = await tx.menuItemServe.create({
        data: { menuItemId: menuItem.id, venueId, ...defaultMadeServe(recipe.id) },
        select: { id: true },
      })

      return { recipeId: recipe.id, menuItemId: menuItem.id, serveId: serve.id }
    })

    return NextResponse.json({ ok: true, ...result })
  } catch (e) {
    if (e instanceof CreateRecipeConflictError) {
      return NextResponse.json({ error: e.message }, { status: 409 })
    }
    if (e instanceof CreateRecipeValidationError) return invalid(e.message)
    throw e
  }
}
