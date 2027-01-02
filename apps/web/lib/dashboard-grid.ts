// Pure block-grid engine for the admin dashboard (#707). No React, no Prisma:
// every function works on plain items { id, x, y, w, h } in integer grid cells
// (x/y = top-left cell, w/h = span) so the layout maths can be unit-tested.

export type DashboardBreakpoint = 'desktop' | 'mobile'

export interface GridItem {
  id: string
  x: number
  y: number
  w: number
  h: number
}

export interface GridView {
  items: GridItem[]
  hidden: string[]
}

export interface GridItemSeed {
  id: string
  w: number
  h: number
}

export const GRID_COLUMNS: Record<DashboardBreakpoint, number> = {
  desktop: 12,
  mobile: 4,
}

export const GRID_ROW_HEIGHT: Record<DashboardBreakpoint, number> = {
  desktop: 96,
  mobile: 88,
}

export const GRID_GAP: Record<DashboardBreakpoint, number> = {
  desktop: 16,
  mobile: 12,
}

/** Tailwind `lg` breakpoint: at or above this width the desktop layout applies. */
export const GRID_DESKTOP_QUERY = '(min-width: 1024px)'

export function gridMetrics(breakpoint: DashboardBreakpoint): {
  cols: number
  rowHeight: number
  gap: number
} {
  return {
    cols: GRID_COLUMNS[breakpoint],
    rowHeight: GRID_ROW_HEIGHT[breakpoint],
    gap: GRID_GAP[breakpoint],
  }
}

function toInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
}

function safeCols(cols: number): number {
  return Math.max(1, Math.floor(Number.isFinite(cols) ? cols : 1))
}

/** Clamp an item to the grid: min 1×1, at most `cols` wide, x/y non-negative. */
export function clampItem(item: GridItem, cols: number): GridItem {
  const maxCols = safeCols(cols)
  const w = Math.max(1, Math.min(maxCols, toInt(item.w, 1)))
  const h = Math.max(1, toInt(item.h, 1))
  const x = Math.max(0, Math.min(maxCols - w, toInt(item.x, 0)))
  const y = Math.max(0, toInt(item.y, 0))
  return { id: item.id, x, y, w, h }
}

export function rectsOverlap(a: GridItem, b: GridItem): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
}

/** True when `item` overlaps any other item (same id is ignored). */
export function collides(item: GridItem, items: readonly GridItem[]): boolean {
  return items.some((other) => other.id !== item.id && rectsOverlap(item, other))
}

function sortByPosition(items: readonly GridItem[]): GridItem[] {
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))
}

/**
 * Gravity-up placement in the given order: each item is placed at the first
 * free row at or below the previously placed item's top row (so later items
 * never leapfrog above earlier ones), resolving overlaps by pushing the later
 * item down. A well-formed non-overlapping input compacts like gravity up.
 */
function settleItems(sorted: readonly GridItem[]): GridItem[] {
  const placed: GridItem[] = []
  let minY = 0
  for (const item of sorted) {
    let y = minY
    while (placed.some((p) => rectsOverlap({ ...item, y }, p))) y += 1
    placed.push({ ...item, y })
    minY = y
  }
  return sortByPosition(placed)
}

/** Compact items upward with no gaps; deterministic order and no overlap. */
export function compactItems(items: readonly GridItem[], cols: number): GridItem[] {
  const clamped = items.map((item) => clampItem(item, cols))
  return settleItems(sortByPosition(clamped))
}

/** First free slot for a w×h block, scanning rows from `minY` then columns. */
export function nextFreeSlot(
  items: readonly GridItem[],
  w: number,
  h: number,
  cols: number,
  minY = 0,
): { x: number; y: number } {
  const maxCols = safeCols(cols)
  const width = Math.max(1, Math.min(maxCols, toInt(w, 1)))
  const height = Math.max(1, toInt(h, 1))
  const startY = Math.max(0, toInt(minY, 0))
  for (let y = startY; ; y += 1) {
    for (let x = 0; x <= maxCols - width; x += 1) {
      const candidate: GridItem = { id: '__candidate__', x, y, w: width, h: height }
      if (!items.some((item) => rectsOverlap(candidate, item))) return { x, y }
    }
  }
}

/**
 * Pack seeds in order into rows: a seed that does not fit the remaining row
 * moves to a new row below the tallest block of the current row. Used for the
 * default layout of a widget order.
 */
