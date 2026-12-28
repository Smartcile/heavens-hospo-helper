import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccess, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  GIFT_CARD_WOO_PURCHASE_STATUSES,
  deriveGiftCardWooState,
  summarizeGiftCardWooPurchase,
  type GiftCardWooPurchaseStatus,
} from '@/lib/gift-card-woo-purchases'

export const runtime = 'nodejs'

/**
 * GET /api/admin/gift-cards/purchases?venueId=&status=
 *
 * WooCommerce gift-card purchases for the scoped venue (latest updates
 * first), with their linked card and derived SwiftPOS credit state
 * (AWAITING_SWIFT_POS_CREDIT / SWIFT_POS_CONFIRMED / VOIDED / CANCELLED).
 * Guard `performance.giftcards.view`; managers are locked to their active
 * venue, ADMINs resolve the requested/active/accessible venue.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const url = new URL(req.url)
  const statusRaw = (url.searchParams.get('status') ?? '').trim().toUpperCase()
  if (
    statusRaw &&
    !(GIFT_CARD_WOO_PURCHASE_STATUSES as readonly string[]).includes(statusRaw)
  ) {
    return NextResponse.json({ error: 'INVALID PURCHASE STATUS' }, { status: 400 })
  }
  const status = statusRaw ? (statusRaw as GiftCardWooPurchaseStatus) : null

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const [canIssue, canVoid] = await Promise.all([
      canAccess(session, req, 'performance.giftcards.issue'),
      canAccess(session, req, 'performance.giftcards.redeem'),
    ])

    const purchases = await prisma.giftCardWooPurchase.findMany({
      where: {
        venueId: scoped.venueId,
        deletedAt: null,
        ...(status ? { status } : {}),
      },
      orderBy: { updatedAt: 'desc' },
      take: 500,
    })

    const cardIds = purchases
      .map((purchase) => purchase.giftCardId)
      .filter((id): id is string => Boolean(id))
    const cards = cardIds.length
      ? await prisma.giftCard.findMany({
          where: { venueId: scoped.venueId, id: { in: cardIds }, deletedAt: null },
          select: {
            id: true,
            number: true,
            status: true,
            amount: true,
            redeemedAmount: true,
            swiftPosPointsBalance: true,
            swiftPosBalanceSyncedAt: true,
            swiftPosMemberNumber: true,
          },
        })
      : []
    const cardById = new Map(cards.map((card) => [card.id, card]))

    const rows = purchases.map((purchase) => {
      const card = purchase.giftCardId ? cardById.get(purchase.giftCardId) ?? null : null
      return {
        ...summarizeGiftCardWooPurchase(purchase),
        card: card
          ? {
              id: card.id,
              number: card.number,
              status: card.status,
              amount: card.amount,
              redeemedAmount: card.redeemedAmount,
            }
          : null,
        wooCreditState: card ? deriveGiftCardWooState(purchase, card) : null,
      }
    })

    return NextResponse.json({
      venueId: scoped.venueId,
      purchases: rows,
      canIssue,
      canVoid,
    })
  } catch (error) {
    console.error('could not load Woo gift-card purchases:', error)
    return NextResponse.json({ error: 'COULD NOT LOAD WOO PURCHASES' }, { status: 500 })
  }
}
