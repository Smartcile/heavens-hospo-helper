import { describe, it, expect } from 'vitest'
import {
  DEFAULT_WIDGET_ORDER,
  DASHBOARD_WIDGETS,
  isDefaultDashboardLayout,
  parseDashboardLayout,
  moveWidget,
  visibleWidgets,
} from './dashboard-widgets'

const DEFAULT_SETTINGS = { swiftposLocations: { locations: [] } }

describe('parseDashboardLayout', () => {
  it('returns the default order for junk input', () => {
    expect(parseDashboardLayout(null)).toEqual({
      order: DEFAULT_WIDGET_ORDER,
      hidden: [],
      settings: DEFAULT_SETTINGS,
    })
    expect(parseDashboardLayout('nope')).toEqual({
      order: DEFAULT_WIDGET_ORDER,
      hidden: [],
      settings: DEFAULT_SETTINGS,
    })
  })

  it('keeps a legacy { order, hidden } layout without settings backward compatible', () => {
    const layout = parseDashboardLayout({ order: DEFAULT_WIDGET_ORDER, hidden: [] })
    expect(layout.settings).toEqual(DEFAULT_SETTINGS)
    expect(isDefaultDashboardLayout(layout)).toBe(true)
  })

  it('parses persisted swiftposLocations location settings, dedupes and drops unknown values', () => {
    const layout = parseDashboardLayout({
      order: DEFAULT_WIDGET_ORDER,
      hidden: [],
      settings: {
        swiftposLocations: { locations: ['1', 2, '1', ' ', 'abc', null, '3', '02'] },
        unknownWidget: { foo: true },
      },
    })
    expect(layout.settings.swiftposLocations.locations).toEqual(['1', '2', '3', '02'])
    expect(layout.settings).not.toHaveProperty('unknownWidget')
    expect(isDefaultDashboardLayout(layout)).toBe(false)
  })

  it('falls back to the legacy swiftposSales.locations key', () => {
    const layout = parseDashboardLayout({
      order: DEFAULT_WIDGET_ORDER,
      hidden: [],
      settings: { swiftposSales: { locations: ['2', '1'] } },
    })
    expect(layout.settings.swiftposLocations.locations).toEqual(['2', '1'])
    expect(isDefaultDashboardLayout(layout)).toBe(false)
  })

  it('prefers the new swiftposLocations key over the legacy key when both exist', () => {
    const layout = parseDashboardLayout({
      settings: {
        swiftposLocations: { locations: ['2'] },
        swiftposSales: { locations: ['1'] },
      },
    })
    expect(layout.settings.swiftposLocations.locations).toEqual(['2'])
  })

  it('falls back to legacy when the new key is malformed', () => {
    expect(
      parseDashboardLayout({
        settings: {
          swiftposLocations: { locations: 'nope' },
          swiftposSales: { locations: ['3'] },
        },
      }).settings.swiftposLocations.locations,
    ).toEqual(['3'])
  })

  it('drops malformed settings and treats missing settings as default', () => {
    expect(parseDashboardLayout({ settings: 'nope' }).settings).toEqual(DEFAULT_SETTINGS)
    expect(parseDashboardLayout({ settings: { swiftposLocations: 'nope' } }).settings).toEqual(
      DEFAULT_SETTINGS,
    )
    expect(parseDashboardLayout({ settings: { swiftposLocations: { locations: '1' } } }).settings).toEqual(
      DEFAULT_SETTINGS,
    )
  })

  it('isDefaultDashboardLayout checks order, visibility and settings', () => {
    expect(isDefaultDashboardLayout(parseDashboardLayout(null))).toBe(true)
    expect(
      isDefaultDashboardLayout(
        parseDashboardLayout({ order: DEFAULT_WIDGET_ORDER, hidden: ['STOCK'] }),
      ),
    ).toBe(false)
    expect(
      isDefaultDashboardLayout(
        parseDashboardLayout({ order: ['MISSED', 'SUMMARY'], hidden: [] }),
      ),
    ).toBe(false)
    expect(
      isDefaultDashboardLayout(
        parseDashboardLayout({
          order: DEFAULT_WIDGET_ORDER,
          hidden: [],
          settings: { swiftposLocations: { locations: ['1'] } },
        }),
      ),
    ).toBe(false)
  })

  it('keeps a valid stored order and appends widgets added later', () => {
    const stored = { order: ['MISSED', 'SUMMARY'], hidden: ['STOCK'] }
    const layout = parseDashboardLayout(stored)
    expect(layout.order[0]).toBe('MISSED')
    expect(layout.order[1]).toBe('SUMMARY')
    expect(layout.order).toHaveLength(DASHBOARD_WIDGETS.length)
    expect(layout.hidden).toEqual(['STOCK'])
  })

  it('drops unknown ids and dedupes', () => {
    const layout = parseDashboardLayout({ order: ['NOPE', 'SUMMARY', 'SUMMARY'], hidden: ['NOPE'] })
    expect(layout.order.filter((id) => id === 'SUMMARY')).toHaveLength(1)
    expect(layout.order).not.toContain('NOPE')
    expect(layout.hidden).toEqual([])
  })

  it('maps the legacy LIVE_FLOOR id to LIVE_STAFF in order and hidden', () => {
    const layout = parseDashboardLayout({
      order: ['SUMMARY', 'LIVE_FLOOR', 'MISSED'],
      hidden: ['LIVE_FLOOR'],
    })
    expect(layout.order.slice(0, 3)).toEqual(['SUMMARY', 'LIVE_STAFF', 'MISSED'])
    expect(layout.order).not.toContain('LIVE_FLOOR')
    expect(layout.order.filter((id) => id === 'LIVE_STAFF')).toHaveLength(1)
    expect(layout.hidden).toEqual(['LIVE_STAFF'])

    // A duplicate legacy + new id collapses to one.
    const dup = parseDashboardLayout({ order: ['LIVE_FLOOR', 'LIVE_STAFF'], hidden: [] })
    expect(dup.order.filter((id) => id === 'LIVE_STAFF')).toHaveLength(1)
  })
})

