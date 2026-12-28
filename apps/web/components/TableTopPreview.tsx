'use client'

import { useId, useMemo, type ReactNode, type Ref, type SVGProps } from 'react'
import { outlineOf, type FurnitureGeometry, type FurnitureShape } from '@/lib/furniture'
import { uniformChairSize } from '@/lib/floorplan-render'
import {
  fitTableTopView,
  layoutTableTop,
  type TableTopBomItem,
  type TableTopChair,
  type TableTopItemKind,
  type TableTopItemPlacement,
  type TableTopView,
} from '@/lib/table-top'

export interface TableTopPreviewProps {
  shape: FurnitureShape | string
  width: number
  depth: number
  vertices?: { x: number; y: number }[] | null
  chairs?: readonly TableTopChair[]
  chairWidth?: number | null
  chairDepth?: number | null
  bomItems?: readonly TableTopBomItem[] | null
  showGrid?: boolean
  gridUnit?: number
  highlightInvalid?: boolean
  className?: string
  svgRef?: Ref<SVGSVGElement>
  svgProps?: Omit<SVGProps<SVGSVGElement>, 'viewBox' | 'className'>
  overlay?: ReactNode
  title?: string
  testId?: string
}

function glyphExtent(kind: TableTopItemKind, base: number, minVisual: number): number {
  switch (kind) {
    case 'PLATE':
      return Math.max(base * 0.085, minVisual * 1.45, 3)
    case 'CUTLERY':
      return Math.max(base * 0.08, minVisual * 1.2, 2.6)
    case 'NAPKIN':
      return Math.max(base * 0.075, minVisual * 1.1, 2.4)
    case 'GLASS':
      return Math.max(base * 0.055, minVisual * 0.95, 2)
    case 'SALT_PEPPER':
      return Math.max(base * 0.055, minVisual * 0.95, 2)
    case 'CANDLE':
      return Math.max(base * 0.055, minVisual * 0.9, 2)
    case 'CLOTH':
      return Math.max(base * 0.075, minVisual * 1.1, 2.4)
    default:
      return Math.max(base * 0.07, minVisual * 1, 2.2)
  }
}

function shortLabel(name: string): string {
  const words = name.trim().toUpperCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 4)
  return words.map((w) => w[0]).join('').slice(0, 3)
}

