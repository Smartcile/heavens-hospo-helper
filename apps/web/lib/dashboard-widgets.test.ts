import { describe, it, expect } from 'vitest'
import {
  DEFAULT_WIDGET_ORDER,
  DASHBOARD_WIDGETS,
  defaultViewItems,
  defaultWidgetHeight,
  defaultWidgetSize,
  isDefaultDashboardLayout,
  parseDashboardLayout,
  moveWidget,
  visibleWidgets,
} from './dashboard-widgets'
import { rectsOverlap } from './dashboard-grid'

const DEFAULT_SETTINGS = { swiftposLocations: { locations: [] } }

function itemOf(
  layout: ReturnType<typeof parseDashboardLayout>,
  view: 'desktop' | 'mobile',
  id: string,
) {
  return layout[view].items.find((item) => item.id === id)
}

describe('parseDashboardLayout — default layout', () => {
  it('returns the default v2 block grid for junk input', () => {
    expect(parseDashboardLayout(null)).toEqual({
      version: 2,
      desktop: { items: defaultViewItems(DEFAULT_WIDGET_ORDER, 'desktop'), hidden: [] },
      mobile: { items: defaultViewItems(DEFAULT_WIDGET_ORDER, 'mobile'), hidden: [] },
      settings: DEFAULT_SETTINGS,
    })
    expect(parseDashboardLayout('nope')).toEqual(parseDashboardLayout(null))
    expect(parseDashboardLayout({})).toEqual(parseDashboardLayout(null))
  })

  it('keeps registry order in the default and legacy-migrated layouts (no later widget above an earlier one)', () => {
    const layouts = [
      parseDashboardLayout(null),
      parseDashboardLayout({ order: DEFAULT_WIDGET_ORDER, hidden: [] }),
    ]
    for (const layout of layouts) {
      for (const view of ['desktop', 'mobile'] as const) {
        const items = layout[view].items
        expect(items.map((i) => i.id)).toEqual(DEFAULT_WIDGET_ORDER)
        for (let i = 1; i < items.length; i += 1) {
          expect(items[i].y).toBeGreaterThanOrEqual(items[i - 1].y)
        }
        const readingOrder = [...items]
          .sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
          .map((i) => i.id)
        expect(readingOrder).toEqual(DEFAULT_WIDGET_ORDER)
      }
    }
  })

  it('has non-overlapping default items for every widget in both views', () => {
    const layout = parseDashboardLayout(null)
    for (const view of ['desktop', 'mobile'] as const) {
      const items = layout[view].items
      expect(items).toHaveLength(DASHBOARD_WIDGETS.length)
      expect(items.map((i) => i.id).sort()).toEqual([...DEFAULT_WIDGET_ORDER].sort())
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          expect(rectsOverlap(items[i], items[j])).toBe(false)
        }
      }
    }
  })

  it('maps full → w=12 and half → w=6 on desktop, and full width (4) on mobile', () => {
    const layout = parseDashboardLayout(null)
    expect(itemOf(layout, 'desktop', 'SUMMARY')).toMatchObject({ w: 12 })
    expect(itemOf(layout, 'desktop', 'ATTENTION')).toMatchObject({ w: 6 })
    expect(itemOf(layout, 'desktop', 'BY_DEPARTMENT')).toMatchObject({ w: 12 })
    for (const id of DEFAULT_WIDGET_ORDER) {
      expect(itemOf(layout, 'mobile', id)?.w).toBe(4)
    }
    expect(defaultWidgetSize('SUMMARY', 'desktop')).toEqual({ w: 12, h: defaultWidgetHeight('SUMMARY') })
    expect(defaultWidgetSize('ATTENTION', 'desktop')).toEqual({ w: 6, h: defaultWidgetHeight('ATTENTION') })
    expect(defaultWidgetSize('ATTENTION', 'mobile')).toEqual({ w: 4, h: defaultWidgetHeight('ATTENTION') })
  })
})

