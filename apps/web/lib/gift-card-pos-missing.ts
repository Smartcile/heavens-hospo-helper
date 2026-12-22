// SwiftPOS "missing gift cards" discovery helpers (#568 Phase 4) — pure and
// client-safe.
//
// Reuses the existing read-only link report (`posGiftCardsNotInHhh`: mapped
// GIFT CARDS membership-type POS members with no live HHH card match). This
// module builds the preview rows + summary, flags collisions against ALL HHH
// card numbers (including soft-deleted rows, which occupy the unique key, and
// any live VOIDED/EXPIRED card), and validates the explicit create selection.
//
// Nothing here writes to SwiftPOS. Cards are only created on an explicit
// confirmed POST; the create logic itself lives in lib/gift-cards.ts.

import { giftCardSortValue } from './gift-card-numbers'
import { roundMoney } from './gift-card-redemption'
import { parseSwiftPosMemberNumber, type GiftCardPosLinkReport } from './swiftpos-members'

/** Max cards one missing-card create request may create (mirrors reconcile). */
export const GIFT_CARD_POS_MISSING_MAX = 500

export type GiftCardPosMissingBalanceSignal =
  | 'POS_BALANCE'
  | 'ZERO_BALANCE'
  | 'UNKNOWN'

export interface GiftCardPosMissingCollision {
  cardId: string
  number: string
  status: string
  /** True when the colliding card is soft-deleted (number still retired). */
  deleted: boolean
}

export interface GiftCardPosMissingRow {
  memberNumber: number
  /** The HHH card number that would be created (the SwiftPOS member number). */
  number: string
  membershipType: number | null
  membershipTypeDescription: string | null
  membershipStatus: number | null
  /** POS points balance snapshot (1 point = $1), or null when unavailable. */
  pointsBalance: number | null
  signal: GiftCardPosMissingBalanceSignal
  /** Amount the new card is created with ($ = positive points, else 0). */
  amount: number
  creatable: boolean
  collision: GiftCardPosMissingCollision | null
}

export interface GiftCardPosMissingSummary {
  missing: number
  creatable: number
  collisions: number
  posBalance: number
  zeroBalance: number
  unknownBalance: number
}

export interface GiftCardPosMissingPreview {
  venueId: string
  venueName: string
  state: GiftCardPosLinkReport['state']
  error: string | null
  fetchedAt: string | null
  cached: boolean
  summary: GiftCardPosMissingSummary
  rows: GiftCardPosMissingRow[]
}

export interface ExistingGiftCardCollisionInput {
  id: string
  number: string
  status: string
  deletedAt?: Date | string | null
}

export interface BuildGiftCardPosMissingPreviewInput {
  report: GiftCardPosLinkReport
  /** Every matching card number in HHH for the venue, INCLUDING soft-deleted rows. */
  existingCards?: readonly ExistingGiftCardCollisionInput[]
}

function isDeleted(value: Date | string | null | undefined): boolean {
  if (!value) return false
  if (value instanceof Date) return !Number.isNaN(value.getTime())
  return Boolean(value.trim())
}

/**
 * Build the missing-card preview from the cached POS link report. Only
 * mapped gift-card-type POS members with no HHH card (`posGiftCardsNotInHhh`)
 * are listed. Any existing HHH row for the same number (soft-deleted or a live
 * VOIDED/EXPIRED/other card) is flagged as a collision and is not creatable.
 */
export function buildGiftCardPosMissingPreview(
  input: BuildGiftCardPosMissingPreviewInput,
): GiftCardPosMissingPreview {
  const existingByNumber = new Map<string, GiftCardPosMissingCollision>()
  for (const card of input.existingCards ?? []) {
    const number = String(card.number ?? '').trim()
    if (!number || existingByNumber.has(number)) continue
    existingByNumber.set(number, {
      cardId: card.id,
      number,
      status: String(card.status ?? '').trim().toUpperCase() || 'UNKNOWN',
      deleted: isDeleted(card.deletedAt),
    })
  }

  const rows: GiftCardPosMissingRow[] = []
  for (const member of input.report.posGiftCardsNotInHhh ?? []) {
    const number = String(member.memberNumber)
    const collision = existingByNumber.get(number) ?? null
    const points = member.pointsBalance
    let signal: GiftCardPosMissingBalanceSignal
    let amount = 0
    if (typeof points !== 'number' || !Number.isFinite(points)) {
      signal = 'UNKNOWN'
    } else if (points > 0) {
      signal = 'POS_BALANCE'
      amount = roundMoney(points)
    } else {
      signal = 'ZERO_BALANCE'
    }
    rows.push({
      memberNumber: member.memberNumber,
      number,
      membershipType: member.membershipType ?? null,
      membershipTypeDescription: member.membershipTypeDescription ?? null,
      membershipStatus: member.membershipStatus ?? null,
      pointsBalance: typeof points === 'number' && Number.isFinite(points) ? points : null,
      signal,
      amount,
      creatable: collision === null,
      collision,
    })
  }
  rows.sort(
    (a, b) =>
      giftCardSortValue(a.number) - giftCardSortValue(b.number) ||
      a.memberNumber - b.memberNumber,
  )

  const summary: GiftCardPosMissingSummary = {
    missing: rows.length,
    creatable: rows.filter((row) => row.creatable).length,
    collisions: rows.filter((row) => row.collision !== null).length,
    posBalance: rows.filter((row) => row.signal === 'POS_BALANCE').length,
    zeroBalance: rows.filter((row) => row.signal === 'ZERO_BALANCE').length,
    unknownBalance: rows.filter((row) => row.signal === 'UNKNOWN').length,
  }

  return {
    venueId: input.report.venueId,
    venueName: input.report.venueName,
    state: input.report.state,
    error: input.report.error,
    fetchedAt: input.report.fetchedAt,
    cached: input.report.cached,
    summary,
    rows,
  }
}

/**
 * Validate an explicit create selection of SwiftPOS member numbers. Rejects
 * empty/invalid/over-cap lists (same caps/error tone as reconcile); dedupes.
 */
export function normaliseGiftCardPosMissingMemberNumbers(raw: unknown): number[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error('Select at least one gift card')
  }
  if (raw.length > GIFT_CARD_POS_MISSING_MAX) {
    throw new Error(`Too many cards — max ${GIFT_CARD_POS_MISSING_MAX}`)
  }
  const numbers: number[] = []
  const seen = new Set<number>()
  for (const entry of raw) {
    const memberNumber = parseSwiftPosMemberNumber(entry)
    if (memberNumber === null) {
      throw new Error(`INVALID SWIFT POS MEMBER NUMBER: ${String(entry ?? '').trim() || '(blank)'}`)
    }
    if (seen.has(memberNumber)) continue
    seen.add(memberNumber)
    numbers.push(memberNumber)
  }
  if (numbers.length === 0) throw new Error('Select at least one gift card')
  return numbers
}
