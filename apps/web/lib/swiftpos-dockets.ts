// SwiftPOS live kitchen dockets via SwiftDOSnet
// `GET /api/table-tracking/kitchen-dockets`. Pure (no DB, no network) so parsing
// and the time window can be unit-tested; lib/swiftpos.server.ts does the fetch.
//
// The feed is a bare array of open (unclosed) sales. `opened` / `addedAt` are
// UNZONED `yyyy-MM-dd HH:mm:ss` wall-clock strings, so they are passed through
// untouched and never `new Date()`-parsed (that would reinterpret them as UTC).

import {
  describeSwiftPosAge,
  parseHealthCheckedAt,
  parseHealthSources,
} from '@/lib/swiftpos-connection'
import { formatVenueClock } from './data-health'
import { isWaitingTooLong, type KitchenStatusValue } from './kitchen-status'
import {
  deriveDocketInstructionFields,
  parseDocketInstruction,
  type DocketInstructionHoldScope,
  type DocketInstructionKind,
} from './docket-instructions'

export type DocketSource = 'OPEN_TABLE' | 'STRAIGHT'

export const DOCKET_SOURCES = ['OPEN_TABLE', 'STRAIGHT'] as const
/** Straight / table-0 sales are labelled as counter/takeaway, never TABLE 0. */
export const STRAIGHT_DOCKET_LABEL = 'COUNTER / TAKEAWAY'
/**
 * `ALL LINES` for paid receipts is capped to a rolling 24 h (venue-local) so
 * the pass never tries to render a whole history of completed table-0 sales.
 * Open-table dockets keep `from: null` (every line on the live open sales).
 */
export const STRAIGHT_DOCKET_ALL_LINES_HOURS = 24
/** Paid-receipt paging: 100/page (vendor default), a bounded page cap and deadline. */
export const PAID_DOCKETS_PAGE_SIZE = 100
export const PAID_DOCKETS_MAX_PAGES = 5
/** Overall deadline for the paid-receipt paging pass; partial rows are returned truncated. */
export const PAID_DOCKETS_DEADLINE_MS = 9000
/** Key caps for the HHH-local line-state table (PATCH validation). */
export const DOCKET_TRANSACTION_ID_MAX_LENGTH = 64
export const DOCKET_LINE_KEY_MAX_LENGTH = 32
/** Stale line states are soft-deleted after this many days (beyond the 24 h paid cap). */
export const DOCKET_LINE_STATE_RETENTION_DAYS = 7

export const DOCKET_ALL_STATIONS = '__ALL__'
export const DOCKET_UNSTATIONED = '__UNSTATIONED__'
export const DOCKET_ALL_LOCATIONS = '__ALL__'
/** Shown when the dashboard location filter is active: open dockets now carry a
 * location (shown on cards) but are still not filtered by that selection. */
export const OPEN_DOCKETS_NOT_LOCATION_FILTERED_NOTE = 'OPEN DOCKETS SHOW ALL LOCATIONS'
export type DocketTicketFilter = 'ALL' | 'OPEN' | 'DONE'

export interface DocketLine {
  detailId: number
  /** Stable within-ticket key: detailId (open table) or lineCounter (paid receipt). */
  lineKey?: string
  /** Wall-clock `yyyy-MM-dd HH:mm:ss` (SwiftDOSnet's local time). */
  addedAt: string
  inventoryCode: string
  description: string
  quantity: number
  value: number
  seat: number | null
  clerk: number | null
  printGroup: string
  /** Raw SwiftPOS print-group number (#630) — stable matching key (0/20 kept). */
  printGroupNumber?: number | null
  /** HHH-local resolved HOSPO print-group id (#630); `null` = UNMAPPED. */
  printGroupId?: string | null
  pluText: string
  system: boolean
  /** A modifier / instruction ("No ice", "Large") — nested under the item above. */
  instruction: boolean
  /**
   * Additive SwiftDOSnet #109 parent-line linkage: stored ParentGUID→DetailGUID
   * on kitchen dockets, parent Line_Counter on paid/receipt lines, derived
   * parent product code and the vendor instruction flag. Absent on older
   * builds; attribution falls back to the preceding dish.
   */
  parentDetailId?: number | null
  parentLineCounter?: number | null
  parentInventoryCode?: string | null
  /** HHH-local KVS state, merged after the vendor read (#396). */
  status?: KitchenStatusValue
  /** ISO instant of the last KVS change. */
  statusAt?: string | null
  statusById?: string | null
  statusByName?: string | null
  /** HHH-local line hold (#464) — independent of the kitchen status. */
  held?: boolean
  /** ISO instant of the hold (null when not held). */
  heldAt?: string | null
  heldById?: string | null
  heldByName?: string | null
  /**
   * Derived from the instruction text (#464) — cosmetic classification only;
   * the raw `description` is never rewritten and stays the source of truth.
   */
  instructionKind?: DocketInstructionKind
  plateCount?: number | null
  instructionHoldScope?: DocketInstructionHoldScope | null
  instructionAllergens?: string[]
}

export interface KitchenDocket {
  transactionId: number
  /** Exact vendor transaction id as a string (64-bit safe for state storage). */
  transactionKey?: string
  source?: DocketSource
  tableNumber: number
  tableName: string
  booking: string
  covers: number
  clerk: string
  terminal: string
  /** Wall-clock `yyyy-MM-dd HH:mm:ss`. */
  opened: string
  /**
   * Open-sale header total (`saleTotal`, GST-inclusive, after posted discounts;
   * additive SwiftDOSnet #53) used by the dashboard PENDING SALES block (#558).
   * `0` is a real zero total; `null`/undefined means the vendor build omitted
   * the field — never coerce a missing total to `$0`.
   */
  saleTotal?: number | null
  /** Paid receipts: completion wall-clock, receipt number and location (additive). */
  saleCompleted?: string | null
  receiptNumber?: number | null
  /**
   * Paid receipts: `Receipt.LocationNumber` (`Location_Number`) for #443
   * filtering. Open-table dockets: additive SwiftDOSnet #82 `locationNumber`
   * used by the PENDING SALES location scope (#558).
   */
  locationNumber?: number | null
  /** Open-table dockets: additive SwiftDOSnet #82 location display name (#558). */
  locationName?: string | null
  lines: DocketLine[]
  /** HHH-local whole-ticket hold (#464) — merged after the vendor read. */
  held?: boolean
  heldAt?: string | null
  heldById?: string | null
  heldByName?: string | null
  /**
   * Negative-quantity vendor lines (reversals/voids) excluded from `lines`.
   * The raw payload keeps them for diagnostics; the kitchen never sees them
   * as ordered items. Optional so hand-built/legacy payloads stay type-safe.
   */
  hiddenReversals?: number
  /**
   * Open-table reversal/void lines retained for day-scoped pending sales
   * (#628) — additive only, `lines` stays kitchen-visible items only.
   */
  reversalLines?: DocketLine[]
}

export interface DocketWindow {
  /** `null` when the caller asked for every line on the open sales. */
  from: string | null
  to: string
}

export interface PaidDocketWindow {
  from: string
  to: string
}

