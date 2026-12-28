import polygonClipping from 'polygon-clipping'
import {
  outlineOf,
  pointAtPerimeter,
  toWorld,
  setupItemFurnitureKey,
  type FurnitureGeometry,
  type FurnitureShape,
} from './furniture'
import type {
  SetupItemInput,
  InventoryShortage,
  ChairPlacement,
  RectangleTable,
  TableProfileBomItem,
} from '@hospo-ops/types'

export type {
  SetupItemInput,
  TableProfileBomItem,
  InventoryShortage,
  SetupItemTotal,
  ChairPlacement,
  RectangleTable,
} from '@hospo-ops/types'

export interface TableProfileWithBom {
  id: string
  name: string
  chairCount: number
  seatingDensity: number | null
  width: number
  depth: number
  maxHeadChairs: number
  bomItems: TableProfileBomItem[]
}

export interface InventoryStock {
  itemId: string
  name: string
  available: number
  unit?: string | null
}

/**
 * Look up the furniture behind a placement, tolerating rows that still carry
 * only the old `tableProfileId` because the furniture migration hasn't run yet.
 */
function profileFor(
  profiles: Map<string, TableProfileWithBom>,
  item: SetupItemInput,
): TableProfileWithBom | undefined {
  const key = setupItemFurnitureKey(item)
  return key ? profiles.get(key) : undefined
}

type Pair = [number, number]

// ── Geometry Helpers ──

function rotate(x: number, y: number, angleRad: number): Pair {
  const c = Math.cos(angleRad)
  const s = Math.sin(angleRad)
  return [x * c - y * s, x * s + y * c]
}

export function rectangleToCorners(
  r: RectangleTable,
): Pair[] {
  const hw = r.width / 2
  const hd = r.depth / 2
  const cx = r.x + hw
  const cy = r.y + hd
  const rad = (r.rotation * Math.PI) / 180
  const local: Pair[] = [
    [-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd],
  ]
  return local.map(([lx, ly]) => {
    const [rx, ry] = rotate(lx, ly, rad)
    return [cx + rx, cy + ry]
  })
}

/**
 * The world-space outline of a placement, closed and ready for polygon clipping.
 * Rectangles keep the fast corner path; circles and polygons use the shared
 * furniture outline so merged group outlines match what is drawn on the canvas.
 */
export function tableOutlineRing(t: RectangleTable): Pair[] {
  const shape = (t.shape as FurnitureShape | null | undefined) ?? 'RECTANGLE'
  if (shape === 'RECTANGLE' || shape === undefined || shape === null) {
    const corners = rectangleToCorners(t)
    return [...corners, corners[0]]
  }
  const geom: FurnitureGeometry = {
    shape,
    width: t.width,
    depth: t.depth,
    vertices: t.vertices ?? null,
  }
  const world = toWorld(outlineOf(geom), geom, { x: t.x, y: t.y, rotation: t.rotation })
  if (world.length < 3) {
    const corners = rectangleToCorners(t)
    return [...corners, corners[0]]
  }
  const ring = world.map((v) => [v.x, v.y] as Pair)
  const first = ring[0]
  const last = ring[ring.length - 1]
  if (Math.abs(first[0] - last[0]) > 1e-9 || Math.abs(first[1] - last[1]) > 1e-9) {
    ring.push([first[0], first[1]])
  }
  return ring
}

export function unionTablePolygons(
  tables: RectangleTable[],
): Pair[][] {
  if (tables.length === 0) return []
  const rings = tables.map((t) => tableOutlineRing(t))
  if (tables.length === 1) return [rings[0]]
  const polygons: Pair[][][] = rings.map((ring) => [ring])
  try {
    const result = polygonClipping.union(
      polygons[0],
      ...polygons.slice(1),
    ) as Pair[][][]
    const flattened = result.flatMap((polygon) => polygon) as Pair[][]
    return flattened.length > 0 ? flattened : rings
  } catch {
    return rings
  }
}

