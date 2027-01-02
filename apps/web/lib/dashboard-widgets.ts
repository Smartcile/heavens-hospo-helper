// Dashboard widget registry + layout parsing. Pure and Prisma-free: the admin
// dashboard imports this in the browser; the layout is saved as
// `Staff.dashboardLayout` v2 = { version, desktop, mobile, settings }, where
// each view is { items: GridItem[], hidden: string[] } (12 desktop columns,
// 4 mobile columns). Legacy `{ order, hidden, settings }` layouts still parse
// into the default block grid so existing saved layouts never break (#707).

import {
  GRID_COLUMNS,
  clampItem,
  compactItems,
  layoutForView,
  nextFreeSlot,
  type DashboardBreakpoint,
  type GridItem,
} from './dashboard-grid'

export interface WidgetDef {
  id: string
  label: string
  span: 'full' | 'half'
}

export const DASHBOARD_WIDGETS: WidgetDef[] = [
  { id: 'SUMMARY', label: 'TASKS SUMMARY', span: 'full' },
  { id: 'ATTENTION', label: 'ATTENTION NEEDED', span: 'half' },
  { id: 'ROOM_CLASHES', label: 'ROOM CLASHES', span: 'full' },
  { id: 'DATA_HEALTH', label: 'SWIFTPOS DATA HEALTH', span: 'half' },
  { id: 'PROGRESS', label: 'OVERALL PROGRESS', span: 'half' },
  { id: 'BOOKINGS', label: "TODAY'S BOOKINGS", span: 'half' },
  { id: 'ORDERS', label: "TODAY'S ORDERS", span: 'half' },
  { id: 'SWIFTPOS_SALES', label: 'SALES TODAY — BY LOCATION', span: 'half' },
  { id: 'SALES_PACE', label: 'SALES VS BUDGET', span: 'half' },
  { id: 'COVERS', label: 'COVERS VS BOOKINGS', span: 'half' },
  { id: 'LIVE_DOCKETS', label: 'LIVE KITCHEN DOCKETS', span: 'half' },
  { id: 'EVENTS', label: 'UPCOMING EVENTS', span: 'half' },
  { id: 'TRAINING', label: 'TRAINING STATUS', span: 'half' },
  { id: 'TIPS', label: 'TIPS — STATUS', span: 'half' },
  { id: 'STOCK', label: 'PAR / STOCK ALERTS', span: 'half' },
  { id: 'FOOD_SAFETY', label: 'FOOD SAFETY ALERTS', span: 'half' },
  { id: 'LIVE_STAFF', label: 'LIVE STAFF', span: 'full' },
  { id: 'MISSED', label: 'MISSED TASKS — 7 DAYS', span: 'half' },
  { id: 'RECENT', label: 'RECENT ACTIVITY', span: 'half' },
  { id: 'BY_DEPARTMENT', label: 'BY DEPARTMENT', span: 'full' },
]

export const DEFAULT_WIDGET_ORDER: string[] = DASHBOARD_WIDGETS.map((w) => w.id)

const WIDGET_BY_ID = new Map(DASHBOARD_WIDGETS.map((w) => [w.id, w]))

/** Default block height (in grid rows) per widget; tuned to current content. */
const WIDGET_DEFAULT_HEIGHTS: Record<string, number> = {
  SUMMARY: 2,
  ATTENTION: 3,
  ROOM_CLASHES: 2,
  DATA_HEALTH: 2,
  PROGRESS: 1,
  BOOKINGS: 2,
  ORDERS: 2,
  SWIFTPOS_SALES: 3,
  SALES_PACE: 4,
  COVERS: 3,
  LIVE_DOCKETS: 3,
  EVENTS: 2,
  TRAINING: 2,
  TIPS: 2,
  STOCK: 2,
  FOOD_SAFETY: 2,
  LIVE_STAFF: 4,
  MISSED: 3,
  RECENT: 3,
  BY_DEPARTMENT: 4,
}

const FALLBACK_WIDGET_HEIGHT = 2

export function defaultWidgetHeight(id: string): number {
  return WIDGET_DEFAULT_HEIGHTS[id] ?? FALLBACK_WIDGET_HEIGHT
}

/**
 * Default block size for a widget at a breakpoint: desktop maps the legacy
 * `full` span to the full 12 columns and `half` to 6; mobile is always the
 * full 4 columns.
 */
