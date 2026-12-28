import { describe, it, expect } from 'vitest'
import {
  LABEL_MIN_PX,
  LABEL_MAX_PX,
  labelFontPx,
  uniformChairSize,
  chairFootprint,
  baseTableChairRects,
  resizePlacement,
  scaleVertices,
  moveZoneVertex,
  labelResolution,
  rotationSnapStep,
} from './floorplan-render'

describe('labelFontPx', () => {
  it('keeps the same screen px at fit zoom and 5x zoom', () => {
    const fitPxScale = 0.25
    const zoomedPxScale = 1.25 // 5x the fit scale
    expect(labelFontPx(14, fitPxScale) * fitPxScale).toBeCloseTo(14, 10)
    expect(labelFontPx(14, zoomedPxScale) * zoomedPxScale).toBeCloseTo(14, 10)
  })

  it('clamps the screen target to legible bounds (never room units)', () => {
    expect(labelFontPx(2, 0.5) * 0.5).toBeCloseTo(LABEL_MIN_PX, 10)
    expect(labelFontPx(200, 0.5) * 0.5).toBeCloseTo(LABEL_MAX_PX, 10)
  })

  it('treats a zero/invalid view scale as 1', () => {
    expect(labelFontPx(14, 0)).toBe(14)
    expect(labelFontPx(14, -3)).toBe(14)
  })

  it('compensates texture resolution at high zoom so rebuilt labels stay crisp', () => {
    // At 4× the raster canvas is targetPx * device px, not targetPx / pxScale.
    expect(labelResolution(4, 1)).toBe(4)
    expect(labelResolution(4, 2)).toBe(8)
    // Never below 1× at fit zoom; invalid inputs fall back to 1.
    expect(labelResolution(0.25, 1)).toBe(1)
    expect(labelResolution(0, 0)).toBe(1)
    // fontSize (room units) * resolution is constant screen px * device px.
    const pxScale = 4
    const targetPx = 14
    expect(labelFontPx(targetPx, pxScale) * labelResolution(pxScale, 1)).toBeCloseTo(targetPx, 10)
  })
})

describe('rotationSnapStep', () => {
  it('snaps 15° by default and 45° when enabled', () => {
    expect(rotationSnapStep(false)).toBe(15)
    expect(rotationSnapStep(true)).toBe(45)
    expect(Math.round(37 / rotationSnapStep(true)) * rotationSnapStep(true)).toBe(45)
    expect(Math.round(37 / rotationSnapStep(false)) * rotationSnapStep(false)).toBe(30)
  })
})

describe('chair footprints', () => {
  it('defaults unknown dimensions to 45 cm', () => {
    expect(uniformChairSize(undefined, null)).toEqual({ width: 45, depth: 45 })
    expect(uniformChairSize(0, -2)).toEqual({ width: 45, depth: 45 })
  })

  it('keeps real dimensions when supplied', () => {
    expect(uniformChairSize(40, 42)).toEqual({ width: 40, depth: 42 })
    const f = chairFootprint(10, 20, -90, 38, 40)
    expect(f).toEqual({ x: 10, y: 20, rotation: -90, width: 38, depth: 40 })
  })

  it('lays out base-table chairs on the requested sides with outward normals', () => {
    const rects = baseTableChairRects(160, 80, 2, ['top', 'bottom'])
    expect(rects).toHaveLength(2)
    const top = rects.find((r) => r.rotation === -90)!
    const bottom = rects.find((r) => r.rotation === 90)!
    expect(top.y).toBeLessThan(0)
    expect(bottom.y).toBeGreaterThan(80)
    // Footprint is the real 45 cm chair size, not a bracket radius.
    expect(top.width).toBe(45)
    expect(top.depth).toBe(45)
  })

  it('caps the chair count across all sides', () => {
    expect(baseTableChairRects(200, 100, 6).length).toBe(6)
    expect(baseTableChairRects(200, 100, 0)).toEqual([])
  })
})

describe('resizePlacement', () => {
  const base = { x: 100, y: 100, width: 80, depth: 80, rotation: 0 }

  it('grows an unrotated item from the east handle while keeping the west edge fixed', () => {
    const r = resizePlacement(base, 'e', 20, 15, { gridUnit: 10 })
    expect(r.width).toBe(100)
    expect(r.depth).toBe(80)
    expect(r.x).toBe(100)
    expect(r.y).toBe(100)
  })

  it('grows from the west/north handles while keeping the opposite edge fixed', () => {
    const r = resizePlacement(base, 'nw', -20, -10, { gridUnit: 10 })
    expect(r.width).toBe(100)
    expect(r.depth).toBe(90)
    expect(r.x).toBe(80)
    expect(r.y).toBe(90)
  })

  it('resizes a rotated item along its local axes', () => {
    const rotated = { ...base, rotation: 90 }
    // World +x maps to local -y at 90°: dragging the south handle (local +y)
    // by world +x shrinks depth.
    const r = resizePlacement(rotated, 's', -20, 0, { gridUnit: 10 })
    expect(r.width).toBe(80)
    expect(Math.round(r.depth)).toBe(100)
  })

  it('enforces the minimum size', () => {
    const r = resizePlacement(base, 'e', -500, 0, { gridUnit: 10, minSize: 50 })
    expect(r.width).toBe(50)
    expect(r.x).toBe(100)
  })

  it('snaps to the grid and clamps inside the room', () => {
    const r = resizePlacement(
      { x: 0, y: 0, width: 80, depth: 80, rotation: 0 },
      'w',
      33, 0,
      { gridUnit: 50, minSize: 50, roomWidth: 200, roomDepth: 200 },
    )
    expect(r.width % 50).toBe(0)
    expect(r.x).toBeGreaterThanOrEqual(0)
  })
})

describe('scaleVertices', () => {
  it('scales polygon vertices proportionally', () => {
    const scaled = scaleVertices(
      [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
      100, 50, 200, 100,
    )
    expect(scaled).toEqual([
      { x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 },
    ])
  })

  it('returns null for non-polygons', () => {
    expect(scaleVertices(null, 10, 10, 20, 20)).toBeNull()
    expect(scaleVertices([{ x: 0, y: 0 }], 10, 10, 20, 20)).toBeNull()
  })
})

describe('moveZoneVertex', () => {
  const zone = {
    id: 'z1',
    x: 100, y: 100, width: 100, height: 80,
    vertices: [
      { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 80 }, { x: 0, y: 80 },
    ],
  }

  it('moves one vertex in room space and rebuilds the bbox + local verts', () => {
    const next = moveZoneVertex(zone, 0, 80, 90, 10)!
    expect(next.x).toBe(80)
    expect(next.y).toBe(90)
    expect(next.width).toBe(120)
    expect(next.height).toBe(90)
    expect(next.vertices![0]).toEqual({ x: 0, y: 0 })
    expect(next.vertices![1]).toEqual({ x: 120, y: 10 })
  })

  it('returns null for non-polygon zones or bad indexes', () => {
    expect(moveZoneVertex({ x: 0, y: 0, width: 10, height: 10 }, 0, 1, 1)).toBeNull()
    expect(moveZoneVertex(zone, 9, 1, 1)).toBeNull()
    const twoVerts = { ...zone, vertices: [{ x: 0, y: 0 }, { x: 10, y: 0 }] }
    expect(moveZoneVertex(twoVerts, 0, 5, 5)).toBeNull()
  })
})