export function polygonPerimeter(ring: Pair[]): number {
  let total = 0
  for (let i = 0; i < ring.length - 1; i++) {
    const dx = ring[i + 1][0] - ring[i][0]
    const dy = ring[i + 1][1] - ring[i][1]
    total += Math.sqrt(dx * dx + dy * dy)
  }
  return total
}

function polygonSignedArea(ring: Pair[]): number {
  let area = 0
  for (let i = 0; i < ring.length - 1; i++) {
    area += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1]
  }
  return area / 2
}

function simplifyRing(ring: Pair[], tolerance = 0.1): Pair[] {
  if (ring.length < 4) return ring
  const result: Pair[] = [ring[0]]
  for (let i = 1; i < ring.length - 1; i++) {
    const [px, py] = result[result.length - 1]
    const [cx, cy] = ring[i]
    const [nx, ny] = ring[i + 1]
    const dx1 = cx - px
    const dy1 = cy - py
    const dx2 = nx - cx
    const dy2 = ny - cy
    const len1 = Math.sqrt(dx1 * dx1 + dy1 * dy1)
    const len2 = Math.sqrt(dx2 * dx2 + dy2 * dy2)
    if (len1 < 0.01 || len2 < 0.01) continue
    const cross = Math.abs(dx1 * dy2 - dy1 * dx2) / (len1 * len2)
    if (cross > tolerance) {
      result.push(ring[i])
    }
  }
  if (ring.length > 0) result.push(ring[ring.length - 1])
  return result
}

interface RingEdge {
  x1: number
  y1: number
  len: number
  ux: number
  uy: number
  nx: number
  ny: number
}

const EDGE_MERGE_DEG = 30

function ringEdges(verts: Pair[]): RingEdge[] {
  const edges: RingEdge[] = []
  for (let i = 0; i < verts.length - 1; i++) {
    const [x1, y1] = verts[i]
    const [x2, y2] = verts[i + 1]
    const dx = x2 - x1
    const dy = y2 - y1
    const len = Math.sqrt(dx * dx + dy * dy)
    if (len < 0.01) continue
    const ux = dx / len
    const uy = dy / len
    edges.push({ x1, y1, len, ux, uy, nx: -uy, ny: ux })
  }
  return edges
}

/**
 * Group consecutive nearly-straight edges into logical sides.
 *
 * A polygonised circle is dozens of ~7cm segments; without merging them every
 * edge would fall below the minimum seat length. Merging within 30° turns the
 * circle into one curved side while leaving a rectangle's 90° corners separate.
 */
function mergeEdgeRuns(edges: RingEdge[]): RingEdge[][] {
  if (edges.length === 0) return []
  const runs: RingEdge[][] = [[edges[0]]]
  for (let i = 1; i < edges.length; i++) {
    const prev = runs[runs.length - 1][runs[runs.length - 1].length - 1]
    const cur = edges[i]
    const dot = Math.min(1, Math.max(-1, prev.ux * cur.ux + prev.uy * cur.uy))
    const turn = (Math.acos(dot) * 180) / Math.PI
    if (turn < EDGE_MERGE_DEG) runs[runs.length - 1].push(cur)
    else runs.push([cur])
  }
  if (runs.length > 1) {
    const last = runs[runs.length - 1]
    const first = runs[0]
    const prev = last[last.length - 1]
    const cur = first[0]
    const dot = Math.min(1, Math.max(-1, prev.ux * cur.ux + prev.uy * cur.uy))
    const turn = (Math.acos(dot) * 180) / Math.PI
    if (turn < EDGE_MERGE_DEG) {
      runs[0] = [...last, ...first]
      runs.pop()
    }
  }
  return runs
}

