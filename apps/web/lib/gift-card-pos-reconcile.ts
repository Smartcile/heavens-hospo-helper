// SwiftPOS "used numbers" reconcile helpers (#581) — pure and client-safe.
//
// A DRAFT card that was already sold/used in SwiftPOS (before HHH tracked it)
// can be marked ISSUED from the existing read-only link report. The only
// automatic signal is `pointsBalance > 0` (1 point = $1); `0` is ambiguous
// (unused, or sold and fully redeemed) so it is never preselected, and a
// missing/null balance fails closed. Managers can still mark zero/unknown
// balance numbers manually (e.g. a known used number range).
//
// Nothing here writes to SwiftPOS. Prisma-free.

import type { GiftCardPosLinkReport, GiftCardPosLinkRow } from './swiftpos-members'
import { giftCardSortValue, parseGiftCardNumber } from './gift-card-numbers'
import { roundMoney } from './gift-card-redemption'

/** Max cards one reconcile apply request may mark (mirrors bulk-delete). */
export const GIFT_CARD_POS_RECONCILE_MAX = 500

export type GiftCardPosReconcileSignal =
  | 'POS_BALANCE'
  | 'AMBIGUOUS_ZERO'
  | 'UNKNOWN'
  | 'NOT_IN_POS'
  | 'AMBIGUOUS'
  | 'NOT_CONNECTED'

export interface GiftCardPosReconcileRow {
  cardId: string
  number: string
  status: string
  signal: GiftCardPosReconcileSignal
  /** POS points balance snapshot (1 point = $1), or null when unavailable. */
  pointsBalance: number | null
  /** True only when pointsBalance > 0 — the card is auto-selected for apply. */
  preselected: boolean
  /** Amount apply will snapshot ($ = pointsBalance > 0, else 0). */
  amount: number
  /** POS member number the card resolves to (manual link ?? card number). */
  memberNumber: number | null
  /** Persisted manual link override, or null when matching by card number. */
  swiftPosMemberNumber: number | null
  linkedManually: boolean
}

export interface GiftCardPosReconcileSummary {
  drafts: number
  posBalance: number
  ambiguousZero: number
  unknown: number
  notInPos: number
  ambiguous: number
  notConnected: number
}

export interface GiftCardPosReconcilePreview {
  venueId: string
  venueName: string
  state: GiftCardPosLinkReport['state']
  error: string | null
  fetchedAt: string | null
  cached: boolean
  currentYear: number
  /** Selected scope year, or null when ALL YEARS. */
  year: number | null
  allYears: boolean
  cardsTruncated: boolean
  summary: GiftCardPosReconcileSummary
  rows: GiftCardPosReconcileRow[]
}

export interface BuildGiftCardPosReconcilePreviewInput {
  report: GiftCardPosLinkReport
  currentYear: number
  /** Scope year; ignored when allYears is true. Defaults to currentYear. */
  year?: number | null
  allYears?: boolean
}

function classifyRow(
  row: GiftCardPosLinkRow,
  connected: boolean,
): { signal: GiftCardPosReconcileSignal; pointsBalance: number | null; amount: number } {
  if (!connected || row.linkState === 'NOT_CONNECTED') {
    return { signal: 'NOT_CONNECTED', pointsBalance: null, amount: 0 }
  }
  if (row.linkState !== 'LINKED' || !row.member) {
    return {
      signal: row.ambiguous ? 'AMBIGUOUS' : 'NOT_IN_POS',
      pointsBalance: null,
      amount: 0,
    }
  }
  const points = row.member.pointsBalance
  if (typeof points !== 'number' || !Number.isFinite(points)) {
    return { signal: 'UNKNOWN', pointsBalance: null, amount: 0 }
  }
  if (points > 0) {
    return { signal: 'POS_BALANCE', pointsBalance: points, amount: roundMoney(points) }
  }
  return { signal: 'AMBIGUOUS_ZERO', pointsBalance: points, amount: 0 }
}

/**
 * Build the reconcile preview from the cached POS link report: only DRAFT
 * cards in scope (default = the current venue year series), classified by the
 * POS points signal. Preselects only `pointsBalance > 0`.
 */
