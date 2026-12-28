/**
 * Pure render/layout maths for the floor-plan canvas (#635).
 *
 * Kept Prisma-free and Pixi-free so labels, chair footprints, resize handles
 * and polygon vertex edits can be unit-tested without a canvas.
 */

import { clampDragDelta, type Placement } from '@/lib/floorplan-pointer'

export const LABEL_MIN_PX = 9
export const LABEL_MAX_PX = 24

/**
 * Room-unit font size that renders at `targetScreenPx` CSS pixels at the
 * current room scale.
 *
 * The room container is already scaled by `pxScale`, so a fontSize in room
 * units is multiplied by `pxScale` on screen. Dividing the (clamped) screen
 * target by `pxScale` keeps text a constant, legible size at every zoom level
 * instead of scaling quadratically with zoom.
 */
export function labelFontPx(targetScreenPx: number, pxScale: number): number {
  const scale = pxScale > 0 ? pxScale : 1
  const target = Number.isFinite(targetScreenPx) ? targetScreenPx : LABEL_MIN_PX
  const clamped = Math.max(LABEL_MIN_PX, Math.min(LABEL_MAX_PX, target))
  return clamped / scale
}

/**
 * Manual texture resolution for a label created while the scene is zoomed.
 *
 * `labelFontPx` expresses the font in room units (screen px / pxScale), so a
 * rebuild at 5× would rasterise the text canvas at ~1/5 its intended size and
 * the room transform would stretch it 5× (pixelated). Multiplying the texture
 * resolution by `pxScale * rendererResolution` makes the raster canvas
 * `targetScreenPx * rendererResolution` pixels at every zoom, so the same
 * label stays sharp at fit zoom and at 5×.
 */
export function labelResolution(pxScale: number, rendererResolution = 1): number {
  const scale = Number.isFinite(pxScale) && pxScale > 0 ? pxScale : 1
  const device = Number.isFinite(rendererResolution) && rendererResolution > 0 ? rendererResolution : 1
  return Math.max(1, scale * device)
}

/** Rotation handle snap step: 45° when the 45° toggle is on, else 15°. */
export function rotationSnapStep(snap45Enabled: boolean): number {
  return snap45Enabled ? 45 : 15
}

// ── Chairs ──────────────────────────────────────────────────────────────────

export const DEFAULT_CHAIR_CM = 45

export interface ChairSize {
  width: number
  depth: number
}

/** Real chair footprint, falling back to 45 cm when the dimensions are unknown. */
export function uniformChairSize(width?: number | null, depth?: number | null): ChairSize {
  const w = typeof width === 'number' && Number.isFinite(width) && width > 0 ? width : DEFAULT_CHAIR_CM
  const d = typeof depth === 'number' && Number.isFinite(depth) && depth > 0 ? depth : DEFAULT_CHAIR_CM
  return { width: w, depth: d }
}

/** A chair footprint centred on `(x, y)`; `rotation` is the outward normal in degrees. */
export interface ChairFootprint extends ChairSize {
  x: number
  y: number
  rotation: number
}

export function chairFootprint(
  x: number,
  y: number,
  rotation: number,
  chairWidth?: number | null,
  chairDepth?: number | null,
): ChairFootprint {
  const size = uniformChairSize(chairWidth, chairDepth)
  return { x, y, rotation, ...size }
}

const BASE_CHAIR_SIDES = ['top', 'bottom', 'left', 'right'] as const
type ChairSide = (typeof BASE_CHAIR_SIDES)[number]

/**
 * Chair footprints around a base-plan TABLE element. The same footprint +
 * outward-normal convention drives base tables, setup items and group chairs.
 */
export function baseTableChairRects(
  width: number,
  depth: number,
  chairCount: number,
  chairSides?: readonly string[] | null,
  chairWidth?: number | null,
  chairDepth?: number | null,
): ChairFootprint[] {
  const cc = Math.max(0, Math.floor(chairCount))
  if (cc === 0) return []
  const size = uniformChairSize(chairWidth, chairDepth)
  const requested = (chairSides ?? []).filter((s): s is ChairSide =>
    (BASE_CHAIR_SIDES as readonly string[]).includes(s),
  )
  const sides = requested.length > 0 ? requested : [...BASE_CHAIR_SIDES]
  const countPerSide = Math.ceil(cc / sides.length)
  const offset = Math.max(4, size.depth / 2)

  const out: ChairFootprint[] = []
  for (const side of sides) {
    if (out.length >= cc) break
    const len = side === 'top' || side === 'bottom' ? width : depth
    const n = Math.min(countPerSide, cc - out.length)
    const spacing = len / Math.max(n, 1)
    for (let i = 0; i < n && out.length < cc; i++) {
      const along = spacing * (i + 0.5)
      const pos =
        side === 'top'
          ? { x: along, y: -offset, rotation: -90 }
          : side === 'right'
            ? { x: width + offset, y: along, rotation: 0 }
            : side === 'bottom'
              ? { x: along, y: depth + offset, rotation: 90 }
              : { x: -offset, y: along, rotation: 180 }
      out.push(chairFootprint(pos.x, pos.y, pos.rotation, size.width, size.depth))
    }
  }
  return out
}

