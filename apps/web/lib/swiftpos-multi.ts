// Multi-location SwiftPOS sales reports (PR 3 of #221).
//
// SwiftDOSnet takes ONE `location` and ONE `terminal` per request, so a combined
// report is the cartesian product of the selected values — capped at 16 calls,
// fetched with a bounded concurrency of 4 and merged by uppercased
// `inventoryCode`. A failed combination is reported (never silently folded into
// a "complete" total); a wide range or a truncated page marks the report
// incomplete.
//
// `location` values are SwiftPOS `Location_Number`s (a short), not names — the
// labels come from `GET /api/lookups` (see `lib/swiftpos-connection.ts`).
//
// Pure (no DB, no network) and client-safe: the admin UI uses the same plan
// builder to count combinations before it runs. See SOP-SWIFTPOS.md.

import type { SwiftPosSale } from './swiftpos'
import { EMPTY_LOOKUP_OPTIONS, type SwiftPosLookupOptions } from './swiftpos-connection'

/** Hard cap on location × terminal combinations in one report. */
export const SWIFTPOS_MAX_REPORT_CALLS = 16
/** Bounded concurrency for the fan-out — never hammer the POS. */
export const SWIFTPOS_REPORT_CONCURRENCY = 4
/**
 * Whether the vendor accepts a repeatable `location` parameter on one call
 * (`?location=1&location=2`). The v1 contract takes ONE location per call, so
 * this is false: a report is one call per combination. When SwiftDOSnet ships
 * the repeatable parameter, flip it here — the route and the Settings picker
 * both read this constant, so the plan collapses to one call per terminal with
 * no other change.
 */
export const SWIFTPOS_REPEATABLE_LOCATION = false

/** SwiftPOS `Location_Number` is a `short`; `terminal` is an int. */
const MAX_LOCATION_NUMBER = 32767
const MAX_TERMINAL_NUMBER = 2147483647

export interface ParsedReportIds {
  /** Valid, de-duplicated, ascending ids. */
  ids: number[]
  /** The raw values that were not positive whole numbers. */
  invalid: string[]
}

function parseIdList(values: readonly string[] | null | undefined, max: number): ParsedReportIds {
  const ids = new Set<number>()
  const invalid: string[] = []
  for (const raw of values ?? []) {
    // A repeatable query param is the normal form; commas are accepted too.
    for (const part of String(raw).split(',')) {
      const text = part.trim()
      if (!text) continue
      const value = Number(text)
      if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < 1 || value > max) {
        invalid.push(text)
        continue
      }
      ids.add(value)
    }
  }
  return { ids: [...ids].sort((a, b) => a - b), invalid }
}

/** Parse the repeatable `location` query values (`Location_Number`s). */
export function parseLocationValues(values: readonly string[] | null | undefined): ParsedReportIds {
  return parseIdList(values, MAX_LOCATION_NUMBER)
}

/** Parse the repeatable `terminal` query values. */
export function parseTerminalValues(values: readonly string[] | null | undefined): ParsedReportIds {
  return parseIdList(values, MAX_TERMINAL_NUMBER)
}

/** One vendor call: at most one location and one terminal (null = all). */
export interface SwiftPosReportTarget {
  location: number | null
  terminal: number | null
  /**
   * Set only when the vendor accepts a repeatable `location` parameter. The
   * route keeps this off today; turning it on collapses the N-call merge into
   * one call per terminal with every location — no UI change, because the
   * picker sends the same ids.
   */
  locations?: number[]
}

export type SwiftPosReportPlan =
  | { ok: true; targets: SwiftPosReportTarget[] }
  | { ok: false; error: string; combinations: number }

export interface SwiftPosReportPlanOptions {
  /** Future vendor support for `?location=1&location=2` on a single call. */
  repeatableLocation?: boolean
}

/**
 * The request plan for a report. No filter is ONE call with neither value
 * (`ALL`). Over `SWIFTPOS_MAX_REPORT_CALLS` is a 422, never a silent truncation
 * of the selection — a dropped location would make the total lie.
 */
export function buildSalesReportPlan(
  locations: readonly number[],
  terminals: readonly number[],
  options: SwiftPosReportPlanOptions = {},
): SwiftPosReportPlan {
  const capError = (combinations: number): SwiftPosReportPlan => ({
    ok: false,
    combinations,
    error: `TOO MANY LOCATION/TERMINAL COMBINATIONS (${combinations}) — NARROW THE FILTERS (MAX ${SWIFTPOS_MAX_REPORT_CALLS})`,
  })

  if (locations.length === 0 && terminals.length === 0) {
    return { ok: true, targets: [{ location: null, terminal: null }] }
  }

  // The repeatable-location bypass: one call per terminal (or a single call when
  // there is no terminal filter), each carrying every location.
  if (options.repeatableLocation && locations.length > 0) {
    const picked = [...locations]
    if (terminals.length === 0) {
      return { ok: true, targets: [{ location: null, terminal: null, locations: picked }] }
    }
    if (terminals.length > SWIFTPOS_MAX_REPORT_CALLS) return capError(terminals.length)
    return {
      ok: true,
      targets: terminals.map((terminal) => ({ location: null, terminal, locations: picked })),
    }
  }

  const locationAxis: (number | null)[] = locations.length > 0 ? [...locations] : [null]
  const terminalAxis: (number | null)[] = terminals.length > 0 ? [...terminals] : [null]
  // Refuse BEFORE materialising the cartesian product — a huge selection must
  // fail fast, not allocate thousands of targets to reject them.
  const combinations = locationAxis.length * terminalAxis.length
  if (combinations > SWIFTPOS_MAX_REPORT_CALLS) return capError(combinations)

  const targets: SwiftPosReportTarget[] = []
  for (const location of locationAxis) {
    for (const terminal of terminalAxis) targets.push({ location, terminal })
  }
  return { ok: true, targets }
}

