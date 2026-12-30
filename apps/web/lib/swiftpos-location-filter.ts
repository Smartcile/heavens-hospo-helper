// Shared SwiftPOS dashboard location filter (#443).
//
// Pure and client-safe: query parsing, venue location options, filter
// descriptions, per-location fan-out merge helpers (partial/truncated
// propagation), and the post-cache clock/docket filters. The server halves
// live in `lib/swiftpos-location-filter.server.ts` and the routes; nothing
// here imports Prisma or the network.
//
// SwiftDOSnet takes ONE `location` (`Location_Number`, 1..32767) per call, so
// a multi-location selection fans out one vendor call per location (capped at
// 16, bounded concurrency 4) and merges the results. A failed location call
// marks the merged result PARTIAL — it is never treated as a complete total.

import type { SwiftPosClerkSale, SwiftPosClerkSalesTotals } from './swiftpos'
import type { SwiftPosLookupOption } from './swiftpos-connection'
import {
  sumGroupedPromotionPricing,
  sumGroupedSalesAdjustments,
  sumGroupedSalesDiscounts,
  sumGroupedSalesRows,
  type SwiftPosGroupedSalesAdjustments,
  type SwiftPosGroupedSalesRow,
  type SwiftPosGroupedSalesTotals,
  type SwiftPosPromotionPricing,
  type SwiftPosSalesDiscount,
} from './swiftpos-grouped'
import type { CoversRow } from './swiftpos-covers'
import { SWIFTPOS_MAX_REPORT_CALLS, parseLocationValues } from './swiftpos-multi'

/** SwiftPOS `Location_Number` is a `short`. */
export const SWIFTPOS_LOCATION_MAX = 32767
/** Hard cap on selected dashboard locations (one vendor call per location). */
export const SWIFTPOS_LOCATION_FILTER_MAX = SWIFTPOS_MAX_REPORT_CALLS

export type ParsedLocationFilter =
  | { ok: true; locations: number[] }
  | { ok: false; error: string }

/**
 * Parse repeated `location` query params for the dashboard routes. Strict:
 * a blank, non-numeric, out-of-range or over-cap selection is an error — a
 * location is never silently dropped (a dropped location would make every
 * total lie). Values are deduped and sorted ascending for cache keys.
 */
export function parseLocationFilterParams(params: URLSearchParams): ParsedLocationFilter {
  const raw = params.getAll('location')
  if (raw.length === 0) return { ok: true, locations: [] }
  if (raw.some((value) => String(value).trim() === '')) {
    return {
      ok: false,
      error: `INVALID LOCATION FILTER — USE A LOCATION NUMBER (1-${SWIFTPOS_LOCATION_MAX})`,
    }
  }
  const parsed = parseLocationValues(raw)
  if (parsed.invalid.length > 0) {
    return {
      ok: false,
      error: `INVALID LOCATION: ${parsed.invalid.join(', ')} — USE A LOCATION NUMBER (1-${SWIFTPOS_LOCATION_MAX})`,
    }
  }
  if (parsed.ids.length > SWIFTPOS_LOCATION_FILTER_MAX) {
    return {
      ok: false,
      error: `TOO MANY LOCATIONS SELECTED (${parsed.ids.length}) — MAX ${SWIFTPOS_LOCATION_FILTER_MAX}`,
    }
  }
  return { ok: true, locations: parsed.ids }
}

/**
 * Canonical SwiftPOS location key: numeric ids collapse leading zeros
 * (`"01"` → `"1"`), non-numeric labels are trimmed + uppercased, blank → `''`.
 * Shared by the dashboard filter, clock ownership (#483) and master groups.
 */
export function numericLocationKey(raw: unknown): string {
  const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw).trim() : ''
  if (!text) return ''
  if (!/^\d+$/.test(text)) return text.toUpperCase()
  const value = Number(text)
  return Number.isSafeInteger(value) ? String(value) : text
}

/**
 * Normalise a persisted list of SwiftPOS location ids (venue config). Only
 * whole numbers 1..32767 survive; deduped and sorted numerically as strings.
 */
