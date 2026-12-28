/**
 * Table-top preview layout + live setup totals (#634).
 *
 * Pure, Prisma-free maths shared by the furniture editor preview, the planner
 * card and the inventory totals panel. Place settings are auto-arranged from
 * the existing BOM (`perChair` = around every seat, otherwise centre-of-table);
 * nothing is stored on the placement, so there is no schema change.
 */

import {
  outlineOf,
  pointAtPerimeter,
  projectToPerimeter,
  type FurnitureGeometry,
  type Vertex,
} from './furniture'
import { uniformChairSize } from './floorplan-render'
import {
  pointInPolygon,
  tallySetupRequirements,
  type InventoryStock,
  type TableProfileWithBom,
} from './floorplan-inventory'
import type { SetupItemInput, SetupItemTotal } from '@hospo-ops/types'

export type TableTopItemKind =
  | 'CUTLERY'
  | 'NAPKIN'
  | 'GLASS'
  | 'PLATE'
  | 'SALT_PEPPER'
  | 'CANDLE'
  | 'CLOTH'
  | 'OTHER'

export interface TableTopBomItem {
  inventoryItemId: string
  quantity: number
  perChair: boolean
  name?: string | null
}

export interface TableTopChair {
  x: number
  y: number
  /** Outward normal in degrees (same convention as `chairWorldPlacements`). */
  rotation: number
}

export interface TableTopItemPlacement {
  key: string
  inventoryItemId: string
  itemName: string
  kind: TableTopItemKind
  perChair: boolean
  /** Copies per seat (perChair) or per table. */
  quantity: number
  seatIndex: number | null
  x: number
  y: number
  /** Degrees; 0 is upright for centre items. */
  rotation: number
}

export interface TableTopView {
  x: number
  y: number
  width: number
  height: number
}

export interface ChairSizeInput {
  width?: number | null
  depth?: number | null
}

const round3 = (v: number) => Math.round(v * 1000) / 1000

/** Classify a free-text BOM item name into a place-setting glyph family. */
export function classifyTableTopItem(name: string | null | undefined): TableTopItemKind {
  const n = (name ?? '').toUpperCase()
  if (/NAPKIN|SERVIETTE/.test(n)) return 'NAPKIN'
  // SALT/PEPPER before PLATE so names like "SALT DISH" classify as seasoning.
  if (/SALT|PEPPER|SHAKER|CONDIMENT/.test(n)) return 'SALT_PEPPER'
  if (/PLATE|CHARGER|DISH/.test(n)) return 'PLATE'
  if (/GLASS|GOBLET|WINE|TUMBLER|FLUTE|CUP/.test(n)) return 'GLASS'
  if (/CUTLERY|FORK|KNIFE|SPOON|FLATWARE/.test(n)) return 'CUTLERY'
  if (/CANDLE|TEA ?LIGHT|VOTIVE/.test(n)) return 'CANDLE'
  if (/CLOTH|LINEN|TABLECLOTH|RUNNER|PLACEMAT/.test(n)) return 'CLOTH'
  return 'OTHER'
}

const PREFERRED_SLOTS: Partial<Record<TableTopItemKind, { right: number; inward: number }>> = {
  PLATE: { right: 0, inward: 0 },
  CUTLERY: { right: 1, inward: 0 },
  NAPKIN: { right: -1, inward: 0 },
  GLASS: { right: 0.75, inward: 0.75 },
}

function bomName(bom: TableTopBomItem): string {
  const trimmed = (bom.name ?? '').trim()
  return trimmed || bom.inventoryItemId
}

function safeQuantity(q: number): number {
  return Number.isFinite(q) && q > 0 ? q : 0
}

function pointInRing(x: number, y: number, ring: Vertex[]): boolean {
  return pointInPolygon(x, y, ring)
}

function insideOrFallback(point: Vertex, fallback: Vertex, ring: Vertex[]): Vertex {
  if (pointInRing(point.x, point.y, ring)) return point
  for (const f of [0.75, 0.5, 0.25]) {
    const p = {
      x: fallback.x + (point.x - fallback.x) * f,
      y: fallback.y + (point.y - fallback.y) * f,
    }
    if (pointInRing(p.x, p.y, ring)) return p
  }
  return fallback
}

function ringCentroid(ring: Vertex[]): Vertex | null {
  let area = 0
  let cx = 0
  let cy = 0
  for (let i = 0; i < ring.length - 1; i++) {
    const p = ring[i]
    const q = ring[i + 1]
    const cross = p.x * q.y - q.x * p.y
    area += cross
    cx += (p.x + q.x) * cross
    cy += (p.y + q.y) * cross
  }
  if (Math.abs(area) < 1e-6) return null
  const f = 1 / (3 * area)
  return { x: cx * f, y: cy * f }
}