export interface PaidDocketsPage {
  rows: KitchenDocket[]
  clearedBefore: string | null
  page: number
  pageSize: number
  total: number
  /**
   * Additive §5.6: `SUM(saleTotal)` over the whole filtered match (not just the
   * page), or `null` when the response omits it. Not rendered by HHH.
   */
  totalValue: number | null
  totalPages: number
  hasMore: boolean
}

export const DOCKET_WINDOWS = [30, 60, 120, 0] as const
export const DEFAULT_DOCKET_WINDOW = 60

/** Per-venue docket refresh setting (#312): default 5 s, allowed 5–60 s. */
export const DOCKET_REFRESH_DEFAULT_SECONDS = 5
export const DOCKET_REFRESH_MIN_SECONDS = 5
export const DOCKET_REFRESH_MAX_SECONDS = 60

export type DocketRefreshParse =
  | { ok: true; seconds: number }
  | { ok: false; error: string }

/** Clamp a stored/hand-edited refresh value to the 5–60 s window (never throws). */
export function clampDocketRefreshSeconds(value: unknown): number {
  if (value === null || value === undefined) return DOCKET_REFRESH_DEFAULT_SECONDS
  let n: number
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && value.trim() !== '') n = Number(value.trim())
  else return DOCKET_REFRESH_DEFAULT_SECONDS
  if (!Number.isFinite(n)) return DOCKET_REFRESH_DEFAULT_SECONDS
  return Math.min(
    DOCKET_REFRESH_MAX_SECONDS,
    Math.max(DOCKET_REFRESH_MIN_SECONDS, Math.trunc(n)),
  )
}

/** Validate a Settings PUT: a whole number of seconds between 5 and 60. */
export function parseDocketRefreshSeconds(value: unknown): DocketRefreshParse {
  const error = `DOCKET REFRESH MUST BE A WHOLE NUMBER BETWEEN ${DOCKET_REFRESH_MIN_SECONDS} AND ${DOCKET_REFRESH_MAX_SECONDS} SECONDS`
  let n: number
  if (typeof value === 'number') {
    n = value
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    n = Number(value.trim())
  } else {
    return { ok: false, error }
  }
  if (!Number.isInteger(n) || n < DOCKET_REFRESH_MIN_SECONDS || n > DOCKET_REFRESH_MAX_SECONDS) {
    return { ok: false, error }
  }
  return { ok: true, seconds: n }
}

export type DocketFreshnessLevel = 'LIVE' | 'SNAPSHOT' | 'STALE' | 'UNKNOWN'

export interface DocketFreshness {
  level: DocketFreshnessLevel
  /** The vendor's `tabletracking` source state, lowercased; null when absent. */
  vendorState: string | null
  /** Top-level `/api/health` `checkedAt`, or null. */
  checkedAt: string | null
  /** The `tabletracking` row's last success / watermark, or null. */
  lastSuccessAt: string | null
  /** Plain-English, all-caps explanation for the UI. */
  message: string
}

/**
 * Map the vendor `/api/health` `sources[]` `tabletracking` row to a docket
 * freshness marker (#312). Reads ONLY that row — top-level `ok` (and the stale
 * `raw` source) must never decide the dockets verdict. Missing row / health
 * unavailable is UNKNOWN; docket dates are never used to infer freshness.
 */
export function docketFreshness(healthBody: unknown, now: Date): DocketFreshness {
  const checkedAt = parseHealthCheckedAt(healthBody)
  const sources = parseHealthSources(healthBody)
  const row = sources.find((source) => source.name.trim().toLowerCase() === 'tabletracking')
  if (!row) {
    return {
      level: 'UNKNOWN',
      vendorState: null,
      checkedAt,
      lastSuccessAt: null,
      message: 'FRESHNESS UNKNOWN — THE VENDOR DID NOT REPORT TABLETRACKING',
    }
  }

  const vendorState = row.state || null
  const lastSuccessAt = row.finishedAt ?? row.watermarkAt ?? null
  const age = describeSwiftPosAge(lastSuccessAt, now)
  const base = { vendorState, checkedAt, lastSuccessAt }

  switch (row.state) {
    case 'fresh':
      return {
        ...base,
        level: 'LIVE',
        message: age ? `SYNCED ${age}` : 'FRESH',
      }
    case 'running':
      return {
        ...base,
        level: 'LIVE',
        message: age ? `SYNCING — LAST SYNCED ${age}` : 'SYNCING',
      }
    case 'stale':
      return {
        ...base,
        level: 'STALE',
        message: 'TABLETRACKING IS STALE — DOCKETS MAY BE THE LAST MIRRORED SNAPSHOT',
      }
    case 'unknown':
      if (row.hasError) {
        return {
          ...base,
          level: 'STALE',
          message: 'TABLETRACKING IS UNREADABLE — DOCKETS MAY BE THE LAST MIRRORED SNAPSHOT',
        }
      }
      return {
        ...base,
        level: 'UNKNOWN',
        message: 'TABLETRACKING HAS NOT RUN YET — FRESHNESS UNKNOWN',
      }
    case 'disabled':
      return {
        ...base,
        level: 'SNAPSHOT',
        message: 'TABLETRACKING IS DISABLED — MIRROR ONLY',
      }
    default:
      return {
        ...base,
        level: 'UNKNOWN',
        message: `TABLETRACKING STATE ${vendorState ? vendorState.toUpperCase() : 'UNKNOWN'} — FRESHNESS UNKNOWN`,
      }
  }
}

function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}

function str(v: unknown): string {
  return typeof v === 'string' || typeof v === 'number' ? String(v).trim() : ''
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : 0
}

function bool(v: unknown): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  const s = String(v ?? '').trim().toLowerCase()
  return s === 'true' || s === '1'
}

function nullableInt(v: unknown): number | null {
  if (v === undefined || v === null || v === '') return null
  const n = Math.trunc(num(v))
  return n > 0 ? n : null
}

function parseLine(raw: unknown): DocketLine | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const description = str(pick(r, 'description', 'Description'))
  const inventoryCode = str(pick(r, 'inventoryCode', 'InventoryCode'))
  if (!description && !inventoryCode) return null
  const detailId = num(pick(r, 'detailId', 'DetailId', 'DetailID'))
  // Keep the additive HOSPO-resolved print-group id when re-parsing a route
  // payload (#630); raw vendor rows do not carry it.
  const hasPrintGroupId = Object.prototype.hasOwnProperty.call(r, 'printGroupId')
  const rawPrintGroupId = r.printGroupId
  const printGroupId =
    typeof rawPrintGroupId === 'string' && rawPrintGroupId.trim()
      ? rawPrintGroupId.trim()
      : null
  const parentDetailId = nullableInt(pick(r, 'parentDetailId', 'ParentDetailId', 'ParentDetailID'))
  const parentLineCounter = nullableInt(pick(r, 'parentLineCounter', 'ParentLineCounter'))
  const parentInventoryCode = str(pick(r, 'parentInventoryCode', 'ParentInventoryCode'))
  return {
    detailId,
    lineKey: String(detailId),
    addedAt: str(pick(r, 'addedAt', 'AddedAt')),
    inventoryCode,
    description,
    quantity: num(pick(r, 'quantity', 'Quantity', 'qty', 'Qty')),
    value: num(pick(r, 'value', 'Value')),
    seat: nullableInt(pick(r, 'seat', 'Seat')),
    clerk: nullableInt(pick(r, 'clerk', 'Clerk')),
    printGroup: str(pick(r, 'printGroup', 'PrintGroup')),
    printGroupNumber: rawNumber(pick(r, 'printGroupNumber', 'PrintGroupNumber')),
    ...(hasPrintGroupId ? { printGroupId } : {}),
    pluText: str(pick(r, 'pluText', 'PluText')),
    system: bool(pick(r, 'system', 'System')),
    instruction: bool(pick(r, 'instruction', 'Instruction')),
    ...(parentDetailId !== null ? { parentDetailId } : {}),
    ...(parentLineCounter !== null ? { parentLineCounter } : {}),
    ...(parentInventoryCode ? { parentInventoryCode } : {}),
  }
}