describe('moveWidget', () => {
  it('moves an id to the requested index', () => {
    expect(moveWidget(['a', 'b', 'c'], 'c', 0)).toEqual(['c', 'a', 'b'])
    expect(moveWidget(['a', 'b', 'c'], 'a', 2)).toEqual(['b', 'c', 'a'])
  })

  it('clamps out-of-range indexes and ignores unknown ids', () => {
    expect(moveWidget(['a', 'b'], 'a', 99)).toEqual(['b', 'a'])
    expect(moveWidget(['a', 'b'], 'zz', 0)).toEqual(['a', 'b'])
  })
})

describe('visibleWidgets', () => {
  it('filters hidden widgets and follows the layout order', () => {
    const layout = parseDashboardLayout({ order: DEFAULT_WIDGET_ORDER, hidden: ['SUMMARY'] })
    const visible = visibleWidgets(layout)
    expect(visible.map((w) => w.id)).not.toContain('SUMMARY')
    expect(visible.map((w) => w.id)).toEqual(layout.order.filter((id) => id !== 'SUMMARY'))
  })

  it('omits widgets the viewer is not permitted to see', () => {
    const layout = parseDashboardLayout(null)
    const visible = visibleWidgets(layout, ['SWIFTPOS_SALES'])
    expect(visible.map((w) => w.id)).not.toContain('SWIFTPOS_SALES')
    expect(visible.map((w) => w.id)).toContain('ORDERS')
  })
})

