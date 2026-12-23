import { prisma } from '@hospo-ops/db'
import {
  giftCardNumberForYear,
  parseGiftCardNumber,
  GIFT_CARD_YEAR_MAX_SEQUENCE,
  GIFT_CARD_CREATE_YEARS_AHEAD,
  isAllowedGiftCardCreateYear,
} from './gift-card-numbers'
import { issueGiftCardPdf } from './gift-card-issue'
import {
  appendHistoryEvent,
  logGiftCardEvent,
  logOrderEvent,
  type GiftCardHistoryEvent,
} from './gift-card-history'
import { getTodayDate } from '@/lib/utils'
import { syncGiftCardMembership } from './customer-memberships.server'
import { roundMoney } from './gift-card-redemption'
import { GIFT_CARD_POS_RECONCILE_MAX } from './gift-card-pos-reconcile'
import { normaliseGiftCardPosMissingMemberNumbers } from './gift-card-pos-missing'
import { wooCardLockError } from './gift-card-woo-purchases'

async function syncGiftCardMemberBestEffort(cardId: string): Promise<void> {
  try {
    await syncGiftCardMembership(cardId)
  } catch (error) {
    console.error('gift card membership sync failed (non-blocking):', error)
  }
}

// ── Gift card numbers: PREMADE year-series drafts ───────────────────────
// Cards are pre-created (CREATE GIFT CARDS) as numbered DRAFT rows —
// `${currentVenueYear}` + 4-digit sequence, e.g. 20260019 — and issuing
// CONSUMES the lowest-numbered draft in the current year or older without
// ever inventing a number. Future-year drafts wait; when no draft remains (or
// only future-year drafts exist) an issuer premakes the next one in the
// CURRENT year's series and uses it (#581 owner rule: 2026 exhausted + 2027
// drafts present → premake 20260201, not 20270001). This matches physical
// pre-printed cards: the number on the paper card is the number in the
// database.

export {
  giftCardNumberForYear,
  parseGiftCardNumber,
  giftCardSortValue,
  GIFT_CARD_YEAR_MAX_SEQUENCE,
} from './gift-card-numbers'

/** The current calendar year in the venue's timezone. */
export async function currentVenueYear(venueId: string): Promise<number> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  const tz = venue?.timezone ?? process.env.DEFAULT_TIMEZONE
  return getTodayDate(tz).getUTCFullYear()
}

/**
 * The next sequence in a year series after the highest number in the DB.
 * Soft-deleted rows are included on purpose: `@@unique([venueId, number])`
 * spans them too, and a deleted number stays retired — max+1 across ALL rows
 * so a new card can never collide with a soft-deleted number.
 */
async function nextSequenceForYear(venueId: string, year: number): Promise<number> {
  const prefix = String(year)
  const rows = await prisma.giftCard.findMany({
    where: { venueId, number: { startsWith: prefix } },
    select: { number: true },
  })
  let max = 0
  for (const r of rows) {
    const parsed = parseGiftCardNumber(r.number)
    if (parsed && parsed.year === year && parsed.sequence > max) max = parsed.sequence
  }
  return max + 1
}

/**
 * Premake `count` blank DRAFT cards continuing the series for `year` (defaults
 * to the CURRENT venue year; future years up to current + 3 are allowed).
 */
export async function premadeCards(
  venueId: string,
  count: number,
  amount = 0,
  year?: number,
): Promise<string[]> {
  if (!Number.isInteger(count) || count < 1 || count > 1000) {
    throw new Error('Count must be between 1 and 1000')
  }

  const currentYear = await currentVenueYear(venueId)
  let targetYear = currentYear
  if (year !== undefined) {
    if (!isAllowedGiftCardCreateYear(year, currentYear)) {
      throw new Error(
        `YEAR MUST BE A WHOLE YEAR BETWEEN ${currentYear} AND ${currentYear + GIFT_CARD_CREATE_YEARS_AHEAD}`,
      )
    }
    targetYear = year
  }

  const start = await nextSequenceForYear(venueId, targetYear)
  if (start + count - 1 > GIFT_CARD_YEAR_MAX_SEQUENCE) {
    throw new Error(`NO NUMBERS LEFT IN THE ${targetYear} SERIES — MAX IS ${targetYear}${GIFT_CARD_YEAR_MAX_SEQUENCE}`)
  }

  const numbers = Array.from({ length: count }, (_, i) =>
    giftCardNumberForYear(targetYear, start + i),
  )

  await prisma.giftCard.createMany({
    data: numbers.map((number) => ({
      venueId,
      number,
      amount,
      status: 'DRAFT' as const,
    })),
  })
  return numbers
}

