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

export interface DocketLine {
  detailId: number
  /** Wall-clock `yyyy-MM-dd HH:mm:ss` (SwiftDOSnet's local time). */
  addedAt: string
  inventoryCode: string
  description: string
  quantity: number
  value: number
  seat: number | null
  clerk: number | null
  printGroup: string
  pluText: string
  system: boolean
  /** A modifier / instruction ("No ice", "Large") — nested under the item above. */
  instruction: boolean
}

export interface KitchenDocket {
  transactionId: number
  tableNumber: number
  tableName: string
  booking: string
  covers: number
  clerk: string
  terminal: string
  /** Wall-clock `yyyy-MM-dd HH:mm:ss`. */
  opened: string
  lines: DocketLine[]
  /**
   * Negative-quantity vendor lines (reversals/voids) excluded from `lines`.
   * The raw payload keeps them for diagnostics; the kitchen never sees them
   * as ordered items. Optional so hand-built/legacy payloads stay type-safe.
   */
  hiddenReversals?: number
}

export interface DocketWindow {
  /** `null` when the caller asked for every line on the open sales. */
  from: string | null
  to: string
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
  return {
    detailId: num(pick(r, 'detailId', 'DetailId', 'DetailID')),
    addedAt: str(pick(r, 'addedAt', 'AddedAt')),
    inventoryCode,
    description,
    quantity: num(pick(r, 'quantity', 'Quantity', 'qty', 'Qty')),
    value: num(pick(r, 'value', 'Value')),
    seat: nullableInt(pick(r, 'seat', 'Seat')),
    clerk: nullableInt(pick(r, 'clerk', 'Clerk')),
    printGroup: str(pick(r, 'printGroup', 'PrintGroup')),
    pluText: str(pick(r, 'pluText', 'PluText')),
    system: bool(pick(r, 'system', 'System')),
    instruction: bool(pick(r, 'instruction', 'Instruction')),
  }
}

/** Parse the bare array from `GET /api/table-tracking/kitchen-dockets`. */
export function parseKitchenDockets(raw: unknown): KitchenDocket[] {
  if (!Array.isArray(raw)) return []
  const out: KitchenDocket[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const r = entry as Record<string, unknown>
    const transactionId = num(pick(r, 'transactionId', 'TransactionId', 'TransactionID'))
    if (!transactionId) continue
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
    out.push({
      transactionId,
      tableNumber: num(pick(r, 'tableNumber', 'TableNumber')),
      tableName: str(pick(r, 'tableName', 'TableName')),
      booking: str(pick(r, 'booking', 'Booking')),
      covers: num(pick(r, 'covers', 'Covers')),
      clerk: str(pick(r, 'clerk', 'Clerk')),
      terminal: str(pick(r, 'terminal', 'Terminal')),
      opened: str(pick(r, 'opened', 'Opened')),
      lines,
      hiddenReversals: parsedLines.length - lines.length,
    })
  }
  return out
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

function wallClockMs(value: string | null | undefined): number | null {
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
