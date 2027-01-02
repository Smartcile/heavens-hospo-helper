import { describe, it, expect } from 'vitest'
import {
  GRID_COLUMNS,
  GRID_GAP,
  GRID_ROW_HEIGHT,
  clampItem,
  collides,
  columnPitch,
  compactItems,
  gridMetrics,
  layoutForView,
  mergeVisibleItems,
  moveItem,
  nextFreeSlot,
  packItems,
  pixelDeltaToCells,
  rectsOverlap,
  resizeItem,
  type GridItem,
} from './dashboard-grid'

function item(id: string, x: number, y: number, w: number, h: number): GridItem {
  return { id, x, y, w, h }
}

describe('grid constants & metrics', () => {
  it('uses 12 desktop columns and 4 mobile columns', () => {
    expect(GRID_COLUMNS.desktop).toBe(12)
    expect(GRID_COLUMNS.mobile).toBe(4)
    expect(gridMetrics('desktop')).toEqual({
      cols: 12,
      rowHeight: GRID_ROW_HEIGHT.desktop,
      gap: GRID_GAP.desktop,
    })
    expect(gridMetrics('mobile').cols).toBe(4)
  })
})

describe('rectsOverlap / collides', () => {
  it('detects overlapping rectangles and ignores touching edges', () => {
    const a = item('a', 0, 0, 6, 2)
    expect(rectsOverlap(a, item('b', 5, 1, 6, 2))).toBe(true)
    expect(rectsOverlap(a, item('b', 6, 0, 6, 2))).toBe(false) // adjacent right
    expect(rectsOverlap(a, item('b', 0, 2, 6, 2))).toBe(false) // adjacent below
  })

  it('collides ignores the item with the same id', () => {
    const a = item('a', 0, 0, 6, 2)
    expect(collides(a, [a, item('b', 0, 0, 6, 2)])).toBe(true)
    expect(collides(a, [a])).toBe(false)
  })
})

describe('clampItem', () => {
  it('clamps negative/out-of-bounds coordinates and enforces min 1×1', () => {
    expect(clampItem(item('a', -5, -3, 0, 0), 12)).toEqual(item('a', 0, 0, 1, 1))
    expect(clampItem(item('a', 10, 0, 6, 2), 12)).toEqual(item('a', 6, 0, 6, 2))
    expect(clampItem(item('a', 0, 0, 99, 2), 12)).toEqual(item('a', 0, 0, 12, 2))
    expect(clampItem(item('a', 0, 0, 4, 2), 4)).toEqual(item('a', 0, 0, 4, 2))
  })

  it('rounds fractional values to integer cells', () => {
    expect(clampItem(item('a', 1.6, 2.4, 3.5, 1.2), 12)).toEqual(item('a', 2, 2, 4, 1))
  })
})

