// SwiftPOS gift-card activity classifier + planner — pure and Prisma-free
// (#568 Phase 3, #595).
//
// Consumes the read-only SwiftDOSnet `GET /api/gift-card-activity` feed
// (contract §5.11) and the Phase 2 mapping (`Venue.swiftPosGiftCardConfig`):
//   - purchase lines match configured product codes / master groups,
//   - redemption tenders match configured redemption media (split tenders are
//     separate events — no double counting),
//   - unknown/unmapped funding media stay `UNMAPPED` (never guessed),
//   - the card anchor is the receipt header's `memberNumber` (raw tender card
//     fields are evidence only and never stored or used to guess a card),
//   - negative lines/tenders become auto-applied REVERSAL events.
//
// The planner applies the owner-approved rules to an in-memory card snapshot:
//   - missing / DRAFT purchase -> create or activate ISSUED (Phase 4 defaults),
//   - existing purchase -> confirm/reconcile against authoritative POS
//     `Member_Points` (1 point = $1), recording drift,
//   - redemptions deduct with existing status rules; over-redemption/unknown
//     cards are allowed to go negative to mirror SwiftPOS (with warnings),
//   - WooCommerce-funded tenders link an existing WooOrder best-effort only
//     when unambiguous; label fallback otherwise.
//
// Nothing here talks to Prisma, the network or the browser clock.

import { codeKey } from './swiftpos-products'
import { canonicalMasterGroupKey } from './swiftpos-master-groups'
import { roundMoney } from './gift-card-redemption'
import {
  giftCardFundingSourceLabel,
  type SwiftPosGiftCardConfig,
  type SwiftPosGiftCardFundingSource,
} from './swiftpos-gift-cards'

export const GIFT_CARD_ACTIVITY_LIMIT_MAX = 500
export const GIFT_CARD_ACTIVITY_DEFAULT_LIMIT = 100
/** Owner answer (2026-12-22): initial backfill covers the last 90 days. */
export const GIFT_CARD_ACTIVITY_BACKFILL_DAYS = 90
/** Backdated/out-of-order inserts are re-fetched inside this overlap window. */
export const GIFT_CARD_ACTIVITY_OVERLAP_HOURS = 48
export const GIFT_CARD_ACTIVITY_PAGE_CAP = 200
export const GIFT_CARD_ACTIVITY_PAGE_SIZE = 500
/** Balance comparisons below half a cent are considered equal. */
export const GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE = 0.005
/** Best-effort WooOrder linkage window around a redemption time. */
export const GIFT_CARD_WOO_MATCH_WINDOW_HOURS = 48

export type GiftCardPosFundingSource = SwiftPosGiftCardFundingSource | 'UNMAPPED'

export type GiftCardPosEventKind = 'PURCHASE' | 'REDEMPTION' | 'REVERSAL'
export type GiftCardPosEventOutcome = 'APPLIED' | 'SKIPPED' | 'CONFLICT'
export type GiftCardPosHistoryType =
  | 'POS_PURCHASE'
  | 'POS_REDEMPTION'
  | 'POS_CONFIRMED'
  | 'POS_REVERSAL'

// ── Vendor payload shapes (parsed + sanitised) ───────────────────────────

export interface RawGiftCardActivityLine {
  transactionNumber: string
  lineCounter: number
  inventoryCode: string
  description: string
  quantity: number
  salesInc: number
  masterGroup: string | null
  masterGroupDescription: string | null
}

export interface RawGiftCardActivityTender {
  id: string
  transactionNumber: string
  mediaType: string
  mediaDescription: string
  amount: number
  /** Evidence only — the raw card fields are never stored or logged. */
  hasAccountNumber: boolean
  hasCardPrefix: boolean
  hasExternalId: boolean
}

export interface RawGiftCardActivityRow {
  transactionNumber: string
  receiptNumber: string | null
  locationNumber: number | null
  receiptDateTime: string
  memberNumber: number | null
  lines: RawGiftCardActivityLine[]
  tenders: RawGiftCardActivityTender[]
}

export interface GiftCardActivityPage {
  source: string | null
  limit: number
  hasMore: boolean
  nextCursor: string | null
  rows: RawGiftCardActivityRow[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (o[key] !== undefined && o[key] !== null) return o[key]
  }
  return undefined
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function finiteNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return parsed
  }
  return null
}

function integerOrNull(value: unknown): number | null {
  const n = finiteNumber(value)
  if (n === null || !Number.isInteger(n)) return null
  return n
}

/**
 * Vendor ids are 64-bit `Transaction_Number` / `EJMediaTable.ID` values — keep
 * them as decimal strings (never parseInt for ordering). A JSON integer number
 * is converted exactly through BigInt where possible.
 */
export function giftCardActivityIdString(raw: unknown): string | null {
  if (typeof raw === 'string') {
    const t = raw.trim()
    return t || null
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (Number.isInteger(raw)) {
      try {
        return BigInt(raw).toString()
      } catch {
        // fall through
      }
    }
    const s = String(raw)
    return s && !s.includes('e') && !s.includes('E') ? s : null
  }
  return null
}

/** Numeric-aware string id comparison (BigInt for digit strings). */
export function compareGiftCardActivityIds(a: string, b: string): number {
  const aDigits = /^\d+$/.test(a)
  const bDigits = /^\d+$/.test(b)
  if (aDigits && bDigits) {
    try {
      const ba = BigInt(a)
      const bb = BigInt(b)
      return ba < bb ? -1 : ba > bb ? 1 : 0
    } catch {
      // fall through
    }
  }
  if (aDigits && !bDigits) return -1
  if (!aDigits && bDigits) return 1
  return a.localeCompare(b)
}

// ── Local wall-clock ↔ UTC (venue timezone) ──────────────────────────────

const WALL_CLOCK_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/

function zoneParts(ms: number, timezone: string) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone || 'Pacific/Auckland',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
  const parts = fmt.formatToParts(new Date(ms))
  const get = (type: string) => parseInt(parts.find((p) => p.type === type)?.value ?? '0', 10)
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour') % 24,
    minute: get('minute'),
    second: get('second'),
  }
}

/**
 * Convert a vendor/venue-local unqualified wall-clock string
 * (`2026-11-30T18:02:11`, or date-only) to the UTC instant. Never uses
 * `new Date(raw)` for unqualified values (that would shift by the server's
 * UTC offset). Tolerates a trailing Z/offset when a caller sends one.
 */
export function activityWallClockToUtc(raw: unknown, timezone = 'Pacific/Auckland'): Date | null {
  const rawText = typeof raw === 'string' ? raw.trim() : ''
  if (!rawText) return null
  if (/[zZ]$/.test(rawText) || /[+-]\d{2}:?\d{2}$/.test(rawText)) {
    const parsed = new Date(rawText)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const m = WALL_CLOCK_RE.exec(rawText)
  if (!m) {
    const parsed = new Date(rawText)
    return Number.isNaN(parsed.getTime()) ? null : parsed
  }
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hour = Number(m[4] ?? 0)
  const minute = Number(m[5] ?? 0)
  const second = Number(m[6] ?? 0)
  const target = Date.UTC(year, month - 1, day, hour, minute, second, 0)
  let guess = target
  for (let i = 0; i < 4; i += 1) {
    const p = zoneParts(guess, timezone)
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0)
    const delta = target - asUtc
    if (delta === 0) break
    guess += delta
  }
  return new Date(guess)
}

/** `YYYY-MM-DDTHH:mm:ss` in the venue's local wall clock (no offset). */
export function formatActivityLocalDateTime(date: Date, timezone = 'Pacific/Auckland'): string {
  const p = zoneParts(date.getTime(), timezone)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`
}

/** `YYYY-MM-DD` in the venue's local timezone. */
export function activityLocalDateKey(date: Date, timezone = 'Pacific/Auckland'): string {
  const p = zoneParts(date.getTime(), timezone)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`
}

/** Add whole days to a `YYYY-MM-DD` date key (calendar math, pure UTC). */
export function shiftActivityDateKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split('-').map(Number)
  const date = new Date(Date.UTC(y, (m || 1) - 1, d || 1))
  date.setUTCDate(date.getUTCDate() + days)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

function parseDateOnly(raw: string | null | undefined): string | null {
  const t = String(raw ?? '').trim()
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : null
}

export interface GiftCardActivityWindow {
  /** Local `YYYY-MM-DD` the backfill floor starts at (today − 90d or later). */
  floorDateKey: string
  /** Local unqualified `from` for the initial forward pass. */
  initialFrom: string
  /** Local unqualified `to` (now). */
  to: string
  /** Overlap window start (local unqualified) when a prior success exists. */
  overlapFrom: string | null
  overlapHours: number
  backfillDays: number
}

/**
 * Resolve the activity window: initial backfill covers the last 90 days
 * (`syncStartDate` can only narrow it), and after a first success every run
 * also re-fetches a 48 h overlap to catch backdated inserts.
 */
