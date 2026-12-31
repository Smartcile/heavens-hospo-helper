import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { isGiftCardCategorized } from '@/lib/gift-cards-woo'
import { effectiveMenuPrice, venueSharesScope } from '@/lib/venue-sharing'
import { variationSizes } from '@/lib/menu-lines'
import { normaliseOptionAction } from '@/lib/menu-options'
import {
  filterProducts,
  normaliseProductFilter,
  stockOnHandFor,
  type ProductBuild,
  type ProductBuildLine,
  type ProductCard,
  type ProductMenuUse,
  type ProductOptionChoice,
  type ProductOptionGroup,
  type ProductOptionUse,
  type ProductPosCode,
  type ProductRecipeLineUse,
  type ProductServe,
  type ProductServeUse,
  type ProductSupplier,
  type ProductUsedIn,
  type ProductUse,
  type StockOnHand,
} from '@/lib/products'

// #666 Phase 4 — GET /api/admin/products: the single PRODUCTS catalogue.
// Aggregates stock items (PURCHASED), recipes (MADE) and menu items (SOLD,
// local + shared in) in a few batched queries. Guard: ops.inventory.view.
// Venue-scoped with resolveScopedVenueId (like keg-tally). Read-only.

const RECIPE_STOCK_ITEM_SELECT = {
  id: true,
  name: true,
  unit: true,
  totalQty: true,
  costPrice: true,
  deletedAt: true,
  category: { select: { id: true, name: true } },
  supplier: { select: { id: true, name: true, deletedAt: true } },
  stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
}

const RECIPE_LINE_INCLUDE = {
  orderBy: { sortOrder: 'asc' as const },
  include: {
    inventoryItem: { select: { id: true, name: true, unit: true } },
    childRecipe: { select: { id: true, name: true, deletedAt: true } },
    ingredientReference: { select: { id: true, name: true } },
    uom: { select: { id: true, name: true } },
  },
}

const OPTION_GROUP_INCLUDE = {
  where: { deletedAt: null },
  orderBy: { sortOrder: 'asc' as const },
  include: {
    choices: {
      where: { deletedAt: null },
      orderBy: { sortOrder: 'asc' as const },
      include: {
        menuItem: { select: { id: true, name: true } },
        recipe: { select: { id: true, name: true } },
        inventoryItem: { select: { id: true, name: true, unit: true } },
        uom: { select: { id: true, name: true } },
      },
    },
  },
}

const MENU_ITEM_INCLUDE = {
  recipe: {
    select: {
      id: true,
      name: true,
      deletedAt: true,
      yieldQty: true,
      yieldUnit: { select: { name: true } },
      stockItem: { select: RECIPE_STOCK_ITEM_SELECT },
      lineItems: RECIPE_LINE_INCLUDE,
    },
  },
  serves: {
    where: { deletedAt: null },
    orderBy: { sortOrder: 'asc' as const },
    include: {
      uom: { select: { id: true, name: true, kind: true } },
      recipe: { select: { id: true, name: true } },
      inventoryItem: { select: { id: true, name: true, unit: true } },
      pricePeriods: {
        orderBy: { sortOrder: 'asc' as const },
        select: { label: true, price: true, dayOfWeek: true, fromTime: true, toTime: true },
      },
    },
  },
  optionGroups: OPTION_GROUP_INCLUDE,
  menuLinks: {
    where: { menu: { deletedAt: null } },
    include: { menu: { select: { id: true, name: true, venueId: true } } },
  },
}

interface StockItemRow {
  id: string
  name: string
  unit: string
  totalQty: number
  costPrice?: number | null
  deletedAt: Date | null
  category?: { id: string; name: string } | null
  supplier?: { id: string; name: string; deletedAt: Date | null } | null
  stockBalance?: { qty: number; unit: string | null; deletedAt: Date | null } | null
}