export function normaliseLocationIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const ids = new Set<number>()
  for (const entry of raw) {
    if (typeof entry !== 'string' && typeof entry !== 'number') continue
    const text = String(entry).trim()
    if (!/^\d+$/.test(text)) continue
    const value = Number(text)
    if (!Number.isSafeInteger(value) || value < 1 || value > SWIFTPOS_LOCATION_MAX) continue
    ids.add(value)
  }
  return [...ids].sort((a, b) => a - b).map(String)
}

export type VenueLocationIdsParse =
  | { ok: true; ids: string[] }
  | { ok: false; error: string }

/**
 * Validate `swiftPosLocationIds` on `PUT /api/admin/venues/[id]`: an array of
 * whole location numbers 1..32767 (numbers or numeric strings). Anything else
 * is a 422, never silently dropped.
 */
export function parseVenueLocationIdsInput(raw: unknown): VenueLocationIdsParse {
  if (!Array.isArray(raw)) {
    return { ok: false, error: 'SWIFT POS LOCATIONS MUST BE A LIST OF LOCATION NUMBERS' }
  }
  const invalid: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' && typeof entry !== 'number') {
      invalid.push(String(entry))
      continue
    }
    const text = String(entry).trim()
    const value = Number(text)
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < 1 || value > SWIFTPOS_LOCATION_MAX) {
      invalid.push(text || String(entry))
    }
  }
  if (invalid.length > 0) {
    return {
      ok: false,
      error: `INVALID SWIFT POS LOCATION: ${invalid.join(', ')} — USE A LOCATION NUMBER (1-${SWIFTPOS_LOCATION_MAX})`,
    }
  }
  return { ok: true, ids: normaliseLocationIdList(raw) }
}

/**
 * The venue's configured SwiftPOS location options in lookup order. Empty
 * configuration = every lookup location (legacy). Configured ids missing from
 * the cached lookups are still kept (name blank) so a saved selection is never
 * lost before the connection check refreshes the snapshot.
 */
export function selectVenueSwiftPosLocations(
  configuredIds: unknown,
  options: readonly SwiftPosLookupOption[],
): SwiftPosLookupOption[] {
  const configured = normaliseLocationIdList(configuredIds)
  if (configured.length === 0) return [...options]
  const wanted = new Set(configured)
  const matched: SwiftPosLookupOption[] = []
  const seen = new Set<string>()
  for (const option of options) {
    const key = numericLocationKey(option.id)
    if (!wanted.has(key)) continue
    if (seen.has(key)) continue
    seen.add(key)
    matched.push(option)
  }
  const missing = configured
    .filter((id) => !seen.has(id))
    .map((id) => ({ id, name: '' }))
  return [...matched, ...missing]
}

/** Human label for a location selection: `MAIN BAR + UPSTAIRS`, `ALL LOCATIONS`. */
export function describeLocationFilter(
  ids: readonly (string | number)[],
  options: readonly SwiftPosLookupOption[],
): string {
  const list = (Array.isArray(ids) ? ids : [])
    .map((value) => String(value ?? '').trim())
    .filter(Boolean)
  if (list.length === 0) return 'ALL LOCATIONS'
  return list
    .map((raw) => {
      const key = numericLocationKey(raw)
      const match = options.find(
        (option) =>
          numericLocationKey(option.id) === key || option.id.trim().toUpperCase() === raw.toUpperCase(),
      )
      const name = match?.name?.trim()
      return name || `LOCATION ${key || raw}`
    })
    .join(' + ')
}

/**
 * Union SwiftPOS location options across accessible venues (#494): deduped by
 * canonical location key in first-appearance order, with the first non-empty
 * label winning. Used by the shared dashboard filter under ALL VENUES.
 */
export function mergeSwiftPosLocationOptions(
  lists: readonly (readonly SwiftPosLookupOption[])[],
): SwiftPosLookupOption[] {
  const byKey = new Map<string, SwiftPosLookupOption>()
  for (const list of lists) {
    for (const option of list) {
      const id = typeof option.id === 'string' ? option.id.trim() : String(option.id ?? '').trim()
      if (!id) continue
      const key = numericLocationKey(id)
      if (!key) continue
      const name = typeof option.name === 'string' ? option.name.trim() : ''
      const existing = byKey.get(key)
      if (!existing) {
        byKey.set(key, { id, name })
        continue
      }
      if (!existing.name && name) existing.name = name
    }
  }
  return [...byKey.values()]
}