/**
 * The lowest-numbered DRAFT card for the venue that may be issued next:
 * current venue-year cards or older. Pre-created FUTURE-year DRAFTs wait until
 * their year arrives — when every current-year DRAFT is used/reconciled, the
 * issue flow premakes the next current-year card instead of jumping ahead
 * (#581 owner rule).
 */
export async function nextDraft(
  venueId: string,
): Promise<{ id: string; number: string } | null> {
  const year = await currentVenueYear(venueId)
  const draft = await prisma.giftCard.findFirst({
    where: {
      venueId,
      status: 'DRAFT',
      deletedAt: null,
      number: { lt: String(year + 1) },
    },
    orderBy: { number: 'asc' },
    select: { id: true, number: true },
  })
  return draft
}

/** The number the NEXT premade card would take in the current year's series
 *  (used for previews — premakeCards actually creates it). */
export async function nextPremadeNumber(venueId: string): Promise<string | null> {
  const year = await currentVenueYear(venueId)
  const seq = await nextSequenceForYear(venueId, year)
  return seq <= GIFT_CARD_YEAR_MAX_SEQUENCE ? giftCardNumberForYear(year, seq) : null
}

export interface IssueDetails {
  amount: number
  customerName?: string | null
  customerEmail?: string | null
  message?: string | null
  isInternal?: boolean
  wooOrderId?: string | null
  replacesId?: string | null
  notes?: string | null
  /** The template chosen in the issue popup — falls back to the active one. */
  templateId?: string | null
}

export interface IssuedCard {
  id: string
  number: string
  amount: number
  status: string
}

/**
 * Generate the card's PDF and claim a specific DRAFT atomically (the claim
 * only wins while the row is still DRAFT, so two simultaneous issuers never
 * share a number). Returns null when another issuer won the race.
 */
async function claimDraft(
  venueId: string,
  draft: { id: string; number: string },
  details: IssueDetails,
): Promise<IssuedCard | null> {
  const pdfPath = await issueGiftCardPdf({
    venueId,
    number: draft.number,
    amount: details.amount,
    customerName: details.customerName ?? null,
    message: details.message ?? null,
    templateId: details.templateId ?? null,
  })

  const claimed = await prisma.giftCard.updateMany({
    where: { id: draft.id, status: 'DRAFT', deletedAt: null },
    data: {
      amount: details.amount,
      customerName: details.customerName ?? null,
      customerEmail: details.customerEmail ?? null,
      message: details.message ?? null,
      isInternal: details.isInternal ?? false,
      wooOrderId: details.wooOrderId ?? null,
      replacesId: details.replacesId ?? null,
      notes: details.notes ?? null,
      pdfPath,
      status: 'ISSUED',
      issuedAt: new Date(),
    },
  })
  if (claimed.count !== 1) return null
  return { id: draft.id, number: draft.number, amount: details.amount, status: 'ISSUED' }
}

/**
 * Issue the next premade card for the venue: takes the LOWEST-numbered DRAFT
 * (premaking one in the current year's series when none remain), generates its
 * PDF and claims it atomically. Returns the issued card or throws.
 */
export async function issuePremade(venueId: string, details: IssueDetails): Promise<IssuedCard> {
  if (!details.amount || details.amount <= 0) throw new Error('Amount is required')

  for (let attempt = 0; attempt < 3; attempt++) {
    let draft = await nextDraft(venueId)
    if (!draft) {
      await premadeCards(venueId, 1)
      draft = await nextDraft(venueId)
    }
    if (!draft) throw new Error('NO GIFT CARDS COULD BE PREMADE — TRY AGAIN')

    const issued = await claimDraft(venueId, draft, details)
    if (issued) {
      await syncGiftCardMemberBestEffort(issued.id)
      return issued
    }
  }
  throw new Error('A premade card could not be claimed — try again')
}

