'use client'

import { useMemo, useRef, useState } from 'react'
import {
  outlineOf,
  normaliseVertices,
  validatePolygon,
  defaultChairSlots,
  chairWorldPlacements,
  ringArea,
  ringPerimeter,
  type Vertex,
  type FurnitureShape,
} from '@/lib/furniture'
import { uniformChairSize } from '@/lib/floorplan-render'
import { fitTableTopView, type TableTopBomItem } from '@/lib/table-top'
import { TableTopPreview } from '@/components/TableTopPreview'

/**
 * Draw the real outline of a piece of furniture.
 *
 * Rectangles and circles come from the width/depth boxes; POLYGON lets you
 * click out any shape — an L-booth, a curved banquette, a sofa — and drag the
 * points to adjust. The preview is live: chairs are drawn to their real
 * footprint and attached BOM items are auto-arranged on the table top (#634).
 */

interface Props {
  shape: FurnitureShape
  width: number
  depth: number
  vertices: Vertex[] | null
  seatingDensity: number | null
  maxHeadChairs: number
  gridUnit?: number
  /** Attached items for the place-setting preview. */
  bomItems?: readonly TableTopBomItem[] | null
  chairWidth?: number | null
  chairDepth?: number | null
  /** Reports the drawn shape back, already normalised to the origin. */
  onChange: (next: { vertices: Vertex[]; width: number; depth: number }) => void
}

