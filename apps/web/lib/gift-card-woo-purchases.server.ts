// Server half of the WooCommerce gift-card purchase flow (#609, phase 2 of
// #605). Prisma only — never import from a client component.
//
// Public push (idempotent upsert / refund-cancel), admin issue/void helpers,
// and card enrichment with the derived Woo/SwiftPOS credit state. All balance
// authority stays with SwiftPOS: issuing creates the card and its PDF with the
// expected face value, but HHH blocks redeem/reset/replace/amount/status edits
// until an admin voids the purchase, and the existing SwiftPOS activity sync
// (untouched) records the POS snapshot that flips the derived state to
// SWIFT_POS_CONFIRMED.

import { prisma, type GiftCardWooPurchase } from '@hospo-ops/db'
import {
  appendHistoryEvent,
  logGiftCardEvent,
  type GiftCardHistoryEvent,
} from './gift-card-history'
import { issuePremade } from './gift-cards'
import { syncGiftCardMembership } from './customer-memberships.server'
import { MAX_GIFT_CARD_AMOUNT, roundMoney } from './gift-card-redemption'
import {
  deriveGiftCardWooState,
  planGiftCardWooTransition,
  summarizeGiftCardWooPurchase,
  type GiftCardWooCardLike,
  type GiftCardWooCardState,
  type GiftCardWooOrderPayload,
  type GiftCardWooPurchaseSummary,
} from './gift-card-woo-purchases'

async function syncGiftCardMemberBestEffort(cardId: string): Promise<void> {
  try {
    await syncGiftCardMembership(cardId)
  } catch (error) {
    console.error('gift card membership sync failed (non-blocking):', error)
  }
}

export type GiftCardWooUpsertOutcome =
  | 'CREATED'
  | 'UPDATED'
  | 'CANCELLED'
  | 'VOIDED'
  | 'WARNED'
  | 'UNCHANGED'

export interface GiftCardWooUpsertResult {
  purchase: GiftCardWooPurchase
  outcome: GiftCardWooUpsertOutcome
  cardAction: 'VOIDED' | 'WARN_REDEEMED' | null
}

function jsonValue(value: unknown): never {
  return JSON.parse(JSON.stringify(value)) as never
}

/**
 * Handle one plugin push. Idempotent: duplicate/retry pushes settle on the
 * same row; VOIDED is terminal; out-of-order unpaid payloads never downgrade a
 * paid/issued purchase; full refund/cancel voids an issued card (or cancels a
 * pending purchase); REDEEMED/EXPIRED cards are left untouched with a warning.
 */
