// Client-safe parsing/classification for the existing
// `GET /api/admin/swiftpos/dockets` dashboard response (#372). The route proxies
// the vendor call server-side, so no token ever reaches this payload.

import { parseKitchenDockets, type KitchenDocket } from './swiftpos-dockets'
import { normaliseAppliedLocationIds } from './swiftpos-location-filter'
import {
  normaliseDocketPrintGroupOptions,
  type DocketPrintGroupOption,
} from './docket-print-groups'

export interface DocketsFeed {
  /** Consumer venue id (#630) — keys the per-device print-group selection. */
  venueId?: string
  venueName: string
  minutes: number
  from: string | null
  to: string | null
  generatedAt: string
  /** Vendor read time from #312 (falls back to `generatedAt`). */
  fetchedAt?: string | null
  /** Venue docket refresh setting (5–60 s); not used by the 60 s coordinator. */
  refreshSeconds?: number | null
  /** True when the route answered from its short vendor cache. */
  cached?: boolean
  dockets: KitchenDocket[]
  /** Additive HOSPO print groups for the dashboard widget scope (#630). */
  printGroups: DocketPrintGroupOption[]
  /** Sorted SwiftPOS Location_Number ids applied by the server (#443); empty = all. */
  appliedLocations?: number[]
  /** Visible note when open dockets are not filtered by the location selection (#443). */
  openDocketsNote?: string | null
  /** Sanitised #312 freshness marker (`DocketFreshness`), when present. */
  freshness?: unknown
}

export type DocketsFeedResult =
  | { status: 'OK'; feed: DocketsFeed }
  | { status: 'NO_ACCESS' }
  | { status: 'NOT_CONNECTED'; message: string }
  | { status: 'IDENTITY_BLOCKED'; message: string }
  | { status: 'ERROR'; message: string; authFailed: boolean; paused?: boolean }

/** Shown when polling is paused after a vendor auth failure until manual refresh. */
export const DOCKETS_AUTH_PAUSED_MESSAGE =
  'AUTO-REFRESH PAUSED — AUTH FAILED. FIX THE TOKEN IN SETTINGS → SWIFT POS, THEN REFRESH.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return ''
}

function errorMessage(body: unknown, fallback: string): string {
  if (!isRecord(body)) return fallback
  const value = body.error
  return typeof value === 'string' && value.trim() ? value.trim() : fallback
}

function freshnessFrom(o: Record<string, unknown>): unknown {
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
 * Classify an HTTP response from `/api/admin/swiftpos/dockets`:
 * 200 OK (malformed payloads degrade to an empty feed), 401/403 NO_ACCESS,
 * 400 NOT_CONNECTED, 409 IDENTITY_BLOCKED, everything else ERROR (preserving
 * the route's `authFailed` flag so polling can pause).
 */
export function parseDocketsResponse(status: number, body: unknown): DocketsFeedResult {
  if (status === 200) {
    const o = isRecord(body) ? body : {}
    const freshness = freshnessFrom(o)
    const minutes =
      typeof o.minutes === 'number' && Number.isFinite(o.minutes) ? o.minutes : 60
    const generatedAt =
      typeof o.generatedAt === 'string'
        ? o.generatedAt
        : typeof o.fetchedAt === 'string'
          ? o.fetchedAt
          : ''
    const fetchedAt =
      typeof o.fetchedAt === 'string' && o.fetchedAt.trim()
        ? o.fetchedAt
        : generatedAt || null
    const appliedLocations = normaliseAppliedLocationIds(o.appliedLocations)
    const venueId = text(o.venueId)
    const feed: DocketsFeed = {
      ...(venueId ? { venueId } : {}),
      venueName: text(o.venueName),
      minutes,
      from: typeof o.from === 'string' && o.from.trim() ? o.from : null,
      to: typeof o.to === 'string' && o.to.trim() ? o.to : null,
      generatedAt,
      fetchedAt,
      refreshSeconds:
        typeof o.refreshSeconds === 'number' && Number.isFinite(o.refreshSeconds)
          ? o.refreshSeconds
          : null,
      cached: o.cached === true,
      dockets: parseKitchenDockets(o.dockets),
      printGroups: normaliseDocketPrintGroupOptions(o.printGroups),
      ...(appliedLocations.length > 0 ? { appliedLocations } : {}),
      ...(typeof o.openDocketsNote === 'string' && o.openDocketsNote.trim()
        ? { openDocketsNote: o.openDocketsNote.trim() }
        : o.openDocketsNote === null
          ? { openDocketsNote: null }
          : {}),
      ...(freshness !== undefined ? { freshness } : {}),
    }
    return { status: 'OK', feed }
  }
  if (status === 401 || status === 403) return { status: 'NO_ACCESS' }
  if (status === 400) {
    return {
      status: 'NOT_CONNECTED',
      message: errorMessage(
        body,
        'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS',
      ),
    }
  }
  if (status === 409) {
    return {
      status: 'IDENTITY_BLOCKED',
      message: errorMessage(body, 'SWIFT POS IDENTITY BLOCKED'),
    }
  }
  return {
    status: 'ERROR',
    message: errorMessage(body, 'COULD NOT LOAD KITCHEN DOCKETS'),
    authFailed: isRecord(body) && body.authFailed === true,
  }
}
