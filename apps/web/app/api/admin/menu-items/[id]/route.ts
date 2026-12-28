import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  applyVenueShareAction,
  grantProductShares,
  recordVenueShareEvent,
  validateProductShareTargets,
} from '@/lib/venue-sharing.server'
import { normaliseLedgerCategory } from '@/lib/ledger-category'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.menus.view')
  if (denied) return denied

  const item = await prisma.menuItem.findFirst({
    where: { id: params.id, deletedAt: null },
    include: {
      recipe: { select: { id: true, name: true } },
      inventoryLinks: {
        where: { deletedAt: null },
        select: { qty: true, inventoryItem: { select: { id: true, name: true, unit: true } } },
      },
    },
  })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.menus.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  return NextResponse.json(item)
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const item = await prisma.menuItem.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true, servesMin: true, servesMax: true },
  })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const {
    name,
    recipeId,
    price,
    wooProductId,
    wooCategoryId,
    imageUrl,
    shortDescription,
    isVariable,
    variations,
    description,
    dietaryInfo,
    tastingNotes,
    vintage,
    howToServe,
    pricingMode,
    servesMin,
    servesMax,
    minQty,
    leadTimeDays,
    sharedVenueIds,
    ledgerCategory,
  } = await req.json()

  const nextServesMin = servesMin !== undefined ? toIntOrNull(servesMin) : item.servesMin
  const nextServesMax = servesMax !== undefined ? toIntOrNull(servesMax) : item.servesMax
  if ([servesMin, servesMax, minQty, leadTimeDays].some(isNegativeNumber)) {
    return NextResponse.json({ error: 'PRICING VALUES CANNOT BE NEGATIVE' }, { status: 400 })
  }
  if (nextServesMin != null && nextServesMax != null && nextServesMax < nextServesMin) {
    return NextResponse.json({ error: 'servesMax cannot be less than servesMin' }, { status: 400 })
  }

  // #351: `sharedVenueIds` is replace-set on the PRODUCT (omitted/null =
  // untouched, [] = revoke every target, an array = replace). The whole list is
  // validated BEFORE any write, so a foreign/unknown target changes nothing.
  // Shares are then DIFFED below — never blanket re-granted — because a re-grant
  // would clear a receiver's MUTE (`isActive: false → true`) on every save.
  let nextSharedIds: string[] | null = null
  if (sharedVenueIds !== undefined && sharedVenueIds !== null) {
    // A malformed (non-array) list must be rejected: the validator would read
    // it as [] and silently revoke EVERY target.
    if (!Array.isArray(sharedVenueIds)) {
      return NextResponse.json({ error: 'sharedVenueIds MUST BE AN ARRAY' }, { status: 400 })
    }
    const shareCheck = await validateProductShareTargets({
      session,
      sourceVenueId: item.venueId,
      targetVenueIds: sharedVenueIds,
    })
    if (!shareCheck.ok) {
      return NextResponse.json({ error: shareCheck.error }, { status: shareCheck.status })
    }
    nextSharedIds = shareCheck.targetIds
  }
  const data: Record<string, unknown> = {}
  if (name !== undefined) data.name = String(name).toUpperCase().trim()
  if (recipeId !== undefined) {
    if (recipeId) {
      const recipe = await prisma.recipe.count({ where: { id: recipeId, venueId: item.venueId, deletedAt: null } })
      if (recipe !== 1) return NextResponse.json({ error: 'RECIPE IS NOT IN THIS VENUE' }, { status: 400 })
    }
    data.recipeId = recipeId || null
  }
  if (price !== undefined) data.price = parseFloat(String(price)) || 0
  if (wooProductId !== undefined) data.wooProductId = wooProductId || null
  if (wooCategoryId !== undefined) data.wooCategoryId = wooCategoryId || null
  if (imageUrl !== undefined) data.imageUrl = imageUrl || null
  if (shortDescription !== undefined) data.shortDescription = shortDescription || null
  if (isVariable !== undefined) data.isVariable = isVariable
  if (variations !== undefined) data.variations = variations
  if (description !== undefined) data.description = description || null
  if (dietaryInfo !== undefined) data.dietaryInfo = dietaryInfo || null
  if (tastingNotes !== undefined) data.tastingNotes = tastingNotes || null
  if (vintage !== undefined) data.vintage = vintage ? String(vintage).trim() : null
  if (howToServe !== undefined) data.howToServe = howToServe || null
  // Event / catering pricing metadata (#192). Null clears back to the default
  // behaviour (EACH, no yield, no minimum, no lead time).
  if (pricingMode !== undefined) data.pricingMode = productPricingMode(pricingMode)
  if (servesMin !== undefined) data.servesMin = toIntOrNull(servesMin)
  if (servesMax !== undefined) data.servesMax = toIntOrNull(servesMax)
  if (minQty !== undefined) data.minQty = toIntOrNull(minQty)
  if (leadTimeDays !== undefined) data.leadTimeDays = toIntOrNull(leadTimeDays)
  // Free-text financial ledger classification (#465): blank/null clears.
  if (ledgerCategory !== undefined) data.ledgerCategory = normaliseLedgerCategory(ledgerCategory)

  const updated = await prisma.menuItem.update({
    where: { id: params.id },
    data,
    include: { recipe: { select: { id: true, name: true } } },
  })

  // Diff the outgoing shares: only additions are granted and only removals are
  // revoked, so a MUTE (`isActive: false`, `deletedAt: null`) or a negotiated
  // `priceOverride` on a live row is never touched by an unrelated save.
  // Additions go through `grantProductShares` (reviving a revoked row in place
  // keeps its override) and removals through `applyVenueShareAction` — the one
  // revoke writer, narrowed to this product so the venue's other shares survive.
  if (nextSharedIds !== null) {
    const current = await prisma.menuItemVenue.findMany({
      where: { menuItemId: item.id, venueId: { not: item.venueId }, deletedAt: null },
      select: { venueId: true },
    })
    const currentIds = new Set(current.map((row) => row.venueId))
    const next = new Set(nextSharedIds)
    const additions = nextSharedIds.filter((targetVenueId) => !currentIds.has(targetVenueId))
    const removals = [...currentIds].filter((targetVenueId) => !next.has(targetVenueId))

    if (additions.length > 0) {
      const granted = await grantProductShares({
        sourceVenueId: item.venueId,
        targetVenueIds: additions,
        menuItemIds: [item.id],
      })
      for (const row of granted.perTarget) {
        await recordVenueShareEvent({
          sourceVenueId: item.venueId,
          targetVenueId: row.targetVenueId,
          scope: 'PRODUCTS',
          action: 'GRANT',
          itemCount: row.itemCount,
          session,
        })
      }
    }

    for (const otherVenueId of removals) {
      const result = await applyVenueShareAction({
        session,
        venueId: item.venueId,
        direction: 'OUTGOING',
        scope: 'PRODUCTS',
        otherVenueId,
        action: 'REVOKE',
        menuItemIds: [item.id],
      })
      if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    }
  }

  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'ops.menus.delete')
  if (denied) return denied

  const item = await prisma.menuItem.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!item) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, item.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, item.venueId, 'ops.menus.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.menuItem.update({ where: { id: params.id }, data: { deletedAt: new Date() } })
  return NextResponse.json({ success: true })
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
