// Server half of the WooCommerce gift-card purchase flow (#609, phase 2 of
// #605). Prisma only — never import from a client component.
//
// Public push (idempotent upsert / refund-cancel), admin issue/void helpers,
// and card enrichment with the derived Woo/SwiftPOS credit state. All balance
// authority stays with SwiftPOS: issuing creates the card and its PDF with the
// expected face value, and HHH actions (redeem/reset/replace/amount/status)
// stay locked for any card linked to a purchase row — for the card's whole
// life, including VOIDED/CANCELLED purchases (only explicit VOID/delete stays
// available). The existing SwiftPOS activity sync (untouched) records the POS
// snapshot that flips the derived state to SWIFT_POS_CONFIRMED.
//
// Every purchase transition is a conditional `updateMany` against the exact
// state read (status + paid + giftCardId + issuedAt), so stale pushes/voids
// can never clobber a concurrent ISSUE/cancel/void. ISSUE first claims the
// PENDING row (`issuedAt = claimAt`) before consuming a premade draft; the
// claim is released if issuing fails.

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

/** Thrown when a concurrent ISSUE claim / transition could not be applied. */
export class WooPurchaseBusyError extends Error {
  constructor(message = 'PURCHASE IS BEING UPDATED — RETRY') {
    super(message)
    this.name = 'WooPurchaseBusyError'
  }
}

/**
 * A PENDING purchase's `issuedAt` marks an in-flight ISSUE claim. Claims older
 * than this threshold are considered abandoned (process crash / unexpected
 * failure) and may be released/reclaimed/cancelled instead of blocking forever.
 * Five minutes is comfortably longer than PDF generation takes.
 */
export const WOO_PURCHASE_ISSUE_CLAIM_TIMEOUT_MS = 5 * 60 * 1000

/** True when a PENDING purchase's ISSUE claim timestamp is stale/abandoned. */
export function isWooPurchaseClaimStale(
  issuedAt: Date | string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!issuedAt) return false
  const claimedAt = issuedAt instanceof Date ? issuedAt : new Date(issuedAt)
  if (Number.isNaN(claimedAt.getTime())) return true
  return now.getTime() - claimedAt.getTime() > WOO_PURCHASE_ISSUE_CLAIM_TIMEOUT_MS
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

function purchaseOrderRef(purchase: { orderNumber?: string | null; wooOrderId: string }): string {
  return purchase.orderNumber ? `#${purchase.orderNumber}` : `#${purchase.wooOrderId}`
}

async function releaseIssueClaim(
  venueId: string,
  purchaseId: string,
  claimAt: Date,
): Promise<void> {
  try {
    await prisma.giftCardWooPurchase.updateMany({
      where: {
        id: purchaseId,
        venueId,
        status: 'PENDING',
        paid: true,
        deletedAt: null,
        giftCardId: null,
        issuedAt: claimAt,
      },
      data: { issuedAt: null },
    })
  } catch {
    // Best-effort release; the claim still prevents a duplicate issue.
  }
}

/**
 * Defensive compensation after the claim was held: void a just-minted card so
 * it cannot float unlinked/spendable. Best-effort (never throws); any failure
 * is logged and the card remains inspectable/voidable in admin.
 */
async function compensateIssuedCard(
  venueId: string,
  issued: { id: string },
  at: Date,
  reason: string,
): Promise<void> {
  try {
    const card = await prisma.giftCard.findFirst({
      where: { id: issued.id, venueId, deletedAt: null },
    })
    if (!card) return
    const history = appendHistoryEvent(
      card.history as unknown as GiftCardHistoryEvent[],
      'STATUS',
      `ISSUED → VOIDED — ISSUE COMPENSATION — ${reason}`,
      at,
    )
    await prisma.giftCard.updateMany({
      where: {
        id: card.id,
        venueId,
        deletedAt: null,
        status: { in: ['ISSUED', 'SENT'] },
      },
      data: { status: 'VOIDED', history: jsonValue(history) },
    })
    await syncGiftCardMemberBestEffort(card.id)
  } catch (error) {
    console.error('Woo issue compensation failed (non-blocking):', error)
  }
}

/**
 * Handle one plugin push. Idempotent: duplicate/retry pushes settle on the
 * same row; VOIDED is terminal; out-of-order unpaid payloads never downgrade a
 * paid/issued purchase; full refund/cancel voids an issued card (or cancels a
 * pending purchase); REDEEMED/EXPIRED cards are left untouched with a warning
 * while the purchase is voided. Each write is conditional on the state read;
 * a lost race re-reads and replays (or throws `WooPurchaseBusyError`).
 */
