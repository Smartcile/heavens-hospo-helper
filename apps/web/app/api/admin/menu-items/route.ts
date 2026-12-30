import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isGiftCardCategorized } from '@/lib/gift-cards-woo'
import { optionGroupInclude } from '@/lib/menu-lines.server'
import { inheritedAllergensFromRecipe } from '@/lib/menu-item-allergens'
import { isVenueLocked, requireScopedVenueId, sessionCanAccessVenue } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { effectiveMenuPrice, venueSharesScope } from '@/lib/venue-sharing'
import { todayKeyForTimezone } from '@/lib/food-safety-report'
import { loadMethodProofStates } from '@/lib/food-safety-methods.server'
import {
  grantProductShares,
  recordVenueShareEvent,
  validateProductShareTargets,
  type SharingVenueRow,
} from '@/lib/venue-sharing.server'
import { normaliseImportKey } from '@/lib/import/similarity'
import { codeConflictMessage, findCodeHolder } from '@/lib/swiftpos-link-planner'
import { normaliseLedgerCategory } from '@/lib/ledger-category'
import { loadEquipmentByMenuItem } from '@/lib/event-equipment.server'
import { defaultMadeServe } from '@/lib/menu-serves'

class MenuItemLinkConflictError extends Error {}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.view')
  if (denied) return denied

  const venueId = isVenueLocked(session)
    ? session.user.venueId
    : req.nextUrl.searchParams.get('venueId') || session.user.venueId

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  // Local menu items for this venue
  const local = await prisma.menuItem.findMany({
    where: { venueId, deletedAt: null },
    include: {
      recipe: {
        select: {
          id: true, name: true,
          lineItems: {
            select: {
              inventoryItem: { select: { id: true, name: true, allergyInfo: true } },
              childRecipe: { select: { id: true, name: true } },
            },
          },
        },
      },
      optionGroups: optionGroupInclude,
    },
    orderBy: { name: 'asc' },
  })

  // Equipment links for the BEO builder (#463) — one batched query for the
  // local products only (a shared product's links point at the source venue's
  // stock and are never exposed here).
  const equipmentByItem = await loadEquipmentByMenuItem(
    venueId,
    local.map((item) => item.id),
  )

  // Outgoing product shares (#351): the targets the acting venue has shared
  // each local item to, so the product editor can prefill its share picker.
  // A soft-deleted (revoked) row is excluded; a MUTED row is still a live share
  // and stays listed — otherwise an unrelated save would revoke it. One batched
  // query, grouped in memory (never one query per item).
  const outgoingShares = local.length
    ? await prisma.menuItemVenue.findMany({
        where: {
          menuItemId: { in: local.map((item) => item.id) },
          venueId: { not: venueId },
          deletedAt: null,
        },
        select: { menuItemId: true, venueId: true },
      })
    : []
  const sharedToByItem = new Map<string, string[]>()
  for (const row of outgoingShares) {
    const ids = sharedToByItem.get(row.menuItemId) ?? []
    ids.push(row.venueId)
    sharedToByItem.set(row.menuItemId, ids)
  }

  // Shared menu items from other venues (via MenuItemVenue). A share is only
  // live while the SOURCE item + venue are live and the source still shares
  // products (#319) — the scope switch is applied below with the venue rows.
  const shared = await prisma.menuItemVenue.findMany({
    where: {
      venueId,
      isActive: true,
      deletedAt: null,
      menuItem: {
        deletedAt: null,
        isActive: true,
        venue: { deletedAt: null, isActive: true, sharingEnabled: true },
      },
    },
    include: {
      menuItem: {
        include: {
          recipe: {
        select: {
          id: true, name: true,
          lineItems: {
            select: {
              inventoryItem: { select: { id: true, name: true, allergyInfo: true } },
              childRecipe: { select: { id: true, name: true } },
            },
          },
        },
      },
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
          optionGroups: optionGroupInclude,
        },
      },
    },
    orderBy: { menuItem: { name: 'asc' } },
  })

  // Gift card products (items in the venue's GIFT CARDS category) are managed
  // on the Gift Cards page only — keep them out of the food-facing lists
  // (recipes/menus/order pickers). Shared items are judged against their
  // SOURCE venue's gift category.
  const venueIds = [...new Set([venueId, ...shared.map((s) => s.menuItem.venueId)])]
  const venueRows = await prisma.venue.findMany({
    where: { id: { in: venueIds } },
    select: { id: true, giftCardWooCategoryId: true, timezone: true },
  })
  const giftCategoryByVenue = new Map(venueRows.map((v) => [v.id, v.giftCardWooCategoryId]))
  const isFoodItem = (itemVenueId: string, wooCategoryId: string | null) =>
    !isGiftCardCategorized(wooCategoryId, giftCategoryByVenue.get(itemVenueId))

  // Proven food-safety methods attached to products (#398). Venue-scoped: a
  // shared product still shows each venue's own methods only (attach a method
  // to a shared dish via the methods API, filtered by the acting venue).
  const attachableItemIds = [...new Set([...local.map((item) => item.id), ...shared.map((s) => s.menuItem.id)])]
  const foodMethods = attachableItemIds.length > 0
    ? await prisma.foodSafetyMethod.findMany({
        where: { venueId, deletedAt: null, isActive: true, menuItemId: { in: attachableItemIds } },
        select: { id: true, name: true, methodType: true, menuItemId: true },
        orderBy: { name: 'asc' },
        take: 1000,
      })
    : []
  const methodProofs = foodMethods.length > 0
    ? await loadMethodProofStates(
        venueId,
        todayKeyForTimezone(venueRows.find((v) => v.id === venueId)?.timezone ?? 'Pacific/Auckland'),
        foodMethods.map((method) => method.id),
      )
    : new Map()
  const methodsByItem = new Map<string, {
    id: string
    name: string
    methodType: string
    proven: boolean
    progress: number
    status: string
    label: string
    attention: boolean
  }[]>()
  for (const method of foodMethods) {
    if (!method.menuItemId) continue
    const proof = methodProofs.get(method.id)
    if (!proof) continue
    const list = methodsByItem.get(method.menuItemId) ?? []
    list.push({
      id: method.id,
      name: method.name,
      methodType: method.methodType,
      proven: proof.proven,
      progress: proof.progress,
      status: proof.status,
      label: proof.label,
      attention: proof.attention,
    })
    methodsByItem.set(method.menuItemId, list)
  }

  const sharedItems = shared
    .filter((s) => venueSharesScope(s.menuItem.venue as SharingVenueRow, 'PRODUCTS'))
    .filter((s) => isFoodItem(s.menuItem.venueId, s.menuItem.wooCategoryId))
    .map((s) => ({
      id: s.menuItem.id,
      name: s.menuItem.name,
      recipeId: s.menuItem.recipeId,
      // #320: the receiving venue is charged its override, never the raw
      // source price. The source price is kept for transparency.
      price: effectiveMenuPrice(s.menuItem.price, s.priceOverride),
      sourcePrice: s.menuItem.price,
      wooProductId: s.menuItem.wooProductId,
      wooCategoryId: s.menuItem.wooCategoryId,
      imageUrl: s.menuItem.imageUrl,
      shortDescription: s.menuItem.shortDescription,
      description: s.menuItem.description,
      dietaryInfo: s.menuItem.dietaryInfo,
      swiftPosId: s.menuItem.swiftPosId,
      // Source-owned: the receiving venue sees the source venue's grouping.
      ledgerCategory: s.menuItem.ledgerCategory ?? null,
      tastingNotes: s.menuItem.tastingNotes,
      vintage: s.menuItem.vintage,
      howToServe: s.menuItem.howToServe,
      pricingMode: s.menuItem.pricingMode,
      servesMin: s.menuItem.servesMin,
      servesMax: s.menuItem.servesMax,
      minQty: s.menuItem.minQty,
      leadTimeDays: s.menuItem.leadTimeDays,
      optionGroups: s.menuItem.optionGroups,
      isActive: s.menuItem.isActive,
      recipe: s.menuItem.recipe,
      recipeAllergens: inheritedAllergensFromRecipe(s.menuItem.recipe),
      sharedFromVenueId: s.menuItem.venueId,
      sharedFromVenueName: s.menuItem.venue.name,
      sharedPriceOverride: s.priceOverride,
      menuItemVenueId: s.id,
      foodSafetyMethods: methodsByItem.get(s.menuItem.id) ?? [],
      equipment: [],
    }))

  const localItems = local
    .filter((l) => isFoodItem(l.venueId, l.wooCategoryId))
    .map((item) => ({
      ...item,
      recipeAllergens: inheritedAllergensFromRecipe(item.recipe),
      sharedToVenueIds: sharedToByItem.get(item.id) ?? [],
      foodSafetyMethods: methodsByItem.get(item.id) ?? [],
      equipment: equipmentByItem[item.id] ?? [],
    }))

  return NextResponse.json([...localItems, ...sharedItems])
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.create')
  if (denied) return denied

  const {
    name,
    recipeId,
    price,
    wooProductId: providedWooProductId,
    wooCategoryId,
    imageUrl,
    shortDescription,
    description,
    dietaryInfo,
    isVariable,
    variations,
    sharedVenueIds,
    venueId: bodyVenueId,
    pricingMode,
    servesMin,
    servesMax,
    minQty,
    leadTimeDays,
    swiftPosId: bodySwiftPosId,
    ledgerCategory,
  } = await req.json()
  if (!name?.trim()) {
    return NextResponse.json({ error: 'name is required' }, { status: 400 })
  }

  const serveMin = toIntOrNull(servesMin)
  const serveMax = toIntOrNull(servesMax)
  if ([servesMin, servesMax, minQty, leadTimeDays].some(isNegativeNumber)) {
    return NextResponse.json({ error: 'PRICING VALUES CANNOT BE NEGATIVE' }, { status: 400 })
  }
  if (serveMin != null && serveMax != null && serveMax < serveMin) {
    return NextResponse.json({ error: 'servesMax cannot be less than servesMin' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(session, req, typeof bodyVenueId === 'string' ? bodyVenueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  const venueId = scoped.venueId
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.menus.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  // Effective SwiftPOS code (#420). Blank/missing keeps the legacy create path;
  // a supplied code links the new product in the same transaction and needs
  // the linking grant in addition to `ops.menus.create`.
  const rawSwiftPosId = typeof bodySwiftPosId === 'string' ? bodySwiftPosId.trim() : ''
  const swiftPosId = rawSwiftPosId || null
  if (swiftPosId) {
    const deniedLink = await guardAccess(session, req, 'ops.menus.edit')
    if (deniedLink) return deniedLink
    if (!(await staffHasPermission(session.user.id, venueId, 'ops.menus.edit'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
  }

  // #319: a product share is granted by the SOURCE venue and only to venues it
  // can reach. Validate BEFORE the product exists so a bad target list never
  // creates a half-shared product.
  const shareCheck = await validateProductShareTargets({
    session,
    sourceVenueId: venueId,
    targetVenueIds: sharedVenueIds,
  })
  if (!shareCheck.ok) {
    return NextResponse.json({ error: shareCheck.error }, { status: shareCheck.status })
  }

  if (recipeId) {
    const recipe = await prisma.recipe.count({ where: { id: recipeId, venueId, deletedAt: null } })
    if (recipe !== 1) return NextResponse.json({ error: 'RECIPE IS NOT IN THIS VENUE' }, { status: 400 })
  }

  const normalizedName = name.toUpperCase().trim()
  const baseData = {
    venueId,
    name: normalizedName,
    recipeId: recipeId || null,
    price: parseFloat(String(price)) || 0,
    wooCategoryId: wooCategoryId || null,
    imageUrl: imageUrl || null,
    shortDescription: shortDescription || null,
    isVariable: !!isVariable,
    variations: variations || null,
    description: description || null,
    dietaryInfo: dietaryInfo || null,
    ledgerCategory: normaliseLedgerCategory(ledgerCategory),
    pricingMode: productPricingMode(pricingMode),
    servesMin: serveMin,
    servesMax: serveMax,
    minQty: toIntOrNull(minQty),
    leadTimeDays: toIntOrNull(leadTimeDays),
  }

  async function nextWooProductId(
    client: Pick<typeof prisma, 'menuItem'>,
  ): Promise<string | null> {
    let wooProductId = providedWooProductId || null
    if (!wooProductId) {
      const max = await client.menuItem.findFirst({
        where: { wooProductId: { not: null }, venueId, deletedAt: null },
        orderBy: { wooProductId: 'desc' },
        select: { wooProductId: true },
      })
      if (max?.wooProductId) {
        const num = parseInt(max.wooProductId, 10)
        if (!isNaN(num)) wooProductId = String(num + 1)
      }
    }
    return wooProductId
  }

  let item
  if (swiftPosId) {
    // Create + link atomically (#420): conflict checks run against a fresh read
    // inside the same transaction; a conflict 409s with zero writes.
    try {
      item = await prisma.$transaction(async (tx) => {
        const liveItems = await tx.menuItem.findMany({
          where: { venueId, deletedAt: null },
          select: { id: true, name: true, swiftPosId: true },
        })
        const holder = findCodeHolder(liveItems, null, swiftPosId)
        if (holder) {
          throw new MenuItemLinkConflictError(codeConflictMessage(holder.name, swiftPosId))
        }
        const nameKey = normaliseImportKey(normalizedName)
        if (liveItems.some((existing) => normaliseImportKey(existing.name) === nameKey)) {
          throw new MenuItemLinkConflictError(
            'A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD',
          )
        }
        const wooProductId = await nextWooProductId({ menuItem: tx.menuItem })
        const created = await tx.menuItem.create({
          data: { ...baseData, swiftPosId, wooProductId },
          include: { recipe: { select: { id: true, name: true } } },
        })
        // SwiftPOS product linked to a recipe: give it the MADE serve so a POS
        // sale consumes the recipe (#667). Plain SwiftPOS products stay as-is.
        if (recipeId) {
          await tx.menuItemServe.create({
            data: { menuItemId: created.id, venueId, ...defaultMadeServe(String(recipeId)) },
          })
        }
        return created
      })
    } catch (e) {
      if (e instanceof MenuItemLinkConflictError) {
        return NextResponse.json({ error: e.message }, { status: 409 })
      }
      throw e
    }
  } else {
    const wooProductId = await nextWooProductId(prisma)
    item = await prisma.menuItem.create({
      data: { ...baseData, wooProductId },
      include: { recipe: { select: { id: true, name: true } } },
    })
  }

  // Share to other venues — soft-revive an existing share row, then audit each
  // grant. A re-share of a previously revoked row revives the same record.
  if (shareCheck.targetIds.length > 0) {
    const granted = await grantProductShares({
      sourceVenueId: venueId,
      targetVenueIds: shareCheck.targetIds,
      menuItemIds: [item.id],
    })
    for (const row of granted.perTarget) {
      await recordVenueShareEvent({
        sourceVenueId: venueId,
        targetVenueId: row.targetVenueId,
        scope: 'PRODUCTS',
        action: 'GRANT',
        itemCount: row.itemCount,
        session,
      })
    }
  }

  return NextResponse.json(item, { status: 201 })
}

/** Product-level pricing mode: EACH (the default) / PER_PERSON / PER_PLATTER. */
function productPricingMode(v: unknown): string | null {
  const raw = String(v ?? '').trim().toUpperCase()
  if (!raw || raw === 'EACH') return null
  return raw === 'PER_PERSON' || raw === 'PER_PLATTER' ? raw : null
}

function toIntOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = parseInt(String(v), 10)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** A supplied numeric pricing field that is negative must be rejected, not nulled. */
function isNegativeNumber(v: unknown): boolean {
  if (v === null || v === undefined || v === '') return false
  const n = Number(v)
  return Number.isFinite(n) && n < 0
}
