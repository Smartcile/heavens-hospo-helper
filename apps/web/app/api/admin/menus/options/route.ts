import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isGiftCardCategorized } from '@/lib/gift-cards-woo'
import { optionGroupInclude } from '@/lib/menu-lines.server'
import { effectiveMenuPrice, venueSharesScope } from '@/lib/venue-sharing'
import type { SharingVenueRow } from '@/lib/venue-sharing.server'
import { isVenueLocked, sessionCanAccessVenue } from '@/lib/venue-scope'

/**
 * Everything the menu builder can add to a menu, in one call: products
 * (MenuItem, local + shared) and stock items (InventoryItem) for this venue.
 * Guarded by `ops.menus.view` so a menu-only manager never hits an inventory
 * permission wall just to search.
 */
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
  const [local, shared, inventory] = await Promise.all([
    prisma.menuItem.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true, price: true, wooCategoryId: true, imageUrl: true, dietaryInfo: true, isActive: true, variations: true, optionGroups: optionGroupInclude },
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
          venue: { deletedAt: null, isActive: true, sharingEnabled: true },
        },
      },
      include: {
        menuItem: {
          select: {
            id: true, name: true, price: true, wooCategoryId: true, imageUrl: true,
            dietaryInfo: true, isActive: true, variations: true, venueId: true,
            optionGroups: optionGroupInclude,
            venue: {
              select: {
                id: true, name: true, isActive: true, deletedAt: true,
                sharingEnabled: true, sharingScopes: true,
              },
            },
          },
        },
      },
    }),
    prisma.inventoryItem.findMany({
      where: { venueId, deletedAt: null, furnitureType: null },
      select: { id: true, name: true, unit: true, category: { select: { name: true, tab: true } } },
      orderBy: { name: 'asc' },
    }),
  ])

  const venueRows = await prisma.venue.findMany({
    where: { id: { in: [...new Set([venueId, ...shared.map((s) => s.menuItem.venueId)])] } },
    select: { id: true, giftCardWooCategoryId: true },
  })
  const giftByVenue = new Map(venueRows.map((v) => [v.id, v.giftCardWooCategoryId]))

  const products = [
    ...local.filter((l) => !isGiftCardCategorized(l.wooCategoryId, giftByVenue.get(venueId))),
    ...shared
      .filter((s) => venueSharesScope(s.menuItem.venue as SharingVenueRow, 'PRODUCTS'))
      .filter((s) => !isGiftCardCategorized(s.menuItem.wooCategoryId, giftByVenue.get(s.menuItem.venueId)))
      .map((s) => {
        const { venue: _ignored, ...item } = s.menuItem
        return { ...item, price: effectiveMenuPrice(item.price, s.priceOverride) }
      }),
  ]

  return NextResponse.json({ products, inventory })
}
