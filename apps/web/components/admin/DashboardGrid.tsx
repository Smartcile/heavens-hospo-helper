'use client'

// Dashboard block grid (#707): invisible column/row grid with pointer-event
// drag + resize (mouse and touch), a visible drop placeholder, and keyboard
// fallback. Outside edit mode it renders a plain locked grid with no handles.

import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  GRID_COLUMNS,
  GRID_GAP,
  GRID_ROW_HEIGHT,
  moveItem,
  pixelDeltaToCells,
  resizeItem,
  type DashboardBreakpoint,
  type GridItem,
} from '@/lib/dashboard-grid'

export interface DashboardGridProps {
  breakpoint: DashboardBreakpoint
  /** Visible items for the active view, already compacted by `layoutForView`. */
  items: GridItem[]
  editMode: boolean
  labelFor: (id: string) => string
  onMove: (id: string, x: number, y: number) => void
  onResize: (id: string, w: number, h: number) => void
  renderWidget: (id: string) => ReactNode
}

type InteractionKind = 'move' | 'resize'

interface InteractionState {
  kind: InteractionKind
  id: string
  pointerId: number | undefined
  startX: number
  startY: number
  origin: GridItem
  containerWidth: number
  baseItems: GridItem[]
}

interface PreviewState {
  id: string
  items: GridItem[]
  target: GridItem
}