interface RecipeLineRow {
  id: string
  qty: number
  notes?: string | null
  inventoryItemId?: string | null
  childRecipeId?: string | null
  inventoryItem?: { id: string; name: string; unit: string } | null
  childRecipe?: { id: string; name: string; deletedAt: Date | null } | null
  ingredientReference?: { id: string; name: string } | null
  uom?: { id: string; name: string } | null
}

interface RecipeRow {
  id: string
  name: string
  deletedAt: Date | null
  isActive?: boolean
  yieldQty: number
  yieldUnit?: { name: string } | null
  stockItem?: StockItemRow | null
  lineItems?: RecipeLineRow[]
}

interface ServeRow {
  id: string
  label: string | null
  method: string
  qty: number
  swiftPosId?: string | null
  price?: number | null
  recipeId?: string | null
  inventoryItemId?: string | null
  uom?: { id: string; name: string; kind: string } | null
  recipe?: { id: string; name: string } | null
  inventoryItem?: { id: string; name: string; unit: string } | null
  pricePeriods?: {
    label: string | null
    price: number
    dayOfWeek: number
    fromTime: string
    toTime: string | null
  }[]
}

interface ChoiceRow {
  id: string
  name: string
  priceDelta: number
  action?: string | null
  isDefault?: boolean
  swiftPosCode?: string | null
  menuItemId?: string | null
  recipeId?: string | null
  inventoryItemId?: string | null
  menuItem?: { id: string; name: string } | null
  recipe?: { id: string; name: string } | null
  inventoryItem?: { id: string; name: string; unit: string } | null
  uom?: { id: string; name: string } | null
}

interface OptionGroupRow {
  id: string
  name: string
  minSelect: number
  maxSelect: number
  choices?: ChoiceRow[]
}

interface MenuItemRow {
  id: string
  venueId: string
  name: string
  price: number
  swiftPosId?: string | null
  wooCategoryId?: string | null
  isActive: boolean
  variations?: unknown
  recipeId?: string | null
  deletedAt: Date | null
  recipe?: RecipeRow | null
  serves?: ServeRow[]
  optionGroups?: OptionGroupRow[]
  menuLinks?: { menu: { id: string; name: string; venueId: string; deletedAt?: Date | null } }[]
}

interface LoadedItem {
  row: MenuItemRow
  isShared: boolean
  sharedFromVenueId: string | null
  sharedFromVenueName: string | null
  priceOverride: number | null
}

function pushTo<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}

function supplierOf(item: StockItemRow | null | undefined): ProductSupplier | null {
  if (!item?.supplier || item.supplier.deletedAt) return null
  return { id: item.supplier.id, name: item.supplier.name }
}

function liveStockItem(item: StockItemRow | null | undefined): StockItemRow | null {
  return item && !item.deletedAt ? item : null
}

function buildLine(line: RecipeLineRow): ProductBuildLine {
  const uomName = line.uom?.name ?? null
  const notes = line.notes ?? null
  if (line.childRecipe) {
    return {
      id: line.id,
      kind: 'RECIPE',
      targetId: line.childRecipe.id,
      name: line.childRecipe.name,
      qty: line.qty,
      uomName,
      notes,
    }
  }
  if (line.inventoryItem) {
    return {
      id: line.id,
      kind: 'STOCK',
      targetId: line.inventoryItem.id,
      name: line.inventoryItem.name,
      qty: line.qty,
      uomName,
      notes,
    }
  }
  if (line.ingredientReference) {
    return {
      id: line.id,
      kind: 'PANTRY',
      targetId: line.ingredientReference.id,
      name: line.ingredientReference.name,
      qty: line.qty,
      uomName,
      notes,
    }
  }
  return { id: line.id, kind: 'STOCK', targetId: null, name: 'UNKNOWN INGREDIENT', qty: line.qty, uomName, notes }
}

