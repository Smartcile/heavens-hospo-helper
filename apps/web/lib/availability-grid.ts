// Grid view maths for the admin availability grid (#447).
//
// Pure and Prisma-free so the client component and its tests share one rule:
// fixed-width columns at a zoom level, or fitted columns that shrink a whole
// month onto the screen. The compact flag hides cell notes and switches the
// grid to the tighter cell markup.

export const NAME_COL = 200
export const MIN_DAY_COL = 96
export const FIT_NAME_COL = 160
export const FIT_MIN_DAY_COL = 18
export const ZOOM_LEVELS = [50, 75, 100, 125, 150] as const
export const DEFAULT_ZOOM = 100
export const GRID_VIEW_KEY = 'hospo-availability-grid-view:v1'
/** Ranges longer than two weeks open fitted to the screen on a first visit. */
export const AUTO_FIT_AFTER_DAYS = 14

export interface GridViewPreference {
  fit: boolean
  zoom: number
}

export interface GridMetrics {
  nameCol: number
  dayMin: number
  template: string
  minWidth: number
  compact: boolean
  showNotes: boolean
}

export const DEFAULT_GRID_VIEW: GridViewPreference = { fit: false, zoom: DEFAULT_ZOOM }

const LEVELS: readonly number[] = ZOOM_LEVELS

export function isZoomLevel(value: unknown): value is number {
  return typeof value === 'number' && LEVELS.includes(value)
}

/** Snap a numeric zoom onto the nearest allowed step (invalid values fall back to 100). */
export function normaliseZoom(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_ZOOM
  if (isZoomLevel(value)) return value
  let best = DEFAULT_ZOOM
  let bestDistance = Infinity
  for (const level of LEVELS) {
    const distance = Math.abs(level - value)
    if (distance < bestDistance) {
      best = level
      bestDistance = distance
    }
  }
  return best
}

/** Step one zoom level in `direction`, clamped at the ends of `ZOOM_LEVELS`. */
export function stepZoom(zoom: number, direction: 1 | -1): number {
  const current = normaliseZoom(zoom)
  const index = LEVELS.indexOf(current)
  const next = Math.max(0, Math.min(LEVELS.length - 1, index + direction))
  return LEVELS[next]
}

export function zoomLabel(fit: boolean, zoom: number): string {
  return fit ? 'FIT' : `${normaliseZoom(zoom)}%`
}

/** Long ranges (month-ish, more than 14 days) default to FIT TO SCREEN. */
export function defaultFitForRange(dayCount: number): boolean {
  return Number.isFinite(dayCount) && dayCount > AUTO_FIT_AFTER_DAYS
}

/**
 * Tolerant localStorage parse. Bad JSON or wrong types fall back to the
 * defaults field-by-field; an unknown zoom is never trusted.
 */
export function parseGridView(raw: string | null | undefined): GridViewPreference {
  if (typeof raw !== 'string' || raw.trim() === '') return { ...DEFAULT_GRID_VIEW }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return { ...DEFAULT_GRID_VIEW }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ...DEFAULT_GRID_VIEW }
  const obj = parsed as Record<string, unknown>
  return {
    fit: typeof obj.fit === 'boolean' ? obj.fit : DEFAULT_GRID_VIEW.fit,
    zoom: isZoomLevel(obj.zoom) ? obj.zoom : DEFAULT_GRID_VIEW.zoom,
  }
}

export function gridMetrics({ dayCount, fit, zoom }: { dayCount: number; fit: boolean; zoom: number }): GridMetrics {
  const days = Number.isFinite(dayCount) ? Math.max(0, Math.floor(dayCount)) : 0
  const level = normaliseZoom(zoom)
  const nameCol = fit ? FIT_NAME_COL : NAME_COL
  const dayMin = fit ? FIT_MIN_DAY_COL : Math.round((MIN_DAY_COL * level) / 100)
  const template = days > 0
    ? `${nameCol}px repeat(${days}, minmax(${dayMin}px, 1fr))`
    : `${nameCol}px`
  const compact = fit || level < 100
  return {
    nameCol,
    dayMin,
    template,
    minWidth: nameCol + days * dayMin,
    compact,
    showNotes: !compact,
  }
}