/**
 * Issue a SPECIFIC premade DRAFT chosen by staff (instead of the next number).
 * Same atomic claim as issuePremade, so a draft shown on a stale phone can
 * never be issued twice — the loser sees a 409 and refreshes.
 */
export async function issueSpecificPremade(
  venueId: string,
  cardId: string,
  details: IssueDetails,
): Promise<IssuedCard> {
  if (!details.amount || details.amount <= 0) throw new Error('Amount is required')

  const draft = await prisma.giftCard.findFirst({
    where: { id: cardId, venueId, status: 'DRAFT', deletedAt: null },
    select: { id: true, number: true },
  })
  if (!draft) throw new Error('CARD NO LONGER AVAILABLE — IT WAS ISSUED ELSEWHERE. REFRESH THE LIST.')

  const issued = await claimDraft(venueId, draft, details)
  if (!issued) {
    throw new Error('CARD NO LONGER AVAILABLE — IT WAS ISSUED ELSEWHERE. REFRESH THE LIST.')
  }
  await syncGiftCardMemberBestEffort(issued.id)
  return issued
}

export type ResetGiftCardResult =
  | { ok: true; card: unknown }
  | { ok: false; status: number; error: string }

/**
 * Return a card to a blank DRAFT for reuse with the SAME number and FULL
 * history. Shared by the admin page and the worker app (managers/admins only
 * on the phone). Cards in a replacement chain are retired for good.
 */
export async function resetGiftCardToDraft(
  venueId: string,
  cardId: string,
): Promise<ResetGiftCardResult> {
  const card = await prisma.giftCard.findFirst({
    where: { id: cardId, venueId, deletedAt: null },
  })
  if (!card) return { ok: false, status: 404, error: 'Not found' }

  if (card.swiftPosReconciledAt) {
    return {
      ok: false,
      status: 409,
      error: `CARD #${card.number} WAS USED IN SWIFT POS — REDEEM IN SWIFT POS; IT CANNOT BE RESET IN HHH`,
    }
  }

  // Cards issued from a WooCommerce purchase are controlled by SwiftPOS
  // (Q1=B) until the purchase is voided — never reset/reuse in HHH.
  const wooPurchase = await prisma.giftCardWooPurchase.findFirst({
    where: { venueId, giftCardId: card.id, deletedAt: null },
    select: { status: true },
  })
  const wooLock = wooCardLockError(card, wooPurchase, 'reset')
  if (wooLock) return { ok: false, status: 409, error: wooLock }

  if (!['ISSUED', 'SENT', 'VOIDED'].includes(card.status)) {
    return {
      ok: false,
      status: 400,
      error: `CARD #${card.number} IS ${card.status} — ONLY ISSUED / SENT / VOIDED CARDS CAN BE RESET`,
    }
  }
  if (card.replacesId) {
    return {
      ok: false,
      status: 400,
      error: `CARD #${card.number} IS ITSELF A REPLACEMENT — ITS NUMBER IS RETIRED AND CANNOT BE RESET`,
    }
  }
  if (card.status === 'VOIDED') {
    const replacedBy = await prisma.giftCard.findFirst({
      where: { venueId: card.venueId, replacesId: card.id, deletedAt: null },
      select: { number: true },
    })
    if (replacedBy) {
      return {
        ok: false,
        status: 400,
        error: `CARD #${card.number} WAS REPLACED BY #${replacedBy.number} — ITS NUMBER IS RETIRED AND CANNOT BE RESET`,
      }
    }
  }

  const history = appendHistoryEvent(
    card.history as unknown as GiftCardHistoryEvent[],
    'RESET',
    'RESET TO A BLANK DRAFT — CUSTOMER DETAILS, AMOUNT AND PDF CLEARED (HISTORY KEPT)',
  )

  // Optimistic conditional write: only reset the exact state we inspected, so
  // a concurrent redemption/issue cannot be silently overwritten. History is
  // part of the same write, never a second read-modify-write.
  const reset = await prisma.giftCard.updateMany({
    where: {
      id: card.id,
      venueId,
      deletedAt: null,
      status: card.status,
      redeemedAmount: card.redeemedAmount,
      swiftPosReconciledAt: null,
    },
    data: {
      status: 'DRAFT',
      amount: 0,
      redeemedAmount: 0,
      redeemedAt: null,
      customerName: null,
      customerEmail: null,
      message: null,
      pdfPath: null,
      issuedAt: null,
      sentAt: null,
      expiresAt: null,
      wooOrderId: null,
      // Clear SWIFT POS activity / reconcile snapshots so a reused number can
      // never derive SWIFT POS CONFIRMED from old data.
      swiftPosPointsBalance: null,
      swiftPosBalanceSyncedAt: null,
      swiftPosReconciledAt: null,
      swiftPosReconciledSource: null,
      swiftPosReconciledBy: null,
      history: JSON.parse(JSON.stringify(history)),
    },
  })
  if (reset.count !== 1) {
    return {
      ok: false,
      status: 409,
      error: `CARD #${card.number} CHANGED WHILE RESETTING — REFRESH AND TRY AGAIN`,
    }
  }

  const updated = await prisma.giftCard.findUnique({ where: { id: card.id } })
  await syncGiftCardMemberBestEffort(card.id)
  return { ok: true, card: updated }
}