/** Parse the bare array from `GET /api/table-tracking/kitchen-dockets`. */
export function parseKitchenDockets(raw: unknown): KitchenDocket[] {
  if (!Array.isArray(raw)) return []
  const out: KitchenDocket[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    const rawTransactionId = pick(r, 'transactionId', 'TransactionId', 'TransactionID')
    const transactionId = num(rawTransactionId)
    if (!transactionId) continue
    // Keep the exact vendor id string for state keys (64-bit ids lose precision
    // as JSON numbers past 2^53); `transactionId` stays numeric for compatibility.
    const transactionKey = str(rawTransactionId).trim() || String(transactionId)
    const rawLines = pick(r, 'lines', 'Lines')
    const parsedLines = Array.isArray(rawLines)
      ? rawLines.flatMap((l) => {
          const line = parseLine(l)
          return line ? [line] : []
        })
      : []
    // A reversal is a negative-qty line, never an ordered item. Zero-qty lines
    // (instruction / modifier rows) stay. A docket whose only lines are
    // reversals has nothing to cook, so it is dropped entirely.
    const lines = parsedLines.filter((line) => line.quantity >= 0)
    if (parsedLines.length > 0 && lines.length === 0) continue
    const reversalLines = parsedLines.filter((line) => line.quantity < 0)
    const locationName = str(pick(r, 'locationName', 'LocationName')).trim()
    out.push({
      transactionId,
      transactionKey,
      source: 'OPEN_TABLE',
      tableNumber: num(pick(r, 'tableNumber', 'TableNumber')),
      tableName: str(pick(r, 'tableName', 'TableName')),
      booking: str(pick(r, 'booking', 'Booking')),
      covers: num(pick(r, 'covers', 'Covers')),
      clerk: str(pick(r, 'clerk', 'Clerk')),
      terminal: str(pick(r, 'terminal', 'Terminal')),
      opened: str(pick(r, 'opened', 'Opened')),
      // Distinguish a missing `saleTotal` (older vendor build) from a real 0.
      saleTotal: rawNumber(pick(r, 'saleTotal', 'SaleTotal')),
      locationNumber: nullableInt(pick(r, 'locationNumber', 'LocationNumber', 'Location_Number')),
      locationName: locationName || null,
      lines,
      hiddenReversals: reversalLines.length,
      ...(reversalLines.length > 0 ? { reversalLines } : {}),
    })
  }
  return out
}

/**
 * Normalise a vendor wall-clock stamp (`2026-12-16T12:34:56.123` or
 * `2026-12-16 12:34:56`) to the unzoned `yyyy-MM-dd HH:mm:ss` form used by the
 * docket UI. Never parses with `new Date()` — the value is local wall clock.
 */
export function normaliseWallClock(value: unknown): string {
  if (typeof value !== 'string') return ''
  const raw = value.trim()
  if (!raw) return ''
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?/.exec(raw)
  if (!match) return raw
  return `${match[1]} ${match[2]}:${match[3] ?? '00'}`
}

function rawNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const n = typeof value === 'number' ? value : parseFloat(String(value))
  return Number.isFinite(n) ? n : null
}

function findOwnKey(o: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined) return key
  }
  return null
}

type PaidLineParse =
  | { kind: 'keep'; line: DocketLine; lineCounter: number; index: number }
  | { kind: 'reversal' }
  | { kind: 'drop' }

/**
 * Classify one raw `EJItemsTable` line from `paid-dockets` (§5.6). The vendor
 * returns every journal row unfiltered:
 *   - `Ø`-prefixed / `COMMENTS` system/comment lines are dropped;
 *   - cleared/void bookkeeping text (`[CLEARED]`, `Cleared…`, `Item moved…`,
 *     `Transfer…`) and zero-quantity cleared rows are dropped;
 *   - discounts (named `…discount` or zero-qty negative) are dropped;
 *   - negative-quantity reversals are dropped and counted for `hiddenReversals`;
 *   - genuine modifiers (print group 0 / null / 20) are kept as indented
 *     `instruction` rows; everything else is a dish row.
 */
function classifyPaidLine(
  raw: unknown,
  fallbackAddedAt: string,
  index: number,
): PaidLineParse {
  if (!raw || typeof raw !== 'object') return { kind: 'drop' }
  const r = raw as Record<string, unknown>
  const description = str(pick(r, 'description', 'Description'))
  const inventoryCode = str(pick(r, 'inventoryCode', 'InventoryCode'))
  if (!description && !inventoryCode) return { kind: 'drop' }

  const quantity = num(pick(r, 'quantity', 'Quantity', 'qty', 'Qty'))
  const salesInc = num(pick(r, 'salesInc', 'SalesInc', 'value', 'Value'))
  const descriptionLower = description.trim().toLowerCase()
  const codeUpper = inventoryCode.trim().toUpperCase()

  // Reversals/voids (negative quantity) are never ordered items.
  if (quantity < 0) return { kind: 'reversal' }

  // `Ø` system products and `COMMENTS` free-text lines.
  if (codeUpper.startsWith('Ø') || descriptionLower === 'comments') return { kind: 'drop' }

  // POS bookkeeping text (clears, moves, transfers).
  if (
    descriptionLower.includes('[cleared]') ||
    descriptionLower.startsWith('cleared') ||
    descriptionLower.startsWith('item moved') ||
    descriptionLower.startsWith('transfer')
  ) {
    return { kind: 'drop' }
  }

  // Discounts: named discount products (incl. positive reversals) or a
  // zero-quantity negative-value line.
  if (
    (description || inventoryCode).toLowerCase().includes('discount') ||
    (quantity === 0 && salesInc < 0)
  ) {
    return { kind: 'drop' }
  }

  // Zero-quantity rows are cleared/voided lines (the vendor docket builder
  // skips them outright; genuine modifiers carry a non-zero quantity).
  if (quantity === 0) return { kind: 'drop' }

  const rawCounter = Math.trunc(num(pick(r, 'lineCounter', 'LineCounter')))
  const lineCounter = rawCounter > 0 ? rawCounter : index + 1
  const soldAt = normaliseWallClock(pick(r, 'soldDateTime', 'SoldDateTime')) || fallbackAddedAt
  const stringValue = str(pick(r, 'stringValue', 'StringValue', 'pluText', 'PluText'))
  const stringPlu = str(pick(r, 'stringPlu', 'StringPlu'))

  // Modifier / instruction rows: print group 0 or explicit null per
  // DocketBuilder.IsModifier, plus print group 20 (Global Instructions). A
  // legacy fixture with no print group field at all stays a dish. SwiftDOSnet
  // #109 also sends a derived `instruction` flag from the product master —
  // prefer it when present and fall back to the print-group rule.
  const printGroupKey = findOwnKey(r, ['printGroupNumber', 'PrintGroupNumber'])
  const printGroupValue = printGroupKey ? rawNumber(r[printGroupKey]) : null
  const printGroupInstruction =
    printGroupKey !== null &&
    (printGroupValue === null || printGroupValue === 0 || printGroupValue === 20)
  const instructionKey = findOwnKey(r, ['instruction', 'Instruction'])
  const instruction = instructionKey !== null ? bool(r[instructionKey]) : printGroupInstruction
  const parentDetailId = nullableInt(pick(r, 'parentDetailId', 'ParentDetailId', 'ParentDetailID'))
  const parentLineCounter = nullableInt(pick(r, 'parentLineCounter', 'ParentLineCounter'))
  const parentInventoryCode = str(pick(r, 'parentInventoryCode', 'ParentInventoryCode'))

  return {
    kind: 'keep',
    lineCounter,
    index,
    line: {
      detailId: lineCounter,
      lineKey: String(lineCounter),
      addedAt: soldAt,
      inventoryCode,
      description,
      quantity,
      value: salesInc,
      seat: nullableInt(pick(r, 'seat', 'Seat')),
      clerk: nullableInt(pick(r, 'clerk', 'Clerk', 'clerkNumber', 'ClerkNumber')),
      printGroup: str(
        pick(r, 'printGroupDescription', 'PrintGroupDescription', 'printGroup', 'PrintGroup'),
      ),
      printGroupNumber: printGroupValue,
      pluText: stringValue || stringPlu,
      system: false,
      instruction,
      ...(parentDetailId !== null ? { parentDetailId } : {}),
      ...(parentLineCounter !== null ? { parentLineCounter } : {}),
      ...(parentInventoryCode ? { parentInventoryCode } : {}),
    },
  }
}