function ItemGlyph({
  item,
  base,
  minVisual,
  stroke,
}: {
  item: TableTopItemPlacement
  base: number
  minVisual: number
  stroke: number
}) {
  const extent = glyphExtent(item.kind, base, minVisual)
  const label = item.quantity > 1 ? `${item.itemName} ×${item.quantity}` : item.itemName
  return (
    <g
      data-testid="table-top-item"
      data-kind={item.kind}
      data-item-id={item.inventoryItemId}
      data-item-name={item.itemName}
      data-per-chair={item.perChair ? 'true' : 'false'}
      data-seat={item.seatIndex == null ? 'table' : String(item.seatIndex)}
      transform={`translate(${item.x} ${item.y})`}
      aria-label={label}
    >
      <title>{label}</title>
      <g transform={`rotate(${item.rotation})`}>
        {item.kind === 'PLATE' && (
          <g data-glyph="plate">
            <circle r={extent} fill="#ffffff" fillOpacity={0.08} stroke="#e5e7eb" strokeWidth={stroke} />
            <circle r={extent * 0.62} fill="none" stroke="#e5e7eb" strokeOpacity={0.7} strokeWidth={stroke * 0.7} />
          </g>
        )}
        {item.kind === 'CUTLERY' && (
          <g data-glyph="cutlery">
            {(() => {
              const length = extent * 2.2
              const w = Math.max(stroke * 1.4, extent * 0.22, 0.7)
              const forkX = -extent * 0.55
              const knifeX = extent * 0.55
              return (
                <>
                  <rect x={forkX - w / 2} y={-length / 2} width={w} height={length} rx={w / 2} fill="#e5e7eb" fillOpacity={0.9} />
                  {[-1, 0, 1].map((k) => (
                    <rect
                      key={k}
                      x={forkX + k * w * 0.95 - w * 0.18}
                      y={-length / 2 - w * 0.9}
                      width={w * 0.36}
                      height={w * 1.4}
                      rx={w * 0.18}
                      fill="#e5e7eb"
                      fillOpacity={0.9}
                    />
                  ))}
                  <path
                    d={`M ${knifeX - w / 2} ${-length / 2} Q ${knifeX + w * 0.9} ${-length / 2 + length * 0.12} ${knifeX + w * 0.6} ${-length / 2 + length * 0.5} L ${knifeX - w / 2} ${-length / 2 + length * 0.55} Z`}
                    fill="#e5e7eb"
                    fillOpacity={0.9}
                  />
                  <rect
                    x={knifeX - w / 2}
                    y={-length / 2 + length * 0.5}
                    width={w}
                    height={length * 0.5}
                    rx={w / 2}
                    fill="#e5e7eb"
                    fillOpacity={0.9}
                  />
                </>
              )
            })()}
          </g>
        )}
        {item.kind === 'NAPKIN' && (
          <g data-glyph="napkin">
            {(() => {
              const s = extent * 1.5
              return (
                <>
                  <rect
                    x={-s / 2}
                    y={-s / 2}
                    width={s}
                    height={s}
                    rx={s * 0.14}
                    fill="#e5e7eb"
                    fillOpacity={0.18}
                    stroke="#e5e7eb"
                    strokeWidth={stroke}
                  />
                  <path
                    d={`M ${-s / 2} ${s * 0.1} L ${s / 2} ${-s * 0.2}`}
                    stroke="#e5e7eb"
                    strokeOpacity={0.65}
                    strokeWidth={stroke * 0.8}
                    fill="none"
                  />
                </>
              )
            })()}
          </g>
        )}
        {item.kind === 'GLASS' && (
          <g data-glyph="glass">
            <circle cx={0} cy={-extent * 0.25} r={extent * 0.75} fill="#7dd3fc" fillOpacity={0.2} stroke="#7dd3fc" strokeWidth={stroke} />
            <line x1={0} y1={extent * 0.5} x2={0} y2={extent * 1.15} stroke="#7dd3fc" strokeWidth={stroke} />
            <line x1={-extent * 0.5} y1={extent * 1.15} x2={extent * 0.5} y2={extent * 1.15} stroke="#7dd3fc" strokeWidth={stroke} />
          </g>
        )}
        {item.kind === 'SALT_PEPPER' && (
          <g data-glyph="salt-pepper">
            {[-1, 1].map((side) => (
              <g key={side} transform={`translate(${side * extent * 0.55} 0)`}>
                <rect
                  x={-extent * 0.36}
                  y={-extent * 0.6}
                  width={extent * 0.72}
                  height={extent * 1.2}
                  rx={extent * 0.3}
                  fill="#e5e7eb"
                  fillOpacity={0.18}
                  stroke="#e5e7eb"
                  strokeWidth={stroke}
                />
                <circle cx={0} cy={-extent * 0.35} r={Math.max(stroke * 0.5, extent * 0.08)} fill="#e5e7eb" />
              </g>
            ))}
          </g>
        )}
        {item.kind === 'CANDLE' && (
          <g data-glyph="candle">
            <rect
              x={-extent * 0.28}
              y={-extent}
              width={extent * 0.56}
              height={extent * 2}
              rx={extent * 0.28}
              fill="#fde68a"
              fillOpacity={0.25}
              stroke="#fde68a"
              strokeWidth={stroke}
            />
            <ellipse cx={0} cy={-extent * 1.25} rx={extent * 0.22} ry={extent * 0.38} fill="#fbbf24" fillOpacity={0.9} />
          </g>
        )}
        {item.kind === 'CLOTH' && (
          <g data-glyph="cloth">
            <rect
              x={-extent * 0.9}
              y={-extent * 0.9}
              width={extent * 1.8}
              height={extent * 1.8}
              rx={extent * 0.22}
              fill="none"
              stroke="#94a3b8"
              strokeWidth={stroke}
              strokeDasharray={`${stroke * 2} ${stroke * 1.5}`}
            />
            <path
              d={`M ${-extent * 0.6} ${-extent * 0.15} L ${extent * 0.15} ${-extent * 0.55} L ${extent * 0.55} ${extent * 0.3}`}
              fill="none"
              stroke="#94a3b8"
              strokeOpacity={0.7}
              strokeWidth={stroke * 0.7}
            />
          </g>
        )}
        {item.kind === 'OTHER' && (
          <g data-glyph="other">
            <circle r={extent * 0.95} fill="#ffffff" fillOpacity={0.1} stroke="#9ca3af" strokeWidth={stroke} />
            <text
              x={0}
              y={extent * 0.32}
              textAnchor="middle"
              fontSize={Math.max(extent * 0.65, 1.8)}
              fill="#e5e7eb"
              fontFamily="monospace"
            >
              {shortLabel(item.itemName)}
            </text>
          </g>
        )}
      </g>
      {item.quantity > 1 && (
        <text
          x={extent + minVisual * 0.6}
          y={-extent - minVisual * 0.2}
          textAnchor="middle"
          fontSize={Math.max(minVisual * 0.9, 2)}
          fill="#fbbf24"
          fontFamily="monospace"
        >
          ×{item.quantity}
        </text>
      )}
    </g>
  )
}