export function resolveGiftCardActivityWindow(input: {
  now: Date
  timezone?: string | null
  syncStartDate?: string | null
  lastSuccessAt?: Date | string | null
  backfillDays?: number
  overlapHours?: number
}): GiftCardActivityWindow {
  const timezone = input.timezone?.trim() || 'Pacific/Auckland'
  const backfillDays = input.backfillDays ?? GIFT_CARD_ACTIVITY_BACKFILL_DAYS
  const overlapHours = input.overlapHours ?? GIFT_CARD_ACTIVITY_OVERLAP_HOURS
  const todayKey = activityLocalDateKey(input.now, timezone)
  const ninetyFloor = shiftActivityDateKey(todayKey, -backfillDays)
  const configured = parseDateOnly(input.syncStartDate)
  const floorDateKey = configured && configured > ninetyFloor ? configured : ninetyFloor

  let lastSuccess: Date | null = null
  if (input.lastSuccessAt) {
    const parsed =
      input.lastSuccessAt instanceof Date
        ? input.lastSuccessAt
        : new Date(input.lastSuccessAt)
    if (!Number.isNaN(parsed.getTime())) lastSuccess = parsed
  }

  let overlapFrom: string | null = null
  if (lastSuccess) {
    const overlapKey = activityLocalDateKey(
      new Date(lastSuccess.getTime() - overlapHours * 3_600_000),
      timezone,
    )
    const startKey = overlapKey < floorDateKey ? floorDateKey : overlapKey
    overlapFrom = `${startKey}T00:00:00`
  }

  return {
    floorDateKey,
    initialFrom: `${floorDateKey}T00:00:00`,
    to: formatActivityLocalDateTime(input.now, timezone),
    overlapFrom,
    overlapHours,
    backfillDays,
  }
}

// ── Defensive page parser ────────────────────────────────────────────────

/**
 * Parse `GET /api/gift-card-activity` (contract §5.11). The envelope must be
 * an object with a `rows` array — any other shape throws `SyntaxError` so a
 * broken response is never mistaken for "no activity". Malformed rows/lines
 * are dropped defensively; lines are sorted by `lineCounter`, tenders by `id`.
 */
export function parseGiftCardActivityPage(raw: unknown): GiftCardActivityPage {
  if (!isRecord(raw)) throw new SyntaxError('Gift-card activity response is not an object')
  const rowsRaw = pick(raw, 'rows', 'Rows')
  if (!Array.isArray(rowsRaw)) throw new SyntaxError('Gift-card activity response has no rows array')

  const sourceRaw = text(pick(raw, 'source', 'Source'))
  const limitValue = integerOrNull(pick(raw, 'limit', 'Limit'))
  const limit =
    limitValue && limitValue > 0
      ? Math.min(GIFT_CARD_ACTIVITY_LIMIT_MAX, limitValue)
      : GIFT_CARD_ACTIVITY_DEFAULT_LIMIT
  const hasMore = pick(raw, 'hasMore', 'HasMore') === true
  const nextCursor = giftCardActivityIdString(pick(raw, 'nextCursor', 'NextCursor'))

  const rows: RawGiftCardActivityRow[] = []
  for (const entry of rowsRaw) {
    if (!isRecord(entry)) continue
    const transactionNumber = giftCardActivityIdString(
      pick(entry, 'transactionNumber', 'TransactionNumber', 'transactionId', 'TransactionId'),
    )
    if (!transactionNumber || !/^\d+$/.test(transactionNumber)) continue
    const receiptNumber = giftCardActivityIdString(pick(entry, 'receiptNumber', 'ReceiptNumber'))
    const locationNumber = integerOrNull(pick(entry, 'locationNumber', 'LocationNumber'))
    const memberNumber = integerOrNull(pick(entry, 'memberNumber', 'MemberNumber'))
    const receiptDateTime = text(pick(entry, 'receiptDateTime', 'ReceiptDateTime', 'opened', 'Opened'))

    const lines: RawGiftCardActivityLine[] = []
    const linesRaw = pick(entry, 'lines', 'Lines')
    if (Array.isArray(linesRaw)) {
      for (const lineRaw of linesRaw) {
        if (!isRecord(lineRaw)) continue
        const lineTxn =
          giftCardActivityIdString(pick(lineRaw, 'transactionNumber', 'TransactionNumber')) ??
          transactionNumber
        const lineCounter = integerOrNull(pick(lineRaw, 'lineCounter', 'LineCounter'))
        if (lineCounter === null) continue
        const salesInc = finiteNumber(pick(lineRaw, 'salesInc', 'SalesInc', 'sales', 'Sales')) ?? 0
        const quantity = finiteNumber(pick(lineRaw, 'quantity', 'Quantity')) ?? 0
        const masterGroupRaw = pick(lineRaw, 'masterGroup', 'MasterGroup')
        const masterGroup = canonicalMasterGroupKey(
          typeof masterGroupRaw === 'number' || typeof masterGroupRaw === 'string'
            ? masterGroupRaw
            : null,
        )
        lines.push({
          transactionNumber: lineTxn,
          lineCounter,
          inventoryCode: text(pick(lineRaw, 'inventoryCode', 'InventoryCode')),
          description: text(pick(lineRaw, 'description', 'Description')),
          quantity,
          salesInc,
          masterGroup,
          masterGroupDescription: text(
            pick(lineRaw, 'masterGroupDescription', 'MasterGroupDescription'),
          ),
        })
      }
    }
    lines.sort((a, b) => a.lineCounter - b.lineCounter)

    const tenders: RawGiftCardActivityTender[] = []
    const tendersRaw = pick(entry, 'tenders', 'Tenders')
    if (Array.isArray(tendersRaw)) {
      for (const tenderRaw of tendersRaw) {
        if (!isRecord(tenderRaw)) continue
        const id = giftCardActivityIdString(pick(tenderRaw, 'id', 'Id', 'ID')) ?? '0'
        const tenderTxn =
          giftCardActivityIdString(pick(tenderRaw, 'transactionNumber', 'TransactionNumber')) ??
          transactionNumber
        const mediaRaw = pick(tenderRaw, 'mediaType', 'MediaType')
        const mediaType =
          giftCardActivityIdString(mediaRaw) ?? (typeof mediaRaw === 'string' ? mediaRaw.trim() : '')
        const amount = finiteNumber(pick(tenderRaw, 'amount', 'Amount')) ?? 0
        const accountRaw = pick(tenderRaw, 'accountNumber', 'AccountNumber')
        const prefixRaw = pick(tenderRaw, 'cardPrefix', 'CardPrefix')
        const externalRaw = pick(tenderRaw, 'externalId', 'ExternalId')
        tenders.push({
          id,
          transactionNumber: tenderTxn,
          mediaType,
          mediaDescription: text(pick(tenderRaw, 'mediaDescription', 'MediaDescription')),
          amount,
          hasAccountNumber:
            accountRaw !== undefined &&
            accountRaw !== null &&
            text(accountRaw) !== '' &&
            text(accountRaw) !== '0',
          hasCardPrefix: text(prefixRaw) !== '',
          hasExternalId: text(externalRaw) !== '',
        })
      }
    }
    tenders.sort(
      (a, b) =>
        compareGiftCardActivityIds(a.id, b.id) ||
        a.transactionNumber.localeCompare(b.transactionNumber),
    )

    rows.push({
      transactionNumber,
      receiptNumber,
      locationNumber,
      receiptDateTime,
      memberNumber,
      lines,
      tenders,
    })
  }
  rows.sort((a, b) => compareGiftCardActivityIds(a.transactionNumber, b.transactionNumber))

  return { source: sourceRaw || null, limit, hasMore, nextCursor, rows }
}

// ── Classification ───────────────────────────────────────────────────────

export interface ClassifiedGiftCardPosEvent {
  externalKey: string
  stream: 'PURCHASE' | 'REDEMPTION'
  kind: GiftCardPosEventKind
  reversalOf: 'PURCHASE' | 'REDEMPTION' | null
  occurredAt: Date
  occurredAtLocal: string
  transactionNumber: string
  receiptNumber: string | null
  lineCounter: number | null
  tenderId: string | null
  locationNumber: number | null
  memberNumber: number | null
  cardNumber: string | null
  /** Signed vendor amount (negative for a reversal). */
  amount: number
  productCode: string | null
  productDescription: string | null
  masterGroup: string | null
  masterGroupDescription: string | null
  mediaType: string | null
  mediaDescription: string | null
  fundingSource: GiftCardPosFundingSource | null
  fundingLabel: string | null
  detail: Record<string, unknown>
}

export interface ClassifyGiftCardActivityOptions {
  timezone?: string | null
}

function lineMasterGroupMatches(
  line: RawGiftCardActivityLine,
  configuredGroups: readonly string[],
): boolean {
  if (configuredGroups.length === 0) return false
  const lineId = line.masterGroup
  const lineName = (line.masterGroupDescription ?? '').trim().toUpperCase()
  for (const rawKey of configuredGroups) {
    const key = canonicalMasterGroupKey(rawKey)
    if (!key) continue
    if (/^\d+$/.test(key)) {
      if (lineId === key) return true
    } else if (lineName && lineName === key.toUpperCase()) {
      return true
    }
  }
  return false
}