export async function upsertWooGiftCardPurchase(
  venueId: string,
  payload: GiftCardWooOrderPayload,
  now: Date = new Date(),
): Promise<GiftCardWooUpsertResult> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const existing = await prisma.giftCardWooPurchase.findFirst({
      where: { venueId, wooOrderId: payload.orderId, deletedAt: null },
      include: { giftCard: { select: { id: true, status: true } } },
    })

    const plan = planGiftCardWooTransition({
      existing: existing
        ? {
            status: existing.status,
            paid: existing.paid,
            paidAt: existing.paidAt,
            amount: existing.amount,
            refundedTotal: existing.refundedTotal,
            warning: existing.warning,
            giftCardId: existing.giftCardId,
            cardStatus: existing.giftCard?.status ?? null,
          }
        : null,
      payload,
      now,
    })

    const baseData = {
      orderNumber: payload.orderNumber,
      customerName: payload.customerName,
      customerEmail: payload.customerEmail,
      message: payload.message,
      currency: payload.currency,
      lines: jsonValue(payload.lines),
    }

    if (!existing) {
      try {
        const created = await prisma.giftCardWooPurchase.create({
          data: {
            venueId,
            wooOrderId: payload.orderId,
            status: plan.status,
            paid: plan.paid,
            paidAt: plan.paidAt,
            amount: plan.amount,
            refundedTotal: plan.refundedTotal,
            warning: plan.warning,
            cancelledAt: plan.status === 'CANCELLED' ? now : null,
            ...baseData,
          },
        })
        return {
          purchase: created,
          outcome: plan.status === 'CANCELLED' ? 'CANCELLED' : 'CREATED',
          cardAction: null,
        }
      } catch (error) {
        // A concurrent push created the same (venueId, wooOrderId) row first —
        // re-read and apply the transition idempotently.
        if ((error as { code?: string } | null)?.code === 'P2002' && attempt === 0) continue
        throw error
      }
    }

    if (plan.action === 'NOOP') {
      return { purchase: existing, outcome: 'UNCHANGED', cardAction: null }
    }

    if (plan.refundAction === 'CANCEL_PENDING') {
      const updated = await prisma.giftCardWooPurchase.update({
        where: { id: existing.id },
        data: {
          ...baseData,
          status: 'CANCELLED',
          paid: plan.paid,
          paidAt: plan.paidAt,
          amount: plan.amount,
          refundedTotal: plan.refundedTotal,
          warning: plan.warning,
          cancelledAt: now,
        },
      })
      return { purchase: updated, outcome: 'CANCELLED', cardAction: null }
    }

    if (plan.refundAction === 'VOID_ISSUED') {
      let cardAction: 'VOIDED' | null = null
      const card = existing.giftCardId
        ? await prisma.giftCard.findFirst({
            where: { id: existing.giftCardId, venueId, deletedAt: null },
          })
        : null

      if (card && (card.status === 'ISSUED' || card.status === 'SENT')) {
        const history = appendHistoryEvent(
          card.history as unknown as GiftCardHistoryEvent[],
          'STATUS',
          `${card.status} → VOIDED — WOO REFUND/CANCEL — REMOVE/ADJUST CREDIT IN SWIFT POS IF ALREADY LOADED`,
          now,
        )
        const claimed = await prisma.giftCard.updateMany({
          where: {
            id: card.id,
            venueId,
            deletedAt: null,
            status: { in: ['ISSUED', 'SENT'] },
          },
          data: {
            status: 'VOIDED',
            history: jsonValue(history),
          },
        })
        if (claimed.count === 1) cardAction = 'VOIDED'
      }

      const updated = await prisma.giftCardWooPurchase.update({
        where: { id: existing.id },
        data: {
          ...baseData,
          status: 'VOIDED',
          paid: plan.paid,
          paidAt: plan.paidAt,
          amount: plan.amount,
          refundedTotal: plan.refundedTotal,
          warning: plan.warning,
          voidedAt: now,
        },
      })
      if (cardAction === 'VOIDED' && card) await syncGiftCardMemberBestEffort(card.id)
      return { purchase: updated, outcome: 'VOIDED', cardAction }
    }

    if (plan.refundAction === 'WARN_REDEEMED') {
      // The card was already consumed (REDEEMED/EXPIRED): never rewrite it.
      // Keep the purchase ISSUED with a warning and append a card note once.
      if (existing.giftCardId && plan.warning && plan.warning !== existing.warning) {
        const card = await prisma.giftCard.findFirst({
          where: { id: existing.giftCardId, venueId, deletedAt: null },
        })
        if (card) {
          const history = appendHistoryEvent(
            card.history as unknown as GiftCardHistoryEvent[],
            'NOTE',
            `${plan.warning} — WOO ORDER ${payload.orderId}`,
            now,
          )
          await prisma.giftCard.update({
            where: { id: card.id },
            data: { history: jsonValue(history) },
          })
        }
      }
      const updated = await prisma.giftCardWooPurchase.update({
        where: { id: existing.id },
        data: {
          ...baseData,
          status: 'VOIDED',
          paid: plan.paid,
          paidAt: plan.paidAt,
          amount: plan.amount,
          refundedTotal: plan.refundedTotal,
          warning: plan.warning,
          voidedAt: now,
        },
      })
      return { purchase: updated, outcome: 'WARNED', cardAction: 'WARN_REDEEMED' }
    }

    // Normal update (PENDING paid/unpaid/revive, ISSUED details, partial refund
    // flag). paid/issued state is never downgraded by planGiftCardWooTransition.
    const revokedToPending = existing.status === 'CANCELLED' && plan.status === 'PENDING'
    const updated = await prisma.giftCardWooPurchase.update({
      where: { id: existing.id },
      data: {
        ...baseData,
        status: plan.status,
        paid: plan.paid,
        paidAt: plan.paidAt,
        amount: plan.amount,
        refundedTotal: plan.refundedTotal,
        warning: plan.warning,
        ...(revokedToPending ? { cancelledAt: null } : {}),
      },
    })
    const outcome: GiftCardWooUpsertOutcome =
      plan.refundAction === 'WARN_PARTIAL' ? 'WARNED' : 'UPDATED'
    return { purchase: updated, outcome, cardAction: null }
  }
  throw new Error('PURCHASE PUSH COULD NOT BE APPLIED')
}

export interface WooIssueResult {
  status: number
  body: Record<string, unknown>
}

/**
 * Admin ISSUE: consume the next premade card for a PAID pending purchase,
 * link it, and log history. Idempotent — an already-issued purchase returns
 * its linked card. Never sets GiftCard.wooOrderId (no WooOrder stub).
 */