// ── Replacement (void + reissue) ────────────────────────────────────────
// A mistaken card (wrong name/message/amount printed, wrong recipient…) is
// VOIDED and the next premade card is issued with corrected details. The new
// card keeps the old one's WooCommerce order link (when there is one) so the
// store's order PDF flow serves the replacement — the public endpoint skips
// VOIDED cards, and the plugin refetches per email, so any resend delivers the
// corrected PDF. The old number is never reused (its PDF may be in the wild).

const REPLACEABLE_STATUSES = ['ISSUED', 'SENT']

export interface ReplacementInput {
  amount?: number | null
  customerName?: string | null
  customerEmail?: string | null
  message?: string | null
  reason: string
}

export interface ReplacementResult {
  oldCard: { id: string; number: string }
  newCard: IssuedCard
}

/** Void `cardId` and issue a replacement card with the given details. */
export async function replaceGiftCard(
  cardId: string,
  input: ReplacementInput,
): Promise<ReplacementResult> {
  const card = await prisma.giftCard.findFirst({
    where: { id: cardId, deletedAt: null },
  })
  if (!card) throw new Error('Card not found')
  if (card.swiftPosReconciledAt) {
    throw new Error(
      `CARD #${card.number} WAS USED IN SWIFT POS — REDEEM IN SWIFT POS; IT CANNOT BE REPLACED IN HHH`,
    )
  }

  // Cards issued from a WooCommerce purchase are controlled by SwiftPOS
  // (Q1=B) until the purchase is voided — never replace in HHH.
  const wooPurchase = await prisma.giftCardWooPurchase.findFirst({
    where: { venueId: card.venueId, giftCardId: card.id, deletedAt: null },
    select: { status: true },
  })
  const wooLock = wooCardLockError(card, wooPurchase, 'replace')
  if (wooLock) throw new Error(wooLock)

  if (!REPLACEABLE_STATUSES.includes(card.status)) {
    throw new Error(`Only ${REPLACEABLE_STATUSES.join('/')} cards can be replaced`)
  }

  const reason = input.reason.trim()
  if (!reason) throw new Error('A reason is required')

  const amount = input.amount ?? card.amount
  if (!amount || amount <= 0) throw new Error('Amount is required')

  for (let attempt = 0; attempt < 3; attempt++) {
    let draft = await nextDraft(card.venueId)
    if (!draft) {
      await premadeCards(card.venueId, 1)
      draft = await nextDraft(card.venueId)
    }
    if (!draft) throw new Error('NO GIFT CARDS COULD BE PREMADE — TRY AGAIN')

    const pdfPath = await issueGiftCardPdf({
      venueId: card.venueId,
      number: draft.number,
      amount,
      customerName: input.customerName ?? card.customerName,
      message: input.message !== undefined ? input.message : card.message,
    })

    // Claim the premade card and void the old one atomically — the claim only
    // wins while the draft is still untouched, so two concurrent replacements
    // can never take the same number.
    const claimed = await prisma.$transaction(async (tx) => {
      const res = await tx.giftCard.updateMany({
        where: { id: draft!.id, status: 'DRAFT', deletedAt: null },
        data: {
          amount,
          customerName: input.customerName ?? card.customerName,
          customerEmail: input.customerEmail ?? card.customerEmail,
          message: input.message !== undefined ? input.message : card.message,
          isInternal: card.isInternal,
          wooOrderId: card.wooOrderId,
          replacesId: card.id,
          notes: `Replacement for #${card.number} — ${reason}`,
          pdfPath,
          status: 'ISSUED',
          issuedAt: new Date(),
        },
      })
      if (res.count !== 1) return null
      await tx.giftCard.update({
        where: { id: card.id },
        data: {
          status: 'VOIDED',
          notes: [card.notes, `REPLACED BY #${draft!.number} — ${reason}`].filter(Boolean).join('\n'),
        },
      })
      return { id: draft!.id, number: draft!.number }
    })
    if (claimed) {
      await logGiftCardEvent(card.id, 'REPLACED', `VOIDED — REPLACED BY #${claimed.number} — ${reason}`)
      await logGiftCardEvent(
        claimed.id,
        'CREATED',
        `REPLACEMENT FOR #${card.number} — ${reason} — $${Number(amount).toFixed(2)}`,
      )
      await logGiftCardEvent(claimed.id, 'ISSUED', 'PDF GENERATED — REPLACEMENT')
      if (card.wooOrderId) {
        await logOrderEvent(
          card.wooOrderId,
          'CARD_REPLACED',
          `GIFT CARD #${card.number} VOIDED �?" REPLACED BY #${claimed.number} �?" ${reason}`,
        )
      }
      await syncGiftCardMemberBestEffort(card.id)
      await syncGiftCardMemberBestEffort(claimed.id)
      return {
        oldCard: { id: card.id, number: card.number },
        newCard: { id: claimed.id, number: claimed.number, amount, status: 'ISSUED' },
      }
    }
  }
  throw new Error('A premade card could not be claimed for the replacement — try again')
}