describe('widget registry', () => {
  it('includes the status-only TIPS widget', () => {
    const tips = DASHBOARD_WIDGETS.find((w) => w.id === 'TIPS')
    expect(tips).toBeDefined()
    expect(tips?.label).toContain('TIPS')
    expect(DEFAULT_WIDGET_ORDER).toContain('TIPS')
  })

  it('places the full-width ROOM_CLASHES widget after ATTENTION (#306)', () => {
    const ids = DASHBOARD_WIDGETS.map((w) => w.id)
    expect(ids.indexOf('ROOM_CLASHES')).toBe(ids.indexOf('ATTENTION') + 1)
    expect(DASHBOARD_WIDGETS.find((w) => w.id === 'ROOM_CLASHES')?.span).toBe('full')
    expect(DEFAULT_WIDGET_ORDER).toContain('ROOM_CLASHES')
  })

  it('includes the SwiftPOS data-health and live-dockets half-width widgets (#372/#373)', () => {
    const dataHealth = DASHBOARD_WIDGETS.find((w) => w.id === 'DATA_HEALTH')
    expect(dataHealth).toEqual({
      id: 'DATA_HEALTH',
      label: 'SWIFTPOS DATA HEALTH',
      span: 'half',
    })
    expect(DEFAULT_WIDGET_ORDER).toContain('DATA_HEALTH')

    const dockets = DASHBOARD_WIDGETS.find((w) => w.id === 'LIVE_DOCKETS')
    expect(dockets).toEqual({
      id: 'LIVE_DOCKETS',
      label: 'LIVE KITCHEN DOCKETS',
      span: 'half',
    })
    expect(DEFAULT_WIDGET_ORDER).toContain('LIVE_DOCKETS')
  })

  it('includes the half-width SWIFTPOS_SALES widget after ORDERS (#315)', () => {
    const sales = DASHBOARD_WIDGETS.find((w) => w.id === 'SWIFTPOS_SALES')
    expect(sales).toEqual({
      id: 'SWIFTPOS_SALES',
      label: 'SALES TODAY — BY LOCATION',
      span: 'half',
    })
    const ids = DASHBOARD_WIDGETS.map((w) => w.id)
    expect(ids.indexOf('SWIFTPOS_SALES')).toBe(ids.indexOf('ORDERS') + 1)
    expect(DEFAULT_WIDGET_ORDER).toContain('SWIFTPOS_SALES')
  })

  it('includes the half-width SALES_PACE widget after SWIFTPOS_SALES (#370)', () => {
    const pace = DASHBOARD_WIDGETS.find((w) => w.id === 'SALES_PACE')
    expect(pace).toEqual({ id: 'SALES_PACE', label: 'SALES VS BUDGET', span: 'half' })
    const ids = DASHBOARD_WIDGETS.map((w) => w.id)
    expect(ids.indexOf('SALES_PACE')).toBe(ids.indexOf('SWIFTPOS_SALES') + 1)
    expect(DEFAULT_WIDGET_ORDER).toContain('SALES_PACE')
  })

  it('includes the half-width COVERS widget after SALES_PACE (#371)', () => {
    const covers = DASHBOARD_WIDGETS.find((w) => w.id === 'COVERS')
    expect(covers).toEqual({ id: 'COVERS', label: 'COVERS VS BOOKINGS', span: 'half' })
    const ids = DASHBOARD_WIDGETS.map((w) => w.id)
    expect(ids.indexOf('COVERS')).toBe(ids.indexOf('SALES_PACE') + 1)
    expect(DEFAULT_WIDGET_ORDER).toContain('COVERS')
  })

  it('appends COVERS to a saved layout that predates it (#371)', () => {
    const withoutCovers = DEFAULT_WIDGET_ORDER.filter((id) => id !== 'COVERS')
    const layout = parseDashboardLayout({ order: withoutCovers, hidden: [] })
    expect(layout.order).toContain('COVERS')
    expect(visibleWidgets(layout).map((w) => w.id)).toContain('COVERS')
  })

  it('replaces LIVE_FLOOR with the full-width LIVE_STAFF widget (#369)', () => {
    const liveStaff = DASHBOARD_WIDGETS.find((w) => w.id === 'LIVE_STAFF')
    expect(liveStaff).toEqual({ id: 'LIVE_STAFF', label: 'LIVE STAFF', span: 'full' })
    expect(DEFAULT_WIDGET_ORDER).toContain('LIVE_STAFF')
    expect(DASHBOARD_WIDGETS.find((w) => w.id === 'LIVE_FLOOR')).toBeUndefined()
    expect(DEFAULT_WIDGET_ORDER).not.toContain('LIVE_FLOOR')
  })
})
