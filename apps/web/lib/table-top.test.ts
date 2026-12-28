import { describe, it, expect } from 'vitest'
import {
  classifyTableTopItem,
  computeSetupItemTotals,
  fitTableTopView,
  layoutTableTop,
  type TableTopBomItem,
} from '@/lib/table-top'
import {
  chairWorldPlacements,
  defaultChairSlots,
  outlineOf,
  type FurnitureGeometry,
} from '@/lib/furniture'
import {
  calculateSetupInventory,
  pointInPolygon,
  type InventoryStock,
  type TableProfileWithBom,
} from '@/lib/floorplan-inventory'
import type { SetupItemInput, TableProfileBomItem } from '@hospo-ops/types'

const RECT: FurnitureGeometry = { shape: 'RECTANGLE', width: 120, depth: 60 }
const ROUND: FurnitureGeometry = { shape: 'CIRCLE', width: 150, depth: 150 }
const L_SHAPE = [
  { x: 0, y: 0 },
  { x: 200, y: 0 },
  { x: 200, y: 100 },
  { x: 100, y: 100 },
  { x: 100, y: 200 },
  { x: 0, y: 200 },
]
const POLY: FurnitureGeometry = { shape: 'POLYGON', width: 200, depth: 200, vertices: L_SHAPE }

const DEMO_BOM: TableTopBomItem[] = [
  { inventoryItemId: 'inv-cutlery', name: 'CUTLERY SET', quantity: 2, perChair: true },
  { inventoryItemId: 'inv-napkin', name: 'LINEN NAPKIN', quantity: 1, perChair: true },
  { inventoryItemId: 'inv-glass', name: 'WINE GLASS', quantity: 2, perChair: true },
  { inventoryItemId: 'inv-plate', name: 'DINNER PLATE', quantity: 1, perChair: true },
  { inventoryItemId: 'inv-salt', name: 'SALT & PEPPER SET', quantity: 1, perChair: false },
  { inventoryItemId: 'inv-candle', name: 'TABLE CANDLE', quantity: 1, perChair: false },
  { inventoryItemId: 'inv-cloth', name: 'WHITE TABLECLOTH', quantity: 1, perChair: false },
]

function chairsFor(geom: FurnitureGeometry, opts: { seatingDensity?: number | null; maxHeadChairs?: number } = {}) {
  const slots = defaultChairSlots(geom, {
    seatingDensity: opts.seatingDensity ?? 60,
    maxHeadChairs: opts.maxHeadChairs ?? 1,
  })
  return chairWorldPlacements(geom, { x: 0, y: 0, rotation: 0 }, slots)
}

function insideOutline(geom: FurnitureGeometry, x: number, y: number): boolean {
  return pointInPolygon(x, y, outlineOf(geom))
}