// ── Delete (soft) — shared by single DELETE and bulk DELETE ──────────────
// Only DRAFT and VOIDED cards can be removed from the list. The row is
// soft-deleted (deletedAt) so its number stays retired and its history is
// kept; linked CustomerMembership rows are kept with isActive: false. Cards
// with live/history value (ISSUED / SENT / REDEEMED / EXPIRED) are skipped,
// never auto-voided. The conditional update re-checks venue, deletedAt and
// status so a card issued between selection and delete is skipped.

export const GIFT_CARD_BULK_DELETE_MAX = 500
export const GIFT_CARD_DELETABLE_STATUSES = ['DRAFT', 'VOIDED'] as const

export interface DeletedGiftCardSkip {
  id: string
  number: string
  status: string
}

export interface DeleteGiftCardsResult {
  deleted: number
  skipped: DeletedGiftCardSkip[]
}

function isGiftCardDeletable(status: string): boolean {
  return (GIFT_CARD_DELETABLE_STATUSES as readonly string[]).includes(status)
}

function normaliseDeleteGiftCardIds(cardIds: unknown): string[] {
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    throw new Error('Select at least one gift card')
  }
  if (cardIds.length > GIFT_CARD_BULK_DELETE_MAX) {
    throw new Error(`Too many cards — max ${GIFT_CARD_BULK_DELETE_MAX}`)
  }
  const ids = [
    ...new Set(
      cardIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ]
  if (ids.length === 0) throw new Error('Select at least one gift card')
  return ids
}