function lineMatchesPurchase(
  line: RawGiftCardActivityLine,
  config: SwiftPosGiftCardConfig,
  productSet: Set<string>,
): boolean {
  if (line.inventoryCode && productSet.has(codeKey(line.inventoryCode))) return true
  return lineMasterGroupMatches(line, config.purchaseMasterGroups)
}

/**
 * Classify one raw receipt row into zero or more events:
 *   - purchase stream: lines matching configured product codes or master
 *     groups (non-zero qty + salesInc; one event per line, never matched twice),
 *   - redemption stream: tenders whose media id is in `redemptionMediaIds`
 *     (one event per tender — split tenders do not double count).
 * Negative matching lines/tenders become REVERSAL events. The card anchor is
 * the receipt header `memberNumber` only.
 */
export function classifyGiftCardActivityRow(
  row: RawGiftCardActivityRow,
  config: SwiftPosGiftCardConfig,
  options: ClassifyGiftCardActivityOptions = {},
): ClassifiedGiftCardPosEvent[] {
  const timezone = options.timezone?.trim() || 'Pacific/Auckland'
  const occurredAt = activityWallClockToUtc(row.receiptDateTime, timezone)
  if (!occurredAt) return []
  const occurredAtLocal = row.receiptDateTime || formatActivityLocalDateTime(occurredAt, timezone)
  const anchorNumber =
    row.memberNumber !== null && Number.isFinite(row.memberNumber) && row.memberNumber > 0
      ? row.memberNumber
      : null
  const cardNumber = anchorNumber !== null ? String(anchorNumber) : null

  const productSet = new Set(config.purchaseProductCodes.map((code) => codeKey(code)))
  const redemptionSet = new Set(config.redemptionMediaIds.map((id) => id.trim()))
  const mediaById = new Map(config.media.map((entry) => [entry.mediaId, entry]))
  const events: ClassifiedGiftCardPosEvent[] = []

  for (const line of row.lines) {
    if (line.quantity === 0 || Math.abs(line.salesInc) <= 0.004) continue
    if (line.transactionNumber !== row.transactionNumber) {
      // A line must belong to this receipt — ignore stray rows.
      continue
    }
    if (!lineMatchesPurchase(line, config, productSet)) continue
    const negative = line.salesInc < 0
    const externalKey = `purchase:${row.transactionNumber}:${line.lineCounter}`
    events.push({
      externalKey,
      stream: 'PURCHASE',
      kind: negative ? 'REVERSAL' : 'PURCHASE',
      reversalOf: negative ? 'PURCHASE' : null,
      occurredAt,
      occurredAtLocal,
      transactionNumber: row.transactionNumber,
      receiptNumber: row.receiptNumber,
      lineCounter: line.lineCounter,
      tenderId: null,
      locationNumber: row.locationNumber,
      memberNumber: anchorNumber,
      cardNumber,
      amount: roundMoney(line.salesInc),
      productCode: line.inventoryCode || null,
      productDescription: line.description || null,
      masterGroup: line.masterGroup,
      masterGroupDescription: line.masterGroupDescription || null,
      mediaType: null,
      mediaDescription: null,
      fundingSource: null,
      fundingLabel: null,
      detail: {
        receiptDateTime: row.receiptDateTime,
        quantity: line.quantity,
        cardAnchor: anchorNumber !== null ? 'HEADER_MEMBER_NUMBER' : null,
      },
    })
  }

  const seenTenderKeys = new Map<string, number>()
  for (const tender of row.tenders) {
    if (tender.transactionNumber !== row.transactionNumber) continue
    const mediaKey = tender.mediaType.trim()
    if (!mediaKey || !redemptionSet.has(mediaKey)) continue
    if (Math.abs(tender.amount) <= 0.004) continue
    const baseKey = `redemption:${row.transactionNumber}:${tender.id}`
    // Split tenders each get their own row; guard a vendor id of 0 reused
    // across several tenders in the same receipt by suffixing the occurrence.
    const occurrence = seenTenderKeys.get(baseKey) ?? 0
    seenTenderKeys.set(baseKey, occurrence + 1)
    const externalKey = occurrence === 0 ? baseKey : `${baseKey}-${occurrence + 1}`
    const mapping = mediaById.get(mediaKey)
    const fundingSource: GiftCardPosFundingSource = mapping?.fundingSource ?? 'UNMAPPED'
    const fundingLabel = mapping
      ? giftCardFundingSourceLabel(mapping.fundingSource, mapping.label)
      : null
    const negative = tender.amount < 0
    events.push({
      externalKey,
      stream: 'REDEMPTION',
      kind: negative ? 'REVERSAL' : 'REDEMPTION',
      reversalOf: negative ? 'REDEMPTION' : null,
      occurredAt,
      occurredAtLocal,
      transactionNumber: row.transactionNumber,
      receiptNumber: row.receiptNumber,
      lineCounter: null,
      tenderId: tender.id,
      locationNumber: row.locationNumber,
      memberNumber: anchorNumber,
      cardNumber,
      amount: roundMoney(tender.amount),
      productCode: null,
      productDescription: null,
      masterGroup: null,
      masterGroupDescription: null,
      mediaType: mediaKey,
      mediaDescription: tender.mediaDescription || mapping?.mediaName || null,
      fundingSource,
      fundingLabel,
      detail: {
        receiptDateTime: row.receiptDateTime,
        cardAnchor: anchorNumber !== null ? 'HEADER_MEMBER_NUMBER' : null,
        rawTenderCardFields: {
          accountNumber: tender.hasAccountNumber,
          cardPrefix: tender.hasCardPrefix,
          externalId: tender.hasExternalId,
        },
      },
    })
  }

  return events
}

/** Deterministic order: occurredAt → Transaction_Number numeric → line/tender. */
export function sortGiftCardPosEvents<T extends ClassifiedGiftCardPosEvent>(events: readonly T[]): T[] {
  return [...events].sort((a, b) => {
    const at = a.occurredAt.getTime() - b.occurredAt.getTime()
    if (at !== 0) return at
    const txn = compareGiftCardActivityIds(a.transactionNumber, b.transactionNumber)
    if (txn !== 0) return txn
    // Purchase lines precede redemption tenders; each ordered by its key.
    if (a.lineCounter !== null && b.lineCounter === null) return -1
    if (a.lineCounter === null && b.lineCounter !== null) return 1
    if (a.lineCounter !== null && b.lineCounter !== null) {
      const lc = a.lineCounter - b.lineCounter
      if (lc !== 0) return lc
    }
    if (a.tenderId !== null && b.tenderId !== null) {
      const td = compareGiftCardActivityIds(a.tenderId, b.tenderId)
      if (td !== 0) return td
    }
    return a.externalKey.localeCompare(b.externalKey)
  })
}

// ── Planner ──────────────────────────────────────────────────────────────

export interface GiftCardPosCardInput {
  id: string
  number: string
  status: string
  amount: number
  redeemedAmount?: number | null
  redeemedAt?: Date | string | null
  issuedAt?: Date | string | null
  expiresAt?: Date | string | null
  swiftPosMemberNumber?: number | null
  swiftPosReconciledAt?: Date | string | null
  swiftPosPointsBalance?: number | null
  swiftPosBalanceSyncedAt?: Date | string | null
  wooOrderId?: string | null
}

export interface GiftCardPosWooOrderCandidate {
  id: string
  orderNumber?: string | null
  totalAmount?: number | null
  customerEmail?: string | null
  serviceDate?: Date | string | null
  createdAt?: Date | string | null
}

export interface GiftCardPosCardSnapshot {
  status: string
  amount: number
  redeemedAmount: number
}

export interface GiftCardPosPlannedUpdateData {
  amount?: number
  redeemedAmount?: number
  status?: string
  redeemedAt?: Date | null
  issuedAt?: Date | null
  swiftPosPointsBalance?: number | null
  swiftPosBalanceSyncedAt?: Date | null
  swiftPosReconciledAt?: Date | null
  swiftPosReconciledSource?: string | null
  swiftPosReconciledBy?: string | null
  wooOrderId?: string | null
}

export interface GiftCardPosPlannedCreateData {
  number: string
  amount: number
  redeemedAmount: number
  status: string
  redeemedAt: Date | null
  issuedAt: Date | null
  swiftPosPointsBalance: number | null
  swiftPosBalanceSyncedAt: Date | null
  swiftPosReconciledAt: Date
  swiftPosReconciledSource: string
  swiftPosReconciledBy: string | null
  wooOrderId: string | null
}

export type GiftCardPosCardAction =
  | { type: 'CREATE'; data: GiftCardPosPlannedCreateData }
  | { type: 'UPDATE'; data: GiftCardPosPlannedUpdateData }