function earliestLineAddedAt(lines: readonly DocketLine[]): string | null {
  let earliest: string | null = null
  let earliestMs = Number.POSITIVE_INFINITY
  for (const line of lines) {
    const ms = wallClockMs(line.addedAt)
    if (ms === null || ms >= earliestMs) continue
    earliestMs = ms
    earliest = line.addedAt
  }
  return earliest
}

/** Parse one paid receipt row from `GET /api/table-tracking/paid-dockets`. */
export function parsePaidReceipt(raw: unknown): KitchenDocket | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const transactionRaw = pick(
    r,
    'transactionNumber',
    'TransactionNumber',
    'transactionId',
    'TransactionId',
  )
  const transactionKey = str(transactionRaw)
  if (!transactionKey || transactionKey === '0') return null
  // Refund receipts (negative sale total) never belong on the pass.
  const saleTotalRaw = pick(r, 'saleTotal', 'SaleTotal')
  if (saleTotalRaw !== undefined && num(saleTotalRaw) < 0) return null

  const transactionId = num(transactionRaw)
  const receiptDateTime = normaliseWallClock(pick(r, 'receiptDateTime', 'ReceiptDateTime'))
  const saleCompleted = normaliseWallClock(pick(r, 'saleCompleted', 'SaleCompleted')) || null
  const opened =
    normaliseWallClock(pick(r, 'opened', 'Opened')) ||
    normaliseWallClock(pick(r, 'saleStart', 'SaleStart')) ||
    receiptDateTime ||
    saleCompleted ||
    ''

  const rawLines = pick(r, 'lines', 'Lines')
  const parsedLines = Array.isArray(rawLines)
    ? rawLines.map((l, index) => classifyPaidLine(l, opened || receiptDateTime, index))
    : []
  let hiddenReversals = 0
  const kept: { line: DocketLine; lineCounter: number; index: number }[] = []
  for (const parsed of parsedLines) {
    if (parsed.kind === 'reversal') {
      hiddenReversals += 1
      continue
    }
    if (parsed.kind === 'keep') kept.push(parsed)
  }
  // `lines` order is not guaranteed (§5.6 — no ORDER BY); sort by numeric
  // lineCounter, preserving original order for duplicate/missing counters.
  kept.sort((a, b) => a.lineCounter - b.lineCounter || a.index - b.index)
  const lines = kept.map((entry) => entry.line)
  // A receipt left with nothing to cook (missing lines, refund-only, or only
  // filtered system/cleared/discount rows) is dropped.
  if (lines.length === 0) return null

  return {
    transactionId,
    transactionKey,
    source: 'STRAIGHT',
    tableNumber: num(pick(r, 'tableNumber', 'TableNumber')),
    tableName: '',
    booking: '',
    covers: num(pick(r, 'adultCovers', 'AdultCovers')) + num(pick(r, 'childCovers', 'ChildCovers')),
    clerk:
      str(pick(r, 'clerkName', 'ClerkName')) || str(pick(r, 'clerkNumber', 'ClerkNumber')),
    terminal:
      str(pick(r, 'terminalName', 'TerminalName')) || str(pick(r, 'registerId', 'RegisterId')),
    opened: opened || earliestLineAddedAt(lines) || '',
    saleCompleted,
    receiptNumber: nullableInt(pick(r, 'receiptNumber', 'ReceiptNumber')),
    locationNumber: nullableInt(pick(r, 'locationNumber', 'LocationNumber')),
    locationName: str(pick(r, 'locationName', 'LocationName')).trim() || null,
    lines,
    hiddenReversals,
  }
}

/**
 * Parse the `GET /api/table-tracking/paid-dockets` envelope tolerantly
 * (camel/Pascal, bare array fallback). Returns the normalised straight
 * tickets plus paging/cleared metadata; never interprets timestamps with
 * `new Date()`.
 */
export function parsePaidDocketsPage(raw: unknown): PaidDocketsPage {
  let meta: Record<string, unknown> = {}
  let rawRows: unknown = raw
  if (Array.isArray(raw)) {
    rawRows = raw
  } else if (raw && typeof raw === 'object') {
    meta = raw as Record<string, unknown>
    rawRows = pick(meta, 'rows', 'Rows', 'results', 'Results', 'items', 'Items')
    if (!Array.isArray(rawRows)) rawRows = []
  } else {
    rawRows = []
  }

  const rows = (rawRows as unknown[]).flatMap((entry) => {
    const receipt = parsePaidReceipt(entry)
    return receipt ? [receipt] : []
  })

  const page = Math.max(1, Math.trunc(num(pick(meta, 'page', 'Page'))) || 1)
  const pageSizeRaw = Math.trunc(num(pick(meta, 'pageSize', 'PageSize')))
  const pageSize = pageSizeRaw > 0 ? pageSizeRaw : rows.length
  const totalRaw = pick(meta, 'total', 'Total')
  const total =
    totalRaw !== undefined ? Math.max(0, Math.trunc(num(totalRaw))) : rows.length
  const totalValueRaw = pick(meta, 'totalValue', 'TotalValue')
  const totalValue = totalValueRaw !== undefined ? num(totalValueRaw) : null
  const totalPagesRaw = Math.trunc(num(pick(meta, 'totalPages', 'TotalPages')))
  const totalPages =
    totalPagesRaw > 0 ? totalPagesRaw : pageSize > 0 ? Math.ceil(total / pageSize) : 0
  const hasMoreRaw = pick(meta, 'hasMore', 'HasMore')
  const hasMore =
    hasMoreRaw !== undefined
      ? bool(hasMoreRaw)
      : total > page * pageSize && rows.length > 0
  const clearedBefore = normaliseWallClock(pick(meta, 'clearedBefore', 'ClearedBefore')) || null

  return { rows, clearedBefore, page, pageSize, total, totalValue, totalPages, hasMore }
}