describe('compactItems', () => {
  it('packs items upward with no gaps and deterministic y-then-x order', () => {
    const compacted = compactItems(
      [item('a', 0, 4, 12, 2), item('b', 6, 6, 6, 2), item('c', 0, 8, 6, 3)],
      12,
    )
    // a takes the full first row; b stays in the right column beside c (which
    // is sorted first because it has a smaller original y), then c.
    expect(compacted).toEqual([
      item('a', 0, 0, 12, 2),
      item('c', 0, 2, 6, 3),
      item('b', 6, 2, 6, 2),
    ])
  })

  it('removes vertical holes, keeps order, and never overlaps', () => {
    const compacted = compactItems(
      [item('a', 0, 0, 6, 2), item('b', 0, 10, 6, 2), item('c', 6, 10, 6, 2)],
      12,
    )
    for (let i = 0; i < compacted.length; i += 1) {
      for (let j = i + 1; j < compacted.length; j += 1) {
        expect(rectsOverlap(compacted[i], compacted[j])).toBe(false)
      }
    }
    expect(compacted.find((i) => i.id === 'a')).toEqual(item('a', 0, 0, 6, 2))
    expect(compacted.find((i) => i.id === 'b')).toEqual(item('b', 0, 2, 6, 2))
    // c stays beside b at the compacted row instead of leapfrogging above it.
    expect(compacted.find((i) => i.id === 'c')).toEqual(item('c', 6, 2, 6, 2))
  })

  it('does not let a later item jump above an earlier one into a free column', () => {
    const compacted = compactItems(
      [item('a', 0, 0, 6, 3), item('b', 0, 5, 12, 2), item('c', 6, 7, 6, 1)],
      12,
    )
    expect(compacted.find((i) => i.id === 'b')).toEqual(item('b', 0, 3, 12, 2))
    expect(compacted.find((i) => i.id === 'c')?.y).toBeGreaterThanOrEqual(3)
  })

  it('resolves overlapping input by pushing later items down', () => {
    const compacted = compactItems([item('a', 0, 0, 6, 2), item('b', 0, 0, 6, 2)], 12)
    expect(compacted).toEqual([item('a', 0, 0, 6, 2), item('b', 0, 2, 6, 2)])
  })
})

describe('layoutForView', () => {
  it('drops hidden and excluded ids so they occupy no grid space', () => {
    const view = {
      items: [
        item('a', 0, 0, 12, 2),
        item('b', 0, 2, 6, 2),
        item('c', 0, 4, 6, 2),
        item('d', 6, 4, 6, 2),
      ],
      hidden: ['b'],
    }
    const visible = layoutForView(view, ['c'], 12)
    expect(visible.map((i) => i.id)).toEqual(['a', 'd'])
    // d moves up beside a (hidden b and excluded c take no space).
    expect(visible.find((i) => i.id === 'd')).toEqual(item('d', 6, 2, 6, 2))
  })

  it('does not mutate stored items', () => {
    const items = [item('a', 0, 5, 6, 2), item('b', 6, 5, 6, 2)]
    const copy = items.map((i) => ({ ...i }))
    layoutForView({ items, hidden: [] }, [], 12)
    expect(items).toEqual(copy)
  })

  it('returns a valid compacted layout when an unhidden item is re-included', () => {
    const items = [
      item('a', 0, 0, 12, 2),
      item('b', 0, 2, 6, 3),
      item('c', 0, 2, 6, 1), // stored overlapping position after previous compaction
    ]
    const visible = layoutForView({ items, hidden: ['c'] }, [], 12)
    expect(visible).toEqual([item('a', 0, 0, 12, 2), item('b', 0, 2, 6, 3)])

    const all = layoutForView({ items, hidden: [] }, [], 12)
    expect(rectsOverlap(all[1], all[2])).toBe(false)
  })
})