export function defaultWidgetSize(
  id: string,
  breakpoint: DashboardBreakpoint,
): { w: number; h: number } {
  const cols = GRID_COLUMNS[breakpoint]
  const span = WIDGET_BY_ID.get(id)?.span ?? 'half'
  const w = breakpoint === 'mobile' ? cols : span === 'full' ? cols : cols / 2
  return { w, h: defaultWidgetHeight(id) }
}

/**
 * Default grid items for a widget order: pack greedily in order with the first
 * free slot, never placing a later widget above an earlier one (`minY` is the
 * previous widget's top row), so the default and legacy-migrated layouts keep
 * the registry order instead of back-filling gaps out of order.
 */
export function defaultViewItems(
  order: readonly string[],
  breakpoint: DashboardBreakpoint,
): GridItem[] {
  const cols = GRID_COLUMNS[breakpoint]
  const items: GridItem[] = []
  let minY = 0
  for (const id of order) {
    const { w, h } = defaultWidgetSize(id, breakpoint)
    const slot = nextFreeSlot(items, w, h, cols, minY)
    items.push({ id, x: slot.x, y: slot.y, w, h })
    minY = slot.y
  }
  return items
}

export interface SwiftPosLocationFilterSettings {
  /** Numeric POS location ids as strings; empty = all locations. */
  locations: string[]
}

export interface DashboardLayoutSettings {
  /**
   * Shared dashboard SwiftPOS location filter (#443). Stored as
   * `settings.swiftposLocations.locations`; legacy layouts stored the same
   * list under `settings.swiftposSales.locations` and still parse.
   */
  swiftposLocations: SwiftPosLocationFilterSettings
}

export interface DashboardViewLayout {
  items: GridItem[]
  hidden: string[]
}

export interface DashboardLayout {
  version: 2
  desktop: DashboardViewLayout
  mobile: DashboardViewLayout
  settings: DashboardLayoutSettings
}

export const DASHBOARD_LAYOUT_VERSION = 2 as const

function parseLocationFilterIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const entry of raw) {
    if (typeof entry !== 'string' && typeof entry !== 'number') continue
    const id = String(entry).trim()
    if (!/^\d+$/.test(id) || out.includes(id)) continue
    out.push(id)
  }
  return out
}

/** Known widget settings only; unknown keys are dropped. */
export function parseDashboardSettings(raw: unknown): DashboardLayoutSettings {
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  const boxOf = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null
  const next = boxOf(stored.swiftposLocations)
  const legacy = boxOf(stored.swiftposSales)
  // New key wins when it holds a locations array; otherwise fall back to the
  // legacy per-widget `swiftposSales.locations` key.
  const rawLocations =
    next && Array.isArray(next.locations)
      ? next.locations
      : legacy
        ? legacy.locations
        : []
  return {
    swiftposLocations: {
      locations: parseLocationFilterIds(rawLocations),
    },
  }
}

const VALID = new Set(DEFAULT_WIDGET_ORDER)

// Renamed widgets keep their saved layout position/visibility (#369 replaced
// LIVE_FLOOR with LIVE_STAFF). Applied before validating ids.
const LEGACY_WIDGET_IDS: Record<string, string> = {
  LIVE_FLOOR: 'LIVE_STAFF',
}

export function canonicalWidgetId(id: string): string {
  return LEGACY_WIDGET_IDS[id] ?? id
}

function parseHiddenIds(raw: unknown): string[] {
  const hidden: string[] = []
  if (!Array.isArray(raw)) return hidden
  for (const entry of raw) {
    if (typeof entry !== 'string') continue
    const mapped = canonicalWidgetId(entry)
    if (VALID.has(mapped) && !hidden.includes(mapped)) hidden.push(mapped)
  }
  return hidden
}