/** Rows-only helper around `parsePaidDocketsPage`. */
export function parsePaidDockets(raw: unknown): KitchenDocket[] {
  return parsePaidDocketsPage(raw).rows
}

/** Only the windows the route accepts; anything else falls back to the default. */
export function normaliseDocketMinutes(value: unknown): number {
  const n = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10)
  return (DOCKET_WINDOWS as readonly number[]).includes(n) ? n : DEFAULT_DOCKET_WINDOW
}

function localStamp(ms: number, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(ms))
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  const hour = get('hour') === '24' ? '00' : get('hour')
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}`
}

/**
 * Venue-local `from` / `to` wall-clock strings for the SwiftDOSnet query.
 * `minutes = 0` means "every line on the open sales" (`from: null`).
 */
export function docketWindow(nowMs: number, tz: string, minutes: number): DocketWindow {
  return {
    from: minutes > 0 ? localStamp(nowMs - minutes * 60_000, tz) : null,
    to: localStamp(nowMs, tz),
  }
}

/**
 * Venue-local `from` / `to` window for paid receipts. Unlike open table
 * dockets there is always a `from`: `minutes = 0` (ALL LINES) is capped to a
 * rolling 24 h so completed table-0 sales never run back through history.
 */
export function paidDocketWindow(nowMs: number, tz: string, minutes: number): PaidDocketWindow {
  const effectiveMinutes =
    minutes > 0 ? minutes : STRAIGHT_DOCKET_ALL_LINES_HOURS * 60
  return {
    from: localStamp(nowMs - effectiveMinutes * 60_000, tz),
    to: localStamp(nowMs, tz),
  }
}

function formatWallClock(ms: number, timeZone?: string): string | null {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      ...(timeZone ? { timeZone } : {}),
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(ms))
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
    const hour = get('hour') === '24' ? '00' : get('hour')
    return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}:${get('second')}`
  } catch {
    return null
  }
}

/**
 * Venue-local unzoned `yyyy-MM-dd HH:mm:ss` wall-clock stamp for `ms`
 * (omitted timezone = device-local).
 */
export function wallClockNow(tz: string | null | undefined, ms: number = Date.now()): string {
  return formatWallClock(ms, tz ?? undefined) ?? formatWallClock(ms, 'UTC') ?? '1970-01-01 00:00:00'
}

export function wallClockMs(value: string | null | undefined): number | null {
  if (typeof value !== 'string') return null
  const match = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/.exec(
    value.trim(),
  )
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = match[6] ? Number(match[6]) : 0
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return null
  }
  // Parse as UTC purely to difference the wall-clock parts; the numbers never
  // represent a real instant and are never compared with `Date.now()` directly.
  const ms = Date.UTC(year, month - 1, day, hour, minute, second)
  const check = new Date(ms)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hour ||
    check.getUTCMinutes() !== minute ||
    check.getUTCSeconds() !== second
  ) {
    return null
  }
  return ms
}

/**
 * Whole minutes between two unzoned wall-clock stamps (`to - from`).
 * `null` when either stamp is blank/invalid. May be negative if `to < from`.
 */
export function wallClockMinutes(
  from: string | null | undefined,
  to: string | null | undefined,
): number | null {
  const a = wallClockMs(from)
  const b = wallClockMs(to)
  if (a === null || b === null) return null
  return Math.floor((b - a) / 60_000)
}

export interface DocketSummaryTicket {
  transactionId: number
  docket: KitchenDocket
  /** Effective wall-clock anchor: `opened`, else earliest line `addedAt`. */
  openedAt: string | null
  /** Whole minutes since `openedAt`, clamped at 0; `null` when unparseable. */
  ageMinutes: number | null
  lineCount: number
  /** Non-instruction lines on the docket. */
  itemCount: number
}

export interface DocketPrintGroup {
  name: string
  lines: number
}

export interface DocketSummary {
  open: number
  lines: number
  oldestMinutes: number | null
  /** Top tickets sorted oldest-first (unparseable timestamps last). */
  top: DocketSummaryTicket[]
  printGroups: DocketPrintGroup[]
}

function docketAnchor(docket: KitchenDocket): string | null {
  if (wallClockMs(docket.opened) !== null) return docket.opened
  let earliest: string | null = null
  let earliestMs = Number.POSITIVE_INFINITY
  for (const line of docket.lines) {
    const ms = wallClockMs(line.addedAt)
    if (ms === null || ms >= earliestMs) continue
    earliestMs = ms
    earliest = line.addedAt
  }
  return earliest
}

/**
 * Merge open-table and straight tickets into one chronological board: oldest
 * first by the wall-clock anchor (`opened`, else earliest line `addedAt`),
 * unparseable anchors last, with a stable tiebreak (source, transaction key,
 * original order). Never calls `new Date()` on the unzoned wall-clock stamps.
 */
export function sortDocketsOldestFirst<T extends KitchenDocket>(dockets: readonly T[]): T[] {
  return dockets
    .map((docket, index) => ({
      docket,
      index,
      ms: wallClockMs(docketAnchor(docket)),
      sourceRank: docketSourceOf(docket) === 'OPEN_TABLE' ? 0 : 1,
      key: docketTransactionKey(docket),
    }))
    .sort((a, b) => {
      if (a.ms === null && b.ms === null) {
        // Both unparseable: fall through to the stable tiebreak below.
      } else if (a.ms === null) {
        return 1
      } else if (b.ms === null) {
        return -1
      } else if (a.ms !== b.ms) {
        return a.ms - b.ms
      }
      if (a.sourceRank !== b.sourceRank) return a.sourceRank - b.sourceRank
      if (a.key !== b.key) return a.key < b.key ? -1 : 1
      return a.index - b.index
    })
    .map((entry) => entry.docket)
}

/**
 * Summarise open kitchen dockets for the dashboard widget (#372).
 * All timestamps are unzoned venue wall-clock strings — the age floors at 0
 * and never calls `new Date(docket.opened)`. `nowStamp` is the venue-local
 * wall clock "now" (normally the response's `to` stamp).
 */