export async function issueWooGiftCardPurchase(
  venueId: string,
  purchaseId: string,
): Promise<WooIssueResult> {
  const purchase = await prisma.giftCardWooPurchase.findFirst({
    where: { id: purchaseId, venueId, deletedAt: null },
  })
  if (!purchase) return { status: 404, body: { error: 'Not found' } }

  if (purchase.status === 'ISSUED') {
    if (!purchase.giftCardId) {
      return { status: 409, body: { error: 'PURCHASE IS ALREADY ISSUED' } }
    }
    const card = await prisma.giftCard.findFirst({
      where: { id: purchase.giftCardId, venueId, deletedAt: null },
    })
    return {
      status: 200,
      body: { purchase: summarizeGiftCardWooPurchase(purchase), card, alreadyIssued: true },
    }
  }
  if (purchase.status === 'VOIDED' || purchase.status === 'CANCELLED') {
    return {
      status: 409,
      body: { error: `PURCHASE IS ${purchase.status} — IT CANNOT BE ISSUED` },
    }
  }
  if (!purchase.paid) {
    return {
      status: 409,
      body: { error: 'PURCHASE IS UNPAID — ISSUE ONLY WHEN PAID' },
    }
  }

  const amount = roundMoney(Number(purchase.amount) || 0)
  if (!amount || amount <= 0 || amount > MAX_GIFT_CARD_AMOUNT) {
    return {
      status: 400,
      body: { error: `ISSUE AMOUNT MUST BE BETWEEN $1 AND $${MAX_GIFT_CARD_AMOUNT}` },
    }
  }

  const orderLabel = purchase.orderNumber || `#${purchase.wooOrderId}`
  let issued: { id: string; number: string; amount: number; status: string }
  try {
    issued = await issuePremade(venueId, {
      amount,
      customerName: purchase.customerName,
      customerEmail: purchase.customerEmail,
      message: purchase.message,
      notes: `WOOCOMMERCE ORDER #${orderLabel}`,
    })
  } catch (error) {
    return {
      status: 400,
      body: { error: (error as Error).message || 'ISSUE FAILED' },
    }
  }

  const now = new Date()
  const linked = await prisma.giftCardWooPurchase.updateMany({
    where: { id: purchase.id, venueId, status: 'PENDING', paid: true, deletedAt: null },
    data: { status: 'ISSUED', giftCardId: issued.id, issuedAt: now },
  })
  if (linked.count !== 1) {
    // Lost a concurrent issue race — return the winner when one exists.
    const fresh = await prisma.giftCardWooPurchase.findFirst({
      where: { id: purchase.id, venueId, deletedAt: null },
    })
    if (fresh?.status === 'ISSUED' && fresh.giftCardId) {
      const card = await prisma.giftCard.findFirst({
        where: { id: fresh.giftCardId, venueId, deletedAt: null },
      })
      return {
        status: 200,
        body: { purchase: summarizeGiftCardWooPurchase(fresh), card, alreadyIssued: true },
      }
    }
    return {
      status: 409,
      body: { error: 'PURCHASE CHANGED WHILE ISSUING — REFRESH AND TRY AGAIN' },
    }
  }

  await logGiftCardEvent(
    issued.id,
    'ISSUED',
    `ISSUED FROM WOO PURCHASE — ORDER #${orderLabel} — EXPECTED $${amount.toFixed(2)} — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS`,
  )

  const [card, fresh] = await Promise.all([
    prisma.giftCard.findFirst({ where: { id: issued.id, venueId, deletedAt: null } }),
    prisma.giftCardWooPurchase.findFirst({ where: { id: purchase.id, venueId, deletedAt: null } }),
  ])
  return {
    status: 200,
    body: {
      purchase: fresh ? summarizeGiftCardWooPurchase(fresh) : null,
      card,
    },
  }
}

/**
 * Admin/manual VOID: void an issued card linked to a purchase (never the
 * credit authority — SwiftPOS stays authoritative; the card number is
 * retired), or cancel a PENDING purchase without consuming a number.
 * Idempotent on VOIDED; refuses REDEEMED/EXPIRED cards.
 */