export async function upsertWooGiftCardPurchase(
  venueId: string,
  payload: GiftCardWooOrderPayload,
  now: Date = new Date(),
): Promise<GiftCardWooUpsertResult> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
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
        if ((error as { code?: string } | null)?.code === 'P2002' && attempt < 2) continue
        throw error
      }
    }

    if (plan.action === 'NOOP') {
      return { purchase: existing, outcome: 'UNCHANGED', cardAction: null }
    }

    // ISSUE holds a claim by temporarily stamping `issuedAt` on the PENDING
    // row. Never transition a live claimed row out from under it — re-read so
    // a completed ISSUE is seen as ISSUED and a stale/abandoned claim can be
    // released and then transitioned normally.
    if (existing.status === 'PENDING' && existing.issuedAt && !existing.giftCardId) {
      if (!isWooPurchaseClaimStale(existing.issuedAt, now)) {
        if (attempt < 2) continue
        throw new WooPurchaseBusyError('PURCHASE IS BEING ISSUED — RETRY')
      }
      const released = await prisma.giftCardWooPurchase.updateMany({
        where: {
          id: existing.id,
          venueId,
          status: 'PENDING',
          deletedAt: null,
          paid: existing.paid,
          giftCardId: null,
          issuedAt: existing.issuedAt,
        },
        data: { issuedAt: null },
      })
      if (released.count === 1) {
        existing.issuedAt = null
      } else if (attempt < 2) {
        continue
      } else {
        throw new WooPurchaseBusyError('PURCHASE IS BEING ISSUED — RETRY')
      }
    }

    // Conditional guard: every transition must match the exact state read.
    const guard = {
      id: existing.id,
      venueId,
      status: existing.status,
      deletedAt: null,
      paid: existing.paid,
      giftCardId: existing.giftCardId ?? null,
      issuedAt: existing.issuedAt ?? null,
    }

    const reload = async (): Promise<GiftCardWooPurchase | null> =>
      prisma.giftCardWooPurchase.findFirst({
        where: { id: existing.id, venueId, deletedAt: null },
      })

    if (plan.refundAction === 'CANCEL_PENDING') {
      const res = await prisma.giftCardWooPurchase.updateMany({
        where: { ...guard, status: 'PENDING', giftCardId: null, issuedAt: null },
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
      if (res.count !== 1) continue
      const updated = await reload()
      if (!updated) continue
      return { purchase: updated, outcome: 'CANCELLED', cardAction: null }
    }

    if (plan.refundAction === 'VOID_ISSUED') {
      let cardAction: 'VOIDED' | null = null
      let warning = plan.warning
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
        if (claimed.count === 1) {
          cardAction = 'VOIDED'
        } else {
          const freshCard = await prisma.giftCard.findFirst({
            where: { id: card.id, venueId, deletedAt: null },
          })
          if (freshCard && (freshCard.status === 'REDEEMED' || freshCard.status === 'EXPIRED')) {
            warning = `REFUND/CANCEL AFTER CARD ${freshCard.status} — CARD LEFT UNCHANGED — MANUAL REVIEW`
          }
        }
      } else if (card && (card.status === 'REDEEMED' || card.status === 'EXPIRED')) {
        warning = `REFUND/CANCEL AFTER CARD ${card.status} — CARD LEFT UNCHANGED — MANUAL REVIEW`
      }

      const res = await prisma.giftCardWooPurchase.updateMany({
        where: { ...guard, status: 'ISSUED' },
        data: {
          ...baseData,
          status: 'VOIDED',
          paid: plan.paid,
          paidAt: plan.paidAt,
          amount: plan.amount,
          refundedTotal: plan.refundedTotal,
          warning,
          voidedAt: now,
        },
      })
      if (res.count !== 1) continue
      if (cardAction === 'VOIDED' && card) await syncGiftCardMemberBestEffort(card.id)
      const updated = await reload()
      if (!updated) continue
      // If the card was already consumed (REDEEMED/EXPIRED), leave it
      // untouched — only the purchase is voided + flagged for review.
      return {
        purchase: updated,
        outcome: cardAction === 'VOIDED' ? 'VOIDED' : 'WARNED',
        cardAction,
      }
    }

    if (plan.refundAction === 'WARN_REDEEMED') {
      // The card was already consumed (REDEEMED/EXPIRED): never rewrite the
      // card. Void the purchase with a warning and append one card note.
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
      const res = await prisma.giftCardWooPurchase.updateMany({
        where: { ...guard, status: 'ISSUED' },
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
      if (res.count !== 1) continue
      const updated = await reload()
      if (!updated) continue
      return { purchase: updated, outcome: 'WARNED', cardAction: 'WARN_REDEEMED' }
    }

    // Normal update (PENDING paid/unpaid/revive, ISSUED details, partial refund
    // flag). paid/issued state is never downgraded by planGiftCardWooTransition.
    const revokedToPending = existing.status === 'CANCELLED' && plan.status === 'PENDING'
    const res = await prisma.giftCardWooPurchase.updateMany({
      where: guard,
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
    if (res.count !== 1) continue
    const updated = await reload()
    if (!updated) continue
    const outcome: GiftCardWooUpsertOutcome =
      plan.refundAction === 'WARN_PARTIAL' ? 'WARNED' : 'UPDATED'
    return { purchase: updated, outcome, cardAction: null }
  }
  throw new WooPurchaseBusyError('PURCHASE CHANGED WHILE UPDATING — RETRY')
}

export interface WooIssueResult {
  status: number
  body: Record<string, unknown>
}

/**
 * Admin ISSUE: consume the next premade card for a PAID pending purchase,
 * link it, and log history. Idempotent — an already-issued purchase returns
 * its linked card. Never sets GiftCard.wooOrderId (no WooOrder stub).
 *
 * The PENDING row is claimed FIRST (`issuedAt = claimAt`, conditional on
 * PENDING + paid + no link), so only one request can consume a draft and a
 * refund/cancel that won before the claim leaves the purchase cancelled with
 * no number consumed. Any failure after the claim (issuePremade or link) is
 * caught, releases the claim and voids any card already minted. A claim older
 * than `WOO_PURCHASE_ISSUE_CLAIM_TIMEOUT_MS` is abandoned and may be reclaimed.
 */
export async function issueWooGiftCardPurchase(
  venueId: string,
  purchaseId: string,
  opts: { now?: Date } = {},
): Promise<WooIssueResult> {
  const clock = opts.now ?? new Date()
  for (let attempt = 0; attempt < 2; attempt += 1) {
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

    if (purchase.issuedAt) {
      // Another issue request holds a live claim; re-read once to pick up a
      // completed ISSUE, otherwise ask the caller to retry. A stale claim is
      // treated as abandoned and reclaimed below.
      if (!isWooPurchaseClaimStale(purchase.issuedAt, clock)) {
        if (attempt === 0) continue
        return { status: 409, body: { error: 'PURCHASE IS BEING ISSUED — RETRY' } }
      }
    }

    const claimAt = new Date()
    const claimGuard = purchase.issuedAt
      ? { issuedAt: purchase.issuedAt }
      : { issuedAt: null }
    const claimed = await prisma.giftCardWooPurchase.updateMany({
      where: {
        id: purchase.id,
        venueId,
        status: 'PENDING',
        paid: true,
        deletedAt: null,
        giftCardId: null,
        ...claimGuard,
      },
      data: { issuedAt: claimAt },
    })
    if (claimed.count !== 1) {
      if (attempt === 0) continue
      return {
        status: 409,
        body: { error: 'PURCHASE CHANGED WHILE ISSUING — REFRESH AND TRY AGAIN' },
      }
    }

    const orderRef = purchaseOrderRef(purchase)
    let issued: { id: string; number: string; amount: number; status: string } | null = null
    let linkedCard = false
    try {
      issued = await issuePremade(venueId, {
        amount,
        customerName: purchase.customerName,
        customerEmail: purchase.customerEmail,
        message: purchase.message,
        notes: `WOOCOMMERCE ORDER ${orderRef}`,
      })

      const issuedAt = new Date()
      const linked = await prisma.giftCardWooPurchase.updateMany({
        where: {
          id: purchase.id,
          venueId,
          status: 'PENDING',
          paid: true,
          deletedAt: null,
          giftCardId: null,
          issuedAt: claimAt,
        },
        data: { status: 'ISSUED', giftCardId: issued.id, issuedAt },
      })
      if (linked.count !== 1) {
        // Defensive compensation (should not happen while the claim holds):
        // release the claim and void the just-minted card so it cannot float
        // unlinked/spendable.
        await releaseIssueClaim(venueId, purchase.id, claimAt)
        await compensateIssuedCard(venueId, issued, issuedAt, 'PURCHASE CHANGED WHILE ISSUING')
        return {
          status: 409,
          body: { error: 'PURCHASE CHANGED WHILE ISSUING — CARD VOIDED; REFRESH AND TRY AGAIN' },
        }
      }
      linkedCard = true

      try {
        await logGiftCardEvent(
          issued.id,
          'ISSUED',
          `ISSUED FROM WOO PURCHASE — ORDER ${orderRef} — EXPECTED $${amount.toFixed(2)} — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS`,
        )
      } catch (error) {
        console.error('gift card issue history log failed (non-blocking):', error)
      }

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
    } catch (error) {
      // Any error after the claim (issuePremade, link update, reload) must
      // release the claim and void a card already minted by issuePremade
      // unless the link already succeeded (then the card stays issued).
      await releaseIssueClaim(venueId, purchase.id, claimAt)
      if (issued && !linkedCard) {
        await compensateIssuedCard(venueId, issued, new Date(), 'ISSUE FAILED AFTER CARD MINTED')
        console.error('Woo gift-card issue failed after minting:', error)
        return {
          status: 500,
          body: { error: 'ISSUE FAILED AFTER CARD MINTED — CARD VOIDED; REFRESH AND TRY AGAIN' },
        }
      }
      if (linkedCard) {
        console.error('Woo gift-card issued but reload failed:', error)
        return {
          status: 500,
          body: { error: 'CARD ISSUED — REFRESH THE PURCHASE LIST' },
        }
      }
      return {
        status: 400,
        body: { error: (error as Error).message || 'ISSUE FAILED' },
      }
    }
  }
  return {
    status: 409,
    body: { error: 'PURCHASE CHANGED WHILE ISSUING — REFRESH AND TRY AGAIN' },
  }
}

/**
 * Admin/manual VOID: void an issued card linked to a purchase (never the
 * credit authority — SwiftPOS stays authoritative; the card number is
 * retired), or cancel a PENDING purchase without consuming a number.
 * Idempotent on VOIDED; refuses REDEEMED/EXPIRED cards. Conditional on the
 * state read; a lost race re-reads and replays.
 */
export async function voidWooGiftCardPurchase(
  venueId: string,
  purchaseId: string,
  opts: { actorName?: string | null; now?: Date } = {},
): Promise<WooIssueResult> {
  const clock = opts.now ?? new Date()
  for (let attempt = 0; attempt < 3; attempt += 1) {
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

    const now = clock
    if (purchase.status === 'PENDING') {
      if (purchase.issuedAt) {
        // A live ISSUE claim blocks cancel (re-read first in case ISSUE just
        // finished). A stale/abandoned claim is released and the cancel
        // proceeds; a live claim still returns 409 busy.
        if (!isWooPurchaseClaimStale(purchase.issuedAt, clock)) {
          if (attempt < 2) continue
          return { status: 409, body: { error: 'PURCHASE IS BEING ISSUED — RETRY' } }
        }
        const released = await prisma.giftCardWooPurchase.updateMany({
          where: {
            id: purchase.id,
            venueId,
            status: 'PENDING',
            deletedAt: null,
            paid: purchase.paid,
            giftCardId: null,
            issuedAt: purchase.issuedAt,
          },
          data: { issuedAt: null },
        })
        if (released.count !== 1) {
          if (attempt < 2) continue
          return { status: 409, body: { error: 'PURCHASE IS BEING ISSUED — RETRY' } }
        }
      }
      const res = await prisma.giftCardWooPurchase.updateMany({
        where: {
          id: purchase.id,
          venueId,
          status: 'PENDING',
          deletedAt: null,
          paid: purchase.paid,
          giftCardId: null,
          issuedAt: null,
        },
        data: { status: 'CANCELLED', cancelledAt: now },
      })
      if (res.count !== 1) continue
      const updated = await prisma.giftCardWooPurchase.findFirst({
        where: { id: purchase.id, venueId, deletedAt: null },
      })
      if (!updated) continue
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
        // Another request already voided the card — continue to void the
        // purchase under the conditional guard below.
      } else {
        cardVoided = true
      }
    }

    const res = await prisma.giftCardWooPurchase.updateMany({
      where: {
        id: purchase.id,
        venueId,
        status: 'ISSUED',
        deletedAt: null,
        paid: purchase.paid,
        giftCardId: purchase.giftCardId ?? null,
        issuedAt: purchase.issuedAt ?? null,
      },
      data: { status: 'VOIDED', voidedAt: now },
    })
    if (res.count !== 1) continue
    if (cardVoided && card) await syncGiftCardMemberBestEffort(card.id)

    const [updated, freshCard] = await Promise.all([
      prisma.giftCardWooPurchase.findFirst({
        where: { id: purchase.id, venueId, deletedAt: null },
      }),
      card
        ? prisma.giftCard.findFirst({
            where: { id: card.id, venueId, deletedAt: null },
          })
        : Promise.resolve(null),
    ])
    if (!updated) continue
    return {
      status: 200,
      body: { purchase: summarizeGiftCardWooPurchase(updated), card: freshCard },
    }
  }
  return {
    status: 409,
    body: { error: 'PURCHASE CHANGED WHILE VOIDING — REFRESH AND TRY AGAIN' },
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