export function buildGiftCardPosReconcilePreview(
  input: BuildGiftCardPosReconcilePreviewInput,
): GiftCardPosReconcilePreview {
  const allYears = input.allYears === true
  const year = allYears ? null : (input.year ?? input.currentYear)
  const connected = input.report.state === 'OK'
  const rows: GiftCardPosReconcileRow[] = []

  for (const row of input.report.cards) {
    if (String(row.status ?? '').trim().toUpperCase() !== 'DRAFT') continue
    if (!allYears) {
      const parsed = parseGiftCardNumber(row.number)
      if (!parsed || parsed.year !== year) continue
    }
    const classified = classifyRow(row, connected)
    rows.push({
      cardId: row.cardId,
      number: row.number,
      status: 'DRAFT',
      signal: classified.signal,
      pointsBalance: classified.pointsBalance,
      preselected: classified.signal === 'POS_BALANCE',
      amount: classified.amount,
      memberNumber: row.member?.memberNumber ?? null,
      swiftPosMemberNumber: row.swiftPosMemberNumber,
      linkedManually: row.linkedManually,
    })
  }
  rows.sort((a, b) => giftCardSortValue(a.number) - giftCardSortValue(b.number))

  const summary: GiftCardPosReconcileSummary = {
    drafts: rows.length,
    posBalance: rows.filter((row) => row.signal === 'POS_BALANCE').length,
    ambiguousZero: rows.filter((row) => row.signal === 'AMBIGUOUS_ZERO').length,
    unknown: rows.filter((row) => row.signal === 'UNKNOWN').length,
    notInPos: rows.filter((row) => row.signal === 'NOT_IN_POS').length,
    ambiguous: rows.filter((row) => row.signal === 'AMBIGUOUS').length,
    notConnected: rows.filter((row) => row.signal === 'NOT_CONNECTED').length,
  }

  return {
    venueId: input.report.venueId,
    venueName: input.report.venueName,
    state: input.report.state,
    error: input.report.error,
    fetchedAt: input.report.fetchedAt,
    cached: input.report.cached,
    currentYear: input.currentYear,
    year,
    allYears,
    cardsTruncated: input.report.cardsTruncated === true,
    summary,
    rows,
  }
}

export interface GiftCardNumberRange {
  /** Inclusive numeric value (YYYY0000 + sequence). */
  start: number
  end: number
}

export type ParseGiftCardNumberRangesResult =
  | { ok: true; ranges: GiftCardNumberRange[] }
  | { ok: false; error: string }

function parseRangeEndpoint(token: string): number | null {
  const text = token.trim()
  if (!/^\d{8}$/.test(text)) return null
  const parsed = parseGiftCardNumber(text)
  if (!parsed) return null
  return parsed.year * 10000 + parsed.sequence
}

/**
 * Parse a manual number-range selection such as `20260001-20260111` (also
 * accepts comma/space separated singles or ranges, and en/em dashes).
 */
export function parseGiftCardNumberRanges(raw: string): ParseGiftCardNumberRangesResult {
  const text = String(raw ?? '').trim()
  if (!text) {
    return { ok: false, error: 'ENTER A CARD NUMBER OR RANGE (E.G. 20260001-20260111)' }
  }
  const normalised = text.replace(/\s*([-–—])\s*/g, '$1')
  const tokens = normalised.split(/[\s,;]+/).filter(Boolean)
  const ranges: GiftCardNumberRange[] = []
  for (const token of tokens) {
    const parts = token.split(/[-–—]/).filter(Boolean)
    if (parts.length === 1) {
      const value = parseRangeEndpoint(parts[0])
      if (value === null) {
        return {
          ok: false,
          error: `INVALID CARD NUMBER "${token}" — USE 8-DIGIT NUMBERS LIKE 20260001`,
        }
      }
      ranges.push({ start: value, end: value })
      continue
    }
    if (parts.length === 2) {
      const start = parseRangeEndpoint(parts[0])
      const end = parseRangeEndpoint(parts[1])
      if (start === null || end === null) {
        return { ok: false, error: `INVALID RANGE "${token}" — USE 20260001-20260111` }
      }
      if (start > end) {
        return { ok: false, error: `INVALID RANGE "${token}" — START MUST BE BELOW END` }
      }
      ranges.push({ start, end })
      continue
    }
    return { ok: false, error: `INVALID RANGE "${token}" — USE 20260001-20260111` }
  }
  if (ranges.length === 0) {
    return { ok: false, error: 'ENTER A CARD NUMBER OR RANGE (E.G. 20260001-20260111)' }
  }
  return { ok: true, ranges }
}

/** True when a gift-card number falls inside any parsed range. */
export function giftCardNumberInRanges(
  number: string,
  ranges: readonly GiftCardNumberRange[],
): boolean {
  const parsed = parseGiftCardNumber(String(number ?? '').trim())
  if (!parsed) return false
  const value = parsed.year * 10000 + parsed.sequence
  return ranges.some((range) => value >= range.start && value <= range.end)
}

/** Card ids from `rows` whose number falls inside any parsed range. */
export function selectReconcileCardIdsInRanges(
  rows: readonly Pick<GiftCardPosReconcileRow, 'cardId' | 'number'>[],
  ranges: readonly GiftCardNumberRange[],
): string[] {
  return rows
    .filter((row) => giftCardNumberInRanges(row.number, ranges))
    .map((row) => row.cardId)
}