export function DashboardGrid({
  breakpoint,
  items,
  editMode,
  labelFor,
  onMove,
  onResize,
  renderWidget,
}: DashboardGridProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const interactionRef = useRef<InteractionState | null>(null)
  const previewRef = useRef<PreviewState | null>(null)
  const [preview, setPreview] = useState<PreviewState | null>(null)

  const cols = GRID_COLUMNS[breakpoint]
  const rowHeight = GRID_ROW_HEIGHT[breakpoint]
  const gap = GRID_GAP[breakpoint]

  function updatePreview(next: PreviewState | null) {
    previewRef.current = next
    setPreview(next)
  }

  function startInteraction(e: React.PointerEvent<HTMLButtonElement>, id: string, kind: InteractionKind) {
    if (!editMode) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const item = items.find((candidate) => candidate.id === id)
    if (!item) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const containerWidth = containerRef.current?.getBoundingClientRect().width ?? 0
    interactionRef.current = {
      kind,
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origin: { ...item },
      containerWidth,
      baseItems: items.map((candidate) => ({ ...candidate })),
    }
    updatePreview({
      id,
      items: items.map((candidate) => ({ ...candidate })),
      target: { ...item },
    })
  }

  function pointerMatches(interaction: InteractionState, pointerId: number | undefined): boolean {
    return (
      interaction.pointerId === undefined ||
      pointerId === undefined ||
      interaction.pointerId === pointerId
    )
  }

  function handlePointerMove(e: React.PointerEvent<HTMLButtonElement>) {
    const interaction = interactionRef.current
    if (!interaction || !pointerMatches(interaction, e.pointerId)) return
    const { dc, dr } = pixelDeltaToCells(
      e.clientX - interaction.startX,
      e.clientY - interaction.startY,
      interaction.containerWidth,
      breakpoint,
    )
    const nextItems =
      interaction.kind === 'move'
        ? moveItem(
            interaction.baseItems,
            interaction.id,
            interaction.origin.x + dc,
            interaction.origin.y + dr,
            cols,
          )
        : resizeItem(
            interaction.baseItems,
            interaction.id,
            interaction.origin.w + dc,
            interaction.origin.h + dr,
            cols,
          )
    const target =
      nextItems.find((candidate) => candidate.id === interaction.id) ?? interaction.origin
    updatePreview({ id: interaction.id, items: nextItems, target })
  }

  function endInteraction(commit: boolean, pointerId?: number) {
    const interaction = interactionRef.current
    if (!interaction) return
    if (!pointerMatches(interaction, pointerId)) return
    const result = previewRef.current
    interactionRef.current = null
    updatePreview(null)
    if (!result || !commit) return
    if (interaction.kind === 'move') {
      if (result.target.x !== interaction.origin.x || result.target.y !== interaction.origin.y) {
        onMove(interaction.id, result.target.x, result.target.y)
      }
      return
    }
    if (result.target.w !== interaction.origin.w || result.target.h !== interaction.origin.h) {
      onResize(interaction.id, result.target.w, result.target.h)
    }
  }

  function handleMoveKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, item: GridItem) {
    if (!editMode) return
    const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (dx === 0 && dy === 0) return
    e.preventDefault()
    onMove(item.id, item.x + dx, item.y + dy)
  }

  function handleResizeKeyDown(e: React.KeyboardEvent<HTMLButtonElement>, item: GridItem) {
    if (!editMode || !e.shiftKey) return
    const dw = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
    const dh = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0
    if (dw === 0 && dh === 0) return
    e.preventDefault()
    onResize(item.id, item.w + dw, item.h + dh)
  }

  // Keep the rendered DOM order stable for the drag: only the grid positions
  // change in the preview, so React never reorders keyed nodes mid-drag (which
  // could drop pointer capture).
  const previewById = preview ? new Map(preview.items.map((item) => [item.id, item])) : null
  const displayItems = previewById
    ? items.map((item) => previewById.get(item.id) ?? item)
    : items
  const placeholder = preview?.target ?? null
  const hasItems = displayItems.length > 0

  const gridStyle: CSSProperties = {
    display: 'grid',
    gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
    gridAutoRows: `${rowHeight}px`,
    gap: `${gap}px`,
    ...(editMode
      ? {
          backgroundImage:
            'linear-gradient(to right, rgba(255,255,255,0.04) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.04) 1px, transparent 1px)',
          backgroundSize: `calc((100% + ${gap}px) / ${cols}) ${rowHeight + gap}px`,
        }
      : {}),
  }

  return (
    <div
      ref={containerRef}
      data-dashboard-grid={breakpoint}
      data-edit-mode={editMode ? '1' : undefined}
      className={`relative ${editMode ? 'border border-dashed border-grey-mid/60' : ''}`}
      style={gridStyle}
    >
      {!hasItems && editMode && (
        <p className="col-span-full font-mono text-xs uppercase text-grey-light">
          NO BLOCKS VISIBLE — UNTICK ABOVE TO SHOW SOME.
        </p>
      )}
      {displayItems.map((item) => {
        const label = labelFor(item.id)
        const isActive = preview?.id === item.id
        return (
          <div
            key={item.id}
            data-dashboard-widget={item.id}
            data-grid-rect={`${item.x},${item.y},${item.w},${item.h}`}
            className={`relative z-10 min-h-0 min-w-0 ${isActive ? 'opacity-60' : ''}`}
            style={{
              gridColumn: `${item.x + 1} / span ${item.w}`,
              gridRow: `${item.y + 1} / span ${item.h}`,
            }}
          >
            <div
              data-dashboard-widget-body={item.id}
              className={`h-full min-h-0 ${editMode ? 'pointer-events-none select-none' : ''}`}
            >
              <div className="h-full min-h-0 overflow-auto">{renderWidget(item.id)}</div>
            </div>
            {editMode && (
              <>
                <div
                  data-dashboard-block-overlay="1"
                  aria-hidden="true"
                  className="absolute inset-0 z-10 cursor-default"
                />
                <button
                  type="button"
                  aria-label={`Move ${label}`}
                  data-widget-move={item.id}
                  onPointerDown={(e) => startInteraction(e, item.id, 'move')}
                  onPointerMove={handlePointerMove}
                  onPointerUp={(e) => endInteraction(true, e.pointerId)}
                  onPointerCancel={(e) => endInteraction(false, e.pointerId)}
                  onLostPointerCapture={(e) => endInteraction(false, e.pointerId)}
                  onKeyDown={(e) => handleMoveKeyDown(e, item)}
                  title="Drag to move"
                  className="absolute -top-2 -left-2 z-20 touch-none select-none cursor-grab active:cursor-grabbing border border-grey-mid bg-black px-1.5 py-0.5 font-mono text-xs text-grey-light hover:text-white hover:border-white transition-colors"
                >
                  ⠿
                </button>
                <button
                  type="button"
                  aria-label={`Resize ${label}`}
                  data-widget-resize={item.id}
                  onPointerDown={(e) => startInteraction(e, item.id, 'resize')}
                  onPointerMove={handlePointerMove}
                  onPointerUp={(e) => endInteraction(true, e.pointerId)}
                  onPointerCancel={(e) => endInteraction(false, e.pointerId)}
                  onLostPointerCapture={(e) => endInteraction(false, e.pointerId)}
                  onKeyDown={(e) => handleResizeKeyDown(e, item)}
                  title="Drag to resize"
                  className="absolute -bottom-1.5 -right-1.5 z-20 h-5 w-5 touch-none select-none cursor-nwse-resize border border-grey-mid bg-black font-mono text-xs leading-none text-grey-light hover:text-white hover:border-white transition-colors"
                >
                  ◢
                </button>
              </>
            )}
          </div>
        )
      })}
      {editMode && placeholder && (
        <div
          data-dashboard-placeholder="1"
          data-grid-rect={`${placeholder.x},${placeholder.y},${placeholder.w},${placeholder.h}`}
          aria-hidden="true"
          className="pointer-events-none relative z-30 border-2 border-dashed border-white/80"
          style={{
            gridColumn: `${placeholder.x + 1} / span ${placeholder.w}`,
            gridRow: `${placeholder.y + 1} / span ${placeholder.h}`,
          }}
        />
      )}
    </div>
  )
}