function parseOrderIds(raw: unknown): string[] {
  const order: string[] = []
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== 'string') continue
      const mapped = canonicalWidgetId(entry)
      if (VALID.has(mapped) && !order.includes(mapped)) order.push(mapped)
    }
  }
  for (const id of DEFAULT_WIDGET_ORDER) {
    if (!order.includes(id)) order.push(id)
  }
  return order
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function parseStoredView(raw: unknown, breakpoint: DashboardBreakpoint): DashboardViewLayout | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const stored = raw as { items?: unknown; hidden?: unknown }
  if (!Array.isArray(stored.items)) return null
  if (stored.hidden !== undefined && !Array.isArray(stored.hidden)) return null

  const cols = GRID_COLUMNS[breakpoint]
  const items: GridItem[] = []
  const seen = new Set<string>()
  for (const entry of stored.items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
    const obj = entry as Record<string, unknown>
    if (typeof obj.id !== 'string') continue
    const id = canonicalWidgetId(obj.id)
    if (!VALID.has(id) || seen.has(id)) continue
    seen.add(id)
    items.push(
      clampItem(
        {
          id,
          x: numberOr(obj.x, 0),
          y: numberOr(obj.y, 0),
          w: numberOr(obj.w, defaultWidgetSize(id, breakpoint).w),
          h: numberOr(obj.h, defaultWidgetHeight(id)),
        },
        cols,
      ),
    )
  }
  // Widgets added in a later release are appended into the first free slot so
  // they always show up.
  for (const id of DEFAULT_WIDGET_ORDER) {
    if (seen.has(id)) continue
    const size = defaultWidgetSize(id, breakpoint)
    const slot = nextFreeSlot(items, size.w, size.h, cols)
    items.push({ id, x: slot.x, y: slot.y, w: size.w, h: size.h })
    seen.add(id)
  }
  return {
    items: compactItems(items, cols),
    hidden: parseHiddenIds(stored.hidden),
  }
}

/**
 * Normalise a stored layout (legacy `{ order, hidden, settings }` or v2
 * `{ version, desktop, mobile, settings }`): legacy ids mapped to their
 * replacements, unknown ids dropped, missing widgets appended into the first
 * free slot, malformed data degrades to the default block grid.
 */
export function parseDashboardLayout(raw: unknown): DashboardLayout {
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  const settings = parseDashboardSettings(stored.settings)

  const hasV2Fields =
    stored.version === DASHBOARD_LAYOUT_VERSION ||
    stored.desktop !== undefined ||
    stored.mobile !== undefined
  if (hasV2Fields) {
    const desktop = parseStoredView(stored.desktop, 'desktop')
    const mobile = parseStoredView(stored.mobile, 'mobile')
    if (desktop && mobile) {
      return { version: DASHBOARD_LAYOUT_VERSION, desktop, mobile, settings }
    }
    // Malformed v2 falls through to legacy/default.
  }

  const order = parseOrderIds(stored.order)
  const hidden = parseHiddenIds(stored.hidden)
  return {
    version: DASHBOARD_LAYOUT_VERSION,
    desktop: { items: defaultViewItems(order, 'desktop'), hidden: [...hidden] },
    mobile: { items: defaultViewItems(order, 'mobile'), hidden: [...hidden] },
    settings,
  }
}

function isDefaultView(view: DashboardViewLayout, breakpoint: DashboardBreakpoint): boolean {
  if (view.hidden.length > 0) return false
  const expected = defaultViewItems(DEFAULT_WIDGET_ORDER, breakpoint)
  if (view.items.length !== expected.length) return false
  const byId = new Map(view.items.map((item) => [item.id, item]))
  return expected.every((exp) => {
    const actual = byId.get(exp.id)
    return (
      !!actual &&
      actual.x === exp.x &&
      actual.y === exp.y &&
      actual.w === exp.w &&
      actual.h === exp.h
    )
  })
}

/**
 * True when the layout is exactly the default (both views' items and hidden
 * set, plus widget settings). The layout PUT stores `null` only for a default
 * layout so a settings-only save (e.g. a location filter) is never dropped.
 */
export function isDefaultDashboardLayout(layout: DashboardLayout): boolean {
  if (layout.settings.swiftposLocations.locations.length > 0) return false
  return isDefaultView(layout.desktop, 'desktop') && isDefaultView(layout.mobile, 'mobile')
}

/** Move a widget to a new index (clamped). Returns a new array. */
export function moveWidget(order: string[], id: string, toIndex: number): string[] {
  const from = order.indexOf(id)
  if (from === -1) return order
  const next = [...order]
  next.splice(from, 1)
  const clamped = Math.max(0, Math.min(toIndex, next.length))
  next.splice(clamped, 0, id)
  return next
}

/** The visible widgets for a breakpoint, in compact grid reading order. */
export function visibleWidgets(
  layout: DashboardLayout,
  unavailableIds: readonly string[] = [],
  breakpoint: DashboardBreakpoint = 'desktop',
): WidgetDef[] {
  const view = layout[breakpoint]
  const items = layoutForView(view, unavailableIds, GRID_COLUMNS[breakpoint])
  return items
    .map((item) => WIDGET_BY_ID.get(item.id))
    .filter((w): w is WidgetDef => !!w)
}