/** Normalise `appliedLocations` from a response payload into sorted unique ids. */
export function normaliseAppliedLocationIds(raw: unknown): number[] {
  if (!Array.isArray(raw)) return []
  const ids = new Set<number>()
  for (const entry of raw) {
    if (typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 1) {
      ids.add(entry)
      continue
    }
    if (typeof entry === 'string' && /^\d+$/.test(entry.trim())) {
      const value = Number(entry.trim())
      if (Number.isSafeInteger(value) && value >= 1 && value <= SWIFTPOS_LOCATION_MAX) ids.add(value)
    }
  }
  return [...ids].sort((a, b) => a - b)
}

/** Append repeated `location=` query params to a route URL (no-op when empty). */
export function appendLocationParams(
  path: string,
  locations: readonly (string | number)[],
): string {
  const ids = (locations ?? [])
    .map((value) => String(value ?? '').trim())
    .filter(Boolean)
  if (ids.length === 0) return path
  const separator = path.includes('?') ? '&' : '?'
  const query = ids.map((id) => `location=${encodeURIComponent(id)}`).join('&')
  return `${path}${separator}${query}`
}

export type SwiftPosLocationScopeSource = 'EXPLICIT' | 'CONFIGURED' | 'ALL'

/** Client-safe wire shape of the effective location scope (#552). */
export interface SwiftPosLocationScopeInfo {
  source: SwiftPosLocationScopeSource
  locations: number[]
}

/** Effective venue location scope for a dashboard/report sales read (#552). */
export interface SwiftPosLocationScope {
  /** EXPLICIT = query `location=` filter; CONFIGURED = venue config auto-applied; ALL = no scope. */
  source: SwiftPosLocationScopeSource
  /** Locations to fan out over (empty = one unfiltered all-location vendor call). */
  locations: number[]
  /**
   * True when configured locations exist and exclude at least one cached lookup
   * location (unknown cached lookups count as excluding).
   */
  hasUnscopedConfiguredLocations: boolean
}

/**
 * Resolve the effective location scope for a sales read (#552): explicit
 * `location=` query filters always win; otherwise a non-empty configured venue
 * location list auto-scopes the read when it excludes at least one cached
 * lookup location (unknown lookups count as excluding). Empty configuration, or
 * a configured list covering every cached lookup, keeps the legacy single
 * unfiltered all-location read.
 */
export function resolveSwiftPosLocationScope(input: {
  appliedLocations?: readonly number[] | null
  configuredIds?: unknown
  lookupLocations?: readonly { id: string }[] | null
}): SwiftPosLocationScope {
  const applied = normaliseAppliedLocationIds(input.appliedLocations ?? [])
  const configured = normaliseLocationIdList(input.configuredIds)
  const lookups = input.lookupLocations ?? []
  const configuredSet = new Set(configured)
  const hasUnscopedConfiguredLocations =
    configured.length > 0 &&
    (lookups.length === 0 ||
      lookups.some((option) => !configuredSet.has(numericLocationKey(option.id))))
  if (applied.length > 0) {
    return { source: 'EXPLICIT', locations: applied, hasUnscopedConfiguredLocations }
  }
  if (hasUnscopedConfiguredLocations) {
    return {
      source: 'CONFIGURED',
      locations: configured.map((id) => Number(id)),
      hasUnscopedConfiguredLocations,
    }
  }
  return { source: 'ALL', locations: [], hasUnscopedConfiguredLocations }
}

export interface LocationScopedGroupedSales {
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  truncated: boolean
  partial: boolean
  complete: boolean
}

/**
 * Restrict unfiltered location-grouped sales rows to the venue's configured
 * locations (#443). Empty configured ids = all lookup locations (unchanged):
 * rows, vendor totals and flags are returned untouched. With configured ids,
 * rows for any other location are dropped and totals are recomputed from the
 * kept rows — the vendor all-location totals include out-of-config locations,
 * so they must not be shown as the configured venue total. A truncated vendor
 * row page makes the configured subset partial/incomplete.
 */