export function summariseDockets(
  dockets: readonly KitchenDocket[],
  nowStamp: string | null | undefined,
  topLimit = 3,
): DocketSummary {
  const nowMs = wallClockMs(nowStamp)
  let lines = 0
  const groupCounts = new Map<string, number>()

  const tickets: DocketSummaryTicket[] = dockets.map((docket) => {
    lines += docket.lines.length
    let itemCount = 0
    for (const line of docket.lines) {
      if (!line.instruction) itemCount += 1
      const group = line.printGroup.trim()
      if (group) {
        const key = group.toUpperCase()
        groupCounts.set(key, (groupCounts.get(key) ?? 0) + 1)
      }
    }
    const openedAt = docketAnchor(docket)
    const openedMs = wallClockMs(openedAt)
    const rawAge =
      nowMs !== null && openedMs !== null
        ? Math.floor((nowMs - openedMs) / 60_000)
        : null
    const ageMinutes = rawAge === null ? null : Math.max(0, rawAge)
    return {
      transactionId: docket.transactionId,
      docket,
      openedAt,
      ageMinutes,
      lineCount: docket.lines.length,
      itemCount,
    }
  })

  const sorted = [...tickets].sort((a, b) => {
    if (a.ageMinutes === null && b.ageMinutes === null) {
      return a.transactionId - b.transactionId
    }
    if (a.ageMinutes === null) return 1
    if (b.ageMinutes === null) return -1
    return b.ageMinutes - a.ageMinutes || a.transactionId - b.transactionId
  })

  let oldestMinutes: number | null = null
  for (const ticket of tickets) {
    if (
      ticket.ageMinutes !== null &&
      (oldestMinutes === null || ticket.ageMinutes > oldestMinutes)
    ) {
      oldestMinutes = ticket.ageMinutes
    }
  }

  const printGroups: DocketPrintGroup[] = [...groupCounts.entries()]
    .map(([name, count]) => ({ name, lines: count }))
    .sort((a, b) => b.lines - a.lines || a.name.localeCompare(b.name))

  const limit = Number.isFinite(topLimit) ? Math.max(0, Math.floor(topLimit)) : 3
  return {
    open: dockets.length,
    lines,
    oldestMinutes,
    top: sorted.slice(0, limit),
    printGroups,
  }
}

/** Human ticket age: `12 MIN`, `1H 05M`, `2H`, or `—`. */
export function formatDocketAge(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes)) return '—'
  const m = Math.max(0, Math.floor(minutes))
  if (m < 60) return `${m} MIN`
  const h = Math.floor(m / 60)
  const rem = m % 60
  return rem === 0 ? `${h}H` : `${h}H ${String(rem).padStart(2, '0')}M`
}

export function isDocketSource(value: unknown): value is DocketSource {
  return value === 'OPEN_TABLE' || value === 'STRAIGHT'
}

/** Normalise a docket's source (legacy payloads without one are open tables). */
export function docketSourceOf(
  docket: Pick<KitchenDocket, 'source'> & { tableNumber?: number },
): DocketSource {
  if (docket.source === 'STRAIGHT') return 'STRAIGHT'
  if (!docket.source && docket.tableNumber === 0) return 'STRAIGHT'
  return 'OPEN_TABLE'
}

/** Exact transaction id as a string for the HHH-local line-state key. */
export function docketTransactionKey(
  docket: Pick<KitchenDocket, 'transactionKey' | 'transactionId'>,
): string {
  if (typeof docket.transactionKey === 'string' && docket.transactionKey.trim()) {
    return docket.transactionKey.trim()
  }
  return docket.transactionId === undefined || docket.transactionId === null
    ? ''
    : String(docket.transactionId)
}

export function docketLineKey(
  line: Pick<DocketLine, 'lineKey' | 'detailId'>,
  index = 0,
): string {
  if (typeof line.lineKey === 'string' && line.lineKey.trim()) return line.lineKey.trim()
  if (line.detailId !== undefined && line.detailId !== null) return String(line.detailId)
  return String(index)
}

export function docketStateKey(
  source: DocketSource,
  transactionId: string,
  lineKey: string,
): string {
  return `${source}:${transactionId}:${lineKey}`
}

/** Ticket header label — table-0 / straight sales read COUNTER / TAKEAWAY. */
export function docketTicketLabel(
  docket: Pick<KitchenDocket, 'source' | 'tableNumber' | 'tableName' | 'booking'>,
): string {
  if (docket.source === 'STRAIGHT' || docket.tableNumber === 0) {
    return STRAIGHT_DOCKET_LABEL
  }
  return docket.booking || docket.tableName || `TABLE ${docket.tableNumber}`
}

/** Display label for a docket's location (#630): name when present, else LOCATION <n>. */
export function docketLocationLabel(
  docket: Pick<KitchenDocket, 'locationNumber' | 'locationName'>,
): string {
  const name = (docket.locationName ?? '').trim()
  if (name) return name
  return docket.locationNumber !== null && docket.locationNumber !== undefined
    ? `LOCATION ${docket.locationNumber}`
    : ''
}

export interface DocketLocationOption {
  value: string
  number: number
  label: string
}

/** Distinct locations present on the tickets for the DOCKETS board filter (#630). */
export function docketLocationOptions(
  dockets: readonly Pick<KitchenDocket, 'locationNumber' | 'locationName'>[],
): DocketLocationOption[] {
  const labels = new Map<number, string>()
  for (const docket of dockets) {
    const number = docket.locationNumber
    if (number === null || number === undefined || !Number.isFinite(number)) continue
    const n = Math.trunc(number)
    if (n <= 0) continue
    const name = (docket.locationName ?? '').trim()
    if (!labels.has(n) || (name && !labels.get(n))) labels.set(n, name)
  }
  return [...labels.entries()]
    .sort(([a], [b]) => a - b)
    .map(([number, name]) => ({
      value: String(number),
      number,
      label: name || `LOCATION ${number}`,
    }))
}

/**
 * Board-only location filter (#630): matching tickets plus untagged tickets
 * (`locationNumber` null) are kept so nothing is silently dropped; the UI
 * flags the untagged ones with a NO LOCATION badge.
 */
export function filterDocketsByBoardLocation<
  T extends Pick<KitchenDocket, 'locationNumber'>,
>(dockets: readonly T[], locationNumber: number | null): T[] {
  if (locationNumber === null) return [...dockets]
  return dockets.filter(
    (docket) =>
      docket.locationNumber === null ||
      docket.locationNumber === undefined ||
      docket.locationNumber === locationNumber,
  )
}

/** Ordered dish lines (modifier/instruction and system rows are not dishes). */
export function isDocketDishLine(
  line: Pick<DocketLine, 'instruction' | 'system'>,
): boolean {
  return !line.instruction && !line.system
}

export function docketDishLines(
  docket: Pick<KitchenDocket, 'lines'>,
): DocketLine[] {
  return (docket.lines ?? []).filter(isDocketDishLine)
}

/** True when this line has an HHH-local hold (#464). */
export function isDocketLineHeld(line: Pick<DocketLine, 'held'>): boolean {
  return line.held === true
}

/**
 * True when the ticket is effectively on hold (#464): either the whole ticket
 * is held (`HOLD ALL`) or any dish line carries a line hold. Instructions and
 * system rows never hold a ticket on their own.
 */
export function isDocketTicketHeld(
  docket: Pick<KitchenDocket, 'lines' | 'held'>,
): boolean {
  if (docket.held === true) return true
  return docketDishLines(docket).some((line) => isDocketLineHeld(line))
}