export interface PlannedGiftCardPosEvent {
  event: ClassifiedGiftCardPosEvent
  status: GiftCardPosEventOutcome
  reason: string | null
  cardId: string | null
  cardNumber: string | null
  cardAction: GiftCardPosCardAction | null
  expected: GiftCardPosCardSnapshot | null
  history: { type: GiftCardPosHistoryType; note: string } | null
  fundingSource: GiftCardPosFundingSource | null
  fundingLabel: string | null
  wooOrderId: string | null
  drift: boolean
  warning: string | null
  detail: Record<string, unknown>
}

export interface GiftCardPosUnmappedFinaliser {
  mediaType: string
  mediaDescription: string | null
  events: number
  amount: number
  sampleTransactions: string[]
}

export interface GiftCardPosDriftRow {
  cardId: string | null
  number: string
  memberNumber: number | null
  localBalance: number
  posBalance: number
  delta: number
  negativeBalance: boolean
}

export interface GiftCardPosPlanCounts {
  total: number
  applied: number
  skipped: number
  conflicts: number
  unmapped: number
}

export interface GiftCardPosPlan {
  events: PlannedGiftCardPosEvent[]
  counts: GiftCardPosPlanCounts
  unmapped: GiftCardPosUnmappedFinaliser[]
  drift: GiftCardPosDriftRow[]
  warnings: string[]
}

export interface PlanGiftCardPosOptions {
  /** Sync timestamp stamped on provenance/snapshot fields. */
  now?: Date
  actor?: string | null
  /** Keyed by String(memberNumber). null = member exists but no balance data. */
  memberBalances?: Record<string, number | null> | null
  /**
   * Scoped POS gift-card member numbers (#603). When provided, events whose
   * receipt-header `memberNumber` is not in this set are skipped
   * (`NOT_GIFT_CARD_MEMBER`) with no card action/history/warning. Omitted keeps
   * the unguarded planner behaviour for pure callers.
   */
  giftCardMemberNumbers?: ReadonlySet<string>
  /** Existing venue WooOrders for best-effort unambiguous linkage. */
  wooOrders?: readonly GiftCardPosWooOrderCandidate[] | null
}

interface SimCard {
  id: string
  pendingCreate: boolean
  number: string
  status: string
  amount: number
  redeemedAmount: number
  redeemedAt: Date | null
  issuedAt: Date | null
  swiftPosMemberNumber: number | null
  wooOrderId: string | null
}

function toDateOrNull(value: Date | string | null | undefined): Date | null {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d
}

function isActiveStatus(status: string): boolean {
  return status === 'ISSUED' || status === 'SENT' || status === 'REDEEMED'
}

function money(value: number): string {
  const abs = Math.abs(value).toFixed(2)
  return value < 0 ? `-$${abs}` : `$${abs}`
}

function receiptRef(event: ClassifiedGiftCardPosEvent): string {
  if (event.receiptNumber) return `#${event.receiptNumber}`
  return `TXN ${event.transactionNumber}`
}

function tenderRef(event: ClassifiedGiftCardPosEvent): string {
  const parts: string[] = []
  if (event.mediaType) parts.push(`TENDER ${event.mediaType}`)
  if (event.mediaDescription) parts.push(event.mediaDescription)
  return parts.length > 0 ? ` — ${parts.join(' ')}` : ''
}

function fundingText(event: ClassifiedGiftCardPosEvent): string {
  const source = event.fundingSource ?? 'UNMAPPED'
  if (source === 'UNMAPPED') return 'UNMAPPED FINALISER'
  return event.fundingLabel || source
}

function orderCandidateDate(order: GiftCardPosWooOrderCandidate): Date | null {
  return toDateOrNull(order.serviceDate) ?? toDateOrNull(order.createdAt)
}

export interface MatchWooOrderResult {
  wooOrderId: string | null
  orderNumber: string | null
  ambiguous: boolean
}

/**
 * Best-effort WooCommerce order link for a WOOCOMMERCE-funded redemption:
 * the card's existing linked order wins; otherwise exactly one order with the
 * same total within ±48 h links. Zero or several matches stay label-only —
 * never guess an order.
 */
export function matchWooOrderForFunding(args: {
  cardWooOrderId?: string | null
  amount: number
  occurredAt: Date
  wooOrders?: readonly GiftCardPosWooOrderCandidate[] | null
}): MatchWooOrderResult {
  const orders = args.wooOrders ?? []
  const amount = roundMoney(Math.abs(args.amount))
  if (args.cardWooOrderId) {
    const known = orders.find((order) => order.id === args.cardWooOrderId)
    return {
      wooOrderId: args.cardWooOrderId,
      orderNumber: known?.orderNumber ?? null,
      ambiguous: false,
    }
  }
  const windowMs = GIFT_CARD_WOO_MATCH_WINDOW_HOURS * 3_600_000
  const matches = orders.filter((order) => {
    if (typeof order.totalAmount !== 'number' || !Number.isFinite(order.totalAmount)) return false
    if (Math.abs(roundMoney(order.totalAmount) - amount) > GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
      return false
    }
    const date = orderCandidateDate(order)
    if (!date) return false
    return Math.abs(date.getTime() - args.occurredAt.getTime()) <= windowMs
  })
  if (matches.length === 1) {
    return {
      wooOrderId: matches[0].id,
      orderNumber: matches[0].orderNumber ?? null,
      ambiguous: false,
    }
  }
  return { wooOrderId: null, orderNumber: null, ambiguous: matches.length > 1 }
}

function buildUnmapped(planned: readonly PlannedGiftCardPosEvent[]): {
  rows: GiftCardPosUnmappedFinaliser[]
  count: number
} {
  const byMedia = new Map<string, GiftCardPosUnmappedFinaliser>()
  let count = 0
  for (const plan of planned) {
    const event = plan.event
    if (plan.reason === 'NOT_GIFT_CARD_MEMBER') continue
    if (event.stream !== 'REDEMPTION') continue
    if (event.fundingSource !== 'UNMAPPED') continue
    count += 1
    const mediaType = event.mediaType ?? ''
    if (!mediaType) continue
    const existing = byMedia.get(mediaType)
    if (existing) {
      existing.events += 1
      existing.amount = roundMoney(existing.amount + event.amount)
      if (
        existing.sampleTransactions.length < 5 &&
        !existing.sampleTransactions.includes(event.transactionNumber)
      ) {
        existing.sampleTransactions.push(event.transactionNumber)
      }
      if (!existing.mediaDescription && event.mediaDescription) {
        existing.mediaDescription = event.mediaDescription
      }
    } else {
      byMedia.set(mediaType, {
        mediaType,
        mediaDescription: event.mediaDescription,
        events: 1,
        amount: roundMoney(event.amount),
        sampleTransactions: [event.transactionNumber],
      })
    }
  }
  const rows = [...byMedia.values()].sort((a, b) =>
    compareGiftCardActivityIds(a.mediaType, b.mediaType),
  )
  return { rows, count }
}

/**
 * Apply classified events to an in-memory card snapshot in deterministic
 * order. Pure: returns per-event ledger/card plans, counts, unmapped
 * finalisers, drift rows and warnings. The server engine executes the plans
 * transactionally with optimistic conditional updates.
 */