describe('parseDashboardLayout — legacy migration', () => {
  it('keeps a legacy { order, hidden } layout backward compatible', () => {
    const layout = parseDashboardLayout({ order: DEFAULT_WIDGET_ORDER, hidden: [] })
    expect(layout.settings).toEqual(DEFAULT_SETTINGS)
    expect(layout.desktop.hidden).toEqual([])
    expect(layout.mobile.hidden).toEqual([])
    expect(isDefaultDashboardLayout(layout)).toBe(true)
  })

  it('maps a legacy order into packed desktop and mobile grid items', () => {
    const layout = parseDashboardLayout({
      order: ['MISSED', 'SUMMARY'],
      hidden: ['STOCK'],
    })
    expect(layout.desktop.hidden).toEqual(['STOCK'])
    expect(layout.mobile.hidden).toEqual(['STOCK'])
    expect(layout.desktop.items).toHaveLength(DASHBOARD_WIDGETS.length)
    expect(layout.mobile.items).toHaveLength(DASHBOARD_WIDGETS.length)
    const missed = itemOf(layout, 'desktop', 'MISSED')
    const summary = itemOf(layout, 'desktop', 'SUMMARY')
    expect(missed?.w).toBe(6)
    expect(summary?.w).toBe(12)
    expect((missed?.y ?? 99) < (summary?.y ?? 0)).toBe(true)
    expect(itemOf(layout, 'mobile', 'MISSED')?.w).toBe(4)
    expect(isDefaultDashboardLayout(layout)).toBe(false)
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

  it('drops unknown ids and dedupes legacy order and hidden', () => {
    const layout = parseDashboardLayout({ order: ['NOPE', 'SUMMARY', 'SUMMARY'], hidden: ['NOPE'] })
    expect(layout.desktop.items.filter((i) => i.id === 'SUMMARY')).toHaveLength(1)
    expect(layout.desktop.items.map((i) => i.id)).not.toContain('NOPE')
    expect(layout.desktop.hidden).toEqual([])
  })

  it('appends widgets added later into the layout', () => {
    const withoutCovers = DEFAULT_WIDGET_ORDER.filter((id) => id !== 'COVERS')
    const layout = parseDashboardLayout({ order: withoutCovers, hidden: [] })
    expect(itemOf(layout, 'desktop', 'COVERS')).toBeDefined()
    expect(itemOf(layout, 'mobile', 'COVERS')).toBeDefined()
    expect(visibleWidgets(layout).map((w) => w.id)).toContain('COVERS')
  })

  it('maps the legacy LIVE_FLOOR id to LIVE_STAFF in items and hidden', () => {
    const layout = parseDashboardLayout({
      order: ['SUMMARY', 'LIVE_FLOOR', 'MISSED'],
      hidden: ['LIVE_FLOOR'],
    })
    expect(layout.desktop.items.map((i) => i.id)).not.toContain('LIVE_FLOOR')
    expect(layout.desktop.items.filter((i) => i.id === 'LIVE_STAFF')).toHaveLength(1)
    expect(layout.desktop.hidden).toEqual(['LIVE_STAFF'])
    expect(layout.mobile.hidden).toEqual(['LIVE_STAFF'])
    expect(itemOf(layout, 'desktop', 'LIVE_STAFF')?.w).toBe(12)

    // A duplicate legacy + new id collapses to one.
    const dup = parseDashboardLayout({ order: ['LIVE_FLOOR', 'LIVE_STAFF'], hidden: [] })
    expect(dup.desktop.items.filter((i) => i.id === 'LIVE_STAFF')).toHaveLength(1)
  })
})

describe('parseDashboardLayout — v2', () => {
  it('round-trips a canonical v2 layout', () => {
    const base = parseDashboardLayout(null)
    const custom = {
      ...base,
      desktop: {
        ...base.desktop,
        items: base.desktop.items.map((item) =>
          item.id === 'SUMMARY' ? { ...item, x: 0, y: 10, w: 8, h: 5 } : item,
        ),
        hidden: ['STOCK'],
      },
      mobile: { ...base.mobile, hidden: ['ATTENTION'] },
      settings: { swiftposLocations: { locations: ['2'] } },
    }
    const parsed = parseDashboardLayout(custom)
    expect(parsed).toEqual(parseDashboardLayout(JSON.parse(JSON.stringify(custom))))
    expect(itemOf(parsed, 'desktop', 'SUMMARY')).toMatchObject({ w: 8, h: 5 })
    expect(parsed.desktop.hidden).toEqual(['STOCK'])
    expect(parsed.mobile.hidden).toEqual(['ATTENTION'])
    expect(parsed.settings.swiftposLocations.locations).toEqual(['2'])
  })

  it('keeps independent desktop/mobile hidden sets and items', () => {
    const layout = parseDashboardLayout({
      version: 2,
      desktop: { items: [{ id: 'SUMMARY', x: 0, y: 0, w: 12, h: 2 }], hidden: ['STOCK'] },
      mobile: { items: [{ id: 'SUMMARY', x: 0, y: 0, w: 4, h: 2 }], hidden: ['TIPS'] },
    })
    expect(layout.desktop.hidden).toEqual(['STOCK'])
    expect(layout.mobile.hidden).toEqual(['TIPS'])
    expect(itemOf(layout, 'desktop', 'SUMMARY')?.w).toBe(12)
    expect(itemOf(layout, 'mobile', 'SUMMARY')?.w).toBe(4)
  })

  it('appends widgets missing from a v2 view into the first free slot', () => {
    const layout = parseDashboardLayout({
      version: 2,
      desktop: {
        items: [
          { id: 'SUMMARY', x: 0, y: 0, w: 12, h: 2 },
          { id: 'ATTENTION', x: 0, y: 2, w: 6, h: 3 },
        ],
        hidden: [],
      },
      mobile: { items: [], hidden: [] },
    })
    expect(layout.desktop.items).toHaveLength(DASHBOARD_WIDGETS.length)
    expect(layout.mobile.items).toHaveLength(DASHBOARD_WIDGETS.length)
    for (const view of ['desktop', 'mobile'] as const) {
      const items = layout[view].items
      for (let i = 0; i < items.length; i += 1) {
        for (let j = i + 1; j < items.length; j += 1) {
          expect(rectsOverlap(items[i], items[j])).toBe(false)
        }
      }
    }
    // The first missing widget lands in the first free slot beside ATTENTION.
    const roomClashes = layout.desktop.items.find((i) => i.id === 'ROOM_CLASHES')
    expect(roomClashes?.w).toBe(12)
    expect(itemOf(layout, 'desktop', 'DATA_HEALTH')).toMatchObject({ x: 6, y: 2, w: 6 })
  })

  it('drops unknown and duplicate v2 ids, clamps malformed geometry, maps LIVE_FLOOR', () => {
    const layout = parseDashboardLayout({
      version: 2,
      desktop: {
        items: [
          { id: 'NOPE', x: 0, y: 0, w: 4, h: 2 },
          { id: 'SUMMARY', x: -5, y: -2, w: 0, h: 0 },
          { id: 'SUMMARY', x: 1, y: 1, w: 4, h: 2 },
          { id: 'LIVE_FLOOR', x: 8, y: 0, w: 99, h: 2 },
          'not-an-item',
          { id: 'ATTENTION', x: 'bad', y: null, w: NaN, h: undefined },
        ],
        hidden: ['NOPE', 'LIVE_FLOOR', 'LIVE_FLOOR'],
      },
      mobile: { items: [], hidden: [] },
    })
    const ids = layout.desktop.items.map((i) => i.id)
    expect(ids).not.toContain('NOPE')
    expect(ids.filter((id) => id === 'SUMMARY')).toHaveLength(1)
    expect(ids).toContain('LIVE_STAFF')
    expect(ids).not.toContain('LIVE_FLOOR')
    expect(layout.desktop.hidden).toEqual(['LIVE_STAFF'])
    // SUMMARY was clamped to 1×1 and compacted somewhere valid; LIVE_STAFF width
    // clamped to the 12-column grid.
    const summary = itemOf(layout, 'desktop', 'SUMMARY')
    expect(summary).toMatchObject({ w: 1, h: 1 })
    expect(summary!.x).toBeGreaterThanOrEqual(0)
    expect(summary!.y).toBeGreaterThanOrEqual(0)
    expect(itemOf(layout, 'desktop', 'LIVE_STAFF')?.w).toBe(12)
    // Non-numeric geometry falls back to defaults and clamps into the grid.
    expect(itemOf(layout, 'desktop', 'ATTENTION')).toMatchObject({ w: 6, h: 3 })
    const items = layout.desktop.items
    for (let i = 0; i < items.length; i += 1) {
      for (let j = i + 1; j < items.length; j += 1) {
        expect(rectsOverlap(items[i], items[j])).toBe(false)
      }
    }
  })

  it('falls back to the default grid when v2 is malformed', () => {
    expect(parseDashboardLayout({ version: 2, desktop: 'nope', mobile: null })).toEqual(
      parseDashboardLayout(null),
    )
    expect(
      parseDashboardLayout({
        version: 2,
        desktop: { items: 'nope' },
        mobile: { items: [], hidden: 'nope' },
      }),
    ).toEqual(parseDashboardLayout(null))
  })

  it('falls back to legacy order/hidden when v2 views are malformed but legacy fields exist', () => {
    const layout = parseDashboardLayout({
      version: 2,
      desktop: null,
      mobile: 'nope',
      order: ['MISSED', 'SUMMARY'],
      hidden: ['STOCK'],
    })
    expect(layout.desktop.hidden).toEqual(['STOCK'])
    expect(layout.mobile.hidden).toEqual(['STOCK'])
    const missed = itemOf(layout, 'desktop', 'MISSED')
    const summary = itemOf(layout, 'desktop', 'SUMMARY')
    expect((missed?.y ?? 99) < (summary?.y ?? 0)).toBe(true)
  })
})

describe('isDefaultDashboardLayout', () => {
  it('checks both views and settings', () => {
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

    const base = parseDashboardLayout(null)
    expect(
      isDefaultDashboardLayout({
        ...base,
        mobile: { ...base.mobile, hidden: ['ATTENTION'] },
      }),
    ).toBe(false)
    expect(
      isDefaultDashboardLayout({
        ...base,
        desktop: {
          ...base.desktop,
          items: base.desktop.items.map((item) =>
            item.id === 'SUMMARY' ? { ...item, h: item.h + 1 } : item,
          ),
        },
      }),
    ).toBe(false)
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
  it('drops hidden widgets and follows the compact grid order', () => {
    const layout = parseDashboardLayout({ order: DEFAULT_WIDGET_ORDER, hidden: ['SUMMARY'] })
    const visible = visibleWidgets(layout)
    expect(visible.map((w) => w.id)).not.toContain('SUMMARY')
    expect(visible.map((w) => w.id)).toContain('ATTENTION')
    // The first visible block is ATTENTION (SUMMARY hidden, compaction pulls it up).
    expect(visible[0].id).toBe('ATTENTION')
  })

  it('renders the default layout in registry order for both breakpoints', () => {
    const layout = parseDashboardLayout(null)
    expect(visibleWidgets(layout, [], 'desktop').map((w) => w.id)).toEqual(DEFAULT_WIDGET_ORDER)
    expect(visibleWidgets(layout, [], 'mobile').map((w) => w.id)).toEqual(DEFAULT_WIDGET_ORDER)
    // A legacy layout with the default order renders identically.
    const legacy = parseDashboardLayout({ order: DEFAULT_WIDGET_ORDER, hidden: [] })
    expect(visibleWidgets(legacy, [], 'desktop').map((w) => w.id)).toEqual(DEFAULT_WIDGET_ORDER)
  })

  it('omits widgets the viewer is not permitted to see', () => {
    const layout = parseDashboardLayout(null)
    const visible = visibleWidgets(layout, ['SWIFTPOS_SALES'])
    expect(visible.map((w) => w.id)).not.toContain('SWIFTPOS_SALES')
    expect(visible.map((w) => w.id)).toContain('ORDERS')
  })

  it('honours per-breakpoint hidden sets', () => {
    const base = parseDashboardLayout(null)
    const layout = {
      ...base,
      desktop: { ...base.desktop, hidden: ['ATTENTION'] },
      mobile: { ...base.mobile, hidden: ['ORDERS'] },
    }
    expect(visibleWidgets(layout, [], 'desktop').map((w) => w.id)).not.toContain('ATTENTION')
    expect(visibleWidgets(layout, [], 'desktop').map((w) => w.id)).toContain('ORDERS')
    expect(visibleWidgets(layout, [], 'mobile').map((w) => w.id)).not.toContain('ORDERS')
    expect(visibleWidgets(layout, [], 'mobile').map((w) => w.id)).toContain('ATTENTION')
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

  it('replaces LIVE_FLOOR with the full-width LIVE_STAFF widget (#369)', () => {
    const liveStaff = DASHBOARD_WIDGETS.find((w) => w.id === 'LIVE_STAFF')
    expect(liveStaff).toEqual({ id: 'LIVE_STAFF', label: 'LIVE STAFF', span: 'full' })
    expect(DEFAULT_WIDGET_ORDER).toContain('LIVE_STAFF')
    expect(DASHBOARD_WIDGETS.find((w) => w.id === 'LIVE_FLOOR')).toBeUndefined()
    expect(DEFAULT_WIDGET_ORDER).not.toContain('LIVE_FLOOR')
  })
})