function recipeBuild(recipe: RecipeRow | null | undefined): ProductBuild | null {
  if (!recipe || recipe.deletedAt) return null
  return {
    recipeId: recipe.id,
    recipeName: recipe.name,
    yieldQty: recipe.yieldQty ?? 1,
    yieldUnit: recipe.yieldUnit?.name ?? null,
    lines: (recipe.lineItems ?? []).map(buildLine),
  }
}

function mapServe(serve: ServeRow): ProductServe {
  const targetKind = serve.recipeId ? 'RECIPE' : serve.inventoryItemId ? 'STOCK' : null
  return {
    id: serve.id,
    label: serve.label ?? null,
    method: serve.method,
    qty: serve.qty,
    uomName: serve.uom?.name ?? null,
    targetKind,
    targetId: serve.recipeId ?? serve.inventoryItemId ?? null,
    targetName: serve.recipe?.name ?? serve.inventoryItem?.name ?? null,
    swiftPosId: serve.swiftPosId?.trim() || null,
    price: serve.price ?? null,
    pricePeriods: (serve.pricePeriods ?? []).map((p) => ({
      label: p.label ?? null,
      price: p.price,
      dayOfWeek: p.dayOfWeek,
      fromTime: p.fromTime,
      toTime: p.toTime ?? null,
    })),
  }
}

function mapOptions(groups: OptionGroupRow[]): ProductOptionGroup[] {
  return groups.map((group) => ({
    id: group.id,
    name: group.name,
    minSelect: group.minSelect,
    maxSelect: group.maxSelect,
    choices: (group.choices ?? []).map((choice): ProductOptionChoice => {
      const targetKind = choice.menuItemId
        ? 'PRODUCT'
        : choice.recipeId
          ? 'RECIPE'
          : choice.inventoryItemId
            ? 'STOCK'
            : null
      return {
        id: choice.id,
        groupId: group.id,
        groupName: group.name,
        name: choice.name,
        action: normaliseOptionAction(choice.action),
        priceDelta: choice.priceDelta,
        swiftPosCode: choice.swiftPosCode?.trim() || null,
        isDefault: !!choice.isDefault,
        targetKind,
        targetId: choice.menuItemId ?? choice.recipeId ?? choice.inventoryItemId ?? null,
        targetName: choice.menuItem?.name ?? choice.recipe?.name ?? choice.inventoryItem?.name ?? null,
      }
    }),
  }))
}

function posCode(
  code: string | null | undefined,
  source: ProductPosCode['source'],
  label: string,
): ProductPosCode | null {
  const trimmed = typeof code === 'string' ? code.trim() : ''
  return trimmed ? { code: trimmed, source, label } : null
}

function usedInPosCodes(usedIn: ProductUsedIn): ProductPosCode[] {
  const codes: ProductPosCode[] = []
  for (const serve of usedIn.serves) {
    const entry = posCode(
      serve.swiftPosId,
      'SERVE',
      serve.label ? `${serve.menuItemName} · ${serve.label}` : serve.menuItemName,
    )
    if (entry) codes.push(entry)
  }
  for (const choice of usedIn.optionChoices) {
    const entry = posCode(choice.swiftPosCode, 'OPTION', `${choice.menuItemName} · ${choice.choiceName}`)
    if (entry) codes.push(entry)
  }
  for (const product of usedIn.products) {
    const entry = posCode(product.swiftPosId, 'PRODUCT', product.name)
    if (entry) codes.push(entry)
  }
  return codes
}

