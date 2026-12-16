// Dashboard widget registry + layout maths. Pure and Prisma-free: the admin
// dashboard imports this in the browser; the layout is saved as
// `Staff.dashboardLayout` = { order, hidden, settings }.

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

export interface DashboardLayout {
  order: string[]
  hidden: string[]
  settings: DashboardLayoutSettings
}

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

/**
 * True when the layout is exactly the default (order, visibility and widget
 * settings). The layout PUT stores `null` only for a default layout so a
 * settings-only save (e.g. a location filter) is never dropped.
 */
export function isDefaultDashboardLayout(layout: DashboardLayout): boolean {
  if (layout.hidden.length > 0) return false
  if (layout.order.length !== DEFAULT_WIDGET_ORDER.length) return false
  if (!layout.order.every((id, i) => id === DEFAULT_WIDGET_ORDER[i])) return false
  return layout.settings.swiftposLocations.locations.length === 0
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

/**
 * Normalise a stored layout: legacy ids mapped to their replacements, unknown
 * ids dropped, missing ids appended in the default order, so a widget added in
 * a later release still shows up.
 */
export function parseDashboardLayout(raw: unknown): DashboardLayout {
  const stored = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as { order?: unknown; hidden?: unknown; settings?: unknown })
    : {}
  const order: string[] = []
  if (Array.isArray(stored.order)) {
    for (const id of stored.order) {
      if (typeof id !== 'string') continue
      const mapped = canonicalWidgetId(id)
      if (VALID.has(mapped) && !order.includes(mapped)) order.push(mapped)
    }
  }
  for (const id of DEFAULT_WIDGET_ORDER) {
    if (!order.includes(id)) order.push(id)
  }
  const hidden: string[] = []
  if (Array.isArray(stored.hidden)) {
    for (const id of stored.hidden) {
      if (typeof id !== 'string') continue
      const mapped = canonicalWidgetId(id)
      if (VALID.has(mapped) && !hidden.includes(mapped)) hidden.push(mapped)
    }
  }
  return { order, hidden, settings: parseDashboardSettings(stored.settings) }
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

/** The visible widgets, in layout order. Unavailable widgets (no grant) are omitted. */
export function visibleWidgets(
  layout: DashboardLayout,
  unavailableIds: readonly string[] = [],
): WidgetDef[] {
  const hidden = new Set(layout.hidden)
  const unavailable = new Set(unavailableIds)
  const byId = new Map(DASHBOARD_WIDGETS.map((w) => [w.id, w]))
  return layout.order
    .filter((id) => !hidden.has(id) && !unavailable.has(id))
    .map((id) => byId.get(id))
    .filter((w): w is WidgetDef => !!w)
}