export function FurnitureShapeEditor({
  shape,
  width,
  depth,
  vertices,
  seatingDensity,
  maxHeadChairs,
  gridUnit = 5,
  bomItems,
  chairWidth,
  chairDepth,
  onChange,
}: Props) {
  const svgRef = useRef<SVGSVGElement>(null)
  const [drawing, setDrawing] = useState(false)
  const [draft, setDraft] = useState<Vertex[]>([])
  const [dragIndex, setDragIndex] = useState<number | null>(null)

  const isPolygon = shape === 'POLYGON'
  const points = useMemo<Vertex[]>(
    () => (drawing ? draft : (vertices ?? [])),
    [drawing, draft, vertices],
  )

  const geom = useMemo(
    () => ({
      shape,
      width,
      depth,
      vertices: points.length >= 3 ? points : null,
    }),
    [shape, width, depth, points],
  )

  const ring = useMemo(() => outlineOf(geom), [geom])
  const chairs = useMemo(
    () =>
      chairWorldPlacements(
        geom,
        { x: 0, y: 0, rotation: 0 },
        defaultChairSlots(geom, { seatingDensity, maxHeadChairs }),
        // Match the canvas: the offset is the chair CENTRE distance, so half
        // the chair depth seats the chair's inner edge flush with the table
        // edge instead of burying it under the table top.
        Math.max(4, uniformChairSize(chairWidth, chairDepth).depth / 2),
      ),
    [geom, seatingDensity, maxHeadChairs, chairWidth, chairDepth],
  )

  // Fit the table + real-size chairs into the viewport so a 60 cm stool and a
  // 6 m banquet run are both legible without clipping (#634).
  const view = useMemo(
    () => fitTableTopView(geom, chairs, { width: chairWidth, depth: chairDepth }),
    [geom, chairs, chairWidth, chairDepth],
  )

  const toCm = (clientX: number, clientY: number): Vertex => {
    const svg = svgRef.current
    if (!svg) return { x: 0, y: 0 }
    const r = svg.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return { x: 0, y: 0 }
    const rawX = view.x + ((clientX - r.left) / r.width) * view.width
    const rawY = view.y + ((clientY - r.top) / r.height) * view.height
    const snap = (n: number) => (gridUnit > 0 ? Math.round(n / gridUnit) * gridUnit : n)
    return { x: snap(rawX), y: snap(rawY) }
  }

  const errors = isPolygon && points.length >= 3 ? validatePolygon(points) : []

  function commit(next: Vertex[]) {
    const n = normaliseVertices(next)
    onChange({ vertices: n.vertices, width: Math.round(n.width), depth: Math.round(n.depth) })
  }

  function finishDrawing() {
    if (draft.length < 3) return
    commit(draft)
    setDraft([])
    setDrawing(false)
  }

  const stroke = Math.max(0.35, Math.min(view.width, view.height) * 0.006)
  const handleRadius = Math.max(2.2, Math.min(view.width, view.height) * 0.018)

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="font-mono text-xs uppercase text-grey-light tracking-wider">
          {isPolygon ? 'SHAPE OUTLINE' : 'PREVIEW'}
        </span>
        <span className="font-mono text-xs text-grey-light">
          {Math.round(ringArea(ring) / 100) / 100} m² · {Math.round(ringPerimeter(ring))} cm EDGE · {chairs.length} SEATS
        </span>
      </div>

      <TableTopPreview
        shape={shape}
        width={width}
        depth={depth}
        vertices={points.length >= 3 ? points : null}
        chairs={chairs}
        chairWidth={chairWidth}
        chairDepth={chairDepth}
        bomItems={bomItems}
        showGrid
        gridUnit={gridUnit}
        highlightInvalid={errors.length > 0}
        className="w-full max-w-[320px] border border-grey-mid bg-black touch-none"
        svgRef={svgRef}
        svgProps={{
          onClick: (e) => {
            if (!drawing) return
            setDraft((prev) => [...prev, toCm(e.clientX, e.clientY)])
          },
          onDoubleClick: (e) => {
            e.preventDefault()
            if (drawing) finishDrawing()
          },
          onPointerMove: (e) => {
            if (dragIndex == null) return
            const p = toCm(e.clientX, e.clientY)
            setDraft((prev) => prev.map((v, i) => (i === dragIndex ? p : v)))
          },
          onPointerUp: () => {
            if (dragIndex == null) return
            setDragIndex(null)
            if (draft.length >= 3) commit(draft)
          },
          style: { cursor: drawing ? 'crosshair' : 'default' },
        }}
        overlay={
          <>
            {/* draft polyline while drawing */}
            {drawing && draft.length > 0 && (
              <polyline
                points={draft.map((p) => `${p.x},${p.y}`).join(' ')}
                fill="none"
                stroke="#4488FF"
                strokeWidth={stroke}
                strokeDasharray={`${stroke * 4} ${stroke * 3}`}
              />
            )}

            {/* draggable vertices */}
            {isPolygon &&
              points.map((v, i) => (
                <circle
                  key={i}
                  cx={v.x}
                  cy={v.y}
                  r={handleRadius}
                  fill={dragIndex === i ? '#FFFFFF' : '#000000'}
                  stroke="#4488FF"
                  strokeWidth={stroke}
                  style={{ cursor: 'grab' }}
                  onPointerDown={(e) => {
                    e.stopPropagation()
                    if (!drawing) setDraft(points)
                    setDrawing(true)
                    setDragIndex(i)
                  }}
                />
              ))}
          </>
        }
      />

      {isPolygon && (
        <div className="flex flex-wrap items-center gap-1">
          {!drawing ? (
            <button
              type="button"
              onClick={() => { setDraft([]); setDrawing(true) }}
              className="font-mono text-xs uppercase px-2 py-1 border border-grey-mid text-grey-light hover:border-white hover:text-white"
            >
              {points.length >= 3 ? 'REDRAW' : 'DRAW SHAPE'}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={finishDrawing}
                disabled={draft.length < 3}
                className="font-mono text-xs uppercase px-2 py-1 border border-success text-success hover:bg-success hover:text-black disabled:opacity-40"
              >
                DONE ({draft.length})
              </button>
              <button
                type="button"
                onClick={() => setDraft((prev) => prev.slice(0, -1))}
                disabled={draft.length === 0}
                className="font-mono text-xs uppercase px-2 py-1 border border-grey-mid text-grey-light hover:border-white disabled:opacity-40"
              >
                UNDO POINT
              </button>
              <button
                type="button"
                onClick={() => { setDrawing(false); setDraft([]) }}
                className="font-mono text-xs uppercase px-2 py-1 border border-red-800/50 text-danger hover:border-danger"
              >
                CANCEL
              </button>
            </>
          )}
          <span className="font-mono text-xs text-grey-light">
            {drawing ? 'CLICK TO PLACE POINTS · DOUBLE-CLICK TO FINISH' : 'DRAG POINTS TO ADJUST'}
          </span>
        </div>
      )}

      {errors.map((e) => (
        <p key={e} className="font-mono text-xs text-danger">{e}</p>
      ))}
    </div>
  )
}
