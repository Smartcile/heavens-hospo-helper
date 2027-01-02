import { describe, it, expect } from 'vitest'
import {
  OPS_AREAS, OPS_SUB_TABS, resolveOps,
  TEAM_TABS, EXECUTION_TABS, TRAINING_TABS, SETTINGS_TABS, COMPLIANCE_TABS, EVENTS_TABS,
  resolveTab, forwardSearch, hubUrl, SUPPLIERS_HREF, UOMS_HREF,
} from './hub-tabs'

describe('hub-tabs', () => {
  it('OPS HUB areas are the 5 sidebar destinations in Sell → Seat → Serve → Stock order', () => {
    expect(OPS_AREAS.map((t) => t.id)).toEqual(['menu', 'bookings', 'orders', 'customers', 'inventory'])
    expect(OPS_AREAS.map((t) => t.label)).toEqual([
      'MENU & SERVICES', 'BOOKINGS', 'ORDERS', 'CUSTOMERS', 'INVENTORY & STOCKTAKE',
    ])
  })

  it('each ops area has its own fine-tab set for the top bar', () => {
    expect(OPS_SUB_TABS.menu.map((s) => s.id)).toEqual(['menus', 'services'])
    expect(OPS_SUB_TABS.bookings.map((s) => s.id)).toEqual(['diary', 'table', 'deleted'])
    expect(OPS_SUB_TABS.orders.map((s) => s.id)).toEqual(['all', 'service', 'kitchen', 'foh', 'production', 'dockets'])
    expect(OPS_SUB_TABS.orders.find((s) => s.id === 'all')?.title).toContain('EVERY SYNCED ORDER')
    expect(OPS_SUB_TABS.inventory.map((s) => s.id)).toEqual(['products', 'inventory', 'recipes', 'menu-items', 'pantry', 'uoms', 'stocktake', 'purchasing', 'invoices', 'suppliers', 'automation'])
    expect(OPS_SUB_TABS.customers.map((s) => s.id)).toEqual(['bookings', 'members', 'parking'])
  })

  it('the three team hubs have their tab sets', () => {
    expect(TEAM_TABS.map((t) => t.id)).toEqual(['staff', 'licences', 'roster', 'meetings', 'availability', 'clocks', 'breaches', 'staff-breaches', 'payroll'])
    expect(EXECUTION_TABS.map((t) => t.id)).toEqual(['tasks', 'review', 'followups'])
    expect(TRAINING_TABS.map((t) => t.id)).toEqual(['playbook', 'templates', 'pathways', 'status'])
    // Floor plans moved to Events → Rooms & Plans; ROOMS lives in Settings;
    // SUPPLIERS and UNITS OF MEASURE moved to Ops → Inventory & Stocktake;
    // FILES and UPDATES are admin-only.
    expect(SETTINGS_TABS.map((t) => t.id)).toEqual(['general', 'sharing', 'venue', 'structure', 'rooms', 'weather', 'qrcodes', 'swiftpos', 'ivvy', 'ftp', 'files', 'updates'])
    expect(EVENTS_TABS.map((t) => t.id)).toContain('rooms')
    expect(resolveTab(EVENTS_TABS, 'rooms', null)).toEqual({ tab: 'rooms', sub: 'table-plans' })
    // The ROOMS sub-tab moved to Settings — a legacy URL falls back safely.
    expect(resolveTab(EVENTS_TABS, 'rooms', 'rooms')).toEqual({ tab: 'rooms', sub: 'table-plans' })
  })

  it('COMPLIANCE has the Chomp-style tab set', () => {
    expect(COMPLIANCE_TABS.map((t) => t.id)).toEqual([
      'tasks', 'deliveries', 'records', 'methods', 'certificates', 'alerts', 'loggers',
    ])
    expect(COMPLIANCE_TABS.map((t) => t.label)).toEqual([
      'TASKS', 'DELIVERIES', 'RECORDS', 'PROVEN METHODS', 'SUPPLIER CERTS', 'ALERTS', 'LOGGERS',
    ])
    expect(resolveTab(COMPLIANCE_TABS, null, null)).toEqual({ tab: 'tasks' })
    expect(resolveTab(COMPLIANCE_TABS, 'alerts', null)).toEqual({ tab: 'alerts' })
    expect(resolveTab(COMPLIANCE_TABS, 'bogus', null)).toEqual({ tab: 'tasks' })
    expect(hubUrl('/admin/compliance', 'deliveries')).toBe('/admin/compliance?tab=deliveries')
  })

  it('resolveTab falls back to the first tab and default sub-tabs', () => {
    expect(resolveTab(TEAM_TABS, 'payroll', null)).toEqual({ tab: 'payroll' })
    expect(resolveTab(SETTINGS_TABS, null, null)).toEqual({ tab: 'general' })
  })

  it('resolveOps resolves the area and defaults the fine sub-tab', () => {
    expect(resolveOps(null, null)).toEqual({ area: 'menu', sub: 'menus' })
    expect(resolveOps('bogus', null)).toEqual({ area: 'menu', sub: 'menus' })
    expect(resolveOps('orders', 'x')).toEqual({ area: 'orders', sub: 'service' })
    expect(resolveOps('menu', 'services')).toEqual({ area: 'menu', sub: 'services' })
    expect(resolveOps('inventory', 'products')).toEqual({ area: 'inventory', sub: 'products' })
    expect(resolveOps('inventory', 'stocktake')).toEqual({ area: 'inventory', sub: 'stocktake' })
    expect(resolveOps('inventory', 'recipes')).toEqual({ area: 'inventory', sub: 'recipes' })
    expect(resolveOps('inventory', 'menu-items')).toEqual({ area: 'inventory', sub: 'menu-items' })
    expect(resolveOps('inventory', 'pantry')).toEqual({ area: 'inventory', sub: 'pantry' })
    expect(resolveOps('inventory', 'uoms')).toEqual({ area: 'inventory', sub: 'uoms' })
    expect(resolveOps('inventory', 'suppliers')).toEqual({ area: 'inventory', sub: 'suppliers' })
    expect(resolveOps('inventory', 'automation')).toEqual({ area: 'inventory', sub: 'automation' })
    expect(resolveOps('inventory', 'bogus')).toEqual({ area: 'inventory', sub: 'inventory' })
    // Legacy bookmark from when recipes lived in MENU & SERVICES.
    expect(resolveOps('menu', 'recipes')).toEqual({ area: 'inventory', sub: 'recipes' })
    expect(resolveOps('bookings', null)).toEqual({ area: 'bookings', sub: 'table' })
    expect(resolveOps('bookings', 'diary')).toEqual({ area: 'bookings', sub: 'diary' })
    expect(resolveOps('customers', null)).toEqual({ area: 'customers', sub: 'bookings' })
    expect(resolveOps('customers', 'members')).toEqual({ area: 'customers', sub: 'members' })
    expect(resolveOps('customers', 'parking')).toEqual({ area: 'customers', sub: 'parking' })
  })

  it('forwardSearch keeps other params and drops tab/sub', () => {
    expect(forwardSearch({ date: '2026-08-14', tab: 'orders', sub: 'x' })).toBe('date=2026-08-14')
    expect(forwardSearch({ a: ['1', '2'], b: undefined, c: '3' })).toBe('a=1&c=3')
    expect(forwardSearch({})).toBe('')
  })

  it('hubUrl builds hub URLs with tab, sub and forwarded params', () => {
    expect(hubUrl('/admin/ops', 'orders')).toBe('/admin/ops?tab=orders')
    expect(hubUrl('/admin/team', 'payroll')).toBe('/admin/team?tab=payroll')
    expect(hubUrl('/admin/ops', 'menu', 'services')).toBe('/admin/ops?tab=menu&sub=services')
    expect(hubUrl('/admin/ops', 'inventory', 'stocktake')).toBe('/admin/ops?tab=inventory&sub=stocktake')
    expect(hubUrl('/admin/settings', 'structure', null, 'guide=abc')).toBe('/admin/settings?tab=structure&guide=abc')
    expect(hubUrl('/admin/execution', 'tasks', null, 'tab=x&guide=abc')).toBe('/admin/execution?tab=tasks&guide=abc')
  })

  it('exposes one shared SUPPLIERS URL in Ops → Inventory & Stocktake', () => {
    expect(SUPPLIERS_HREF).toBe('/admin/ops?tab=inventory&sub=suppliers')
  })

  it('exposes one shared UNITS OF MEASURE URL in Ops → Inventory & Stocktake', () => {
    expect(UOMS_HREF).toBe('/admin/ops?tab=inventory&sub=uoms')
  })
})