export function restrictGroupedSalesToLocations(
  report: {
    rows: readonly SwiftPosGroupedSalesRow[]
    totals: SwiftPosGroupedSalesTotals
    truncated: boolean
    partial: boolean
    complete: boolean
  },
  configuredIds: readonly (string | number)[],
): LocationScopedGroupedSales {
  const configured = normaliseLocationIdList(configuredIds)
  if (configured.length === 0) {
    return {
      rows: [...report.rows],
      totals: report.totals,
      truncated: report.truncated,
      partial: report.partial,
      complete: report.complete,
    }
  }
  const wanted = new Set(configured)
  const rows = report.rows.filter((row) => wanted.has(numericLocationKey(row.key)))
  const partial = report.partial || report.truncated
  return {
    rows,
    totals: sumGroupedSalesRows(rows),
    truncated: report.truncated,
    partial,
    complete: report.complete && !partial && !report.truncated,
  }
}

// ── Per-location fan-out merge helpers ───────────────────────────────────────

export type LocationCallFailureKind = 'AUTH_FAILED' | 'UNAVAILABLE' | 'CONTRACT'

export interface LocationCallFailure {
  ok: false
  kind: LocationCallFailureKind
  status: number
  body: Record<string, unknown>
}

function isAuthFailure(result: { ok: boolean; kind?: string }): boolean {
  return !result.ok && result.kind === 'AUTH_FAILED'
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

export interface GroupedSalesCallSuccess {
  ok: true
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  /** Vendor totals vs row sums (optional for older callers). */
  totalsSource?: 'VENDOR' | 'ROWS'
  /** Additive header residual (#84), when this call supplied one. */
  adjustments?: SwiftPosGroupedSalesAdjustments | null
  /** Additive applied-discount breakdown (#671), when this call supplied one. */
  discounts?: SwiftPosSalesDiscount[] | null
  /** Additive promotion-pricing estimate (#671), when this call supplied one. */
  promotionPricing?: SwiftPosPromotionPricing | null
  /** Vendor echoed `attribution: "mastergroup"` on this call (#552). */
  attributionApplied?: boolean
  truncated: boolean
  partial: boolean
  complete: boolean
  durationMs: number
}

export type GroupedSalesCallResult = GroupedSalesCallSuccess | LocationCallFailure

export interface MergedGroupedSales {
  ok: true
  rows: SwiftPosGroupedSalesRow[]
  totals: SwiftPosGroupedSalesTotals
  totalsSource: 'VENDOR' | 'ROWS'
  adjustments: SwiftPosGroupedSalesAdjustments | null
  /** Additive applied-discount breakdown (#671); null when absent on any call. */
  discounts: SwiftPosSalesDiscount[] | null
  /** Additive promotion-pricing estimate (#671); null when every call omitted it. */
  promotionPricing: SwiftPosPromotionPricing | null
  /** True only when every successful call echoed `attribution: "mastergroup"` (#552). */
  attributionApplied: boolean
  truncated: boolean
  partial: boolean
  complete: boolean
  durationMs: number
  calls: number
}

/**
 * Merge per-location grouped-sales calls (location or hour grouping). Rows
 * with the same key are summed (hour buckets across locations; duplicate
 * location rows), totals are summed across the successful calls with the
 * average recomputed as gross ÷ receipts. One failed call marks the merged
 * result partial/incomplete; an auth failure is global and fails the merge.
 */
export function mergeGroupedSalesCalls(
  results: readonly GroupedSalesCallResult[],
): MergedGroupedSales | LocationCallFailure {
  if (results.length === 0) {
    return {
      ok: false,
      kind: 'UNAVAILABLE',
      status: 502,
      body: { error: 'NO SWIFTPOS LOCATION SELECTED' },
    }
  }
  const authFailure = results.find(isAuthFailure)
  if (authFailure) return authFailure as LocationCallFailure
  const successes = results.filter((result): result is GroupedSalesCallSuccess => result.ok)
  if (successes.length === 0) {
    const first = results[0]
    return first.ok
      ? { ok: false, kind: 'UNAVAILABLE', status: 502, body: { error: 'NO SWIFTPOS LOCATION SELECTED' } }
      : first
  }

  const byKey = new Map<string, SwiftPosGroupedSalesRow>()
  for (const success of successes) {
    for (const row of success.rows ?? []) {
      const key = row.key
      const existing = byKey.get(key)
      if (!existing) {
        byKey.set(key, { ...row })
        continue
      }
      const gross = round2(existing.gross + row.gross)
      const net = round2(existing.net + row.net)
      const gst = round2(existing.gst + row.gst)
      const receipts = round2(existing.receipts + row.receipts)
      const qty = round2(existing.qty + row.qty)
      byKey.set(key, {
        ...existing,
        label: existing.label || row.label,
        gross,
        net,
        gst,
        receipts,
        qty,
        avg: receipts > 0 ? round2(gross / receipts) : null,
      })
    }
  }
  const rows = [...byKey.values()]
  if (rows.every((row) => /^\d+$/.test(row.key))) {
    rows.sort((a, b) => Number(a.key) - Number(b.key))
  }

  let gross = 0
  let net = 0
  let gst = 0
  let receipts = 0
  let qty = 0
  for (const success of successes) {
    gross += success.totals.gross
    net += success.totals.net
    gst += success.totals.gst
    receipts += success.totals.receipts
    qty += success.totals.qty
  }
  gross = round2(gross)
  net = round2(net)
  gst = round2(gst)
  receipts = round2(receipts)
  qty = round2(qty)
  const totals: SwiftPosGroupedSalesTotals = {
    gross,
    net,
    gst,
    receipts,
    qty,
    avg: receipts > 0 ? round2(gross / receipts) : null,
  }

  const attributionApplied = successes.every(
    (success) => success.attributionApplied === true,
  )
  // Adjustments are envelope-level header residuals: sum them only when every
  // successful call supplied one (an older build or a line-filtered call makes
  // the merged residual unknown → null, never invented). Attributed-location
  // mode cannot split the header residual by master group (#92) → null.
  const adjustments = attributionApplied
    ? null
    : successes.every((success) => success.adjustments != null)
      ? sumGroupedSalesAdjustments(successes.map((success) => success.adjustments))
      : null
  const discounts = sumGroupedSalesDiscounts(successes.map((success) => success.discounts))
  const promotionPricing = sumGroupedPromotionPricing(
    successes.map((success) => success.promotionPricing),
  )
  const totalsSource: 'VENDOR' | 'ROWS' = successes.some(
    (success) => success.totalsSource === 'ROWS',
  )
    ? 'ROWS'
    : 'VENDOR'
  const failed = results.length - successes.length
  const truncated = successes.some((success) => success.truncated)
  const partial = failed > 0 || successes.some((success) => success.partial)
  const complete =
    failed === 0 &&
    !partial &&
    !truncated &&
    successes.every((success) => success.complete)
  return {
    ok: true,
    rows,
    totals,
    totalsSource,
    adjustments,
    discounts,
    promotionPricing,
    attributionApplied,
    truncated,
    partial,
    complete,
    durationMs: Math.max(...successes.map((success) => success.durationMs || 0)),
    calls: results.length,
  }
}

export interface ClerkSalesCallSuccess {
  ok: true
  rows: SwiftPosClerkSale[]
  totals: SwiftPosClerkSalesTotals | null
  truncated: boolean
}

export type ClerkSalesCallResult = ClerkSalesCallSuccess | LocationCallFailure

export interface MergedClerkSales {
  ok: true
  rows: SwiftPosClerkSale[]
  totals: SwiftPosClerkSalesTotals | null
  truncated: boolean
  partial: boolean
  complete: boolean
  calls: number
}

/**
 * Merge per-location clerk-sales calls: rows are summed by clerk id
 * (case-insensitive), totals sum when every successful call supplied vendor
 * totals (else null so the caller falls back to summing rows). A failed call
 * marks the merge partial; an auth failure fails the whole merge.
 */
export function mergeClerkSalesCalls(
  results: readonly ClerkSalesCallResult[],
): MergedClerkSales | LocationCallFailure {
  if (results.length === 0) {
    return {
      ok: false,
      kind: 'UNAVAILABLE',
      status: 502,
      body: { error: 'NO SWIFTPOS LOCATION SELECTED' },
    }
  }
  const authFailure = results.find(isAuthFailure)
  if (authFailure) return authFailure as LocationCallFailure
  const successes = results.filter((result): result is ClerkSalesCallSuccess => result.ok)
  if (successes.length === 0) {
    const first = results[0]
    return first.ok
      ? { ok: false, kind: 'UNAVAILABLE', status: 502, body: { error: 'NO SWIFTPOS LOCATION SELECTED' } }
      : first
  }

  const byClerk = new Map<string, SwiftPosClerkSale>()
  const order: string[] = []
  for (const success of successes) {
    for (const row of success.rows ?? []) {
      const clerkId = String(row.clerkId ?? '').trim()
      if (!clerkId) continue
      const key = clerkId.toUpperCase()
      const existing = byClerk.get(key)
      if (!existing) {
        byClerk.set(key, {
          clerkId,
          label: row.label ?? '',
          gross: row.gross,
          net: row.net,
          receipts: row.receipts,
        })
        order.push(key)
        continue
      }
      existing.gross = round2(existing.gross + row.gross)
      existing.net = round2(existing.net + row.net)
      existing.receipts += row.receipts
      if (!existing.label && row.label) existing.label = row.label
    }
  }
  const rows = order.map((key) => byClerk.get(key)).filter((row): row is SwiftPosClerkSale => Boolean(row))

  let totals: SwiftPosClerkSalesTotals | null = null
  if (successes.every((success) => success.totals !== null)) {
    let gross = 0
    let net = 0
    let receipts = 0
    for (const success of successes) {
      const t = success.totals as SwiftPosClerkSalesTotals
      gross += t.gross
      net += t.net
      receipts += t.receipts
    }
    totals = { gross: round2(gross), net: round2(net), receipts }
  }

  const failed = results.length - successes.length
  const truncated = successes.some((success) => success.truncated)
  const partial = failed > 0
  return {
    ok: true,
    rows,
    totals,
    truncated,
    partial,
    complete: failed === 0 && !partial && !truncated,
    calls: results.length,
  }
}

export interface CoversCallSuccess {
  ok: true
  totals: Pick<
    CoversRow,
    'adultCovers' | 'childCovers' | 'covers' | 'receipts' | 'gross'
  >
  truncated: boolean
}

export type CoversCallResult = CoversCallSuccess | LocationCallFailure

export interface MergedCoversTotals {
  ok: true
  totals: CoversRow
  truncated: boolean
  partial: boolean
  complete: boolean
  calls: number
}

/**
 * Merge per-location covers totals: covers/receipts/gross/child/adult are
 * summed and the ratios are recomputed (null at a zero denominator). A failed
 * call marks the merge partial/incomplete; an auth failure fails the merge.
 */
export function mergeCoversCalls(
  results: readonly CoversCallResult[],
): MergedCoversTotals | LocationCallFailure {
  if (results.length === 0) {
    return {
      ok: false,
      kind: 'UNAVAILABLE',
      status: 502,
      body: { error: 'NO SWIFTPOS LOCATION SELECTED' },
    }
  }
  const authFailure = results.find(isAuthFailure)
  if (authFailure) return authFailure as LocationCallFailure
  const successes = results.filter((result): result is CoversCallSuccess => result.ok)
  if (successes.length === 0) {
    const first = results[0]
    return first.ok
      ? { ok: false, kind: 'UNAVAILABLE', status: 502, body: { error: 'NO SWIFTPOS LOCATION SELECTED' } }
      : first
  }

  let adultCovers = 0
  let childCovers = 0
  let covers = 0
  let receipts = 0
  let gross = 0
  for (const success of successes) {
    adultCovers += success.totals.adultCovers
    childCovers += success.totals.childCovers
    covers += success.totals.covers
    receipts += success.totals.receipts
    gross += success.totals.gross
  }
  adultCovers = round2(adultCovers)
  childCovers = round2(childCovers)
  covers = round2(covers)
  receipts = round2(receipts)
  gross = round2(gross)
  const totals: CoversRow = {
    key: 'TOTAL',
    label: 'Total',
    adultCovers,
    childCovers,
    covers,
    receipts,
    coversPerReceipt: receipts > 0 ? round2(covers / receipts) : null,
    gross,
    avgSpendPerCover: covers > 0 ? round2(gross / covers) : null,
  }

  const failed = results.length - successes.length
  const truncated = successes.some((success) => success.truncated)
  const partial = failed > 0
  return {
    ok: true,
    totals,
    truncated,
    partial,
    complete: failed === 0 && !partial && !truncated,
    calls: results.length,
  }
}

// ── Post-cache local filters ─────────────────────────────────────────────────

export interface LocationTaggedClock {
  location?: string | null
  locationName?: string | null
}

export interface ClockLocationFilterResult<T> {
  clocks: T[]
  /** Clocks kept with no usable location tag (shown with a note, never dropped). */
  untagged: number
  dropped: number
}

/**
 * Filter SwiftPOS clock rows to the selected locations. The vendor timeclock
 * `location` is a string that may be a Location_Number or a name; match it (or
 * `locationName`) against the selected ids and their cached labels. A clock
 * with NO location tag at all — or a name-only clock when the selected options
 * carry no labels to compare — is kept and counted as untagged rather than
 * silently dropped; a clock tagged to another known location is dropped.
 */
export function filterSwiftPosClocksByLocations<T extends LocationTaggedClock>(
  clocks: readonly T[],
  selectedLocations: readonly (string | number)[],
  options: readonly SwiftPosLookupOption[],
): ClockLocationFilterResult<T> {
  const selected = (selectedLocations ?? [])
    .map((value) => String(value ?? '').trim())
    .filter(Boolean)
  if (selected.length === 0) return { clocks: [...clocks], untagged: 0, dropped: 0 }

  const selectedKeys = new Set(selected.map((id) => numericLocationKey(id)))
  const selectedRaw = new Set(selected.map((id) => id.toUpperCase()))
  const selectedNames = new Set<string>()
  for (const id of selected) {
    const key = numericLocationKey(id)
    for (const option of options ?? []) {
      if (numericLocationKey(option.id) !== key) continue
      const name = option.name?.trim().toUpperCase()
      if (name) selectedNames.add(name)
    }
  }

  const kept: T[] = []
  let untagged = 0
  let dropped = 0
  for (const clock of clocks) {
    const rawLocation = String(clock.location ?? '').trim()
    const rawName = String(clock.locationName ?? '').trim()
    if (!rawLocation && !rawName) {
      kept.push(clock)
      untagged += 1
      continue
    }
    const locationKey = numericLocationKey(rawLocation)
    if (
      rawLocation &&
      (selectedKeys.has(locationKey) || selectedRaw.has(rawLocation.toUpperCase()))
    ) {
      kept.push(clock)
      continue
    }
    if (
      rawLocation &&
      selectedNames.size > 0 &&
      selectedNames.has(rawLocation.toUpperCase())
    ) {
      kept.push(clock)
      continue
    }
    if (rawName && selectedNames.size > 0 && selectedNames.has(rawName.toUpperCase())) {
      kept.push(clock)
      continue
    }
    // A name-only clock cannot be verified when no selected option carries a
    // label — keep it visible with the untagged note rather than guessing.
    if (rawName && !rawLocation && selectedNames.size === 0) {
      kept.push(clock)
      untagged += 1
      continue
    }
    dropped += 1
  }
  return { clocks: kept, untagged, dropped }
}

/**
 * Filter paid / straight dockets to the selected locations using the receipt's
 * `locationNumber` (`Receipt.LocationNumber`). Open-table dockets carry no
 * location today (SwiftDOSnet#82) and are not passed through this filter.
 */
export function filterDocketsByLocations<T extends { locationNumber?: number | null }>(
  dockets: readonly T[],
  locations: readonly number[],
): T[] {
  if (locations.length === 0) return [...dockets]
  const wanted = new Set(locations)
  return dockets.filter(
    (docket) => typeof docket.locationNumber === 'number' && wanted.has(docket.locationNumber),
  )
}