export function distributeChairsAlongPerimeter(
  ring: Pair[],
  density: number,
  edgeOffset: number = 20,
  headWidth?: number,
  maxHeadChairs?: number,
  headDirectionDeg?: number,
  minEdgeLen?: number,
): ChairPlacement[] {
  if (ring.length < 3 || density <= 0) return []
  ring = simplifyRing(ring)
  const minLen = minEdgeLen ?? density * 0.6
  const placements: ChairPlacement[] = []

  let verts = ring
  if (polygonSignedArea(ring) > 0) {
    verts = [...ring].reverse()
  }

  const runs = mergeEdgeRuns(ringEdges(verts))
  for (const run of runs) {
    const edgeLen = run.reduce((sum, e) => sum + e.len, 0)
    if (edgeLen < minLen) continue

    let chairsOnEdge = Math.floor(edgeLen / density)
    if (chairsOnEdge < 1) continue

    // Head-of-table constraint applies to a straight rectangular side only.
    if (
      run.length === 1 &&
      headWidth != null && maxHeadChairs != null && headDirectionDeg != null &&
      headWidth > 0
    ) {
      const only = run[0]
      let edgeDirDeg = Math.atan2(only.uy, only.ux) * (180 / Math.PI)
      edgeDirDeg = ((edgeDirDeg % 180) + 180) % 180
      const headDirNorm = ((headDirectionDeg % 180) + 180) % 180
      let angleDiff = Math.abs(edgeDirDeg - headDirNorm)
      if (angleDiff > 90) angleDiff = 180 - angleDiff
      if (angleDiff < 5) {
        const headMultiplier = Math.max(1, Math.round(edgeLen / headWidth))
        chairsOnEdge = Math.min(chairsOnEdge, maxHeadChairs * headMultiplier)
      }
    }

    const spacing = edgeLen / chairsOnEdge
    for (let j = 0; j < chairsOnEdge; j++) {
      let along = (j + 0.5) * spacing
      let seg = run[run.length - 1]
      for (const candidate of run) {
        if (along <= candidate.len || candidate === run[run.length - 1]) {
          seg = candidate
          break
        }
        along -= candidate.len
      }
      const clamped = Math.max(0, Math.min(seg.len, along))
      const cx = seg.x1 + seg.ux * clamped + seg.nx * edgeOffset
      const cy = seg.y1 + seg.uy * clamped + seg.ny * edgeOffset
      const rot = Math.atan2(seg.ny, seg.nx) * (180 / Math.PI)
      placements.push({ x: cx, y: cy, rotation: rot })
    }
  }

  return placements
}

/**
 * Spread exactly `count` chairs evenly around a ring, for tables whose
 * furniture has no seating density and therefore seats a fixed chair count.
 *
 * Chairs sit at uniform arc-length positions around the whole perimeter — NOT
 * allocated per raw segment. A polygonised circle has dozens of ~5 cm edges, so
 * per-segment allocation collapses into float-noise clustering; walking the
 * cumulative perimeter keeps the spacing even on circles and polygons alike.
 */
export function distributeChairsByCount(
  ring: Pair[],
  count: number,
  edgeOffset: number = 20,
): ChairPlacement[] {
  if (ring.length < 3 || count <= 0) return []
  ring = simplifyRing(ring)
  let verts = ring
  if (polygonSignedArea(ring) > 0) verts = [...ring].reverse()
  if (verts.length < 4) return []
  const first = verts[0]
  const last = verts[verts.length - 1]
  const closed = Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9
    ? verts
    : [...verts, first]
  // `pointAtPerimeter` uses the same ring convention (closed, negative shoelace
  // area so the outward normal is (-uy, ux)).
  const furnitureRing = closed.map(([x, y]) => ({ x, y }))
  const placements: ChairPlacement[] = []
  for (let i = 0; i < count; i++) {
    const point = pointAtPerimeter(furnitureRing, (i + 0.5) / count)
    placements.push({
      x: point.x + point.nx * edgeOffset,
      y: point.y + point.ny * edgeOffset,
      rotation: point.rotation,
    })
  }
  return placements
}