/**
 * Run `fn` over `items` with at most `limit` in flight, preserving input order.
 * On the first rejection no further work starts; in-flight calls settle, then
 * the error is rethrown. Used for the report fan-out so 16 combinations never
 * arrive at the POS at once.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  if (items.length === 0) return results

  const workers = Math.min(Math.max(1, Math.floor(limit) || 1), items.length)
  const failures: unknown[] = []
  let next = 0

  async function worker(): Promise<void> {
    for (;;) {
      if (failures.length > 0) return
      const index = next
      next += 1
      if (index >= items.length) return
      try {
        results[index] = await fn(items[index], index)
      } catch (error) {
        failures.push(error)
        return
      }
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()))
  if (failures.length > 0) throw failures[0]
  return results
}

/** One settled vendor call: `sales: null` means the call failed. */
export interface SwiftPosGroupOutcome {
  target: SwiftPosReportTarget
  sales: SwiftPosSale[] | null
  truncated?: boolean
  error?: string | null
}

export interface SwiftPosMergedGroup {
  /** `LOCATION — TERMINAL` for display (names when known, numbers otherwise). */
  label: string
  locationId: number | null
  locationName: string | null
  terminalId: number | null
  terminalName: string | null
  ok: boolean
  error: string | null
  truncated: boolean
  totalQty: number
  rowCount: number
  /** This call's own rows (empty when it failed). */
  sales: SwiftPosSale[]
}

export interface SwiftPosMergedReport {
  /** Successful groups merged by uppercased `inventoryCode` (qty/gross/net summed). */
  sales: SwiftPosSale[]
  groups: SwiftPosMergedGroup[]
  calls: number
  /** At least one combination failed. */
  partial: boolean
  /** At least one combination hit the vendor's row cap. */
  truncated: boolean
  /** True only when every call returned and none was truncated. */
  complete: boolean
}

function optionName(
  options: SwiftPosLookupOptions,
  kind: 'locations' | 'terminals',
  id: number | null,
): string | null {
  if (id == null) return null
  const match = options[kind].find(
    (o) => o.id === String(id) || (o.id !== '' && Number(o.id) === id),
  )
  return match?.name || null
}

/** `LOCATION — TERMINAL`, falling back to the numbers when labels are unknown. */
export function describeReportTarget(target: {
  locationId: number | null
  locationName: string | null
  terminalId: number | null
  terminalName: string | null
}): string {
  const location = target.locationName
    ? target.locationName
    : target.locationId == null
      ? 'ALL LOCATIONS'
      : `LOCATION ${target.locationId}`
  const terminal = target.terminalName
    ? target.terminalName
    : target.terminalId == null
      ? 'ALL TERMINALS'
      : `TERMINAL ${target.terminalId}`
  return `${location} — ${terminal}`
}

/**
 * Merge settled calls: rows are summed by uppercased `inventoryCode`, so the
 * same product sold at two locations becomes one line with the combined qty.
 * Failed calls contribute nothing and set `partial`, so the caller can never
 * mistake the totals for the whole picture.
 */
function saleMergeKey(sale: SwiftPosSale): string {
  const code = sale.inventoryCode.trim().toUpperCase()
  const hasLineContext =
    sale.instruction !== undefined ||
    !!sale.parentInventoryCode ||
    sale.parentLineCounter !== undefined
  if (!hasLineContext) return code
  return [
    code,
    sale.parentInventoryCode?.trim().toUpperCase() ?? '',
    sale.parentLineCounter ?? '',
    sale.instruction === undefined ? '' : sale.instruction ? '1' : '0',
  ].join('|')
}

export function mergeSalesReport(
  results: readonly SwiftPosGroupOutcome[],
  options: SwiftPosLookupOptions = EMPTY_LOOKUP_OPTIONS,
): SwiftPosMergedReport {
  const byCode = new Map<string, SwiftPosSale>()

  const groups: SwiftPosMergedGroup[] = results.map((result) => {
    const sales = result.sales ?? []
    const ok = result.sales !== null
    let totalQty = 0

    if (ok) {
      for (const sale of sales) {
        totalQty += sale.qty
        const key = saleMergeKey(sale)
        const existing = byCode.get(key)
        if (!existing) {
          byCode.set(key, { ...sale })
          continue
        }
        existing.qty += sale.qty
        existing.gross += sale.gross
        existing.net += sale.net
        if (!existing.label && sale.label) existing.label = sale.label
      }
    }

    const locationName = result.target.locations?.length
      ? result.target.locations
          .map((id) => optionName(options, 'locations', id) || `LOCATION ${id}`)
          .join(' + ')
      : optionName(options, 'locations', result.target.location)
    const terminalName = optionName(options, 'terminals', result.target.terminal)
    return {
      label: describeReportTarget({
        locationId: result.target.location,
        locationName,
        terminalId: result.target.terminal,
        terminalName,
      }),
      locationId: result.target.location,
      locationName,
      terminalId: result.target.terminal,
      terminalName,
      ok,
      error: ok ? null : result.error || 'REQUEST FAILED',
      truncated: ok && result.truncated === true,
      totalQty,
      rowCount: sales.length,
      sales,
    }
  })

  const partial = groups.some((group) => !group.ok)
  const truncated = groups.some((group) => group.truncated)

  return {
    sales: [...byCode.values()],
    groups,
    calls: results.length,
    partial,
    truncated,
    complete: !partial && !truncated,
  }
}