function tableCentre(ring: Vertex[], geom: FurnitureGeometry, inset: number): Vertex {
  const centroid = ringCentroid(ring)
  if (centroid && pointInRing(centroid.x, centroid.y, ring)) return centroid
  const bbox = { x: geom.width / 2, y: geom.depth / 2 }
  if (pointInRing(bbox.x, bbox.y, ring)) return bbox
  const edge = pointAtPerimeter(ring, 0)
  const pulled = { x: edge.x - edge.nx * inset, y: edge.y - edge.ny * inset }
  if (pointInRing(pulled.x, pulled.y, ring)) return pulled
  // Concave shapes can have their centroid AND bounding-box centre outside the
  // outline (e.g. a C-shape). Pick the interior grid point furthest from the
  // perimeter so per-table items still land well inside the table surface.
  let best: Vertex | null = null
  let bestDistance = -1
  for (let gy = 1; gy <= 7; gy++) {
    for (let gx = 1; gx <= 7; gx++) {
      const p = { x: (geom.width * gx) / 8, y: (geom.depth * gy) / 8 }
      if (!pointInRing(p.x, p.y, ring)) continue
      const distance = projectToPerimeter(ring, p.x, p.y).distance
      if (distance > bestDistance) {
        bestDistance = distance
        best = p
      }
    }
  }
  return best ?? bbox
}

/**
 * Auto-arrange attached BOM items on a table top, in table-local cm.
 *
 * - `perChair` items cluster around each seat (anchored on the edge nearest
 *   the chair, pushed slightly inside the table so glyphs sit on the surface).
 * - Per-table items are arranged around the table centre.
 * Works for RECTANGLE, CIRCLE and POLYGON outlines via the shared furniture
 * geometry helpers.
 */
export function layoutTableTop(
  geom: FurnitureGeometry,
  chairs: readonly TableTopChair[],
  bomItems: readonly TableTopBomItem[],
): TableTopItemPlacement[] {
  const width = Number(geom.width)
  const depth = Number(geom.depth)
  if (!Number.isFinite(width) || !Number.isFinite(depth) || width <= 0 || depth <= 0) return []

  const geometry: FurnitureGeometry = {
    shape: geom.shape,
    width,
    depth,
    vertices: geom.vertices ?? null,
  }
  const ring = outlineOf(geometry)
  if (ring.length < 4) return []

  const minDim = Math.min(width, depth)
  const inset = Math.max(6, Math.min(16, minDim * 0.2))
  const gap = Math.max(7, Math.min(18, minDim * 0.22))
  const centre = tableCentre(ring, geometry, inset)

  const perChairItems = bomItems.filter((b) => b.perChair && safeQuantity(b.quantity) > 0)
  const perTableItems = bomItems.filter((b) => !b.perChair && safeQuantity(b.quantity) > 0)
  const items: TableTopItemPlacement[] = []

  if (perChairItems.length > 0) {
    for (let seatIndex = 0; seatIndex < chairs.length; seatIndex++) {
      const chair = chairs[seatIndex]
      if (!chair || !Number.isFinite(chair.x) || !Number.isFinite(chair.y)) continue
      const projection = projectToPerimeter(ring, chair.x, chair.y)
      const edge = pointAtPerimeter(ring, projection.t)
      const nx = edge.nx
      const ny = edge.ny
      // Inward normal points from the seat into the table; `right` follows the
      // diner's perspective looking across the table.
      const inward = { x: -nx, y: -ny }
      const right = { x: ny, y: -nx }
      const anchorRaw = {
        x: edge.x + inward.x * inset,
        y: edge.y + inward.y * inset,
      }
      const anchor = insideOrFallback(anchorRaw, centre, ring)
      const rotation = edge.rotation - 90
      const usedSlots = new Set<string>()
      let overflow = 0

      perChairItems.forEach((bom, itemIndex) => {
        const name = bomName(bom)
        const kind = classifyTableTopItem(name)
        const quantity = safeQuantity(bom.quantity)
        const preferred = PREFERRED_SLOTS[kind]
        let rightOffset = 0
        let inwardOffset = 0
        if (preferred && !usedSlots.has(kind)) {
          usedSlots.add(kind)
          rightOffset = preferred.right * gap
          inwardOffset = preferred.inward * gap
        } else {
          const angle = (Math.PI * 2 * overflow) / Math.max(1, perChairItems.length) + Math.PI / 4
          overflow += 1
          rightOffset = Math.cos(angle) * gap
          inwardOffset = Math.sin(angle) * gap
        }
        const raw = {
          x: anchor.x + right.x * rightOffset + inward.x * inwardOffset,
          y: anchor.y + right.y * rightOffset + inward.y * inwardOffset,
        }
        const pos = insideOrFallback(raw, anchor, ring)
        items.push({
          key: `${bom.inventoryItemId}:seat:${seatIndex}:${itemIndex}`,
          inventoryItemId: bom.inventoryItemId,
          itemName: name,
          kind,
          perChair: true,
          quantity,
          seatIndex,
          x: round3(pos.x),
          y: round3(pos.y),
          rotation: round3(rotation),
        })
      })
    }
  }

  if (perTableItems.length > 0) {
    const ringRadius = perTableItems.length <= 1
      ? 0
      : Math.max(4, Math.min(minDim * 0.12, gap * 0.8))
    perTableItems.forEach((bom, index) => {
      const name = bomName(bom)
      const angle = -Math.PI / 2 + (Math.PI * 2 * index) / perTableItems.length
      const raw = {
        x: centre.x + Math.cos(angle) * ringRadius,
        y: centre.y + Math.sin(angle) * ringRadius,
      }
      const pos = insideOrFallback(raw, centre, ring)
      items.push({
        key: `${bom.inventoryItemId}:table:${index}`,
        inventoryItemId: bom.inventoryItemId,
        itemName: name,
        kind: classifyTableTopItem(name),
        perChair: false,
        quantity: safeQuantity(bom.quantity),
        seatIndex: null,
        x: round3(pos.x),
        y: round3(pos.y),
        rotation: 0,
      })
    })
  }

  return items
}