export function computeGroupChairs(
  tables: RectangleTable[],
  seatingDensity: number,
  edgeOffset?: number,
  headWidth?: number,
  maxHeadChairs?: number,
  headDirectionDeg?: number,
): { maxChairs: number; placements: ChairPlacement[] } {
  if (tables.length === 0) return { maxChairs: 0, placements: [] }
  if (seatingDensity <= 0) return { maxChairs: 0, placements: [] }

  const unionPolygons = unionTablePolygons(tables)
  let maxChairs = 0
  const allPlacements: ChairPlacement[] = []

  for (const ring of unionPolygons) {
    const simplified = simplifyRing(ring)
    const placements = distributeChairsAlongPerimeter(
      simplified, seatingDensity, edgeOffset, headWidth, maxHeadChairs, headDirectionDeg,
    )
    allPlacements.push(...placements)
    maxChairs += placements.length
  }

  return { maxChairs, placements: allPlacements }
}

export interface GroupChairProfile {
  chairCount: number
  seatingDensity: number | null
  width: number
  depth: number
  maxHeadChairs: number
}

export interface GroupRender {
  outline: Pair[][]
  chairs: ChairPlacement[]
  maxChairs: number
}

/**
 * Outline + chairs for a multi-member table group, shared by the admin canvas
 * and the read-only worker view so both render the same merged banquet table.
 *
 * - Shape-aware union (rectangle / circle / polygon).
 * - Density-driven perimeter chairs when the furniture has a seating density.
 * - Null/zero density falls back to `tables.length × chairCount` chairs spread
 *   evenly around the union, matching `computeEffectiveChairs`'s seat rule.
 */
export function computeGroupRender(
  tables: RectangleTable[],
  profile: GroupChairProfile | null,
): GroupRender {
  if (tables.length === 0) return { outline: [], chairs: [], maxChairs: 0 }
  const outline = unionTablePolygons(tables)
  if (!profile) return { outline, chairs: [], maxChairs: 0 }

  if (profile.seatingDensity != null && profile.seatingDensity > 0) {
    const headWidth = Math.min(profile.width, profile.depth)
    let headDir: number | undefined
    if (profile.width !== profile.depth) {
      const rb = (tables[0].rotation ?? 0) % 180
      headDir = profile.width > profile.depth
        ? ((rb + 90) % 180 + 180) % 180
        : ((rb % 180) + 180) % 180
    }
    const { maxChairs, placements } = computeGroupChairs(
      tables,
      profile.seatingDensity,
      undefined,
      headWidth,
      profile.maxHeadChairs,
      headDir,
    )
    return { outline, chairs: placements, maxChairs }
  }

  const total = Math.max(0, tables.length * (profile.chairCount ?? 0))
  if (total === 0) return { outline, chairs: [], maxChairs: 0 }

  const ringLengths = outline.map((ring) => polygonPerimeter(ring))
  const perimeter = ringLengths.reduce((a, b) => a + b, 0)
  const placements: ChairPlacement[] = []
  if (perimeter > 0 && outline.length > 1) {
    const raw = ringLengths.map((len) => (len / perimeter) * total)
    const counts = raw.map((v) => Math.floor(v))
    let remaining = total - counts.reduce((a, b) => a + b, 0)
    const order = raw
      .map((v, i) => ({ i, frac: v - Math.floor(v) }))
      .sort((a, b) => b.frac - a.frac || a.i - b.i)
    for (let k = 0; k < order.length && remaining > 0; k++) {
      counts[order[k].i] += 1
      remaining -= 1
    }
    outline.forEach((ring, i) => {
      placements.push(...distributeChairsByCount(ring, counts[i]))
    })
  } else {
    outline.forEach((ring) => {
      placements.push(...distributeChairsByCount(ring, total))
    })
  }
  return { outline, chairs: placements, maxChairs: total }
}

// ── Group auto-arrange ──────────────────────────────────────────────────────

export interface ArrangeTable extends RectangleTable {
  id?: string
}

export interface ArrangeOptions {
  roomWidth?: number
  roomDepth?: number
}