describe('moveItem', () => {
  it('moves an item and pushes colliding neighbours down, then compacts', () => {
    const items = [item('a', 0, 0, 6, 2), item('b', 6, 0, 6, 2)]
    const moved = moveItem(items, 'a', 6, 0, 12)
    expect(moved.find((i) => i.id === 'a')).toEqual(item('a', 6, 0, 6, 2))
    expect(moved.find((i) => i.id === 'b')).toEqual(item('b', 6, 2, 6, 2))
    expect(rectsOverlap(moved[0], moved[1])).toBe(false)
  })

  it('clamps the target to the grid bounds', () => {
    const items = [item('a', 0, 0, 6, 2)]
    const moved = moveItem(items, 'a', 99, 0, 12)
    expect(moved[0]).toEqual(item('a', 6, 0, 6, 2))
    const left = moveItem(items, 'a', -4, 0, 12)
    expect(left[0]).toEqual(item('a', 0, 0, 6, 2))
  })

  it('pushes a full-width neighbour below when dropped onto it', () => {
    const items = [item('top', 0, 0, 12, 2), item('bottom', 0, 2, 12, 2)]
    const moved = moveItem(items, 'bottom', 0, 0, 12)
    expect(moved.find((i) => i.id === 'bottom')?.y).toBe(0)
    expect(moved.find((i) => i.id === 'top')?.y).toBe(2)
    expect(rectsOverlap(moved[0], moved[1])).toBe(false)
  })

  it('ignores unknown ids', () => {
    const items = [item('a', 0, 0, 6, 2)]
    expect(moveItem(items, 'nope', 6, 4, 12)).toEqual([item('a', 0, 0, 6, 2)])
  })

  it('swaps a full-width block downward past the block below it (desktop)', () => {
    const items = [item('A', 0, 0, 12, 2), item('B', 0, 2, 12, 3)]
    const moved = moveItem(items, 'A', 0, 1, 12)
    expect(moved.find((i) => i.id === 'B')).toEqual(item('B', 0, 0, 12, 3))
    expect(moved.find((i) => i.id === 'A')).toEqual(item('A', 0, 3, 12, 2))
    const further = moveItem(items, 'A', 0, 4, 12)
    expect(further.find((i) => i.id === 'B')?.y).toBe(0)
    expect(further.find((i) => i.id === 'A')?.y).toBe(3)
  })

  it('swaps a single-column block downward for dr=1..4 (mobile)', () => {
    const items = [item('A', 0, 0, 4, 3), item('B', 0, 3, 4, 2)]
    for (const dr of [1, 2, 3, 4]) {
      const moved = moveItem(items, 'A', 0, dr, 4)
      expect(moved.find((i) => i.id === 'B')).toEqual(item('B', 0, 0, 4, 2))
      expect(moved.find((i) => i.id === 'A')).toEqual(item('A', 0, 2, 4, 3))
      expect(rectsOverlap(moved[0], moved[1])).toBe(false)
    }
  })

  it('still moves a block upward above the block it lands on', () => {
    const items = [item('A', 0, 2, 4, 2), item('B', 0, 0, 4, 3)]
    const moved = moveItem(items, 'A', 0, 0, 4)
    expect(moved.find((i) => i.id === 'A')).toEqual(item('A', 0, 0, 4, 2))
    expect(moved.find((i) => i.id === 'B')).toEqual(item('B', 0, 2, 4, 3))
  })

  it('compacts a block dropped into empty space below with no gap', () => {
    const items = [item('A', 0, 0, 4, 2)]
    expect(moveItem(items, 'A', 0, 5, 4)).toEqual([item('A', 0, 0, 4, 2)])
  })
})

describe('resizeItem', () => {
  it('resizes and pushes neighbours down', () => {
    const items = [item('a', 0, 0, 6, 2), item('b', 6, 0, 6, 2)]
    const resized = resizeItem(items, 'a', 12, 2, 12)
    expect(resized.find((i) => i.id === 'a')).toEqual(item('a', 0, 0, 12, 2))
    expect(resized.find((i) => i.id === 'b')).toEqual(item('b', 6, 2, 6, 2))
  })

  it('enforces a minimum 1×1 size and never exceeds the grid width', () => {
    const items = [item('a', 8, 0, 4, 2)]
    const resized = resizeItem(items, 'a', 99, 0, 12)
    // x=8 leaves only 4 columns; height clamps to 1.
    expect(resized[0]).toEqual(item('a', 8, 0, 4, 1))
    const shrunk = resizeItem(items, 'a', -3, -3, 12)
    expect(shrunk[0]).toEqual(item('a', 8, 0, 1, 1))
  })

  it('shrinking compacts items upward', () => {
    const items = [item('a', 0, 0, 12, 4), item('b', 0, 4, 12, 2)]
    const resized = resizeItem(items, 'a', 12, 2, 12)
    expect(resized.find((i) => i.id === 'b')?.y).toBe(2)
  })

  it('ignores unknown ids', () => {
    const items = [item('a', 0, 0, 6, 2)]
    expect(resizeItem(items, 'nope', 12, 2, 12)).toEqual([item('a', 0, 0, 6, 2)])
  })
})