/**
 * Waiting-age alert rule (#464): a held line — or any line on a held ticket —
 * is never flagged as waiting too long. Instructions/system rows never alert.
 */
export function isDocketLineWaitingTooLong(
  line: Pick<DocketLine, 'status' | 'statusAt' | 'held' | 'instruction' | 'system'>,
  now: Date | string | number = Date.now(),
  ticketHeld = false,
): boolean {
  if (line.instruction || line.system) return false
  if (ticketHeld || isDocketLineHeld(line)) return false
  return isWaitingTooLong(line.status ?? 'PENDING', line.statusAt, now)
}

/**
 * A straight-sale ticket is complete once every dish line is SERVED (instructions
 * ignored). The client hides completed straight tickets from ALL/OPEN and shows
 * them under DONE so SERVED can be tapped again to undo; the server returns them
 * so the undo affordance exists. A receipt with no dish lines has nothing to
 * cook and is treated as complete too. A held straight ticket (whole-ticket
 * hold or a held dish line) is never hidden — it stays visible until unheld.
 */
export function shouldHideStraightDocket(
  docket: Pick<KitchenDocket, 'lines' | 'held'>,
): boolean {
  if (isDocketTicketHeld(docket)) return false
  const dishes = docketDishLines(docket)
  return dishes.every((line) => (line.status ?? 'PENDING') === 'SERVED')
}

/** A ticket is DONE when it has dish lines and all of them are SERVED. */
export function isDocketTicketDone(docket: Pick<KitchenDocket, 'lines'>): boolean {
  const dishes = docketDishLines(docket)
  return dishes.length > 0 && dishes.every((line) => (line.status ?? 'PENDING') === 'SERVED')
}

export function matchesDocketTicketFilter(
  docket: Pick<KitchenDocket, 'lines'>,
  filter: DocketTicketFilter,
): boolean {
  if (filter === 'ALL') return true
  const done = isDocketTicketDone(docket)
  return filter === 'DONE' ? done : !done
}

export function docketLineStation(line: Pick<DocketLine, 'printGroup'>): string {
  return (line.printGroup ?? '').trim().toUpperCase()
}

export interface DocketStationOption {
  value: string
  label: string
}

/** Station / print-group filter options derived from the visible dish lines. */
export function docketStations(
  dockets: readonly Pick<KitchenDocket, 'lines'>[],
): DocketStationOption[] {
  const names = new Set<string>()
  let hasUnstationed = false
  for (const docket of dockets) {
    for (const line of docketDishLines(docket)) {
      const station = docketLineStation(line)
      if (station) names.add(station)
      else hasUnstationed = true
    }
  }
  const options: DocketStationOption[] = [
    { value: DOCKET_ALL_STATIONS, label: 'ALL STATIONS' },
  ]
  for (const name of [...names].sort()) options.push({ value: name, label: name })
  if (hasUnstationed) {
    options.push({ value: DOCKET_UNSTATIONED, label: 'UNSTATIONED' })
  }
  return options
}

/**
 * Does a normalised station value match the STATION filter? `ALL` / blank
 * matches everything; `UNSTATIONED` matches only blank print groups; anything
 * else matches its trimmed upper-cased station. Used line-level (#464) — the
 * ticket still shows other-station lines dimmed with an OTHER STATION tag.
 */
export function docketStationMatches(stationValue: string, station: string): boolean {
  if (!station || station === DOCKET_ALL_STATIONS) return true
  const value = (stationValue ?? '').trim().toUpperCase()
  if (station === DOCKET_UNSTATIONED) return value === ''
  return value === station.trim().toUpperCase()
}

/** Line-level station filter: does this line's print group match the filter? */
export function docketLineMatchesStation(
  line: Pick<DocketLine, 'printGroup'>,
  station: string,
): boolean {
  return docketStationMatches(docketLineStation(line), station)
}

/**
 * Ticket inclusion for the STATION filter: a ticket is shown when at least one
 * of its dish lines matches the selected station; inside a shown ticket the
 * other-station lines are dimmed and tagged OTHER STATION (#464).
 */
export function docketMatchesStation(
  docket: Pick<KitchenDocket, 'lines'>,
  station: string,
): boolean {
  if (!station || station === DOCKET_ALL_STATIONS) return true
  return docketDishLines(docket).some((line) => docketLineMatchesStation(line, station))
}

export interface DocketCourseSection {
  /** Normalised station key: trimmed upper-cased print group; '' when blank. */
  station: string
  /** First-seen raw print-group label (trimmed); '' when blank. */
  label: string
  /** Lines in vendor order — instructions stay attached under their dish. */
  lines: DocketLine[]
  /** Dish rows in this section (excludes instruction and system rows). */
  dishCount: number
}

/**
 * Group a ticket's lines into ordered print-group / course sections (#464).
 *
 * - Sections are ordered by first-seen print group; vendor line order is
 *   preserved inside each section.
 * - A dish/system line joins the section for its own print group.
 * - An instruction line stays attached to the dish above it in the section of
 *   that dish when it carries no print group of its own, or when its print
 *   group matches the dish above. Across a print-group boundary an instruction
 *   only follows the dish above when its `printGroup` matches; otherwise it
 *   joins its own print-group section (creating it in first-seen order).
 * - The first-seen raw label is kept for the header; the UI hides headers when
 *   a ticket has one section.
 */
export function docketCourseSections(
  docket: Pick<KitchenDocket, 'lines'>,
): DocketCourseSection[] {
  const rawLines = Array.isArray(docket.lines) ? docket.lines : []
  if (rawLines.length === 0) return []
  const sections = new Map<string, DocketCourseSection>()
  const ensureSection = (station: string, rawLabel: string): DocketCourseSection => {
    const existing = sections.get(station)
    if (existing) return existing
    const created: DocketCourseSection = {
      station,
      label: rawLabel.trim(),
      lines: [],
      dishCount: 0,
    }
    sections.set(station, created)
    return created
  }

  // Station of the dish above (the most recent dish row) and its section key.
  let lastDishStation: string | null = null
  for (const line of rawLines) {
    const station = docketLineStation(line)
    const rawLabel = (line.printGroup ?? '').trim()
    if (line.instruction) {
      const attachesToDishAbove =
        lastDishStation !== null && (!station || station === lastDishStation)
      const targetStation = attachesToDishAbove ? (lastDishStation as string) : station
      const section = ensureSection(targetStation, attachesToDishAbove ? '' : rawLabel)
      section.lines.push(line)
      continue
    }
    const section = ensureSection(station, rawLabel)
    section.lines.push(line)
    if (isDocketDishLine(line)) {
      section.dishCount += 1
      lastDishStation = station
    }
  }
  return [...sections.values()]
}

/**
 * Attach the derived instruction classification fields to instruction lines
 * (#464). Returns new line objects; the raw `description` is never changed and
 * non-instruction lines pass through untouched.
 */
export function annotateDocketInstructionLines(
  lines: readonly DocketLine[],
): DocketLine[] {
  return lines.map((line) => {
    if (!line.instruction) return line
    return { ...line, ...deriveDocketInstructionFields(line.description) }
  })
}