export async function deleteGiftCards(
  venueId: string,
  cardIds: unknown,
): Promise<DeleteGiftCardsResult> {
  const ids = normaliseDeleteGiftCardIds(cardIds)
  const cards = await prisma.giftCard.findMany({
    where: { id: { in: ids }, venueId, deletedAt: null },
    select: { id: true, number: true, status: true },
  })

  const eligible = cards.filter((card) => isGiftCardDeletable(card.status))
  const skipped: DeletedGiftCardSkip[] = cards
    .filter((card) => !isGiftCardDeletable(card.status))
    .map((card) => ({ id: card.id, number: card.number, status: card.status }))
  if (eligible.length === 0) return { deleted: 0, skipped }

  const eligibleIds = eligible.map((card) => card.id)
  return prisma.$transaction(async (tx) => {
    const update = await tx.giftCard.updateMany({
      where: {
        id: { in: eligibleIds },
        venueId,
        deletedAt: null,
        status: { in: [...GIFT_CARD_DELETABLE_STATUSES] },
      },
      data: { deletedAt: new Date() },
    })

    let deletedIds = eligibleIds
    let concurrencySkipped: DeletedGiftCardSkip[] = []
    if (update.count !== eligibleIds.length) {
      // A card changed between the load and the conditional update (e.g. it
      // was issued). Re-read to see which rows were actually soft-deleted and
      // report the rest with their fresh status.
      const after = await tx.giftCard.findMany({
        where: { id: { in: eligibleIds }, venueId },
        select: { id: true, number: true, status: true, deletedAt: true },
      })
      deletedIds = after.filter((card) => card.deletedAt !== null).map((card) => card.id)
      concurrencySkipped = after
        .filter((card) => card.deletedAt === null)
        .map((card) => ({ id: card.id, number: card.number, status: card.status }))
    }

    if (deletedIds.length > 0) {
      await tx.customerMembership.updateMany({
        where: { venueId, giftCardId: { in: deletedIds } },
        data: { isActive: false },
      })
    }

    return { deleted: deletedIds.length, skipped: [...skipped, ...concurrencySkipped] }
  })
}

// ── SwiftPOS "used numbers" reconcile (#581) ─────────────────────────────
// Mark selected DRAFT cards as ISSUED because they were already sold/used in
// SwiftPOS. Local only: nothing is written to SwiftPOS, no PDF is generated,
// issuedAt stays null (unknown), amount = POS points balance snapshot (1 point
// = $1) or $0, and the additive provenance columns make the card read-only in
// HHH (redeem/reset/replace guarded) until #568 Phase 3.

export type GiftCardPosReconcileSource = 'MANUAL' | 'POS_BALANCE'

export interface ReconcileGiftCardsInput {
  venueId: string
  cardIds: unknown
  actor?: string | null
  /** Cached POS points balance per card id (null/absent = unknown/unlinked). */
  posBalances?: Record<string, number | null> | null
  /** POS read state from the cached report (OK / NOT_CONNECTED / ...). */
  posState?: string | null
  posFetchedAt?: string | null
  now?: Date
}

export interface ReconcileGiftCardSkip {
  id: string
  number: string
  status: string
}

export interface ReconcileGiftCardsResult {
  reconciled: number
  reconciledIds: string[]
  skipped: ReconcileGiftCardSkip[]
}