function countUsedIn(usedIn: ProductUsedIn): ProductCard['usageCounts'] {
  return {
    recipeLines: usedIn.recipeLines.length,
    serves: usedIn.serves.length,
    optionChoices: usedIn.optionChoices.length,
    menus: usedIn.menus.length,
    products: usedIn.products.length,
  }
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
  const venueId = scoped.venueId
  const kindFilter = normaliseProductFilter(req.nextUrl.searchParams.get('kind'))

  const [inventoryRows, recipeRows, localMenuItems, sharedRows] = await Promise.all([
    prisma.inventoryItem.findMany({
      where: { venueId, deletedAt: null, furnitureType: null },
      include: {
        category: { select: { id: true, name: true, tab: true, showEquipmentFields: true } },
        supplier: { select: { id: true, name: true, deletedAt: true } },
        collectionPartner: { select: { id: true, name: true, deletedAt: true } },
        stockBalance: { select: { qty: true, unit: true, deletedAt: true } },
        recipeStock: { select: { id: true, name: true, deletedAt: true } },
        menuLines: {
          where: { menu: { deletedAt: null } },
          select: { menu: { select: { id: true, name: true, venueId: true, deletedAt: true } } },
        },
        menuLinks: {
          where: { deletedAt: null, menuItem: { deletedAt: null } },
          select: {
            menuItem: { select: { id: true, name: true, swiftPosId: true, venueId: true, deletedAt: true } },
          },
        },
      },
      orderBy: { name: 'asc' },
    }),
    prisma.recipe.findMany({
      where: { venueId, deletedAt: null },
      include: {
        yieldUnit: { select: { id: true, name: true, kind: true } },
        stockItem: { select: RECIPE_STOCK_ITEM_SELECT },
        lineItems: RECIPE_LINE_INCLUDE,
      },
      orderBy: { name: 'asc' },
    }),
    prisma.menuItem.findMany({
      where: { venueId, deletedAt: null },
      include: MENU_ITEM_INCLUDE,
      orderBy: { name: 'asc' },
    }),
    prisma.menuItemVenue.findMany({
      where: {
        venueId,
        isActive: true,
        deletedAt: null,
        menuItem: {
          deletedAt: null,
          isActive: true,
          venueId: { not: venueId },
          venue: { deletedAt: null, isActive: true, sharingEnabled: true },
        },
      },
      include: {
        menuItem: {
          include: {
            ...MENU_ITEM_INCLUDE,
            venue: {
              select: {
                id: true,
                name: true,
                isActive: true,
                deletedAt: true,
                sharingEnabled: true,
                sharingScopes: true,
              },
            },
          },
        },
      },
      orderBy: { menuItem: { name: 'asc' } },
    }),
  ])

  // Only live shares where the source venue still shares PRODUCTS (#319).
  const sharedViable = sharedRows.filter((s) => venueSharesScope(s.menuItem.venue, 'PRODUCTS'))
  const venueIds = [...new Set([venueId, ...sharedViable.map((s) => s.menuItem.venueId)])]
  const venueRows = await prisma.venue.findMany({
    where: { id: { in: venueIds } },
    select: { id: true, giftCardWooCategoryId: true },
  })
  const giftByVenue = new Map(venueRows.map((v) => [v.id, v.giftCardWooCategoryId]))

  // Food-facing catalogue: hide store-bought gift-card categories (same rule
  // as the menu-items list).
  const loaded: LoadedItem[] = []
  for (const row of localMenuItems) {
    if (row.deletedAt) continue
    if (isGiftCardCategorized(row.wooCategoryId, giftByVenue.get(venueId))) continue
    loaded.push({
      row,
      isShared: false,
      sharedFromVenueId: null,
      sharedFromVenueName: null,
      priceOverride: null,
    })
  }
  for (const share of sharedViable) {
    const row = share.menuItem
    if (row.deletedAt) continue
    if (isGiftCardCategorized(row.wooCategoryId, giftByVenue.get(row.venueId))) continue
    loaded.push({
      row,
      isShared: true,
      sharedFromVenueId: row.venueId,
      sharedFromVenueName: row.venue.name,
      priceOverride: share.priceOverride,
    })
  }

  // ── Usage maps (one pass over the loaded rows) ──────────────────────────
  const liveRecipes = recipeRows.filter((r) => !r.deletedAt)
  const recipeLinesByStock = new Map<string, ProductRecipeLineUse[]>()
  const recipeLinesByChildRecipe = new Map<string, ProductRecipeLineUse[]>()
  for (const recipe of liveRecipes) {
    for (const line of recipe.lineItems ?? []) {
      const use: ProductRecipeLineUse = {
        id: line.id,
        recipeId: recipe.id,
        recipeName: recipe.name,
        qty: line.qty,
        uomName: line.uom?.name ?? null,
      }
      const stockId = line.inventoryItemId ?? line.inventoryItem?.id ?? null
      if (stockId) pushTo(recipeLinesByStock, stockId, use)
      const childRecipeId = line.childRecipeId ?? line.childRecipe?.id ?? null
      if (childRecipeId) pushTo(recipeLinesByChildRecipe, childRecipeId, use)
    }
  }

  const servesByStock = new Map<string, ProductServeUse[]>()
  const servesByRecipe = new Map<string, ProductServeUse[]>()
  const choicesByStock = new Map<string, ProductOptionUse[]>()
  const choicesByRecipe = new Map<string, ProductOptionUse[]>()
  const choicesByProduct = new Map<string, ProductOptionUse[]>()
  const productsByRecipe = new Map<string, ProductUse[]>()
  const menusByRecipe = new Map<string, ProductMenuUse[]>()

  for (const entry of loaded) {
    const row = entry.row
    for (const serve of row.serves ?? []) {
      const use: ProductServeUse = {
        id: serve.id,
        menuItemId: row.id,
        menuItemName: row.name,
        label: serve.label ?? null,
        swiftPosId: serve.swiftPosId?.trim() || null,
      }
      if (serve.inventoryItemId) pushTo(servesByStock, serve.inventoryItemId, use)
      if (serve.recipeId) pushTo(servesByRecipe, serve.recipeId, use)
    }
    for (const group of row.optionGroups ?? []) {
      for (const choice of group.choices ?? []) {
        const use: ProductOptionUse = {
          id: choice.id,
          menuItemId: row.id,
          menuItemName: row.name,
          groupName: group.name,
          choiceName: choice.name,
          action: normaliseOptionAction(choice.action),
          swiftPosCode: choice.swiftPosCode?.trim() || null,
        }
        if (choice.inventoryItemId) pushTo(choicesByStock, choice.inventoryItemId, use)
        if (choice.recipeId) pushTo(choicesByRecipe, choice.recipeId, use)
        if (choice.menuItemId) pushTo(choicesByProduct, choice.menuItemId, use)
      }
    }
    const menuUses: ProductMenuUse[] = (row.menuLinks ?? [])
      .filter((link) => link.menu.venueId === venueId && !link.menu.deletedAt)
      .map((link) => ({
        menuId: link.menu.id,
        menuName: link.menu.name,
        lineName: row.name,
        legacyStockLine: false,
      }))
    const recipeId = row.recipeId ?? null
    if (recipeId) {
      pushTo(productsByRecipe, recipeId, {
        id: row.id,
        name: row.name,
        swiftPosId: row.swiftPosId?.trim() || null,
      })
      for (const menuUse of menuUses) pushTo(menusByRecipe, recipeId, menuUse)
    }
  }

  // Stock lookup for sold cards (recipe backing item, else first serve target).
  const stockById = new Map<string, { onHand: StockOnHand; supplier: ProductSupplier | null }>()
  for (const item of inventoryRows) {
    const onHand = stockOnHandFor(item)
    if (onHand) stockById.set(item.id, { onHand, supplier: supplierOf(item) })
  }
  const recipeStockById = new Map<string, { onHand: StockOnHand; supplier: ProductSupplier | null }>()
  for (const recipe of liveRecipes) {
    const stockItem = liveStockItem(recipe.stockItem)
    if (!stockItem) continue
    const onHand = stockOnHandFor(stockItem)
    if (onHand) recipeStockById.set(recipe.id, { onHand, supplier: supplierOf(stockItem) })
  }

  const cards: ProductCard[] = []

  // ── PURCHASED — live stock items (not furniture/equipment/made backing) ──
  for (const item of inventoryRows) {
    if (item.deletedAt || item.furnitureType) continue
    if (item.category?.showEquipmentFields) continue
    if (item.recipeStock && !item.recipeStock.deletedAt) continue // MADE backing
    const usedIn: ProductUsedIn = {
      recipeLines: recipeLinesByStock.get(item.id) ?? [],
      serves: servesByStock.get(item.id) ?? [],
      optionChoices: choicesByStock.get(item.id) ?? [],
      menus: (item.menuLines ?? [])
        .filter((line) => line.menu.venueId === venueId && !line.menu.deletedAt)
        .map((line) => ({
          menuId: line.menu.id,
          menuName: line.menu.name,
          lineName: item.name,
          legacyStockLine: true,
        })),
      products: (item.menuLinks ?? [])
        .filter((link) => link.menuItem.venueId === venueId && !link.menuItem.deletedAt)
        .map((link) => ({
          id: link.menuItem.id,
          name: link.menuItem.name,
          swiftPosId: link.menuItem.swiftPosId?.trim() || null,
        })),
    }
    const keg =
      item.kegSizeLitres != null || item.kegBrand
        ? { sizeLitres: item.kegSizeLitres ?? null, brand: item.kegBrand ?? null }
        : null
    cards.push({
      id: item.id,
      kind: 'PURCHASED',
      name: item.name,
      isActive: item.isActive !== false,
      categoryName: item.category?.name ?? null,
      unit: item.unit ?? null,
      stockOnHand: stockOnHandFor(item),
      supplier: supplierOf(item),
      keg,
      collectionPartner:
        item.collectionPartner && !item.collectionPartner.deletedAt ? item.collectionPartner.name : null,
      costPrice: item.costPrice ?? null,
      yieldQty: null,
      yieldUnit: null,
      stockedRecipe: null,
      price: null,
      variations: [],
      swiftPosId: null,
      isShared: false,
      sharedFromVenueId: null,
      sharedFromVenueName: null,
      build: null,
      serves: [],
      optionGroups: [],
      posCodes: usedInPosCodes(usedIn),
      usedIn,
      usageCounts: countUsedIn(usedIn),
    })
  }

  // ── MADE — live recipes, optionally backed by a stocked item ────────────
  for (const recipe of liveRecipes) {
    const stockItem = liveStockItem(recipe.stockItem)
    const usedIn: ProductUsedIn = {
      recipeLines: recipeLinesByChildRecipe.get(recipe.id) ?? [],
      serves: servesByRecipe.get(recipe.id) ?? [],
      optionChoices: choicesByRecipe.get(recipe.id) ?? [],
      menus: menusByRecipe.get(recipe.id) ?? [],
      products: productsByRecipe.get(recipe.id) ?? [],
    }
    cards.push({
      id: recipe.id,
      kind: 'MADE',
      name: recipe.name,
      isActive: recipe.isActive !== false,
      categoryName: stockItem?.category?.name ?? null,
      unit: stockItem?.unit ?? recipe.yieldUnit?.name ?? null,
      stockOnHand: stockItem ? stockOnHandFor(stockItem) : null,
      supplier: supplierOf(stockItem),
      keg: null,
      collectionPartner: null,
      costPrice: stockItem?.costPrice ?? null,
      yieldQty: recipe.yieldQty,
      yieldUnit: recipe.yieldUnit?.name ?? null,
      stockedRecipe: stockItem ? { itemId: stockItem.id, itemName: stockItem.name } : null,
      price: null,
      variations: [],
      swiftPosId: null,
      isShared: false,
      sharedFromVenueId: null,
      sharedFromVenueName: null,
      build: recipeBuild(recipe),
      serves: [],
      optionGroups: [],
      posCodes: usedInPosCodes(usedIn),
      usedIn,
      usageCounts: countUsedIn(usedIn),
    })
  }

  // ── SOLD — live menu items (local + shared in) ───────────────────────────
  for (const entry of loaded) {
    const row = entry.row
    const serves = (row.serves ?? []).map(mapServe)
    const optionGroups = mapOptions(row.optionGroups ?? [])
    const menuUses: ProductMenuUse[] = (row.menuLinks ?? [])
      .filter((link) => link.menu.venueId === venueId && !link.menu.deletedAt)
      .map((link) => ({
        menuId: link.menu.id,
        menuName: link.menu.name,
        lineName: row.name,
        legacyStockLine: false,
      }))
    const usedIn: ProductUsedIn = {
      recipeLines: [],
      serves: [],
      optionChoices: choicesByProduct.get(row.id) ?? [],
      menus: menuUses,
      products: [],
    }
    const liveRecipe = row.recipe && !row.recipe.deletedAt ? row.recipe : null
    const recipeStock = liveRecipe ? liveStockItem(liveRecipe.stockItem) : null
    let stockOnHand: StockOnHand | null = null
    let supplier: ProductSupplier | null = null
    if (recipeStock) {
      stockOnHand = stockOnHandFor(recipeStock)
      supplier = supplierOf(recipeStock)
    } else {
      for (const serve of row.serves ?? []) {
        if (serve.inventoryItemId) {
          const hit = stockById.get(serve.inventoryItemId)
          if (hit) {
            stockOnHand = hit.onHand
            supplier = hit.supplier
            break
          }
        }
        if (serve.recipeId) {
          const hit = recipeStockById.get(serve.recipeId)
          if (hit) {
            stockOnHand = hit.onHand
            supplier = hit.supplier
            break
          }
        }
      }
    }
    const posCodes: ProductPosCode[] = []
    const ownCode = posCode(row.swiftPosId, 'PRODUCT', 'PRODUCT')
    if (ownCode) posCodes.push(ownCode)
    for (const serve of serves) {
      const code = posCode(serve.swiftPosId, 'SERVE', serve.label ? `SERVE ${serve.label}` : 'SERVE')
      if (code) posCodes.push(code)
    }
    for (const group of optionGroups) {
      for (const choice of group.choices) {
        const code = posCode(choice.swiftPosCode, 'OPTION', `${group.name} / ${choice.name}`)
        if (code) posCodes.push(code)
      }
    }
    const ownChoiceCount = optionGroups.reduce((n, group) => n + group.choices.length, 0)
    cards.push({
      id: row.id,
      kind: 'SOLD',
      name: row.name,
      isActive: row.isActive !== false,
      categoryName: null,
      unit: null,
      stockOnHand,
      supplier,
      keg: null,
      collectionPartner: null,
      costPrice: null,
      yieldQty: null,
      yieldUnit: null,
      stockedRecipe: null,
      price: entry.isShared ? effectiveMenuPrice(row.price, entry.priceOverride) : row.price,
      variations: variationSizes(row.variations),
      swiftPosId: row.swiftPosId?.trim() || null,
      isShared: entry.isShared,
      sharedFromVenueId: entry.sharedFromVenueId,
      sharedFromVenueName: entry.sharedFromVenueName,
      build: recipeBuild(liveRecipe),
      serves,
      optionGroups,
      posCodes,
      usedIn,
      usageCounts: {
        recipeLines: 0,
        serves: serves.length,
        optionChoices: ownChoiceCount,
        menus: menuUses.length,
        products: 0,
      },
    })
  }

  cards.sort((a, b) => a.name.localeCompare(b.name) || a.kind.localeCompare(b.kind))
  return NextResponse.json({ venueId, products: filterProducts(cards, kindFilter, '') })
}