/**
 * For each dish row in `lines`, collect the SwiftPOS allergen names recognised
 * from the instruction rows attached directly below it (in section order).
 * Keyed by the dish row's index in `lines`.
 */
export function docketDishInstructionAllergens(
  lines: readonly DocketLine[],
): Record<number, string[]> {
  const out: Record<number, string[]> = {}
  let currentDish: number | null = null
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (isDocketDishLine(line)) {
      currentDish = index
      continue
    }
    if (!line.instruction) {
      currentDish = null
      continue
    }
    if (currentDish === null) continue
    const allergens =
      line.instructionAllergens ?? parseDocketInstruction(line.description).allergens
    if (allergens.length === 0) continue
    const existing = out[currentDish] ?? []
    out[currentDish] = [...new Set([...existing, ...allergens])]
  }
  return out
}

/**
 * Stable ticket-level key (`source:transactionId`) used for HHH-local ticket
 * holds (#464), split hints and override maps. Distinct from `docketStateKey`
 * which adds the line key.
 */
export function docketTicketKey(source: DocketSource, transactionId: string): string {
  return `${source}:${transactionId}`
}

export interface DocketSplitHint {
  /** Shared table/booking key used to group the open tickets. */
  groupKey: string
  /** Display label for the shared table/booking. */
  label: string
  /** Number of open tickets at the same table/booking. */
  ticketCount: number
  /** Normalised print groups present on 2+ of the tickets, sorted. */
  sharedStations: string[]
}

function docketSplitGroup(
  docket: KitchenDocket,
): { key: string; label: string } | null {
  if (docketSourceOf(docket) !== 'OPEN_TABLE') return null
  const booking = (docket.booking ?? '').trim().toUpperCase()
  const tableName = (docket.tableName ?? '').trim().toUpperCase()
  if (docket.tableNumber > 0) {
    return {
      key: `T:${docket.tableNumber}`,
      label: booking || tableName || `TABLE ${docket.tableNumber}`,
    }
  }
  if (booking) return { key: `B:${booking}`, label: booking }
  if (tableName) return { key: `N:${tableName}`, label: tableName }
  return null
}

/**
 * Heuristic split hint (#464): a print-group split in SwiftPOS creates another
 * open transaction at the same table/booking. When 2+ open tickets share a
 * table/booking AND a print-group label, every one of them is flagged so the
 * pass can see it. Presentation hint only — clearly HHH-local, never a promise;
 * straight/counter tickets are excluded.
 */
export function docketSplitHints(
  dockets: readonly KitchenDocket[],
): Record<string, DocketSplitHint> {
  const groups = new Map<
    string,
    { label: string; tickets: { key: string; stations: Set<string> }[] }
  >()
  for (const docket of dockets) {
    const group = docketSplitGroup(docket)
    if (!group) continue
    const key = docketTicketKey(docketSourceOf(docket), docketTransactionKey(docket))
    const stations = new Set(
      docketDishLines(docket)
        .map((line) => docketLineStation(line))
        .filter(Boolean),
    )
    const entry = groups.get(group.key) ?? { label: group.label, tickets: [] }
    entry.label = entry.label || group.label
    entry.tickets.push({ key, stations })
    groups.set(group.key, entry)
  }
  const hints: Record<string, DocketSplitHint> = {}
  for (const [groupKey, entry] of groups) {
    if (entry.tickets.length < 2) continue
    const stationCounts = new Map<string, number>()
    for (const ticket of entry.tickets) {
      for (const station of ticket.stations) {
        stationCounts.set(station, (stationCounts.get(station) ?? 0) + 1)
      }
    }
    const sharedStations = [...stationCounts.entries()]
      .filter(([, count]) => count >= 2)
      .map(([station]) => station)
      .sort()
    if (sharedStations.length === 0) continue
    for (const ticket of entry.tickets) {
      hints[ticket.key] = {
        groupKey,
        label: entry.label,
        ticketCount: entry.tickets.length,
        sharedStations,
      }
    }
  }
  return hints
}

export type DocketsFreshnessKind =
  | 'LIVE'
  | 'SNAPSHOT'
  | 'STALE'
  | 'UNKNOWN'
  | 'LAST_FETCHED'

export interface DocketsFreshness {
  kind: DocketsFreshnessKind
  label: string
  warning: boolean
}

function freshnessMode(value: unknown): DocketsFreshnessKind | null {
  if (typeof value === 'string') {
    const v = value.trim().toUpperCase()
    if (v === 'LIVE') return 'LIVE'
    if (v === 'SNAPSHOT' || v === 'CACHED') return 'SNAPSHOT'
    if (v === 'STALE') return 'STALE'
    if (v === 'UNKNOWN') return 'UNKNOWN'
    return null
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const o = value as Record<string, unknown>
    for (const key of ['level', 'kind', 'mode', 'state', 'status']) {
      const found = freshnessMode(o[key])
      if (found) return found
    }
  }
  return null
}

function freshnessValue(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const o = raw as Record<string, unknown>
  for (const key of [
    'freshness',
    'freshnessMode',
    'freshnessKind',
    'freshnessState',
    'liveState',
  ]) {
    if (o[key] !== undefined && o[key] !== null) return o[key]
  }
  return undefined
}

/**
 * Freshness badge for a dockets payload (#372/#312).
 *
 * When the route supplies the sanitised `freshness` marker (`DocketFreshness`
 * `{ level: LIVE | SNAPSHOT | STALE | UNKNOWN, … }`) map it to a LIVE /
 * SNAPSHOT / STALE / UNKNOWN badge; non-live levels always carry a warning so
 * mirrored or stale data is never presented as live. When the marker is absent
 * (older route / hand-built payload), fall back to `LAST FETCHED HH:mm` from
 * `fetchedAt`/`generatedAt` — never `LIVE`.
 */
export function describeDocketsFreshness(
  raw:
    | {
        freshness?: unknown
        fetchedAt?: string | null
        generatedAt?: string | null
        cached?: boolean
      }
    | null
    | undefined,
  timezone?: string | null,
): DocketsFreshness {
  const value = freshnessValue(raw)
  const explicit = freshnessMode(value)
  if (explicit === 'LIVE') return { kind: 'LIVE', label: 'LIVE', warning: false }
  if (explicit === 'SNAPSHOT') return { kind: 'SNAPSHOT', label: 'SNAPSHOT', warning: true }
  if (explicit === 'STALE') return { kind: 'STALE', label: 'STALE', warning: true }
  if (explicit === 'UNKNOWN') return { kind: 'UNKNOWN', label: 'UNKNOWN', warning: true }
  // A freshness object we cannot read is still "not known to be live".
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return { kind: 'UNKNOWN', label: 'UNKNOWN', warning: true }
  }
  const at =
    raw && typeof raw.fetchedAt === 'string' && raw.fetchedAt.trim()
      ? raw.fetchedAt
      : raw && typeof raw.generatedAt === 'string' && raw.generatedAt.trim()
        ? raw.generatedAt
        : null
  return {
    kind: 'LAST_FETCHED',
    label: `LAST FETCHED ${at ? formatVenueClock(at, timezone) : '—'}`,
    warning: false,
  }
}