function chairCorners(
  chair: { x: number; y: number; rotation: number },
  width: number,
  depth: number,
): { x: number; y: number }[] {
  const rad = ((chair.rotation - 90) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return [
    [-width / 2, -depth / 2],
    [width / 2, -depth / 2],
    [width / 2, depth / 2],
    [-width / 2, depth / 2],
  ].map(([lx, ly]) => ({
    x: chair.x + lx * cos - ly * sin,
    y: chair.y + lx * sin + ly * cos,
  }))
}

describe('classifyTableTopItem', () => {
  it('classifies the demo BOM names', () => {
    expect(classifyTableTopItem('CUTLERY SET')).toBe('CUTLERY')
    expect(classifyTableTopItem('LINEN NAPKIN')).toBe('NAPKIN')
    expect(classifyTableTopItem('WINE GLASS')).toBe('GLASS')
    expect(classifyTableTopItem('DINNER PLATE')).toBe('PLATE')
    expect(classifyTableTopItem('SALT & PEPPER SET')).toBe('SALT_PEPPER')
    expect(classifyTableTopItem('TABLE CANDLE')).toBe('CANDLE')
    expect(classifyTableTopItem('WHITE TABLECLOTH')).toBe('CLOTH')
  })

  it('falls back to OTHER for free-text names', () => {
    expect(classifyTableTopItem('BREAD BASKET')).toBe('OTHER')
    expect(classifyTableTopItem('')).toBe('OTHER')
    expect(classifyTableTopItem(null)).toBe('OTHER')
  })

  it('classifies salt dishes as seasoning rather than a plate', () => {
    expect(classifyTableTopItem('SALT DISH')).toBe('SALT_PEPPER')
    expect(classifyTableTopItem('PEPPER SHAKER')).toBe('SALT_PEPPER')
  })
})

describe('layoutTableTop', () => {
  it('returns nothing for an empty BOM', () => {
    const chairs = chairsFor(RECT)
    expect(layoutTableTop(RECT, chairs, [])).toEqual([])
  })

  it('places per-chair items once per seat with their quantity, and per-table items once per table', () => {
    const chairs = chairsFor(RECT)
    const layout = layoutTableTop(RECT, chairs, DEMO_BOM)

    const cutlery = layout.filter((i) => i.inventoryItemId === 'inv-cutlery')
    expect(cutlery).toHaveLength(chairs.length)
    expect(cutlery.every((i) => i.perChair && i.quantity === 2 && i.seatIndex !== null)).toBe(true)
    // Total copies = seats × quantity.
    expect(cutlery.reduce((sum, i) => sum + i.quantity, 0)).toBe(chairs.length * 2)

    const plates = layout.filter((i) => i.inventoryItemId === 'inv-plate')
    expect(plates).toHaveLength(chairs.length)
    expect(new Set(plates.map((p) => p.seatIndex)).size).toBe(chairs.length)

    const perTable = layout.filter((i) => !i.perChair)
    expect(perTable).toHaveLength(3)
    expect(perTable.every((i) => i.seatIndex === null)).toBe(true)
    expect(perTable.map((i) => i.kind).sort()).toEqual(['CANDLE', 'CLOTH', 'SALT_PEPPER'])
  })

  it('keeps rectangle placements inside the table surface', () => {
    const chairs = chairsFor(RECT)
    const layout = layoutTableTop(RECT, chairs, DEMO_BOM)
    expect(layout.length).toBeGreaterThan(0)
    for (const item of layout) {
      expect(item.x).toBeGreaterThan(0)
      expect(item.x).toBeLessThan(RECT.width)
      expect(item.y).toBeGreaterThan(0)
      expect(item.y).toBeLessThan(RECT.depth)
    }
  })

  it('arranges per-table items around the table centre', () => {
    const layout = layoutTableTop(RECT, [], [
      { inventoryItemId: 'a', name: 'SALT', quantity: 1, perChair: false },
      { inventoryItemId: 'b', name: 'CANDLE', quantity: 1, perChair: false },
    ])
    expect(layout).toHaveLength(2)
    const cx = RECT.width / 2
    const cy = RECT.depth / 2
    for (const item of layout) {
      expect(Math.hypot(item.x - cx, item.y - cy)).toBeGreaterThan(0)
    }
    // Symmetric around the centre.
    expect(layout[0].x + layout[1].x).toBeCloseTo(cx * 2, 1)
    expect(layout[0].y + layout[1].y).toBeCloseTo(cy * 2, 1)
  })

  it('produces valid in-bounds positions for circles and polygons', () => {
    for (const geom of [ROUND, POLY]) {
      const chairs = chairsFor(geom)
      expect(chairs.length).toBeGreaterThan(0)
      const layout = layoutTableTop(geom, chairs, DEMO_BOM)
      expect(layout.length).toBeGreaterThan(0)
      for (const item of layout) {
        expect(insideOutline(geom, item.x, item.y)).toBe(true)
      }
    }
  })

  it('keeps per-table items inside a concave C-shape whose centroid is outside', () => {
    const cShape: FurnitureGeometry = {
      shape: 'POLYGON',
      width: 200,
      depth: 200,
      vertices: [
        { x: 0, y: 0 },
        { x: 200, y: 0 },
        { x: 200, y: 50 },
        { x: 50, y: 50 },
        { x: 50, y: 150 },
        { x: 200, y: 150 },
        { x: 200, y: 200 },
        { x: 0, y: 200 },
      ],
    }
    const layout = layoutTableTop(cShape, [], [
      { inventoryItemId: 'salt', name: 'SALT', quantity: 1, perChair: false },
      { inventoryItemId: 'candle', name: 'CANDLE', quantity: 1, perChair: false },
      { inventoryItemId: 'cloth', name: 'CLOTH', quantity: 1, perChair: false },
    ])
    expect(layout).toHaveLength(3)
    for (const item of layout) {
      expect(insideOutline(cShape, item.x, item.y)).toBe(true)
    }
  })

  it('does not place per-chair items when there are no chairs', () => {
    const layout = layoutTableTop(RECT, [], DEMO_BOM)
    expect(layout.every((i) => !i.perChair)).toBe(true)
    expect(layout).toHaveLength(3)
  })

  it('keeps a per-seat cluster readable when quantity > 1', () => {
    const chairs = chairsFor(RECT, { maxHeadChairs: 0 })
    const layout = layoutTableTop(RECT, chairs, [
      { inventoryItemId: 'inv-glass', name: 'WINE GLASS', quantity: 2, perChair: true },
    ])
    expect(layout).toHaveLength(chairs.length)
    for (const item of layout) {
      expect(item.quantity).toBe(2)
      expect(item.kind).toBe('GLASS')
      expect(insideOutline(RECT, item.x, item.y)).toBe(true)
    }
  })
})

describe('fitTableTopView', () => {
  it('fits the outline when there are no chairs', () => {
    const view = fitTableTopView(RECT, [])
    expect(view.x).toBeLessThan(0)
    expect(view.y).toBeLessThan(0)
    expect(view.x + view.width).toBeGreaterThan(RECT.width)
    expect(view.y + view.height).toBeGreaterThan(RECT.depth)
  })

  it.each([
    ['rectangle', RECT],
    ['circle', ROUND],
    ['polygon', POLY],
  ] as const)('includes real chair extents for a %s', (_name, geom) => {
    const chairs = chairsFor(geom)
    const chairWidth = 42
    const chairDepth = 40
    const view = fitTableTopView(geom, chairs, { width: chairWidth, depth: chairDepth })
    const bare = fitTableTopView(geom, [], { width: chairWidth, depth: chairDepth })
    // Chairs push the fitted view out past the bare outline.
    expect(view.width).toBeGreaterThan(bare.width)
    expect(view.height).toBeGreaterThan(bare.height)

    for (const chair of chairs) {
      for (const corner of chairCorners(chair, chairWidth, chairDepth)) {
        expect(corner.x).toBeGreaterThanOrEqual(view.x - 1e-6)
        expect(corner.y).toBeGreaterThanOrEqual(view.y - 1e-6)
        expect(corner.x).toBeLessThanOrEqual(view.x + view.width + 1e-6)
        expect(corner.y).toBeLessThanOrEqual(view.y + view.height + 1e-6)
      }
    }
  })
})

// ── Totals ──

function profile(
  id: string,
  chairCount: number,
  seatingDensity: number | null,
  bomItems: TableProfileBomItem[],
  width = 80,
  depth = 80,
): TableProfileWithBom {
  return { id, name: id, chairCount, seatingDensity, width, depth, maxHeadChairs: 1, bomItems }
}

function table(
  id: string,
  profileId: string,
  x: number,
  groupId: string | null = null,
  legacy = false,
): SetupItemInput {
  return legacy
    ? { id, tableProfileId: profileId, x, y: 0, rotation: 0, width: 80, depth: 80, tableGroupId: groupId }
    : { id, furnitureItemId: profileId, x, y: 0, rotation: 0, width: 80, depth: 80, tableGroupId: groupId }
}

function stock(itemId: string, name: string, available: number, unit?: string): InventoryStock {
  return { itemId, name, available, unit }
}

describe('computeSetupItemTotals', () => {
  const p8 = profile('p8', 8, null, [
    { inventoryItemId: 'inv-fork', name: 'DINNER FORK', quantity: 1, perChair: true, unit: 'EA' },
    { inventoryItemId: 'inv-salt', name: 'SALT SHAKER', quantity: 1, perChair: false, unit: 'EA' },
  ])

  it('includes every required line, with shortages flagged and sufficient items kept', () => {
    const items = [table('t1', 'p8', 0), table('t2', 'p8', 200)]
    const profiles = new Map([['p8', p8]])
    const inv = new Map([
      ['inv-fork', stock('inv-fork', 'DINNER FORK', 10, 'EA')],
      ['inv-salt', stock('inv-salt', 'SALT SHAKER', 5, 'EA')],
    ])
    const totals = computeSetupItemTotals(items, profiles, inv)
    expect(totals).toHaveLength(2)
    const fork = totals.find((t) => t.itemId === 'inv-fork')!
    expect(fork).toMatchObject({ required: 16, available: 10, shortage: 6 })
    const salt = totals.find((t) => t.itemId === 'inv-salt')!
    expect(salt).toMatchObject({ required: 2, available: 5, shortage: 0 })

    // Totals agree with the shortage-list calculator.
    const shortages = calculateSetupInventory(items, profiles, inv)
    expect(shortages).toHaveLength(1)
    expect(shortages[0]).toMatchObject({
      itemId: fork.itemId, itemName: fork.itemName, required: fork.required,
      available: fork.available, shortage: fork.shortage,
    })
  })

  it('uses the same grouped effective-chair rules as calculateSetupInventory', () => {
    const dense = profile('p8d', 8, 60, [
      { inventoryItemId: 'inv-chair', name: 'CHAIR', quantity: 1, perChair: true },
      { inventoryItemId: 'inv-salt', name: 'SALT', quantity: 1, perChair: false },
    ])
    const items = [table('a', 'p8d', 0, 'grp'), table('b', 'p8d', 80, 'grp')]
    const profiles = new Map([['p8d', dense]])
    // Two 80×80 tables joined edge-to-edge at 60cm/chair seat 6 around the
    // merged 160×80 outline (3 per long side, none added on the short ends).
    const inv = new Map([
      ['inv-chair', stock('inv-chair', 'CHAIR', 8)],
      ['inv-salt', stock('inv-salt', 'SALT', 2)],
    ])
    expect(calculateSetupInventory(items, profiles, inv)).toEqual([])
    const totals = computeSetupItemTotals(items, profiles, inv)
    expect(totals.find((t) => t.itemId === 'inv-chair')).toMatchObject({ required: 6, shortage: 0 })
    expect(totals.find((t) => t.itemId === 'inv-salt')).toMatchObject({ required: 2, shortage: 0 })
    // Lower stock yields the same shortage the classic calculator reports.
    const tight = new Map([
      ['inv-chair', stock('inv-chair', 'CHAIR', 4)],
      ['inv-salt', stock('inv-salt', 'SALT', 2)],
    ])
    const shortages = calculateSetupInventory(items, profiles, tight)
    const chairTotal = computeSetupItemTotals(items, profiles, tight)
      .find((t) => t.itemId === 'inv-chair')!
    expect(shortages.find((s) => s.itemId === 'inv-chair')).toMatchObject({
      required: chairTotal.required,
      available: chairTotal.available,
      shortage: chairTotal.shortage,
    })
  })

  it('still tallies legacy placements that only carry tableProfileId', () => {
    const items = [table('t1', 'p8', 0, null, true)]
    const profiles = new Map([['p8', p8]])
    const totals = computeSetupItemTotals(items, profiles, new Map())
    expect(totals.find((t) => t.itemId === 'inv-fork')).toMatchObject({
      required: 8, available: 0, shortage: 8,
    })
  })

  it('falls back to the BOM name/unit when inventory stock is absent', () => {
    const items = [table('t1', 'p8', 0)]
    const totals = computeSetupItemTotals(items, new Map([['p8', p8]]), new Map())
    const fork = totals.find((t) => t.itemId === 'inv-fork')!
    expect(fork.itemName).toBe('DINNER FORK')
    expect(fork.unit).toBe('EA')
    expect(fork.available).toBe(0)
    expect(fork.shortage).toBe(8)
  })

  it('treats zero stock as a full shortage and returns empty for an empty layout', () => {
    const zero = new Map([
      ['inv-fork', stock('inv-fork', 'DINNER FORK', 0)],
      ['inv-salt', stock('inv-salt', 'SALT SHAKER', 0)],
    ])
    const totals = computeSetupItemTotals(
      [table('t1', 'p8', 0)],
      new Map([['p8', p8]]),
      zero,
    )
    expect(totals.find((t) => t.itemId === 'inv-fork')!.shortage).toBe(8)
    expect(totals.find((t) => t.itemId === 'inv-salt')!.shortage).toBe(1)
    expect(computeSetupItemTotals([], new Map([['p8', p8]]), zero)).toEqual([])
  })
})