export async function voidWooGiftCardPurchase(
  venueId: string,
  purchaseId: string,
  opts: { actorName?: string | null } = {},
): Promise<WooIssueResult> {
  const purchase = await prisma.giftCardWooPurchase.findFirst({
    where: { id: purchaseId, venueId, deletedAt: null },
  })
  if (!purchase) return { status: 404, body: { error: 'Not found' } }

  if (purchase.status === 'VOIDED') {
    const card = purchase.giftCardId
      ? await prisma.giftCard.findFirst({
          where: { id: purchase.giftCardId, venueId, deletedAt: null },
        })
      : null
    return {
      status: 200,
      body: { purchase: summarizeGiftCardWooPurchase(purchase), card, alreadyVoided: true },
    }
  }
  if (purchase.status === 'CANCELLED') {
    return { status: 409, body: { error: 'PURCHASE IS CANCELLED — NOTHING TO VOID' } }
  }

  const now = new Date()
  if (purchase.status === 'PENDING') {
    const updated = await prisma.giftCardWooPurchase.update({
      where: { id: purchase.id },
      data: { status: 'CANCELLED', cancelledAt: now },
    })
    return { status: 200, body: { purchase: summarizeGiftCardWooPurchase(updated), card: null } }
  }

  const card = purchase.giftCardId
    ? await prisma.giftCard.findFirst({
        where: { id: purchase.giftCardId, venueId, deletedAt: null },
      })
    : null
  if (card && (card.status === 'REDEEMED' || card.status === 'EXPIRED')) {
    return {
      status: 409,
      body: {
        error: `CARD #${card.number} IS ${card.status} — IT CANNOT BE VOIDED`,
      },
    }
  }

  const by = opts.actorName?.trim() ? ` — BY ${opts.actorName.trim()}` : ''
  let cardVoided = false
  if (card && (card.status === 'ISSUED' || card.status === 'SENT')) {
    const history = appendHistoryEvent(
      card.history as unknown as GiftCardHistoryEvent[],
      'STATUS',
      `${card.status} → VOIDED — WOO PURCHASE VOIDED — REMOVE/ADJUST CREDIT IN SWIFT POS IF ALREADY LOADED${by}`,
      now,
    )
    const claimed = await prisma.giftCard.updateMany({
      where: {
        id: card.id,
        venueId,
        deletedAt: null,
        status: { in: ['ISSUED', 'SENT'] },
      },
      data: { status: 'VOIDED', history: jsonValue(history) },
    })
    if (claimed.count !== 1) {
      const freshCard = await prisma.giftCard.findFirst({
        where: { id: card.id, venueId, deletedAt: null },
      })
      if (freshCard && (freshCard.status === 'REDEEMED' || freshCard.status === 'EXPIRED')) {
        return {
          status: 409,
          body: {
            error: `CARD #${freshCard.number} IS ${freshCard.status} — IT CANNOT BE VOIDED`,
          },
        }
      }
    } else {
      cardVoided = true
    }
  }

  const updated = await prisma.giftCardWooPurchase.update({
    where: { id: purchase.id },
    data: { status: 'VOIDED', voidedAt: now },
  })
  if (cardVoided && card) await syncGiftCardMemberBestEffort(card.id)

  const freshCard = card
    ? await prisma.giftCard.findFirst({
        where: { id: card.id, venueId, deletedAt: null },
      })
    : null
  return {
    status: 200,
    body: { purchase: summarizeGiftCardWooPurchase(updated), card: freshCard },
  }
}

/** Purchases linked to a batch of cards, keyed by giftCardId. */
export async function loadWooPurchasesByCardIds(
  venueId: string,
  cardIds: readonly string[],
): Promise<Map<string, GiftCardWooPurchase>> {
  const ids = [...new Set(cardIds.filter((id): id is string => Boolean(id)))]
  const map = new Map<string, GiftCardWooPurchase>()
  if (ids.length === 0) return map
  const rows = await prisma.giftCardWooPurchase.findMany({
    where: { venueId, giftCardId: { in: ids }, deletedAt: null },
  })
  for (const row of rows) {
    if (row.giftCardId) map.set(row.giftCardId, row)
  }
  return map
}

export interface GiftCardWooEnrichedCard {
  wooPurchase: GiftCardWooPurchaseSummary | null
  wooCreditState: GiftCardWooCardState | null
}

/** Attach the linked purchase summary + derived credit state to card rows. */
export async function enrichCardsWithWooState<
  T extends GiftCardWooCardLike & { id: string },
>(
  venueId: string,
  cards: readonly T[],
): Promise<Array<T & GiftCardWooEnrichedCard>> {
  if (cards.length === 0) return []
  const map = await loadWooPurchasesByCardIds(
    venueId,
    cards.map((c) => c.id),
  )
  return cards.map((card) => {
    const purchase = map.get(card.id) ?? null
    return {
      ...card,
      wooPurchase: purchase ? summarizeGiftCardWooPurchase(purchase) : null,
      wooCreditState: purchase ? deriveGiftCardWooState(purchase, card) : null,
    }
  })
}

export async function findWooPurchaseByCardId(
  venueId: string,
  cardId: string,
): Promise<GiftCardWooPurchase | null> {
  return prisma.giftCardWooPurchase.findFirst({
    where: { venueId, giftCardId: cardId, deletedAt: null },
  })
}
