// Shared pure scaffolding for the ALL VENUES dashboard breakdown (#494).
//
// Prisma-free and client-safe: status, freshness and combined-total rules are
// shared by the per-venue route payloads and the four dashboard widgets so the
// totals and badges cannot drift. Server-only helpers live in
// `lib/dashboard-all-venues.server.ts`.

import { SWIFTPOS_DEFAULT_REFRESH_MINUTES } from './dashboard-refresh'
import type { SwiftPosGroupedSalesTotals } from './swiftpos-grouped'

/** Additive top-level state used by the ALL VENUES dashboard payloads (#494). */
export const ALL_VENUES_STATE = 'ALL_VENUES' as const

export type AllVenuesStatus = 'COMPLETE' | 'PARTIAL' | 'TRUNCATED'

/** Per-venue non-OK row states in an ALL VENUES payload. */
export type AllVenuesErrorState = 'NO_ACCESS' | 'NOT_CONFIGURED' | 'AUTH_FAILED' | 'ERROR'

export interface AllVenuesErrorRow {
  state: AllVenuesErrorState
  venueId: string
  venueName: string
  sharedFrom: string | null
  error: string | null
}

export interface AllVenuesRowMetric {
  state: string
  complete?: boolean
  partial?: boolean
  truncated?: boolean
}

export function isAllVenuesErrorState(value: string): value is AllVenuesErrorState {
  return (
    value === 'NO_ACCESS' ||
    value === 'NOT_CONFIGURED' ||
    value === 'AUTH_FAILED' ||
    value === 'ERROR'
  )
}

/** Trimmed shared-source venue name, or null when the venue owns its connection. */
export function normaliseSharedFrom(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/**
 * Whether a venue row contributes to a combined grand total: only a successful
 * (OK) venue that is not a shared-SwiftPOS receiver. A receiver's vendor numbers
 * belong to its source venue, so adding both would double-count until location
 * ownership exists (#482/#483).
 */
export function rowIncludedInTotal(row: {
  state?: string
  sharedFrom?: string | null
}): boolean {
  return row.state === 'OK' && normaliseSharedFrom(row.sharedFrom) === null
}

/** A venue row is incomplete when it failed/denied, partial, truncated or not complete. */
export function venueRowIncomplete(row: AllVenuesRowMetric): boolean {
  if (row.state !== 'OK') return true
  if (row.complete === false) return true
  if (row.partial === true) return true
  if (row.truncated === true) return true
  return false
}

export function allVenuesPartial(rows: readonly AllVenuesRowMetric[]): boolean {
  return rows.some(venueRowIncomplete)
}

export function allVenuesTruncated(rows: readonly AllVenuesRowMetric[]): boolean {
  return rows.some((row) => row.state === 'OK' && row.truncated === true)
}

export function allVenuesComplete(rows: readonly AllVenuesRowMetric[]): boolean {
  return !allVenuesPartial(rows)
}

/** Freshness badge for the combined view: TRUNCATED wins over PARTIAL. */
export function aggregateStatus(rows: readonly AllVenuesRowMetric[]): AllVenuesStatus {
  if (allVenuesTruncated(rows)) return 'TRUNCATED'
  if (allVenuesPartial(rows)) return 'PARTIAL'
  return 'COMPLETE'
}

/** Count of venue rows that are not complete — drives the PARTIAL TOTAL label. */
export function unavailableVenueCount(rows: readonly AllVenuesRowMetric[]): number {
  return rows.filter(venueRowIncomplete).length
}

/** `PARTIAL TOTAL — n VENUE(S) UNAVAILABLE`, or null when every venue is complete. */
export function allVenuesTotalNote(rows: readonly AllVenuesRowMetric[]): string | null {
  const count = unavailableVenueCount(rows)
  if (count <= 0) return null
  return `PARTIAL TOTAL — ${count} VENUE${count === 1 ? '' : 'S'} UNAVAILABLE`
}

/** Oldest valid `fetchedAt` across the rows (ISO), or null when none carry one. */
export function oldestFetchedAt(
  rows: readonly { fetchedAt?: string | null }[],
): string | null {
  let oldestMs: number | null = null
  for (const row of rows) {
    if (typeof row.fetchedAt !== 'string' || !row.fetchedAt.trim()) continue
    const ms = Date.parse(row.fetchedAt)
    if (!Number.isFinite(ms)) continue
    if (oldestMs === null || ms < oldestMs) oldestMs = ms
  }
  return oldestMs === null ? null : new Date(oldestMs).toISOString()
}

/** Smallest positive refresh cadence across rows, falling back to the 5-minute default. */
export function smallestRefreshMinutes(
  rows: readonly { refreshMinutes?: number | null }[],
): number {
  let smallest: number | null = null
  for (const row of rows) {
    const value = row.refreshMinutes
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) continue
    const minutes = Math.max(1, Math.round(value))
    if (smallest === null || minutes < smallest) smallest = minutes
  }
  return smallest ?? SWIFTPOS_DEFAULT_REFRESH_MINUTES
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(value * 100) / 100
}

/** Sum grouped sales totals across venues; average is recomputed as gross ÷ receipts. */
export function sumGroupedTotals(
  totals: readonly SwiftPosGroupedSalesTotals[],
): SwiftPosGroupedSalesTotals {
  let gross = 0
  let net = 0
  let gst = 0
  let receipts = 0
  let qty = 0
  for (const entry of totals) {
    gross += entry.gross
    net += entry.net
    gst += entry.gst
    receipts += entry.receipts
    qty += entry.qty
  }
  gross = round2(gross)
  net = round2(net)
  gst = round2(gst)
  receipts = round2(receipts)
  qty = round2(qty)
  return {
    gross,
    net,
    gst,
    receipts,
    qty,
    avg: receipts > 0 ? round2(gross / receipts) : null,
  }
}