/**
 * Fit a viewBox around the outline plus every chair's real footprint (rotated),
 * with a small padding so nothing clips. Reused by the editor preview and the
 * planner card so both scale identically.
 */
export function fitTableTopView(
  geom: FurnitureGeometry,
  chairs: readonly TableTopChair[],
  chairSize: ChairSizeInput = {},
): TableTopView {
  const ring = outlineOf(geom)
  const size = uniformChairSize(chairSize.width ?? null, chairSize.depth ?? null)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const include = (x: number, y: number) => {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }

  for (const v of ring) include(v.x, v.y)
  if (!Number.isFinite(minX)) {
    const w = Number.isFinite(geom.width) && geom.width > 0 ? geom.width : 10
    const d = Number.isFinite(geom.depth) && geom.depth > 0 ? geom.depth : 10
    include(0, 0)
    include(w, d)
  }

  const halfW = size.width / 2
  const halfD = size.depth / 2
  for (const chair of chairs) {
    if (!Number.isFinite(chair.x) || !Number.isFinite(chair.y)) continue
    const rad = (((chair.rotation ?? 0) - 90) * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    for (const [lx, ly] of [
      [-halfW, -halfD],
      [halfW, -halfD],
      [halfW, halfD],
      [-halfW, halfD],
    ]) {
      include(chair.x + lx * cos - ly * sin, chair.y + lx * sin + ly * cos)
    }
  }

  const spanW = Math.max(maxX - minX, 1)
  const spanD = Math.max(maxY - minY, 1)
  const pad = Math.max(4, Math.max(spanW, spanD) * 0.05)
  return {
    x: minX - pad,
    y: minY - pad,
    width: spanW + pad * 2,
    height: spanD + pad * 2,
  }
}

/**
 * Every required inventory line for a layout, with stock status. Uses the same
 * group/effective-chair tally as `calculateSetupInventory` so totals and
 * shortages cannot diverge.
 */
export function computeSetupItemTotals(
  setupItems: SetupItemInput[],
  profiles: Map<string, TableProfileWithBom>,
  inventory: Map<string, InventoryStock>,
): SetupItemTotal[] {
  const tally = tallySetupRequirements(setupItems, profiles)
  const totals: SetupItemTotal[] = []
  for (const req of tally.values()) {
    if (!(req.required > 0)) continue
    const stock = inventory.get(req.itemId)
    const available = stock?.available ?? 0
    totals.push({
      itemId: req.itemId,
      itemName: stock?.name ?? req.name ?? req.itemId,
      unit: stock?.unit ?? req.unit ?? null,
      required: req.required,
      available,
      shortage: Math.max(0, req.required - available),
    })
  }
  totals.sort((a, b) => a.itemName.localeCompare(b.itemName) || a.itemId.localeCompare(b.itemId))
  return totals
}
