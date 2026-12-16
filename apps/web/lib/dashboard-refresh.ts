// Pure refresh-planning helpers for the admin dashboard (#374).
//
// Prisma-free and client-safe: interval resolution/clamping, due-source
// selection, last-updated / refresh-failed captions, and the per-source
// success/failure state transitions. The scheduler hook and the server cache
// both lean on these rules so they cannot drift.

/** Local DB dashboard widgets poll about once a minute. */
export const LOCAL_REFRESH_INTERVAL_MS = 60_000

/** Planned SwiftPOS dashboard widgets default to 5 minutes (#315 owns the column). */
export const SWIFTPOS_DEFAULT_REFRESH_MINUTES = 5
export const SWIFTPOS_MIN_REFRESH_MINUTES = 1
export const SWIFTPOS_MAX_REFRESH_MINUTES = 60

export interface RefreshSource {
  key: string
  /** Poll cadence in ms; `null` = one-shot source (never polled). */
  intervalMs: number | null
}

/** Clamp a venue's SwiftPOS refresh minutes to the supported 1–60 range. */
export function clampSwiftPosRefreshMinutes(value: number | null | undefined): number {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return SWIFTPOS_DEFAULT_REFRESH_MINUTES
  }
  return Math.min(
    SWIFTPOS_MAX_REFRESH_MINUTES,
    Math.max(SWIFTPOS_MIN_REFRESH_MINUTES, Math.round(value)),
  )
}

/** SwiftPOS refresh cadence in ms (default 5 minutes, clamped to 1–60). */
export function swiftPosRefreshIntervalMs(minutes?: number | null): number {
  return clampSwiftPosRefreshMinutes(minutes) * 60_000
}

export type SwiftPosRefreshParseResult =
  | { ok: true; minutes: number }
  | { ok: false; error: string }

/**
 * Strict write validation for `Venue.swiftPosSalesRefreshMinutes` (#315):
 * null / undefined / blank fall back to the 5-minute default; a whole number
 * from 1 to 60 is accepted; anything else is an error so the route can 422.
 * Hand-edited stored values are clamped on read by `clampSwiftPosRefreshMinutes`.
 */
export function parseSwiftPosRefreshMinutes(value: unknown): SwiftPosRefreshParseResult {
  const error = `SALES REFRESH MUST BE A WHOLE NUMBER FROM ${SWIFTPOS_MIN_REFRESH_MINUTES} TO ${SWIFTPOS_MAX_REFRESH_MINUTES} MINUTES`
  if (value === null || value === undefined) {
    return { ok: true, minutes: SWIFTPOS_DEFAULT_REFRESH_MINUTES }
  }
  if (typeof value === 'string' && value.trim() === '') {
    return { ok: true, minutes: SWIFTPOS_DEFAULT_REFRESH_MINUTES }
  }
  let n: number
  if (typeof value === 'number') {
    n = value
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    n = Number(value.trim())
  } else {
    return { ok: false, error }
  }
  if (
    !Number.isInteger(n) ||
    n < SWIFTPOS_MIN_REFRESH_MINUTES ||
    n > SWIFTPOS_MAX_REFRESH_MINUTES
  ) {
    return { ok: false, error }
  }
  return { ok: true, minutes: n }
}

export interface DashboardRefreshIntervals {
  localMs: number
  swiftPosMs: number
}

/** Resolve the two cadences the dashboard coordinator uses. */
export function resolveRefreshIntervals(swiftPosMinutes?: number | null): DashboardRefreshIntervals {
  return {
    localMs: LOCAL_REFRESH_INTERVAL_MS,
    swiftPosMs: swiftPosRefreshIntervalMs(swiftPosMinutes),
  }
}

export function isLiveSource(source: RefreshSource): boolean {
  return typeof source.intervalMs === 'number' && Number.isFinite(source.intervalMs) && source.intervalMs > 0
}

/**
 * The coordinator's active tick cadence: the shortest live source interval.
 * The dashboard header `LAST UPDATED` follows sources on this cadence; a
 * slower vendor widget (e.g. SwiftPOS sales, default 5 min) stamps its own
 * `LAST UPDATED` and must not hold the header clock back.
 */
export function fastestRefreshIntervalMs(sources: readonly RefreshSource[]): number | null {
  let fastest: number | null = null
  for (const source of sources) {
    if (!isLiveSource(source)) continue
    const ms = source.intervalMs as number
    if (fastest === null || ms < fastest) fastest = ms
  }
  return fastest
}

/**
 * Which live sources are due at `now`? One-shot sources (`intervalMs: null`)
 * are never due; a source with no successful update yet is always due. A clock
 * that moved backwards never marks a source due.
 */
export function selectDueSources(
  sources: readonly RefreshSource[],
  lastUpdatedAt: Readonly<Record<string, number | null | undefined>>,
  now: number,
): string[] {
  const due: string[] = []
  for (const source of sources) {
    if (!isLiveSource(source)) continue
    const last = lastUpdatedAt[source.key]
    if (last === null || last === undefined || !Number.isFinite(last)) {
      due.push(source.key)
      continue
    }
    const elapsed = now - last
    if (elapsed >= (source.intervalMs as number)) due.push(source.key)
  }
  return due
}

/** Local 24-hour `HH:mm` clock label for a timestamp. */
export function formatClockTime(at: Date | number): string {
  const date = at instanceof Date ? at : new Date(at)
  if (Number.isNaN(date.getTime())) return '—'
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}

/** `LAST UPDATED HH:mm` in the header; em dash when nothing has loaded yet. */
export function formatLastUpdated(at: Date | number | null | undefined): string {
  if (at === null || at === undefined) return 'LAST UPDATED —'
  const date = at instanceof Date ? at : new Date(at)
  if (Number.isNaN(date.getTime())) return 'LAST UPDATED —'
  return `LAST UPDATED ${formatClockTime(date)}`
}

/**
 * Subtle warning shown while a source keeps its last good data after a failed
 * refresh: `REFRESH FAILED — SHOWING HH:mm DATA`, or a plain `REFRESH FAILED`
 * when there is no prior good data to show.
 */
export function formatRefreshFailed(at: Date | number | null | undefined): string {
  if (at === null || at === undefined) return 'REFRESH FAILED'
  const date = at instanceof Date ? at : new Date(at)
  if (Number.isNaN(date.getTime())) return 'REFRESH FAILED'
  return `REFRESH FAILED — SHOWING ${formatClockTime(date)} DATA`
}

export interface SourceSnapshot<T = unknown> {
  data: T | null
  lastUpdatedAt: number | null
  error: string | null
}

export function initialSourceSnapshot<T = unknown>(): SourceSnapshot<T> {
  return { data: null, lastUpdatedAt: null, error: null }
}

/**
 * A successful refresh replaces the data and stamps the apply time, clearing
 * any previous warning.
 */
export function sourceSuccess<T>(
  state: SourceSnapshot<T>,
  data: T,
  at: number,
): SourceSnapshot<T> {
  return { data, lastUpdatedAt: at, error: null }
}

/**
 * A failed refresh keeps the last good data and its timestamp; only the error
 * is recorded so the UI can warn without blanking or flashing LOADING.
 */
export function sourceFailure<T>(
  state: SourceSnapshot<T>,
  error: string,
): SourceSnapshot<T> {
  return { ...state, error }
}