describe('mergeVisibleItems', () => {
  it('applies visible updates while keeping hidden stored slots', () => {
    const all = [item('a', 0, 0, 6, 2), item('hidden', 6, 0, 6, 2)]
    const merged = mergeVisibleItems(all, [item('a', 6, 0, 6, 2)])
    expect(merged).toEqual([item('a', 6, 0, 6, 2), item('hidden', 6, 0, 6, 2)])
  })
})

describe('packItems / nextFreeSlot', () => {
  it('packs seeds in order into rows and wraps when a seed does not fit', () => {
    const packed = packItems(
      [
        { id: 'a', w: 6, h: 2 },
        { id: 'b', w: 6, h: 3 },
        { id: 'c', w: 12, h: 2 },
        { id: 'd', w: 4, h: 1 },
      ],
      12,
    )
    expect(packed).toEqual([
      item('a', 0, 0, 6, 2),
      item('b', 6, 0, 6, 3),
      item('c', 0, 3, 12, 2),
      item('d', 0, 5, 4, 1),
    ])
  })

  it('stacks full-width mobile items in order', () => {
    const packed = packItems(
      [
        { id: 'a', w: 4, h: 2 },
        { id: 'b', w: 4, h: 3 },
      ],
      4,
    )
    expect(packed).toEqual([item('a', 0, 0, 4, 2), item('b', 0, 2, 4, 3)])
  })

  it('finds the first free slot scanning rows then columns', () => {
    const items = [item('a', 0, 0, 12, 2), item('b', 0, 2, 6, 3)]
    expect(nextFreeSlot(items, 6, 1, 12)).toEqual({ x: 6, y: 2 })
    expect(nextFreeSlot(items, 12, 1, 12)).toEqual({ x: 0, y: 5 })
  })

  it('honours a minY floor so ordered packing never places a later block above an earlier one', () => {
    const items = [item('a', 0, 0, 12, 2), item('b', 0, 2, 6, 3)]
    // Without a floor a half-width block would fill the gap at (6,2); with the
    // floor it is placed below the previous block's top row.
    expect(nextFreeSlot(items, 6, 1, 12, 2)).toEqual({ x: 6, y: 2 })
    expect(nextFreeSlot(items, 6, 1, 12, 5)).toEqual({ x: 0, y: 5 })
    expect(nextFreeSlot(items, 12, 1, 12, 2)).toEqual({ x: 0, y: 5 })
  })
})

describe('pixel↔cell maths', () => {
  it('computes column pitch including the gap', () => {
    // 12 columns with 16px gaps in a 1220px container => each pitch is 103px.
    expect(columnPitch(1220, 12, 16)).toBeCloseTo(103)
    expect(columnPitch(0, 12, 16)).toBe(0)
  })

  it('converts pixel deltas to rounded cell deltas for each breakpoint', () => {
    // desktop: width 1220 → col pitch 103, row pitch 96 + 16 = 112
    expect(pixelDeltaToCells(103 * 2, 112, 1220, 'desktop')).toEqual({ dc: 2, dr: 1 })
    expect(pixelDeltaToCells(50, 55, 1220, 'desktop')).toEqual({ dc: 0, dr: 0 })
    // mobile: 4 columns, width 412 with 12px gaps → col pitch 106; row pitch 88 + 12 = 100
    expect(pixelDeltaToCells(-212, 200, 412, 'mobile')).toEqual({ dc: -2, dr: 2 })
  })

  it('returns zero horizontal cells when the container has no width', () => {
    expect(pixelDeltaToCells(100, 100, 0, 'desktop')).toEqual({ dc: 0, dr: 1 })
    expect(pixelDeltaToCells(100, 0, 0, 'desktop')).toEqual({ dc: 0, dr: 0 })
  })
})