export function packItems(seeds: readonly GridItemSeed[], cols: number): GridItem[] {
  const maxCols = safeCols(cols)
  const placed: GridItem[] = []
  let cursorX = 0
  let cursorY = 0
  let rowHeight = 0
  for (const seed of seeds) {
    const w = Math.max(1, Math.min(maxCols, toInt(seed.w, 1)))
    const h = Math.max(1, toInt(seed.h, 1))
    if (cursorX > 0 && cursorX + w > maxCols) {
      cursorY += rowHeight
      cursorX = 0
      rowHeight = 0
    }
    placed.push({ id: seed.id, x: cursorX, y: cursorY, w, h })
    cursorX += w
    rowHeight = Math.max(rowHeight, h)
    if (cursorX >= maxCols) {
      cursorY += rowHeight
      cursorX = 0
      rowHeight = 0
    }
  }
  return placed
}

/**
 * Drop hidden/excluded items (they occupy no space) and settle the remaining
 * items into a compact, non-overlapping layout.
 */
export function layoutForView(
  view: GridView,
  excludedIds: Iterable<string> | undefined,
  cols: number,
): GridItem[] {
  const excluded = new Set<string>(view.hidden)
  if (excludedIds) {
    for (const id of excludedIds) excluded.add(id)
  }
  const visible = view.items.filter((item) => !excluded.has(item.id))
  return compactItems(visible, cols)
}

/**
 * Place `anchor` at its requested rect and reflow the rest of the layout:
 * remove the anchor, compact the other items upward (so rows it vacated close
 * up and blocks below can move up), then re-insert the anchor at its target y
 * (winning ties at the same y) and settle everyone. Moving a block down
 * therefore reorders/swaps past the blocks it lands on, moving up pushes
 * colliding blocks down, and empty space still compacts without gaps.
 */
function resolveWithAnchor(items: readonly GridItem[], anchor: GridItem, cols: number): GridItem[] {
  const maxCols = safeCols(cols)
  const pinned = clampItem(anchor, maxCols)
  const others = sortByPosition(
    items.filter((item) => item.id !== pinned.id).map((item) => clampItem(item, maxCols)),
  )
  const settledOthers = settleItems(others)
  const order = [...settledOthers, pinned].sort((a, b) => {
    if (a.y !== b.y) return a.y - b.y
    if (a.id === pinned.id && b.id === pinned.id) return 0
    if (a.id === pinned.id) return -1
    if (b.id === pinned.id) return 1
    return a.x - b.x || a.id.localeCompare(b.id)
  })
  return settleItems(order)
}

/** Move a widget to (x, y): clamp, push neighbours down, compact. */
export function moveItem(
  items: readonly GridItem[],
  id: string,
  x: number,
  y: number,
  cols: number,
): GridItem[] {
  const current = items.find((item) => item.id === id)
  if (!current) return items.map((item) => clampItem(item, cols))
  const anchor = clampItem({ ...current, x, y }, cols)
  return resolveWithAnchor(items, anchor, cols)
}

/** Resize a widget to w×h (keeping its x/y): clamp, push neighbours down, compact. */
export function resizeItem(
  items: readonly GridItem[],
  id: string,
  w: number,
  h: number,
  cols: number,
): GridItem[] {
  const current = items.find((item) => item.id === id)
  if (!current) return items.map((item) => clampItem(item, cols))
  const maxCols = safeCols(cols)
  const base = clampItem(current, maxCols)
  const nextW = Math.max(1, Math.min(maxCols - base.x, toInt(w, base.w)))
  const nextH = Math.max(1, toInt(h, base.h))
  const anchor = clampItem({ ...base, w: nextW, h: nextH }, maxCols)
  return resolveWithAnchor(items, anchor, maxCols)
}

/**
 * Merge an edited visible layout back into the full stored item list: visible
 * ids take their new rects, excluded (hidden/unavailable) ids keep their stored
 * slot untouched.
 */
export function mergeVisibleItems(
  allItems: readonly GridItem[],
  visibleItems: readonly GridItem[],
): GridItem[] {
  const byId = new Map(visibleItems.map((item) => [item.id, item]))
  return allItems.map((item) => byId.get(item.id) ?? item)
}

/** Column pitch (column width + gap) for a container width in pixels. */
export function columnPitch(containerWidth: number, cols: number, gap: number): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 0
  const safe = safeCols(cols)
  return (containerWidth + gap) / safe
}

/** Convert a pointer delta in pixels to a rounded cell delta for a breakpoint. */
export function pixelDeltaToCells(
  dx: number,
  dy: number,
  containerWidth: number,
  breakpoint: DashboardBreakpoint,
): { dc: number; dr: number } {
  const { cols, rowHeight, gap } = gridMetrics(breakpoint)
  const colPitch = columnPitch(containerWidth, cols, gap)
  const rowPitch = rowHeight + gap
  return {
    dc: colPitch > 0 ? Math.round(dx / colPitch) : 0,
    dr: rowPitch > 0 ? Math.round(dy / rowPitch) : 0,
  }
}