// ── Resize handles ──────────────────────────────────────────────────────────

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

export interface ResizablePlacement {
  x: number
  y: number
  width: number
  depth: number
  rotation: number
}

export interface ResizeOptions {
  /** Snap the resulting width/depth to a multiple of this. 0 disables snapping. */
  gridUnit?: number
  /** Smallest permitted width/depth. Defaults to the grid unit (or 10 cm). */
  minSize?: number
  roomWidth?: number
  roomDepth?: number
}

function snapToUnit(value: number, unit: number): number {
  if (!unit || unit <= 0) return value
  return Math.round(value / unit) * unit
}

/**
 * Resize a placed item (possibly rotated) from one of its 8 handles.
 *
 * `dx`/`dy` are world-space drag deltas since the gesture started. The handle
 * drag is projected onto the item's local axes, the opposite edge/corner stays
 * fixed, size is grid-snapped + clamped to `minSize`, and the result is shifted
 * as a block so it stays inside the room when room bounds are supplied.
 */
export function resizePlacement(
  item: ResizablePlacement,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  opts: ResizeOptions = {},
): ResizablePlacement {
  const grid = opts.gridUnit && opts.gridUnit > 0 ? opts.gridUnit : 0
  const minSize = opts.minSize && opts.minSize > 0 ? opts.minSize : grid || 10

  const rad = ((item.rotation ?? 0) * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const du = dx * cos + dy * sin
  const dv = -dx * sin + dy * cos

  const signU = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0
  const signV = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0

  let width = item.width + signU * du
  let depth = item.depth + signV * dv
  if (grid) {
    width = snapToUnit(width, grid)
    depth = snapToUnit(depth, grid)
  }
  width = Math.max(minSize, width)
  depth = Math.max(minSize, depth)

  const centerX = item.x + item.width / 2
  const centerY = item.y + item.depth / 2
  const dW = width - item.width
  const dD = depth - item.depth
  const nextCenterX = centerX + signU * (dW / 2) * cos - signV * (dD / 2) * sin
  const nextCenterY = centerY + signU * (dW / 2) * sin + signV * (dD / 2) * cos

  const result: ResizablePlacement = {
    ...item,
    x: nextCenterX - width / 2,
    y: nextCenterY - depth / 2,
    width,
    depth,
  }

  if (
    typeof opts.roomWidth === 'number' &&
    typeof opts.roomDepth === 'number' &&
    opts.roomWidth > 0 &&
    opts.roomDepth > 0
  ) {
    const shift = clampDragDelta([result as Placement], 0, 0, opts.roomWidth, opts.roomDepth)
    if (shift.x !== 0 || shift.y !== 0) {
      result.x += shift.x
      result.y += shift.y
    }
  }
  return result
}

/** Scale polygon vertices proportionally when its bounding box is resized. */
export function scaleVertices(
  vertices: { x: number; y: number }[] | null | undefined,
  oldWidth: number,
  oldDepth: number,
  newWidth: number,
  newDepth: number,
): { x: number; y: number }[] | null {
  if (!Array.isArray(vertices) || vertices.length < 3) return null
  const sx = oldWidth > 0 ? newWidth / oldWidth : 1
  const sy = oldDepth > 0 ? newDepth / oldDepth : 1
  return vertices.map((v) => ({ x: v.x * sx, y: v.y * sy }))
}

// ── Polygon zone vertex editing ─────────────────────────────────────────────

export interface ZoneLike {
  x: number
  y: number
  width: number
  height: number
  vertices?: { x: number; y: number }[] | null
}

/**
 * Move one vertex of a polygon zone to a room-space point and rebuild the
 * zone's bounding box + normalised local vertices. Returns null when the zone
 * is not a polygon (fewer than 3 vertices) or the index is invalid.
 */
export function moveZoneVertex<T extends ZoneLike>(
  zone: T,
  index: number,
  worldX: number,
  worldY: number,
  gridUnit = 0,
): T | null {
  const verts = zone.vertices
  if (!Array.isArray(verts) || verts.length < 3) return null
  if (!Number.isInteger(index) || index < 0 || index >= verts.length) return null

  const snap = (v: number) =>
    gridUnit && gridUnit > 0 ? Math.round(v / gridUnit) * gridUnit : v
  const world = verts.map((v) => ({ x: zone.x + v.x, y: zone.y + v.y }))
  world[index] = {
    x: snap(Number.isFinite(worldX) ? worldX : world[index].x),
    y: snap(Number.isFinite(worldY) ? worldY : world[index].y),
  }

  const xs = world.map((v) => v.x)
  const ys = world.map((v) => v.y)
  const minX = Math.min(...xs)
  const minY = Math.min(...ys)
  const maxX = Math.max(...xs)
  const maxY = Math.max(...ys)

  return {
    ...zone,
    x: minX,
    y: minY,
    width: maxX - minX,
    height: maxY - minY,
    vertices: world.map((v) => ({ x: v.x - minX, y: v.y - minY })),
  }
}