export function planGiftCardPosEvents(
  inputEvents: readonly ClassifiedGiftCardPosEvent[],
  cards: readonly GiftCardPosCardInput[],
  options: PlanGiftCardPosOptions = {},
): GiftCardPosPlan {
  const now = options.now ?? new Date()
  const actor = options.actor?.trim() || null
  const memberBalances = options.memberBalances ?? {}
  const giftCardMemberNumbers = options.giftCardMemberNumbers ?? null
  const wooOrders = options.wooOrders ?? []
  const hasBalanceKey = (memberNumber: number | null): boolean =>
    memberNumber !== null && Object.prototype.hasOwnProperty.call(memberBalances, String(memberNumber))
  const balanceFor = (memberNumber: number | null): number | null => {
    if (!hasBalanceKey(memberNumber)) return null
    const value = memberBalances[String(memberNumber)]
    return typeof value === 'number' && Number.isFinite(value) ? value : null
  }

  const simById = new Map<string, SimCard>()
  const manualIndex = new Map<number, SimCard[]>()
  const numberIndex = new Map<string, SimCard[]>()
  const addToIndexes = (card: SimCard) => {
    simById.set(card.id, card)
    if (card.swiftPosMemberNumber !== null) {
      const list = manualIndex.get(card.swiftPosMemberNumber) ?? []
      list.push(card)
      manualIndex.set(card.swiftPosMemberNumber, list)
    }
    const list = numberIndex.get(card.number) ?? []
    list.push(card)
    numberIndex.set(card.number, list)
  }

  for (const input of cards) {
    const sim: SimCard = {
      id: input.id,
      pendingCreate: false,
      number: input.number,
      status: String(input.status ?? '').trim().toUpperCase(),
      amount: Number.isFinite(input.amount) ? roundMoney(input.amount) : 0,
      redeemedAmount: Number.isFinite(input.redeemedAmount)
        ? roundMoney(Number(input.redeemedAmount))
        : 0,
      redeemedAt: toDateOrNull(input.redeemedAt),
      issuedAt: toDateOrNull(input.issuedAt),
      swiftPosMemberNumber:
        typeof input.swiftPosMemberNumber === 'number' &&
        Number.isFinite(input.swiftPosMemberNumber)
          ? input.swiftPosMemberNumber
          : null,
      wooOrderId: input.wooOrderId ?? null,
    }
    addToIndexes(sim)
  }

  function resolveCard(
    memberNumber: number,
  ): { card: SimCard | null; ambiguous: boolean } {
    const manual = manualIndex.get(memberNumber) ?? []
    if (manual.length === 1) return { card: manual[0], ambiguous: false }
    if (manual.length > 1) return { card: null, ambiguous: true }
    const byNumber = numberIndex.get(String(memberNumber)) ?? []
    if (byNumber.length === 1) return { card: byNumber[0], ambiguous: false }
    if (byNumber.length > 1) return { card: null, ambiguous: true }
    return { card: null, ambiguous: false }
  }

  const plans: PlannedGiftCardPosEvent[] = []
  const warnings: string[] = []

  const pushWarning = (warning: string | null | undefined) => {
    if (!warning) return
    if (warnings.length < 100 && !warnings.includes(warning)) warnings.push(warning)
  }

  const basePlan = (event: ClassifiedGiftCardPosEvent): PlannedGiftCardPosEvent => ({
    event,
    status: 'SKIPPED',
    reason: null,
    cardId: null,
    cardNumber: event.cardNumber,
    cardAction: null,
    expected: null,
    history: null,
    fundingSource: event.fundingSource,
    fundingLabel: event.fundingLabel,
    wooOrderId: null,
    drift: false,
    warning: null,
    detail: {},
  })

  const snapshotData = (
    data: GiftCardPosPlannedUpdateData,
    balance: number | null,
  ): void => {
    if (balance !== null) {
      data.swiftPosPointsBalance = balance
      data.swiftPosBalanceSyncedAt = now
    }
  }

  const linkWoo = (
    event: ClassifiedGiftCardPosEvent,
    card: SimCard | null,
    amount: number,
  ): MatchWooOrderResult & { label: string } => {
    if (event.fundingSource !== 'WOOCOMMERCE') {
      return { wooOrderId: null, orderNumber: null, ambiguous: false, label: fundingText(event) }
    }
    const match = matchWooOrderForFunding({
      cardWooOrderId: card?.wooOrderId ?? null,
      amount,
      occurredAt: event.occurredAt,
      wooOrders,
    })
    const base = event.fundingLabel || 'WOOCOMMERCE'
    const label = match.orderNumber
      ? `${base} — WOO ORDER ${match.orderNumber}`
      : match.wooOrderId
        ? `${base} — WOO ORDER LINKED`
        : match.ambiguous
          ? `${base} — AMBIGUOUS WOO ORDER (LABEL ONLY)`
          : base
    return { ...match, label }
  }

  const sortedEvents = sortGiftCardPosEvents(inputEvents)
  // Pre-compute the card group each event will touch (initial card match or a
  // missing-card number) so the planner knows how many new events hit the same
  // card. A single purchase keeps the POS confirm/create shortcut; a
  // multi-event card is simulated chronologically on local state and its
  // FINAL balance is reconciled once against the POS snapshot.
  const groupKeyByEvent = new Map<ClassifiedGiftCardPosEvent, string>()
  const eventCountByGroup = new Map<string, number>()
  for (const event of sortedEvents) {
    const anchor = event.memberNumber
    let key: string
    if (anchor !== null && anchor > 0) {
      const initial = resolveCard(anchor)
      if (initial.ambiguous) key = `ambiguous:${anchor}`
      else if (initial.card) key = `card:${initial.card.id}`
      else key = `new:${anchor}`
    } else {
      key = `unknown:${event.externalKey}`
    }
    groupKeyByEvent.set(event, key)
    eventCountByGroup.set(key, (eventCountByGroup.get(key) ?? 0) + 1)
  }

  for (const event of sortedEvents) {
    const groupKey = groupKeyByEvent.get(event) ?? `unknown:${event.externalKey}`
    const soleEvent = (eventCountByGroup.get(groupKey) ?? 1) === 1
    const plan = basePlan(event)
    const memberNumber = event.memberNumber
    const amount = roundMoney(Math.abs(event.amount))

    if (memberNumber === null || memberNumber <= 0) {
      plan.status = 'SKIPPED'
      plan.reason = 'UNKNOWN_CARD'
      plan.warning = 'NO MEMBER NUMBER ANCHOR ON RECEIPT HEADER'
      plan.cardNumber = null
      plans.push(plan)
      continue
    }

    if (giftCardMemberNumbers && !giftCardMemberNumbers.has(String(memberNumber))) {
      plan.status = 'SKIPPED'
      plan.reason = 'NOT_GIFT_CARD_MEMBER'
      plan.cardNumber = null
      plans.push(plan)
      continue
    }

    const resolved = resolveCard(memberNumber)
    if (resolved.ambiguous) {
      plan.status = 'CONFLICT'
      plan.reason = 'AMBIGUOUS_CARD'
      plan.warning = `MULTIPLE HHH CARDS MATCH SWIFT POS MEMBER #${memberNumber}`
      pushWarning(plan.warning)
      plans.push(plan)
      continue
    }
    let card = resolved.card
    const memberBalance = balanceFor(memberNumber)

    // ── PURCHASE / REVERSAL OF PURCHASE ────────────────────────────────
    if (event.kind === 'PURCHASE') {
      if (!card) {
        const cardNumber = String(memberNumber)
        // A sole missing-card purchase may seed the card at the Phase 4 POS
        // balance snapshot (no same-run events exist to double-count); with
        // multiple events the card starts at the purchase amount and the
        // FINAL balance is reconciled once after all events.
        const usePosSeed = soleEvent && memberBalance !== null
        const startAmount = usePosSeed ? roundMoney(memberBalance) : amount
        const note = usePosSeed
          ? `SWIFT POS PURCHASE ${money(amount)} — RECEIPT ${receiptRef(event)} — CREATED ISSUED AT SWIFT POS BALANCE ${money(startAmount)}`
          : `SWIFT POS PURCHASE ${money(amount)} — RECEIPT ${receiptRef(event)} — CREATED ISSUED FROM SWIFT POS${
              memberBalance === null ? ' (NO BALANCE SNAPSHOT)' : ''
            }`
        const pendingId = `pending:${cardNumber}`
        const sim: SimCard = {
          id: pendingId,
          pendingCreate: true,
          number: cardNumber,
          status: 'ISSUED',
          amount: startAmount,
          redeemedAmount: 0,
          redeemedAt: null,
          issuedAt: null,
          swiftPosMemberNumber: null,
          wooOrderId: null,
        }
        addToIndexes(sim)
        plan.status = 'APPLIED'
        plan.cardId = pendingId
        plan.cardNumber = cardNumber
        plan.cardAction = {
          type: 'CREATE',
          data: {
            number: cardNumber,
            amount: startAmount,
            redeemedAmount: 0,
            status: 'ISSUED',
            redeemedAt: null,
            issuedAt: null,
            swiftPosPointsBalance: memberBalance,
            swiftPosBalanceSyncedAt: memberBalance !== null ? now : null,
            swiftPosReconciledAt: now,
            swiftPosReconciledSource: 'POS_ACTIVITY',
            swiftPosReconciledBy: actor,
            wooOrderId: null,
          },
        }
        plan.history = { type: 'POS_PURCHASE', note }
        plan.detail = {
          created: true,
          purchaseAmount: amount,
          posBalance: memberBalance,
        }
        plans.push(plan)
        continue
      }

      plan.cardId = card.id
      plan.cardNumber = card.number
      if (!isActiveStatus(card.status) && card.status !== 'DRAFT') {
        plan.status = 'CONFLICT'
        plan.reason = `CARD_${card.status || 'UNKNOWN'}`
        plan.warning = `CARD #${card.number} IS ${card.status} — PURCHASE NOT APPLIED`
        pushWarning(plan.warning)
        plans.push(plan)
        continue
      }

      const expected: GiftCardPosCardSnapshot = {
        status: card.status,
        amount: card.amount,
        redeemedAmount: card.redeemedAmount,
      }
      const data: GiftCardPosPlannedUpdateData = {}
      const currentRemaining = roundMoney(card.amount - card.redeemedAmount)

      if (card.status === 'DRAFT') {
        const usePosBalance = soleEvent && memberBalance !== null
        const target = usePosBalance
          ? roundMoney(memberBalance)
          : roundMoney(card.amount + amount)
        const nextRemaining = roundMoney(target - card.redeemedAmount)
        if (card.amount !== target) data.amount = target
        data.status = 'ISSUED'
        if (card.redeemedAt) {
          data.redeemedAt =
            nextRemaining <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE ? event.occurredAt : null
        }
        const drift =
          usePosBalance &&
          Math.abs(roundMoney(card.amount + amount - card.redeemedAmount) - memberBalance) >
            GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE
        if (drift) {
          plan.drift = true
          plan.reason = 'BALANCE_DRIFT'
          plan.warning = `CARD #${card.number} BALANCE RECONCILED TO SWIFT POS ${money(memberBalance)} (LOCAL WOULD BE ${money(currentRemaining + amount)})`
          pushWarning(plan.warning)
        }
        snapshotData(data, memberBalance)
        const note = `SWIFT POS PURCHASE ${money(amount)} — RECEIPT ${receiptRef(event)} — ACTIVATED DRAFT AS ISSUED${
          usePosBalance ? ` AT SWIFT POS BALANCE ${money(target)}` : ''
        }`
        plan.status = 'APPLIED'
        plan.cardAction = { type: 'UPDATE', data }
        plan.expected = expected
        plan.history = { type: 'POS_PURCHASE', note }
        plan.detail = { activated: true, purchaseAmount: amount, posBalance: memberBalance }
        card.status = 'ISSUED'
        card.amount = target
        if (data.redeemedAt !== undefined) card.redeemedAt = data.redeemedAt
        card.swiftPosMemberNumber = card.swiftPosMemberNumber ?? null
        plans.push(plan)
        continue
      }

      // Existing activated card with a sole purchase event: confirm/reconcile
      // against the POS balance snapshot (no other same-run events).
      if (soleEvent && memberBalance !== null) {
        const expectedAfter = roundMoney(currentRemaining + amount)
        const matchesNow =
          Math.abs(currentRemaining - memberBalance) <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE
        const matchesAfterAdd =
          !matchesNow &&
          Math.abs(expectedAfter - memberBalance) <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE

        if (matchesNow) {
          snapshotData(data, memberBalance)
          plan.status = 'APPLIED'
          plan.reason = null
          plan.cardAction = { type: 'UPDATE', data }
          plan.expected = expected
          plan.history = {
            type: 'POS_CONFIRMED',
            note: `SWIFT POS PURCHASE ${money(amount)} — RECEIPT ${receiptRef(event)} — CONFIRMED AGAINST SWIFT POS BALANCE ${money(memberBalance)}`,
          }
          plan.detail = { confirmed: true, purchaseAmount: amount, posBalance: memberBalance }
          card.swiftPosMemberNumber = card.swiftPosMemberNumber ?? null
          plans.push(plan)
          continue
        }

        if (matchesAfterAdd) {
          const nextAmount = roundMoney(card.amount + amount)
          const nextRemaining = roundMoney(nextAmount - card.redeemedAmount)
          data.amount = nextAmount
          if (card.status === 'REDEEMED' && nextRemaining > GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
            data.status = 'ISSUED'
            data.redeemedAt = null
          }
          snapshotData(data, memberBalance)
          plan.status = 'APPLIED'
          plan.cardAction = { type: 'UPDATE', data }
          plan.expected = expected
          plan.history = {
            type: 'POS_PURCHASE',
            note: `SWIFT POS PURCHASE ${money(amount)} — RECEIPT ${receiptRef(event)} — ADDED TO BALANCE`,
          }
          plan.detail = { added: true, purchaseAmount: amount, posBalance: memberBalance }
          card.amount = nextAmount
          if (data.status) card.status = data.status
          if (data.redeemedAt !== undefined) card.redeemedAt = data.redeemedAt
          plans.push(plan)
          continue
        }

        // POS balance authoritative — drift reconciliation.
        let nextAmount = card.amount
        let nextRedeemed = card.redeemedAmount
        if (memberBalance >= 0) {
          nextAmount = roundMoney(memberBalance + card.redeemedAmount)
        } else {
          nextRedeemed = roundMoney(card.amount - memberBalance)
        }
        let nextStatus = card.status
        let nextRedeemedAt = card.redeemedAt
        if (
          memberBalance <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE &&
          card.status !== 'REDEEMED'
        ) {
          nextStatus = 'REDEEMED'
          nextRedeemedAt = card.redeemedAt ?? event.occurredAt
        } else if (
          memberBalance > GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE &&
          card.status === 'REDEEMED'
        ) {
          nextStatus = 'ISSUED'
          nextRedeemedAt = null
        }
        if (nextAmount !== card.amount) data.amount = nextAmount
        if (nextRedeemed !== card.redeemedAmount) data.redeemedAmount = nextRedeemed
        if (nextStatus !== card.status) data.status = nextStatus
        if ((nextRedeemedAt?.getTime() ?? null) !== (card.redeemedAt?.getTime() ?? null)) {
          data.redeemedAt = nextRedeemedAt
        }
        snapshotData(data, memberBalance)
        plan.status = 'APPLIED'
        plan.reason = 'BALANCE_DRIFT'
        plan.drift = true
        plan.warning = `CARD #${card.number} RECONCILED TO SWIFT POS BALANCE ${money(memberBalance)} (LOCAL WAS ${money(currentRemaining)})`
        pushWarning(plan.warning)
        plan.cardAction = { type: 'UPDATE', data }
        plan.expected = expected
        plan.history = {
          type: 'POS_PURCHASE',
          note: `SWIFT POS PURCHASE ${money(amount)} — RECEIPT ${receiptRef(event)} — RECONCILED TO SWIFT POS BALANCE ${money(memberBalance)} (LOCAL WAS ${money(currentRemaining)})`,
        }
        plan.detail = {
          reconciled: true,
          purchaseAmount: amount,
          posBalance: memberBalance,
          previousLocalBalance: currentRemaining,
          drift: true,
        }
        card.amount = nextAmount
        card.redeemedAmount = nextRedeemed
        card.status = nextStatus
        card.redeemedAt = nextRedeemedAt
        plans.push(plan)
        continue
      }

      // Chronological local purchase (multi-event run or no POS snapshot):
      // apply the purchase additively; a multi-event card is reconciled once
      // against the FINAL POS balance after every event has been simulated.
      const nextAmount = roundMoney(card.amount + amount)
      const nextRemaining = roundMoney(nextAmount - card.redeemedAmount)
      data.amount = nextAmount
      if (card.status === 'REDEEMED' && nextRemaining > GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
        data.status = 'ISSUED'
        data.redeemedAt = null
      }
      snapshotData(data, memberBalance)
      plan.status = 'APPLIED'
      if (soleEvent && memberBalance === null) {
        plan.warning = 'POS BALANCE UNAVAILABLE — PURCHASE ADDED WITHOUT CONFIRMATION'
        pushWarning(plan.warning)
      }
      plan.cardAction = { type: 'UPDATE', data }
      plan.expected = expected
      plan.history = {
        type: 'POS_PURCHASE',
        note: `SWIFT POS PURCHASE ${money(amount)} — RECEIPT ${receiptRef(event)} — ADDED TO BALANCE${
          soleEvent && memberBalance === null ? ' (POS BALANCE UNAVAILABLE)' : ''
        }`,
      }
      plan.detail = { added: true, purchaseAmount: amount, posBalance: memberBalance }
      card.amount = nextAmount
      if (data.status) card.status = data.status
      if (data.redeemedAt !== undefined) card.redeemedAt = data.redeemedAt
      plans.push(plan)
      continue
    }

    // ── REDEMPTION ─────────────────────────────────────────────────────
    if (event.kind === 'REDEMPTION') {
      const woo = linkWoo(event, card, amount)
      plan.wooOrderId = woo.wooOrderId
      plan.fundingLabel = woo.label
      if (woo.ambiguous) {
        plan.warning = 'MULTIPLE WOO ORDERS MATCH — LABEL ONLY'
        pushWarning(plan.warning)
      }
      if (!card) {
        const cardNumber = String(memberNumber)
        const pendingId = `pending:${cardNumber}`
        const warning = `CARD #${cardNumber} NOT IN HHH — CREATED FROM SWIFT POS REDEMPTION WITH NEGATIVE BALANCE ${money(-amount)}`
        pushWarning(warning)
        const sim: SimCard = {
          id: pendingId,
          pendingCreate: true,
          number: cardNumber,
          status: 'REDEEMED',
          amount: 0,
          redeemedAmount: amount,
          redeemedAt: event.occurredAt,
          issuedAt: null,
          swiftPosMemberNumber: null,
          wooOrderId: woo.wooOrderId,
        }
        addToIndexes(sim)
        plan.status = 'APPLIED'
        plan.reason = 'UNKNOWN_CARD'
        plan.cardId = pendingId
        plan.cardNumber = cardNumber
        plan.drift = true
        plan.warning = warning
        plan.cardAction = {
          type: 'CREATE',
          data: {
            number: cardNumber,
            amount: 0,
            redeemedAmount: amount,
            status: 'REDEEMED',
            redeemedAt: event.occurredAt,
            issuedAt: null,
            swiftPosPointsBalance: memberBalance,
            swiftPosBalanceSyncedAt: memberBalance !== null ? now : null,
            swiftPosReconciledAt: now,
            swiftPosReconciledSource: 'POS_ACTIVITY',
            swiftPosReconciledBy: actor,
            wooOrderId: woo.wooOrderId,
          },
        }
        plan.history = {
          type: 'POS_REDEMPTION',
          note: `SWIFT POS REDEMPTION ${money(amount)} — RECEIPT ${receiptRef(event)}${tenderRef(event)} — ${woo.label} — CREATED TO MIRROR SWIFT POS (NOT IN HHH)`,
        }
        plan.detail = {
          created: true,
          unknownCard: true,
          posBalance: memberBalance,
          overRedeemed: true,
          wooOrderId: woo.wooOrderId,
        }
        plans.push(plan)
        continue
      }

      plan.cardId = card.id
      plan.cardNumber = card.number
      if (card.status === 'VOIDED' || card.status === 'EXPIRED') {
        plan.status = 'CONFLICT'
        plan.reason = `CARD_${card.status}`
        plan.warning = `CARD #${card.number} IS ${card.status} — REDEMPTION NOT APPLIED`
        pushWarning(plan.warning)
        plans.push(plan)
        continue
      }

      const expected: GiftCardPosCardSnapshot = {
        status: card.status,
        amount: card.amount,
        redeemedAmount: card.redeemedAmount,
      }
      const newRedeemed = roundMoney(card.redeemedAmount + amount)
      const remaining = roundMoney(card.amount - newRedeemed)
      const over = remaining < -GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE
      let newStatus = card.status === 'DRAFT' ? 'ISSUED' : card.status
      if (remaining <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) newStatus = 'REDEEMED'
      let nextRedeemedAt: Date | null =
        remaining <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE
          ? (card.redeemedAt ?? event.occurredAt)
          : null
      const data: GiftCardPosPlannedUpdateData = {
        redeemedAmount: newRedeemed,
      }
      if (newStatus !== card.status) data.status = newStatus
      if ((nextRedeemedAt?.getTime() ?? null) !== (card.redeemedAt?.getTime() ?? null)) {
        data.redeemedAt = nextRedeemedAt
      }
      snapshotData(data, memberBalance)
      plan.status = 'APPLIED'
      plan.reason = over ? 'OVER_REDEEM' : null
      if (over) {
        plan.drift = true
        const negativeWarning = `CARD #${card.number} OVER-REDEEMED — BALANCE ${money(remaining)} (MIRRORS SWIFT POS)`
        plan.warning = negativeWarning
        pushWarning(negativeWarning)
      }
      plan.cardAction = { type: 'UPDATE', data }
      plan.expected = expected
      plan.history = {
        type: 'POS_REDEMPTION',
        note: `SWIFT POS REDEMPTION ${money(amount)} — RECEIPT ${receiptRef(event)}${tenderRef(event)} — ${woo.label}${
          over ? ` — OVER-REDEEMED (BALANCE ${money(remaining)})` : ''
        }`,
      }
      plan.detail = {
        posBalance: memberBalance,
        overRedeemed: over,
        negativeBalance: remaining < -GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE,
        wooOrderId: woo.wooOrderId,
        fundingSource: event.fundingSource,
      }
      card.redeemedAmount = newRedeemed
      card.status = newStatus
      card.redeemedAt = nextRedeemedAt
      plans.push(plan)
      continue
    }

    // ── REVERSAL (negative purchase line or negative redemption tender) ──
    if (!card) {
      plan.status = 'SKIPPED'
      plan.reason = 'UNKNOWN_CARD'
      plan.warning = `REVERSAL FOR UNKNOWN CARD #${memberNumber} — NOT APPLIED`
      pushWarning(plan.warning)
      plans.push(plan)
      continue
    }
    plan.cardId = card.id
    plan.cardNumber = card.number
    if (card.status === 'VOIDED' || card.status === 'EXPIRED') {
      plan.status = 'CONFLICT'
      plan.reason = `CARD_${card.status}`
      plan.warning = `CARD #${card.number} IS ${card.status} — REVERSAL NOT APPLIED`
      pushWarning(plan.warning)
      plans.push(plan)
      continue
    }

    const expected: GiftCardPosCardSnapshot = {
      status: card.status,
      amount: card.amount,
      redeemedAmount: card.redeemedAmount,
    }
    const data: GiftCardPosPlannedUpdateData = {}
    let nextStatus = card.status
    let nextRedeemedAt = card.redeemedAt
    let nextAmount = card.amount
    let nextRedeemed = card.redeemedAmount
    let note: string
    let woo: MatchWooOrderResult & { label: string } = {
      wooOrderId: null,
      orderNumber: null,
      ambiguous: false,
      label: '',
    }

    if (event.reversalOf === 'PURCHASE') {
      nextAmount = roundMoney(card.amount - amount)
      const remaining = roundMoney(nextAmount - card.redeemedAmount)
      if (card.status !== 'DRAFT') {
        if (remaining <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
          nextStatus = 'REDEEMED'
          nextRedeemedAt = card.redeemedAt ?? event.occurredAt
        } else if (card.status === 'REDEEMED') {
          nextStatus = 'ISSUED'
          nextRedeemedAt = null
        } else {
          nextRedeemedAt = null
        }
      }
      if (nextAmount !== card.amount) data.amount = nextAmount
      if (nextStatus !== card.status) data.status = nextStatus
      if ((nextRedeemedAt?.getTime() ?? null) !== (card.redeemedAt?.getTime() ?? null)) {
        data.redeemedAt = nextRedeemedAt
      }
      note = `SWIFT POS REVERSAL — PURCHASE REFUND ${money(amount)} — RECEIPT ${receiptRef(event)} — CARD #${card.number}`
      if (remaining < -GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
        plan.drift = true
        plan.reason = 'OVER_REDEEM'
        plan.warning = `CARD #${card.number} NEGATIVE BALANCE ${money(remaining)} AFTER PURCHASE REVERSAL`
        pushWarning(plan.warning)
      }
    } else {
      woo = linkWoo(event, card, amount)
      plan.wooOrderId = woo.wooOrderId
      plan.fundingLabel = woo.label
      nextRedeemed = roundMoney(Math.max(0, card.redeemedAmount - amount))
      const remaining = roundMoney(card.amount - nextRedeemed)
      if (remaining > GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE && card.status === 'REDEEMED') {
        nextStatus = 'ISSUED'
        nextRedeemedAt = null
      } else if (remaining <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
        nextRedeemedAt = card.redeemedAt ?? event.occurredAt
      } else {
        nextRedeemedAt = null
      }
      if (nextRedeemed !== card.redeemedAmount) data.redeemedAmount = nextRedeemed
      if (nextStatus !== card.status) data.status = nextStatus
      if ((nextRedeemedAt?.getTime() ?? null) !== (card.redeemedAt?.getTime() ?? null)) {
        data.redeemedAt = nextRedeemedAt
      }
      note = `SWIFT POS REVERSAL — REDEMPTION REFUND ${money(amount)} — RECEIPT ${receiptRef(event)}${tenderRef(event)} — ${woo.label} — RESTORED TO CARD #${card.number}`
      if (remaining < -GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
        plan.drift = true
        plan.reason = 'OVER_REDEEM'
        plan.warning = `CARD #${card.number} NEGATIVE BALANCE ${money(remaining)} AFTER REDEMPTION REVERSAL`
        pushWarning(plan.warning)
      }
    }
    snapshotData(data, memberBalance)

    plan.status = 'APPLIED'
    plan.cardAction = { type: 'UPDATE', data }
    plan.expected = expected
    plan.history = { type: 'POS_REVERSAL', note }
    plan.detail = {
      reversalOf: event.reversalOf,
      posBalance: memberBalance,
      wooOrderId: plan.wooOrderId,
      previousLocalBalance: roundMoney(card.amount - card.redeemedAmount),
      newLocalBalance: roundMoney(nextAmount - nextRedeemed),
    }
    card.amount = nextAmount
    card.redeemedAmount = nextRedeemed
    card.status = nextStatus
    card.redeemedAt = nextRedeemedAt
    plans.push(plan)
  }

  // Reconcile each touched card's FINAL local balance once against the POS
  // snapshot. Events are simulated chronologically above without consulting
  // the final POS balance, so a same-run purchase + redemption (or DRAFT /
  // missing-card sequence) reaches the right state and only genuine residual
  // differences produce a reconcile warning. The adjustment is folded into
  // the last APPLIED event for that card so ledger/card/history stay atomic.
  for (const [groupKey] of eventCountByGroup) {
    let sim: SimCard | null = null
    let lastApplied: PlannedGiftCardPosEvent | null = null
    for (const candidate of plans) {
      if (groupKeyByEvent.get(candidate.event) !== groupKey) continue
      if (candidate.status !== 'APPLIED' || !candidate.cardAction) continue
      const candidateCard = candidate.cardId ? simById.get(candidate.cardId) ?? null : null
      if (candidateCard) sim = candidateCard
      lastApplied = candidate
    }
    if (!sim || !lastApplied || !lastApplied.cardAction) continue
    const memberNumber =
      sim.swiftPosMemberNumber ??
      (/^\d+$/.test(sim.number) && Number.isSafeInteger(Number(sim.number))
        ? Number(sim.number)
        : null)
    const posBalance = balanceFor(memberNumber)
    if (posBalance === null) continue
    const localBalance = roundMoney(sim.amount - sim.redeemedAmount)
    if (Math.abs(localBalance - posBalance) <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) continue

    let nextAmount = sim.amount
    let nextRedeemed = sim.redeemedAmount
    if (posBalance >= 0) {
      nextAmount = roundMoney(posBalance + sim.redeemedAmount)
    } else {
      nextRedeemed = roundMoney(sim.amount - posBalance)
    }
    let nextStatus = sim.status
    let nextRedeemedAt = sim.redeemedAt
    if (
      posBalance <= GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE &&
      sim.status !== 'REDEEMED'
    ) {
      nextStatus = 'REDEEMED'
      nextRedeemedAt = sim.redeemedAt ?? lastApplied.event.occurredAt
    } else if (
      posBalance > GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE &&
      sim.status === 'REDEEMED'
    ) {
      nextStatus = 'ISSUED'
      nextRedeemedAt = null
    }

    const action = lastApplied.cardAction
    if (action.type === 'CREATE') {
      action.data.amount = nextAmount
      action.data.redeemedAmount = nextRedeemed
      action.data.status = nextStatus
      action.data.redeemedAt = nextRedeemedAt
      action.data.swiftPosPointsBalance = posBalance
      action.data.swiftPosBalanceSyncedAt = now
    } else {
      if (nextAmount !== sim.amount) action.data.amount = nextAmount
      if (nextRedeemed !== sim.redeemedAmount) action.data.redeemedAmount = nextRedeemed
      if (nextStatus !== sim.status) action.data.status = nextStatus
      if ((nextRedeemedAt?.getTime() ?? null) !== (sim.redeemedAt?.getTime() ?? null)) {
        action.data.redeemedAt = nextRedeemedAt
      }
      snapshotData(action.data, posBalance)
    }

    const reconcileWarning = `CARD #${sim.number} RECONCILED TO SWIFT POS BALANCE ${money(posBalance)} (LOCAL WAS ${money(localBalance)})`
    lastApplied.drift = true
    lastApplied.reason = lastApplied.reason ?? 'BALANCE_DRIFT'
    lastApplied.warning = lastApplied.warning
      ? `${lastApplied.warning} — ${reconcileWarning}`
      : reconcileWarning
    pushWarning(reconcileWarning)
    lastApplied.detail = {
      ...lastApplied.detail,
      reconciled: true,
      previousLocalBalance: localBalance,
      posBalance,
      drift: true,
    }
    if (lastApplied.history) {
      lastApplied.history = {
        ...lastApplied.history,
        note: `${lastApplied.history.note} — RECONCILED TO SWIFT POS BALANCE ${money(posBalance)} (LOCAL WAS ${money(localBalance)})`,
      }
    }
    sim.amount = nextAmount
    sim.redeemedAmount = nextRedeemed
    sim.status = nextStatus
    sim.redeemedAt = nextRedeemedAt
  }

  const unmapped = buildUnmapped(plans)

  // Drift rows: every known card with a POS balance snapshot that differs from
  // the local remaining balance beyond half a cent (and negative balances).
  const drift: GiftCardPosDriftRow[] = []
  for (const card of simById.values()) {
    const memberNumber =
      card.swiftPosMemberNumber ??
      (/^\d+$/.test(card.number) && Number.isSafeInteger(Number(card.number))
        ? Number(card.number)
        : null)
    if (memberNumber === null) continue
    const posBalance = balanceFor(memberNumber)
    if (posBalance === null) continue
    const localBalance = roundMoney(card.amount - card.redeemedAmount)
    const delta = roundMoney(localBalance - posBalance)
    if (Math.abs(delta) > GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE) {
      const negativeBalance =
        localBalance < -GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE ||
        posBalance < -GIFT_CARD_ACTIVITY_BALANCE_TOLERANCE
      drift.push({
        cardId: card.pendingCreate ? null : card.id,
        number: card.number,
        memberNumber,
        localBalance,
        posBalance,
        delta,
        negativeBalance,
      })
      if (negativeBalance) {
        pushWarning(
          `CARD #${card.number} HAS A NEGATIVE SWIFT POS BALANCE (${money(posBalance)} POS / ${money(localBalance)} HHH)`,
        )
      }
    }
  }
  drift.sort((a, b) => compareGiftCardActivityIds(a.number, b.number))

  const counts: GiftCardPosPlanCounts = {
    total: plans.length,
    applied: plans.filter((p) => p.status === 'APPLIED').length,
    skipped: plans.filter((p) => p.status === 'SKIPPED').length,
    conflicts: plans.filter((p) => p.status === 'CONFLICT').length,
    unmapped: unmapped.count,
  }

  return { events: plans, counts, unmapped: unmapped.rows, drift, warnings }
}