function rotatedFootprint(t: RectangleTable): { width: number; depth: number } {
  const rad = ((t.rotation ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(rad))
  const sin = Math.abs(Math.sin(rad))
  return {
    width: t.width * cos + t.depth * sin,
    depth: t.width * sin + t.depth * cos,
  }
}

const round3 = (v: number) => Math.round(v * 1000) / 1000

/**
 * Arrange a same-furniture group into a neat joined run or block.
 *
 * Deterministic: keeps input order, preserves each table's rotation; 2–3
 * tables form a single run and 4+ a compact grid block (columns ≈ √n, shrunk
 * when the room is narrow). The arrangement keeps the selection's centroid and
 * is shifted as one unit so it stays inside the room. Tables are placed
 * edge-to-edge using their rotated footprints so flush edges actually touch.
 */
export function arrangeTablesNeatly<T extends ArrangeTable>(
  tables: T[],
  opts: ArrangeOptions = {},
): T[] {
  if (tables.length <= 1) {
    if (tables.length === 0) return []
    const only = tables[0]
    if (opts.roomWidth !== undefined && opts.roomDepth !== undefined) {
      return [{
        ...only,
        x: clampToRoom(only.x, only.width, opts.roomWidth),
        y: clampToRoom(only.y, only.depth, opts.roomDepth),
      }]
    }
    return [{ ...only }]
  }

  const footprints = tables.map((t) => rotatedFootprint(t))
  const n = tables.length

  const rowWidthFor = (cols: number) => {
    let maxRowW = 0
    for (let start = 0; start < n; start += cols) {
      let rowW = 0
      for (let i = start; i < Math.min(n, start + cols); i++) rowW += footprints[i].width
      maxRowW = Math.max(maxRowW, rowW)
    }
    return maxRowW
  }

  // 2–3 tables form a single joined run; 4+ form a compact grid block.
  let cols = n <= 3 ? n : Math.ceil(Math.sqrt(n))
  if (opts.roomWidth !== undefined) {
    if (cols === n && rowWidthFor(n) > opts.roomWidth) cols = Math.ceil(Math.sqrt(n))
    while (cols > 1 && rowWidthFor(cols) > opts.roomWidth) cols -= 1
  }

  // Build flush rows; each row's height is the tallest footprint in it.
  const positions: { x: number; y: number; w: number; d: number }[] = new Array(n)
  let totalW = 0
  let totalD = 0
  for (let start = 0; start < n; start += cols) {
    const end = Math.min(n, start + cols)
    let rowW = 0
    let rowD = 0
    for (let i = start; i < end; i++) {
      rowW += footprints[i].width
      rowD = Math.max(rowD, footprints[i].depth)
    }
    let cursorX = 0
    for (let i = start; i < end; i++) {
      positions[i] = {
        x: cursorX,
        y: totalD,
        w: footprints[i].width,
        d: footprints[i].depth,
      }
      cursorX += footprints[i].width
    }
    totalW = Math.max(totalW, rowW)
    totalD += rowD
  }

  // Anchor the arranged block on the current selection centroid.
  let cx = 0
  let cy = 0
  for (const t of tables) {
    cx += t.x + t.width / 2
    cy += t.y + t.depth / 2
  }
  cx /= n
  cy /= n

  let dx = cx - totalW / 2
  let dy = cy - totalD / 2
  if (opts.roomWidth !== undefined) {
    if (totalW >= opts.roomWidth) dx = 0
    else dx = Math.max(0, Math.min(dx, opts.roomWidth - totalW))
  }
  if (opts.roomDepth !== undefined) {
    if (totalD >= opts.roomDepth) dy = 0
    else dy = Math.max(0, Math.min(dy, opts.roomDepth - totalD))
  }

  return tables.map((t, i) => {
    const pos = positions[i]
    const cellCx = dx + pos.x + pos.w / 2
    const cellCy = dy + pos.y + pos.d / 2
    return {
      ...t,
      x: round3(cellCx - t.width / 2),
      y: round3(cellCy - t.depth / 2),
      rotation: t.rotation,
    }
  })
}

function clampToRoom(value: number, size: number, roomSize: number): number {
  return Math.max(0, Math.min(value, roomSize - size))
}

export function computeEffectiveChairs(
  tables: RectangleTable[],
  profile: {
    chairCount: number
    seatingDensity: number | null
    width: number
    depth: number
    maxHeadChairs: number
  },
): number {
  if (profile.seatingDensity == null || profile.seatingDensity <= 0 || tables.length <= 1) {
    return tables.length * profile.chairCount
  }
  const headWidth = Math.min(profile.width, profile.depth)
  let headDir: number | undefined
  if (profile.width !== profile.depth) {
    const rotationBase = tables[0].rotation % 180
    headDir = profile.width > profile.depth
      ? ((rotationBase + 90) % 180 + 180) % 180
      : ((rotationBase % 180) + 180) % 180
  }
  const { maxChairs } = computeGroupChairs(
    tables, profile.seatingDensity, undefined,
    headWidth, profile.maxHeadChairs, headDir,
  )
  return Math.min(maxChairs, tables.length * profile.chairCount)
}

// ── Inventory Calculation ──

export interface SetupRequirement {
  itemId: string
  required: number
  name?: string | null
  unit?: string | null
}

/**
 * Required quantity per inventory item for a layout. Groups are tallied as a
 * unit with the same effective-chair rules as the canvas (#633/#635), and
 * `perChair` items multiply by seats while `perTable` items multiply by member
 * count. Shared by shortages and live totals so the two cannot diverge.
 */
export function tallySetupRequirements(
  setupItems: SetupItemInput[],
  profiles: Map<string, TableProfileWithBom>,
): Map<string, SetupRequirement> {
  const groups = new Map<string | null, SetupItemInput[]>()
  for (const item of setupItems) {
    const key = item.tableGroupId ?? `__solo_${item.id}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(item)
  }

  for (const [key, members] of groups) {
    if (members.length <= 1) continue
    const profileIds = new Set(members.map(setupItemFurnitureKey))
    if (profileIds.size > 1) {
      groups.delete(key)
      for (const m of members) {
        groups.set(`__solo_${m.id}`, [m])
      }
    }
  }

  const tally = new Map<string, SetupRequirement>()

  for (const [, members] of groups) {
    const profileId = setupItemFurnitureKey(members[0])
    const profile = profileId ? profiles.get(profileId) : undefined
    if (!profile) continue

    let chairCount: number
    if (members.length > 1 && profile.seatingDensity != null && profile.seatingDensity > 0) {
      const tables: RectangleTable[] = members.map((m) => ({
        x: m.x,
        y: m.y,
        width: m.width,
        depth: m.depth,
        rotation: m.rotation,
        shape: m.shape,
        vertices: m.vertices,
      }))
      chairCount = computeEffectiveChairs(tables, {
        chairCount: profile.chairCount,
        seatingDensity: profile.seatingDensity,
        width: profile.width,
        depth: profile.depth,
        maxHeadChairs: profile.maxHeadChairs,
      })
    } else {
      chairCount = members.length * profile.chairCount
    }

    for (const bom of profile.bomItems) {
      const qty = bom.perChair ? bom.quantity * chairCount : bom.quantity * members.length
      const cur = tally.get(bom.inventoryItemId)
      tally.set(bom.inventoryItemId, {
        itemId: bom.inventoryItemId,
        required: (cur?.required ?? 0) + qty,
        name: cur?.name ?? bom.name ?? null,
        unit: cur?.unit ?? bom.unit ?? null,
      })
    }
  }

  return tally
}

export function calculateSetupInventory(
  setupItems: SetupItemInput[],
  profiles: Map<string, TableProfileWithBom>,
  inventory: Map<string, InventoryStock>,
): InventoryShortage[] {
  const tally = tallySetupRequirements(setupItems, profiles)
  const shortages: InventoryShortage[] = []
  for (const req of tally.values()) {
    const stock = inventory.get(req.itemId)
    const available = stock?.available ?? 0
    if (req.required > available) {
      shortages.push({
        itemId: req.itemId,
        itemName: stock?.name ?? req.name ?? req.itemId,
        required: req.required,
        available,
        shortage: req.required - available,
      })
    }
  }

  shortages.sort((a, b) => b.shortage - a.shortage)
  return shortages
}

// ── Per-section live totals (tables + seats per zone) ──

export interface SectionZoneRect {
  sectionId: string
  x: number
  y: number
  width: number
  height: number
}

export interface SectionTotal {
  sectionId: string | null
  tables: number
  seats: number
}

function centreOf(item: SetupItemInput): { x: number; y: number } {
  return { x: item.x + item.width / 2, y: item.y + item.depth / 2 }
}

function zoneSectionAt(cx: number, cy: number, zones: SectionZoneRect[]): string | null {
  for (const z of zones) {
    if (cx >= z.x && cx <= z.x + z.width && cy >= z.y && cy <= z.y + z.height) return z.sectionId
  }
  return null
}

/**
 * Seats on one placement. Chairs positioned around the outline are the truth
 * when present; per-edge counts are still read so pre-migration rows keep
 * reporting real numbers instead of dropping to the furniture default.
 */
function soloSeats(item: SetupItemInput, profile?: TableProfileWithBom): number {
  if (Array.isArray(item.chairs)) return item.chairs.length
  const e = item.chairEdges
  if (e) return (e.top ?? 0) + (e.bottom ?? 0) + (e.left ?? 0) + (e.right ?? 0)
  return profile?.chairCount ?? 0
}

/**
 * Tally tables + effective seats per section zone. Grouped tables are counted as a
 * unit (rules-based effective chairs) and assigned to the zone under their centroid.
 */
export function computeSetupSectionTotals(
  setupItems: SetupItemInput[],
  zones: SectionZoneRect[],
  profiles: Map<string, TableProfileWithBom>,
): SectionTotal[] {
  const tally = new Map<string | null, { tables: number; seats: number }>()
  const bump = (sectionId: string | null, tables: number, seats: number) => {
    const cur = tally.get(sectionId) ?? { tables: 0, seats: 0 }
    cur.tables += tables; cur.seats += seats
    tally.set(sectionId, cur)
  }

  // Split into groups (>=2 same-profile members) and solo items
  const groups = new Map<string, SetupItemInput[]>()
  const solos: SetupItemInput[] = []
  for (const item of setupItems) {
    if (item.tableGroupId) {
      if (!groups.has(item.tableGroupId)) groups.set(item.tableGroupId, [])
      groups.get(item.tableGroupId)!.push(item)
    } else {
      solos.push(item)
    }
  }

  for (const item of solos) {
    const c = centreOf(item)
    bump(zoneSectionAt(c.x, c.y, zones), 1, soloSeats(item, profileFor(profiles, item)))
  }

  for (const members of groups.values()) {
    if (members.length === 1) {
      const item = members[0]
      const c = centreOf(item)
      bump(zoneSectionAt(c.x, c.y, zones), 1, soloSeats(item, profileFor(profiles, item)))
      continue
    }
    const profile = profileFor(profiles, members[0])
    const tables: RectangleTable[] = members.map((m) => ({ x: m.x, y: m.y, width: m.width, depth: m.depth, rotation: m.rotation, shape: m.shape, vertices: m.vertices }))
    const seats = profile
      ? computeEffectiveChairs(tables, {
          chairCount: profile.chairCount,
          seatingDensity: profile.seatingDensity,
          width: profile.width,
          depth: profile.depth,
          maxHeadChairs: profile.maxHeadChairs,
        })
      : 0
    // Assign the group to the zone under its centroid
    const cx = members.reduce((s, m) => s + m.x + m.width / 2, 0) / members.length
    const cy = members.reduce((s, m) => s + m.y + m.depth / 2, 0) / members.length
    bump(zoneSectionAt(cx, cy, zones), members.length, seats)
  }

  return [...tally.entries()].map(([sectionId, v]) => ({ sectionId, tables: v.tables, seats: v.seats }))
}

// ── Point-in-Polygon ──

export function pointInPolygon(
  px: number,
  py: number,
  vertices: { x: number; y: number }[],
): boolean {
  const n = vertices.length
  if (n < 3) return false
  let inside = false
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = vertices[i].x
    const yi = vertices[i].y
    const xj = vertices[j].x
    const yj = vertices[j].y
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) {
      inside = !inside
    }
  }
  return inside
}