export function normaliseReconcileCardIds(cardIds: unknown): string[] {
  if (!Array.isArray(cardIds) || cardIds.length === 0) {
    throw new Error('Select at least one gift card')
  }
  if (cardIds.length > GIFT_CARD_POS_RECONCILE_MAX) {
    throw new Error(`Too many cards — max ${GIFT_CARD_POS_RECONCILE_MAX}`)
  }
  const ids = [
    ...new Set(
      cardIds
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ]
  if (ids.length === 0) throw new Error('Select at least one gift card')
  return ids
}

export async function reconcileGiftCardsWithSwiftPos(
  input: ReconcileGiftCardsInput,
): Promise<ReconcileGiftCardsResult> {
  const ids = normaliseReconcileCardIds(input.cardIds)
  const now = input.now ?? new Date()
  const actor = input.actor?.trim() || null
  const posState = input.posState?.trim().toUpperCase() || null
  const posFetchedAt = input.posFetchedAt?.trim() || null
  const posBalances = input.posBalances ?? {}

  const cards = await prisma.giftCard.findMany({
    where: { id: { in: ids }, venueId: input.venueId, deletedAt: null },
    select: { id: true, number: true, status: true, history: true },
  })

  const eligible = cards.filter((card) => card.status === 'DRAFT')
  const skipped: ReconcileGiftCardSkip[] = cards
    .filter((card) => card.status !== 'DRAFT')
    .map((card) => ({ id: card.id, number: card.number, status: card.status }))
  if (eligible.length === 0) {
    return { reconciled: 0, reconciledIds: [], skipped }
  }

  const reconciledIds: string[] = []
  const failedIds: string[] = []
  const by = actor ? ` — BY ${actor}` : ''

  for (const card of eligible) {
    const rawBalance = posBalances[card.id]
    const balance =
      typeof rawBalance === 'number' && Number.isFinite(rawBalance) && rawBalance > 0
        ? roundMoney(rawBalance)
        : 0
    const source: GiftCardPosReconcileSource = balance > 0 ? 'POS_BALANCE' : 'MANUAL'
    const sourceLabel =
      source === 'POS_BALANCE' ? 'POS POINTS BALANCE (1 POINT = $1)' : 'MANUAL SELECTION'
    const posNote =
      posState && posState !== 'OK'
        ? ` — POS ${posState}`
        : posFetchedAt
          ? ` — POS READ ${posFetchedAt}`
          : ''
    const note = `USED IN SWIFT POS — MARKED ISSUED FOR $${balance.toFixed(2)} — ${sourceLabel}${posNote} — CARD #${card.number}${by}`
    const history = appendHistoryEvent(
      card.history as unknown as GiftCardHistoryEvent[],
      'POS_RECONCILED',
      note,
      now,
    )

    const updated = await prisma.giftCard.updateMany({
      where: { id: card.id, venueId: input.venueId, status: 'DRAFT', deletedAt: null },
      data: {
        status: 'ISSUED',
        amount: balance,
        redeemedAmount: 0,
        redeemedAt: null,
        issuedAt: null,
        pdfPath: null,
        swiftPosReconciledAt: now,
        swiftPosReconciledSource: source,
        swiftPosReconciledBy: actor,
        history: JSON.parse(JSON.stringify(history)),
      },
    })
    if (updated.count === 1) reconciledIds.push(card.id)
    else failedIds.push(card.id)
  }

  if (failedIds.length > 0) {
    // A card changed between the read and the conditional update (e.g. it was
    // issued or deleted). Re-read to report its fresh state.
    const fresh = await prisma.giftCard.findMany({
      where: { id: { in: failedIds }, venueId: input.venueId },
      select: { id: true, number: true, status: true, deletedAt: true },
    })
    const byId = new Map(fresh.map((row) => [row.id, row]))
    for (const id of failedIds) {
      const row = byId.get(id)
      if (!row) skipped.push({ id, number: '', status: 'MISSING' })
      else if (row.deletedAt !== null) skipped.push({ id, number: row.number, status: 'DELETED' })
      else skipped.push({ id, number: row.number, status: row.status })
    }
  }

  for (const id of reconciledIds) {
    await syncGiftCardMemberBestEffort(id)
  }

  return { reconciled: reconciledIds.length, reconciledIds, skipped }
}

// ── SwiftPOS missing cards: create from the POS member list (#568 Phase 4) ─
// Discover mapped gift-card-type POS members with no HHH card (read-only
// report) and create the selected ones as ISSUED. Local only: nothing is
// written to SwiftPOS, no PDF is generated, issuedAt stays null, amount =
// POS points balance snapshot (1 point = $1; $0 when zero/unknown), history is
// POS_RECONCILED and the #581 provenance columns make the card read-only in HHH.
// Idempotent: numbers already in HHH (including soft-deleted rows) are skipped
// and a create race (unique constraint) is reported as skipped, never retried.

export interface CreateGiftCardsFromSwiftPosInput {
  venueId: string
  memberNumbers: unknown
  /**
   * POS points balance per verified missing member number (string key). Key
   * presence means the number is in the current POS missing list; a null value
   * is a known member with no points balance (created with $0).
   */
  posBalances?: Record<string, number | null> | null
  posState?: string | null
  posFetchedAt?: string | null
  actor?: string | null
  now?: Date
}

export interface CreatedGiftCardFromSwiftPos {
  id: string
  memberNumber: number
  number: string
  amount: number
}

export interface SkippedGiftCardFromSwiftPos {
  memberNumber: number
  number: string
  reason: string
}

export interface CreateGiftCardsFromSwiftPosResult {
  created: number
  createdCards: CreatedGiftCardFromSwiftPos[]
  skipped: SkippedGiftCardFromSwiftPos[]
}

export async function createGiftCardsFromSwiftPos(
  input: CreateGiftCardsFromSwiftPosInput,
): Promise<CreateGiftCardsFromSwiftPosResult> {
  const numbers = normaliseGiftCardPosMissingMemberNumbers(input.memberNumbers)
  const now = input.now ?? new Date()
  const actor = input.actor?.trim() || null
  const posState = input.posState?.trim().toUpperCase() || null
  const posFetchedAt = input.posFetchedAt?.trim() || null
  const posBalances = input.posBalances ?? {}

  const existing = await prisma.giftCard.findMany({
    where: {
      venueId: input.venueId,
      number: { in: numbers.map((value) => String(value)) },
    },
    select: { id: true, number: true, status: true, deletedAt: true },
  })
  const existingByNumber = new Map(existing.map((card) => [card.number, card]))

  const createdCards: CreatedGiftCardFromSwiftPos[] = []
  const skipped: SkippedGiftCardFromSwiftPos[] = []
  const by = actor ? ` — BY ${actor}` : ''

  for (const memberNumber of numbers) {
    const key = String(memberNumber)
    if (!Object.prototype.hasOwnProperty.call(posBalances, key)) {
      skipped.push({
        memberNumber,
        number: key,
        reason: 'NOT IN THE CURRENT SWIFT POS MISSING LIST',
      })
      continue
    }
    const collision = existingByNumber.get(key)
    if (collision) {
      skipped.push({
        memberNumber,
        number: key,
        reason: collision.deletedAt
          ? `NUMBER ALREADY USED BY A DELETED HHH CARD (${collision.status})`
          : `NUMBER ALREADY EXISTS IN HHH (${collision.status})`,
      })
      continue
    }

    const rawPoints = posBalances[key]
    const hasPoints = typeof rawPoints === 'number' && Number.isFinite(rawPoints)
    const amount = hasPoints && rawPoints > 0 ? roundMoney(rawPoints) : 0
    const source = amount > 0 ? 'POS_BALANCE' : 'POS_MISSING'
    const sourceLabel =
      amount > 0
        ? 'POS POINTS BALANCE (1 POINT = $1)'
        : hasPoints
          ? 'POS POINTS BALANCE $0.00'
          : 'POS POINTS BALANCE NOT PROVIDED'
    const posNote =
      posState && posState !== 'OK'
        ? ` — POS ${posState}`
        : posFetchedAt
          ? ` — POS READ ${posFetchedAt}`
          : ''
    const note = `CREATED FROM SWIFT POS — $${amount.toFixed(2)} — ${sourceLabel} — CARD #${key}${posNote}${by}`
    const history = appendHistoryEvent([], 'POS_RECONCILED', note, now)

    try {
      const card = await prisma.giftCard.create({
        data: {
          venueId: input.venueId,
          number: key,
          status: 'ISSUED',
          amount,
          redeemedAmount: 0,
          redeemedAt: null,
          issuedAt: null,
          pdfPath: null,
          swiftPosReconciledAt: now,
          swiftPosReconciledSource: source,
          swiftPosReconciledBy: actor,
          history: JSON.parse(JSON.stringify(history)),
        },
        select: { id: true, number: true },
      })
      createdCards.push({
        id: card.id,
        memberNumber,
        number: card.number ?? key,
        amount,
      })
    } catch (error) {
      if ((error as { code?: string } | null)?.code === 'P2002') {
        skipped.push({
          memberNumber,
          number: key,
          reason: 'NUMBER WAS CREATED BY ANOTHER REQUEST',
        })
        continue
      }
      throw error
    }
  }

  for (const card of createdCards) {
    await syncGiftCardMemberBestEffort(card.id)
  }

  return { created: createdCards.length, createdCards, skipped }
}