// ── Shared payload types (server engine + client panel, Prisma-free) ─────

export type GiftCardPosSyncRunStatus =
  | 'RUNNING'
  | 'COMPLETE'
  | 'PARTIAL'
  | 'FAILED'
  | 'SKIPPED'

export interface GiftCardPosSyncRunSummary {
  unmapped: GiftCardPosUnmappedFinaliser[]
  drift: GiftCardPosDriftRow[]
  warnings: string[]
  duplicates: number
  membersWarning: string | null
  streamErrors: string[]
  purchasePages: number
  purchaseCalls: number
  purchaseCapReached: boolean
  redemptionPages: number
  redemptionCalls: number
  redemptionCapReached: boolean
}

export interface GiftCardPosSyncRunView {
  id: string
  venueId: string
  trigger: string
  status: GiftCardPosSyncRunStatus
  fetchedRows: number
  eventsTotal: number
  applied: number
  skipped: number
  conflicts: number
  unmapped: number
  pages: number
  calls: number
  windowFrom: string | null
  windowTo: string | null
  purchaseCursorBefore: string | null
  purchaseCursorAfter: string | null
  redemptionCursorBefore: string | null
  redemptionCursorAfter: string | null
  error: string | null
  triggeredById: string | null
  triggeredByName: string | null
  summary: GiftCardPosSyncRunSummary | null
  durationMs: number | null
  startedAt: string
  finishedAt: string | null
}