/**
 * Shared top-down table-top preview (#634): to-scale outline, real-size chair
 * footprints and auto-arranged BOM place settings. Used by the furniture shape
 * editor (with an interactive overlay) and the planner's selected-table card.
 */
export function TableTopPreview({
  shape,
  width,
  depth,
  vertices,
  chairs = [],
  chairWidth,
  chairDepth,
  bomItems,
  showGrid = false,
  gridUnit = 5,
  highlightInvalid = false,
  className,
  svgRef,
  svgProps,
  overlay,
  title,
  testId,
}: TableTopPreviewProps) {
  const gridId = `table-top-grid-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`
  const shapeKey = (shape as FurnitureShape) ?? 'RECTANGLE'

  const ring = useMemo(
    () => outlineOf({ shape: shapeKey, width, depth, vertices: vertices ?? null }),
    [shapeKey, width, depth, vertices],
  )

  const view = useMemo<TableTopView>(
    () => fitTableTopView(
      { shape: shapeKey, width, depth, vertices: vertices ?? null },
      chairs,
      { width: chairWidth, depth: chairDepth },
    ),
    [shapeKey, width, depth, vertices, chairs, chairWidth, chairDepth],
  )

  const items = useMemo(
    () => layoutTableTop(
      { shape: shapeKey, width, depth, vertices: vertices ?? null },
      chairs,
      bomItems ?? [],
    ),
    [shapeKey, width, depth, vertices, chairs, bomItems],
  )

  const chairSize = uniformChairSize(chairWidth, chairDepth)
  const stroke = Math.max(0.35, Math.min(view.width, view.height) * 0.006)
  const gridStep = Math.max((gridUnit > 0 ? gridUnit : 5) * 4, 1)
  const base = Math.min(Math.max(width, 10), Math.max(depth, 10))
  const minVisual = Math.max(1.5, Math.min(view.width, view.height) * 0.026)
  const { style: svgStyle, ...restSvgProps } = svgProps ?? {}

  return (
    <svg
      ref={svgRef}
      viewBox={`${view.x} ${view.y} ${view.width} ${view.height}`}
      preserveAspectRatio="xMidYMid meet"
      className={className ?? 'w-full'}
      style={{ aspectRatio: `${view.width} / ${view.height}`, display: 'block', ...svgStyle }}
      aria-label={title ?? 'TABLE TOP PREVIEW'}
      data-testid={testId}
      {...restSvgProps}
    >
      {showGrid && (
        <>
          <defs>
            <pattern id={gridId} width={gridStep} height={gridStep} patternUnits="userSpaceOnUse">
              <path
                d={`M ${gridStep} 0 L 0 0 0 ${gridStep}`}
                fill="none"
                stroke="#2E2E2E"
                strokeWidth={stroke}
              />
            </pattern>
          </defs>
          <rect x={view.x} y={view.y} width={view.width} height={view.height} fill={`url(#${gridId})`} />
        </>
      )}

      {/* Chairs sit behind the table surface so the table reads as on top. */}
      {chairs.map((chair, index) => (
        <g
          key={`chair-${index}`}
          data-testid="table-top-chair"
          transform={`translate(${chair.x} ${chair.y}) rotate(${(chair.rotation ?? 0) - 90})`}
        >
          <rect
            x={-chairSize.width / 2}
            y={-chairSize.depth / 2}
            width={chairSize.width}
            height={chairSize.depth}
            rx={Math.min(chairSize.width, chairSize.depth) * 0.2}
            fill="#c4a530"
            fillOpacity={0.25}
            stroke="#c4a530"
            strokeWidth={stroke}
          />
          <rect
            x={-chairSize.width / 2}
            y={chairSize.depth / 2 - chairSize.depth * 0.12}
            width={chairSize.width}
            height={chairSize.depth * 0.12}
            fill="#c4a530"
            fillOpacity={0.6}
          />
        </g>
      ))}

      {ring.length > 2 && (
        <polygon
          data-testid="table-top-outline"
          points={ring.map((v) => `${v.x},${v.y}`).join(' ')}
          fill="#e6c347"
          fillOpacity={0.18}
          stroke={highlightInvalid ? '#F87171' : '#e6c347'}
          strokeWidth={stroke}
        />
      )}

      {items.map((item) => (
        <ItemGlyph key={item.key} item={item} base={base} minVisual={minVisual} stroke={stroke} />
      ))}

      {overlay}
    </svg>
  )
}