export interface GiftCardPosPreviewSample {
  externalKey: string
  kind: string
  status: string
  reason: string | null
  occurredAt: string
  transactionNumber: string
  receiptNumber: string | null
  cardNumber: string | null
  amount: number
  productCode: string | null
  mediaType: string | null
  fundingSource: string | null
  fundingLabel: string | null
  wooOrderId: string | null
  warning: string | null
}

export interface GiftCardPosPreview {
  state: 'OK'
  venueId: string
  venueName: string
  generatedAt: string
  windowFrom: string
  windowTo: string
  fetch: {
    fetchedRows: number
    eventsTotal: number
    duplicates: number
    applied: number
    skipped: number
    conflicts: number
    unmapped: number
    pages: number
    calls: number
    pageCapReached: boolean
  }
  unmapped: GiftCardPosUnmappedFinaliser[]
  drift: GiftCardPosDriftRow[]
  warnings: string[]
  sample: GiftCardPosPreviewSample[]
}

export interface GiftCardPosEventView {
  id: string
  externalKey: string
  kind: string
  status: string
  reason: string | null
  occurredAt: string
  transactionNumber: string
  receiptNumber: string | null
  cardNumber: string | null
  giftCardId: string | null
  amount: number
  fundingSource: string | null
  fundingLabel: string | null
  mediaType: string | null
  mediaDescription: string | null
  productCode: string | null
  productDescription: string | null
  createdAt: string
}

export interface GiftCardPosSyncStatus {
  venueId: string
  venueName: string
  state: string
  stateMessage: string | null
  connected: boolean
  config: {
    enabled: boolean
    hasPurchase: boolean
    hasRedemption: boolean
    ready: boolean
    syncStartDate: string | null
    purchaseProducts: number
    purchaseMasterGroups: number
    redemptionMedia: number
    mappedMedia: number
  }
  persistence: {
    purchaseCursor: string | null
    redemptionCursor: string | null
    cursorUpdatedAt: string | null
    lastAttemptAt: string | null
    lastSuccessAt: string | null
    lastStatus: string | null
    lastError: string | null
    running: boolean
    runningSince: string | null
    runningTrigger: string | null
  }
  lastRun: GiftCardPosSyncRunView | null
  recentRuns: GiftCardPosSyncRunView[]
  recentEvents: GiftCardPosEventView[]
  unmapped: GiftCardPosUnmappedFinaliser[]
  drift: GiftCardPosDriftRow[]
  warnings: string[]
}
