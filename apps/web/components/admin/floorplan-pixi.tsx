'use client'

import { useRef, useEffect, useState } from 'react'
import * as PIXI from 'pixi.js'
import { isFixture, type ElementData } from '@/components/admin/floorplan-elements'
import { pointInPolygon } from '@/lib/floorplan-inventory'
import {
  outlineOf,
  chairWorldPlacements,
  projectToPerimeter,
  type FurnitureGeometry,
} from '@/lib/furniture'
import {
  labelFontPx,
  labelResolution,
  rotationSnapStep,
  uniformChairSize,
  baseTableChairRects,
  resizePlacement,
  type ChairFootprint,
  type ResizeHandle,
} from '@/lib/floorplan-render'
import {
  underlayRenderSpec,
  type UnderlayPoint,
  type UnderlayState,
} from '@/lib/floorplan-underlay'
import {
  screenToWorld,
  screenDeltaToWorld,
  zoomAroundPoint,
  clampToRoom,
  snapValue,
  snapThresholdForView,
  findMagneticSnap,
  pickJoinTarget,
  excludeOwnCandidates,
  clampDragDelta,
  selectionCentroid,
  rotatePlacementAbout,
  beginGesture,
  moveGesture,
  endGesture,
  cancelGesture,
  gridSnap,
  IDLE_GESTURE,
  type GestureKind,
  type GestureState,
  type JoinCandidate,
  type Placement,
  type Point,
} from '@/lib/floorplan-pointer'

interface ZoneP {
  id: string; x: number; y: number; width: number; height: number; sectionId: string
  label?: string
  labelScale?: number
  vertices?: { x: number; y: number }[] | null
}

export interface ViewState {
  baseScale: number; ox: number; oy: number
  zoom: number; panX: number; panY: number
}

export interface SectionBoundaryP {
  id: string; shape: string; x: number; y: number
  width?: number | null; height?: number | null
  vertices?: { x: number; y: number }[] | null
  sectionId: string; sectionName?: string
}

/**
 * A placed piece of furniture as the canvas needs it. Geometry is denormalised
 * onto the placement so the renderer never has to look anything up mid-draw.
 */
export interface SetupItemP {
  id: string
  /** @deprecated Pre-migration rows only. */
  tableProfileId?: string | null
  furnitureItemId?: string | null
  x: number
  y: number
  rotation: number
  width: number
  depth: number
  /** "RECTANGLE" | "CIRCLE" | "POLYGON" */
  shape?: string | null
  vertices?: { x: number; y: number }[] | null
  label?: string | null
  colour?: string
  chairCount?: number
  tableGroupId?: string | null
  /** @deprecated Superseded by `chairs`. */
  chairEdges?: { top: number; bottom: number; left: number; right: number } | null
  chairs?: { id: string; t: number; offset?: number }[] | null
  /** Real chair dimensions in cm, so seats draw to scale. */
  chairWidth?: number
  chairDepth?: number
}

interface PixiCanvasProps {
  roomWidth: number; roomDepth: number; gridUnit: number
  elements: ElementData[]
  zones: ZoneP[]
  selectedIds: string[]
  snapEnabled: boolean
  sectionColours: Map<string, string>
  sectionNames: Map<string, string>
  sectionBoundaries?: SectionBoundaryP[]
  snap45Enabled?: boolean
  /** Left-drag pans the canvas (toolbar PAN toggle). Space also pans. */
  panMode?: boolean
  zoneDrawing: boolean
  zoneDrawStart: { x: number; y: number } | null
  zoneDrawRect: { x: number; y: number; w: number; h: number } | null
  selectedZoneId: string | null
  containerRef: React.RefObject<HTMLDivElement | null>
  viewRef: React.MutableRefObject<ViewState>
  onElementClick: (id: string | null, ctrlKey?: boolean) => void
  /**
   * Commit a dropped element. `sectionId` is the zone it landed in, if any.
   * Omit it on a read-only canvas (the worker floor plan) to disable dragging.
   */
  onElementDragEnd?: (id: string, x: number, y: number, sectionId?: string | null) => void
  onZoneClick: (id: string | null) => void
  onZoneDragEnd: (id: string, x: number, y: number) => void
  /** Called once when a resize handle gesture starts, so the editor can snapshot undo state. */
  onZoneResizeStart?: () => void
  onZoneDrawStart: (x: number, y: number) => void
  onZoneDrawMove: (x: number, y: number) => void
  onZoneDrawEnd: (x: number, y: number) => void
  /** Escape / pointercancel during a zone draw — clear the preview. */
  onZoneDrawCancel?: () => void
  onZoneResize?: (id: string, x: number, y: number, width: number, height: number) => void
  /** Drag a polygon zone vertex to a room-space point (bbox recomputed in editor). */
  onZoneVertexMove?: (id: string, index: number, x: number, y: number) => void
  textScale?: number
  selRect?: { x: number; y: number; w: number; h: number } | null
  onSelRectStart?: (x: number, y: number) => void
  onSelRectMove?: (x: number, y: number) => void
  onSelRectEnd?: (x: number, y: number) => void
  onViewChange?: (zoom: number) => void
  /** Bump when the editor changes `viewRef` (toolbar zoom/fit/selection). */
  viewVersion?: number
  showDimensions?: boolean
  rebuildKey?: number
  /** Live room-space cursor position (null when the pointer leaves the canvas). */
  onCursorMove?: (pos: { x: number; y: number } | null) => void
  // Setup layer — one placed piece of furniture
  setupItems?: SetupItemP[]
  setupSelectedIds?: string[]
  onSetupItemClick?: (id: string | null, ctrlKey?: boolean) => void
  /** Double-click a placed item (inline rename / table number). */
  onSetupItemDoubleClick?: (id: string) => void
  /** Right-click on a placed item or base element (editor context menu). */
  onContextMenu?: (info: { kind: 'setup' | 'element'; id: string; clientX: number; clientY: number }) => void
  /** Commit a dropped single item, selection or group — every move in one step. */
  onSetupItemsDragEnd?: (moves: { id: string; x: number; y: number; sectionId?: string | null }[]) => void
  onSetupChairEdge?: (id: string, edge: 'top' | 'bottom' | 'left' | 'right', delta: number) => void
  /** Resize handles: start snapshots undo/history, move previews live, end commits the furniture master. */
  onSetupItemResizeStart?: (id: string) => void
  onSetupItemResize?: (id: string, x: number, y: number, width: number, depth: number) => void
  onSetupItemResizeEnd?: (id: string, width: number, depth: number) => void
  onSetupItemResizeCancel?: (id: string) => void
  /** Rotate the selection/group around its centroid by `deltaDeg`. */
  onSetupSelectionRotate?: (anchorId: string, deltaDeg: number) => void
  onSetupItemsJoin?: (draggedId: string, targetId: string) => void
  /** Drag a chair around its furniture's outline; `t` is 0..1 around the perimeter. */
  onSetupChairMove?: (itemId: string, chairId: string, t: number) => void
  /** Click the outline to add a chair, or a chair to remove it. */
  onSetupChairAdd?: (itemId: string, t: number) => void
  onSetupChairRemove?: (itemId: string, chairId: string) => void
  /** A palette tile is armed — the next canvas click drops it. */
  armedPlacement?: boolean
  onCanvasPlace?: (x: number, y: number) => void
  ghostMode?: boolean
  wallDrawing?: boolean
  wallPoints?: { x: number; y: number }[]
  onWallPoint?: (x: number, y: number) => void
  zonePolyMode?: boolean
  zonePolyPoints?: { x: number; y: number }[]
  onZonePolyAdd?: (x: number, y: number) => void
  // Precomputed merged-group outlines + redistributed chairs (room coords)
  setupGroups?: {
    id: string
    outline: [number, number][][]
    chairs: { x: number; y: number; rotation?: number }[]
    chairWidth?: number
    chairDepth?: number
  }[]
  // Live per-section totals, keyed by sectionId → shown as a badge on each zone
  zoneTotals?: Record<string, { tables: number; seats: number }>
  // When a setup is active, dim + lock the base plan (walls/fixtures/zones)
  setupActive?: boolean
  // Scaled reference-image underlay — editor only; hidden by default everywhere else.
  background?: UnderlayState | null
  backgroundVisible?: boolean
  /** Report the drawing's natural pixel size once it has loaded (calibration needs it). */
  onBackgroundImageLoad?: (size: { width: number; height: number }) => void
  /** Calibration mode captures canvas clicks so two points can be picked. */
  calibrating?: boolean
  calibrationPoints?: UnderlayPoint[]
  onCalibrationPoint?: (x: number, y: number) => void
}

function computeView(sw: number, sh: number, rw: number, rd: number, zoom: number, panX: number, panY: number) {
  const baseScale = Math.min((sw - 40) / rw, (sh - 40) / rd)
  const ox = (sw - rw * baseScale) / 2; const oy = (sh - rd * baseScale) / 2
  return { baseScale, ox, oy, zoom, panX, panY }
}

function applyRoomTransform(room: PIXI.Container, vs: ViewState) {
  room.scale.set(vs.baseScale * vs.zoom)
  room.position.set(vs.ox + vs.panX, vs.oy + vs.panY)
}

export function FloorPlanPixiCanvas({
  roomWidth, roomDepth, gridUnit,
  elements, zones, selectedIds, snapEnabled,
  sectionColours, sectionNames, sectionBoundaries, snap45Enabled = false, panMode = false,
  zoneDrawing, zoneDrawStart, zoneDrawRect, selectedZoneId,
  containerRef, viewRef,
  onElementClick, onElementDragEnd, onZoneClick, onZoneDragEnd, onZoneResizeStart,
  onZoneDrawStart, onZoneDrawMove, onZoneDrawEnd, onZoneDrawCancel, onZoneResize, onZoneVertexMove, onViewChange, viewVersion,
  textScale = 1, selRect, onSelRectStart, onSelRectMove, onSelRectEnd,
  rebuildKey, showDimensions = false, onCursorMove,
  setupItems, setupSelectedIds, onSetupItemClick, onSetupItemDoubleClick, onContextMenu,
  onSetupItemsDragEnd, onSetupChairEdge, onSetupSelectionRotate, onSetupItemsJoin, setupGroups, zoneTotals, setupActive = false, ghostMode = false,
  onSetupItemResizeStart, onSetupItemResize, onSetupItemResizeEnd, onSetupItemResizeCancel,
  onSetupChairMove, onSetupChairAdd, onSetupChairRemove, armedPlacement = false, onCanvasPlace,
  wallDrawing, wallPoints, onWallPoint,
  zonePolyMode, zonePolyPoints, onZonePolyAdd,
  background = null, backgroundVisible = false, onBackgroundImageLoad,
  calibrating = false, calibrationPoints, onCalibrationPoint,
}: PixiCanvasProps) {
  const appRef = useRef<PIXI.Application | null>(null)
  const roomRef = useRef<PIXI.Container | null>(null)
  const baseRef = useRef<PIXI.Container | null>(null)
  const setupRef = useRef<PIXI.Container | null>(null)
  const boundaryRef = useRef<PIXI.Container | null>(null)
  /** One texture per drawing URL - a scene rebuild never refetches the image. */
  const underlayTextureRef = useRef<{ url: string; texture: PIXI.Texture } | null>(null)
  const underlaySizeRef = useRef<string | null>(null)
  /** Snap preview outline, drawn in room space above every layer. */
  const guideRef = useRef<PIXI.Graphics | null>(null)
  /** Current placement container per item id, for live multi/group/rotation previews. */
  const nodeByIdRef = useRef<Map<string, PIXI.Container>>(new Map())
  /** Merged outline + derived chair container per group id, previewed with the group. */
  const groupGraphicsRef = useRef<Map<string, { outline: PIXI.Container; chairs: PIXI.Container }>>(new Map())
  /** The one active pointer gesture - see `beginCanvasGesture`. */
  const gestureRef = useRef<GestureState>(IDLE_GESTURE)
  const gestureHandlersRef = useRef<CanvasGesture | null>(null)
  const stateRef = useRef({ snap: snapEnabled, gu: gridUnit, snap45: snap45Enabled })
  /** Space-bar pan modifier; cleared on keyup/blur so it can never stick. */
  const spaceRef = useRef(false)
  /** Text nodes from the current scene, rescaled on zoom to stay legible. */
  const textNodesRef = useRef<PIXI.Text[]>([])
  /** pxScale the current scene (and its text font sizes) was built for. */
  const builtPxScaleRef = useRef(1)
  /** Bumped on wheel zoom so pxScale-baked strokes/handles/labels re-derive. */
  const [zoomRebuildTick, setZoomRebuildTick] = useState(0)
  /** Last click on a setup item, for manual double-click detection. */
  const lastSetupClickRef = useRef<{ id: string; at: number } | null>(null)
  // Keep current room dimensions available to the init-effect handlers (which have [] deps)
  const dimsRef = useRef({ roomWidth, roomDepth, gridUnit })
  dimsRef.current = { roomWidth, roomDepth, gridUnit }
  const cbRef = useRef({
    onElementClick, onElementDragEnd, onZoneClick, onZoneDragEnd, onZoneResizeStart, onZoneVertexMove,
    onZoneDrawStart, onZoneDrawMove, onZoneDrawEnd, onZoneDrawCancel, onZoneResize, onViewChange,
    zoneDrawing, onSelRectStart, onSelRectMove, onSelRectEnd, showDimensions, onCursorMove,
    onSetupItemClick, onSetupItemDoubleClick, onContextMenu, onSetupItemsDragEnd, onSetupChairEdge,
    onSetupSelectionRotate, onSetupItemsJoin, onSetupItemResizeStart, onSetupItemResize,
    onSetupItemResizeEnd, onSetupItemResizeCancel, onSetupChairMove, onSetupChairAdd,
    onSetupChairRemove, onCanvasPlace, armedPlacement, wallDrawing, zonePolyMode, onWallPoint,
    onZonePolyAdd, panMode,
  })
  cbRef.current = {
    onElementClick, onElementDragEnd, onZoneClick, onZoneDragEnd, onZoneResizeStart, onZoneVertexMove,
    onZoneDrawStart, onZoneDrawMove, onZoneDrawEnd, onZoneDrawCancel, onZoneResize, onViewChange,
    zoneDrawing, onSelRectStart, onSelRectMove, onSelRectEnd, showDimensions, onCursorMove,
    onSetupItemClick, onSetupItemDoubleClick, onContextMenu, onSetupItemsDragEnd, onSetupChairEdge,
    onSetupSelectionRotate, onSetupItemsJoin, onSetupItemResizeStart, onSetupItemResize,
    onSetupItemResizeEnd, onSetupItemResizeCancel, onSetupChairMove, onSetupChairAdd,
    onSetupChairRemove, onCanvasPlace, armedPlacement, wallDrawing, zonePolyMode, onWallPoint,
    onZonePolyAdd, panMode,
  }

  /** True while the space-pan modifier or PAN mode should capture left-drag. */
  function panRequested(): boolean {
    return spaceRef.current || cbRef.current.panMode
  }

  /** Room-unit label helper: fontSize is clamped screen px / pxScale. */
  function createLabel(
    text: string,
    targetScreenPx: number,
    pxScale: number,
    fill: number,
  ): PIXI.Text {
    const t = new PIXI.Text(text, {
      fontSize: labelFontPx(targetScreenPx, pxScale),
      fill,
      fontFamily: 'monospace',
      align: 'center',
    })
    // Room-unit font sizes shrink as pxScale grows; raise the raster
    // resolution to compensate so rebuilt labels stay sharp at high zoom.
    const rendererRes = appRef.current?.renderer?.resolution
      ?? (typeof window !== 'undefined' && window.devicePixelRatio ? window.devicePixelRatio : 1)
    t.resolution = labelResolution(pxScale, rendererRes)
    t.eventMode = 'none'
    textNodesRef.current.push(t)
    return t
  }

  /** Keep every label at its built screen size when zoom changes. */
  function rescaleLabels(currentPxScale: number) {
    const built = builtPxScaleRef.current || 1
    const current = currentPxScale > 0 ? currentPxScale : 1
    const scale = built / current
    for (const t of textNodesRef.current) {
      if (!t.destroyed) t.scale.set(scale)
    }
  }

  /** The single chair renderer: real rounded-rect footprint + back bar. */
  function drawChairGraphic(
    pxScale: number,
    chair: { x: number; y: number; rotation?: number },
    chairWidth?: number | null,
    chairDepth?: number | null,
  ): PIXI.Graphics {
    const size = uniformChairSize(chairWidth, chairDepth)
    const g = new PIXI.Graphics()
    g.beginFill(0x3A3A4A, 0.95).lineStyle(0.75 / pxScale, 0xA0A0A0, 0.9)
    g.drawRoundedRect(-size.width / 2, -size.depth / 2, size.width, size.depth, Math.min(size.width, size.depth) * 0.2)
    g.endFill()
    g.beginFill(0xA0A0A0, 0.8)
    g.drawRect(-size.width / 2, size.depth / 2 - size.depth * 0.12, size.width, size.depth * 0.12)
    g.endFill()
    g.x = chair.x
    g.y = chair.y
    g.rotation = (((chair.rotation ?? 0) - 90) * Math.PI) / 180
    g.eventMode = 'none'
    return g
  }

  function chairFootprintNodes(
    pxScale: number,
    rects: ChairFootprint[],
    chairWidth?: number | null,
    chairDepth?: number | null,
  ): PIXI.Graphics[] {
    return rects.map((r) => drawChairGraphic(pxScale, r, r.width ?? chairWidth, r.depth ?? chairDepth))
  }

  // ── Gesture ownership ────────────────────────────────────────────────────
  // Every pointer gesture (pan, drag, draw, select, rotate, resize, chair) is
  // owned by this one state machine. Node handlers only nominate a gesture;
  // the stage's single move/up handler drives it. A second pointerdown or an
  // Escape cancels whatever was running, so nothing can stick.
  type CanvasGesture = {
    token: number
    kind: Exclude<GestureKind, 'idle'>
    move: (ev: PIXI.FederatedPointerEvent) => void
    finish: (gesture: GestureState) => void
    cancel: () => void
  }

  function beginCanvasGesture(
    kind: Exclude<GestureKind, 'idle'>,
    ev: PIXI.FederatedPointerEvent,
    handlers: { move: CanvasGesture['move']; finish: CanvasGesture['finish']; cancel?: () => void },
  ) {
    const running = gestureHandlersRef.current
    if (running) {
      gestureHandlersRef.current = null
      clearGuide()
      running.cancel()
    }
    const state = beginGesture(gestureRef.current, kind, ev.globalX, ev.globalY)
    gestureRef.current = state
    gestureHandlersRef.current = { token: state.token, kind, move: handlers.move, finish: handlers.finish, cancel: handlers.cancel ?? (() => {}) }
  }

  function clearGuide() {
    guideRef.current?.clear()
  }

  /** End the active gesture and let it commit (canvas pointerup / pointerupoutside). */
  function finishCanvasGesture() {
    const gesture = gestureHandlersRef.current
    if (!gesture) return
    gestureHandlersRef.current = null
    clearGuide()
    const final = endGesture(gestureRef.current)
    gestureRef.current = final
    gesture.finish(final)
  }

  /** Abort the active gesture and put the scene back (Escape / pointercancel). */
  function cancelCanvasGesture() {
    const gesture = gestureHandlersRef.current
    if (!gesture) return
    gestureHandlersRef.current = null
    clearGuide()
    gesture.cancel()
    gestureRef.current = cancelGesture(gestureRef.current)
  }

  /** World-space movement of the pointer since a drag began. */
  function dragDelta(start: Point, gesture: GestureState): Point {
    const vs = viewRef.current
    return screenDeltaToWorld(vs, gesture.lastX - start.x, gesture.lastY - start.y)
  }

  /**
   * Resolve where a dropped item lands: grid/edge snap only when near a line,
   * then a magnetic flush fit against same-type neighbours. Applied on release
   * only — never during the drag, so the item tracks the pointer 1:1.
   *
   * `threshold` is the world-space magnetic range (see `snapThresholdForView`)
   * so the range stays usable on screen at every zoom level.
   */
  function resolveDrop(
    x: number, y: number, width: number, depth: number, rotation: number,
    targets: Placement[], enabled: boolean,
    threshold: number = 15,
  ): { x: number; y: number; target: number | null } {
    if (!enabled) return { x, y, target: null }
    const gu = dimsRef.current.gridUnit
    const tolerance = Math.min(gu / 2, 15)
    const snappedX = snapValue(x, width, gu, tolerance)
    const snappedY = snapValue(y, depth, gu, tolerance)
    const snap = findMagneticSnap(
      { x: snappedX, y: snappedY, width, depth, rotation },
      targets,
      threshold,
    )
    if (!snap) return { x: snappedX, y: snappedY, target: null }
    return { x: snap.x, y: snap.y, target: snap.targetIndex }
  }

  function rotatedRectPoints(place: Placement): number[] {
    const hw = place.width / 2
    const hd = place.depth / 2
    const cx = place.x + hw
    const cy = place.y + hd
    const rad = ((place.rotation ?? 0) * Math.PI) / 180
    const cos = Math.cos(rad)
    const sin = Math.sin(rad)
    const local: [number, number][] = [[-hw, -hd], [hw, -hd], [hw, hd], [-hw, hd]]
    return local.flatMap(([lx, ly]) => [cx + lx * cos - ly * sin, cy + lx * sin + ly * cos])
  }

  /**
   * Outline where the item would land if released now.
   *
   * `target` outlines the table it will snap flush to and `join` switches the
   * highlight to gold when Shift will also join it — making both snap and
   * join-on-demand predictable while dragging.
   */
  function showGuide(
    rect: { x: number; y: number; w: number; h: number; rotation?: number } | null,
    opts?: { target?: Placement | null; join?: boolean },
  ) {
    const guide = guideRef.current
    if (!guide) return
    guide.clear()
    if (!rect) return
    const vs = viewRef.current
    const px = vs.baseScale * vs.zoom || 1
    const colour = opts?.join ? 0xFFD700 : 0x4488FF
    const preview: Placement = {
      x: rect.x, y: rect.y, width: rect.w, depth: rect.h, rotation: rect.rotation ?? 0,
    }
    guide.lineStyle(2 / px, colour, 0.95)
    guide.beginFill(colour, opts?.join ? 0.18 : 0.1)
    guide.drawPolygon(rotatedRectPoints(preview))
    guide.endFill()
    if (opts?.target) {
      // Target outline stays neutral for a snap-only hover; gold only means
      // Shift is held and the drop will actually join.
      guide.lineStyle(2.5 / px, opts.join ? 0xFFD700 : 0x66AAFF, 0.95)
      guide.drawPolygon(rotatedRectPoints(opts.target))
    }
  }

  // Init app once
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const w = el.clientWidth || 800; const h = el.clientHeight || 600
    const app = new PIXI.Application({
      width: w, height: h, backgroundColor: 0x000000,
      antialias: true, resolution: window.devicePixelRatio || 1, autoDensity: true,
    })
    el.appendChild(app.view as unknown as Node)
    appRef.current = app

    const room = new PIXI.Container()
    roomRef.current = room
    app.stage.addChild(room)

    const baseLayer = new PIXI.Container()
    baseRef.current = baseLayer
    room.addChild(baseLayer)

    const boundaryLayer = new PIXI.Container()
    boundaryRef.current = boundaryLayer
    room.addChild(boundaryLayer)

    const setupLayer = new PIXI.Container()
    setupRef.current = setupLayer
    room.addChild(setupLayer)

    const guide = new PIXI.Graphics()
    guide.eventMode = 'none'
    guideRef.current = guide
    room.addChild(guide)

    const vs = computeView(w, h, roomWidth, roomDepth, 1, 0, 0)
    viewRef.current = vs
    applyRoomTransform(room, vs)

    // ── One pointerdown handler ────────────────────────────────────────────
    // Middle-click pans, left-click draws / places / selects. The three
    // handlers that used to race here are now one dispatch, so a gesture can
    // never be claimed twice.
    app.stage.eventMode = 'static'
    app.stage.hitArea = new PIXI.Rectangle(0, 0, w, h)

    const startPan = (e: PIXI.FederatedPointerEvent) => {
      e.preventDefault()
      const start = { x: e.globalX, y: e.globalY, panX: viewRef.current.panX, panY: viewRef.current.panY }
      beginCanvasGesture('panning', e, {
        move: (ev) => {
          const view = viewRef.current
          view.panX = start.panX + ev.globalX - start.x
          view.panY = start.panY + ev.globalY - start.y
          room.position.set(view.ox + view.panX, view.oy + view.panY)
        },
        finish: () => {},
        cancel: () => {
          const view = viewRef.current
          view.panX = start.panX
          view.panY = start.panY
          room.position.set(view.ox + view.panX, view.oy + view.panY)
        },
      })
    }

    app.stage.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      const cb = cbRef.current

      // Middle-click always pans; Space+left-drag or the PAN toggle pans too.
      if (e.button === 1 || (e.button === 0 && panRequested())) {
        startPan(e)
        return
      }
      if (e.button !== 0) return
      if (e.target !== app.stage) return

      // The same conversion every other handler uses, pan included.
      const at = screenToWorld(viewRef.current, e.globalX, e.globalY)

      if (cb.wallDrawing && cb.onWallPoint) {
        cb.onWallPoint(at.x, at.y)
        return
      }
      if (cb.zonePolyMode && cb.onZonePolyAdd) {
        cb.onZonePolyAdd(at.x, at.y)
        return
      }
      // A palette tile is armed: this click drops it rather than starting a
      // selection rectangle. Checked first so click-to-place always wins.
      if (cb.armedPlacement && cb.onCanvasPlace) {
        cb.onCanvasPlace(at.x, at.y)
        return
      }

      if (cb.zoneDrawing) {
        if (!cb.onZoneDrawStart) return
        cb.onZoneDrawStart(at.x, at.y)
        beginCanvasGesture('drawing', e, {
          move: (ev) => {
            const p = screenToWorld(viewRef.current, ev.globalX, ev.globalY)
            cbRef.current.onZoneDrawMove(p.x, p.y)
          },
          finish: (gesture) => {
            const p = screenToWorld(viewRef.current, gesture.lastX, gesture.lastY)
            cbRef.current.onZoneDrawEnd(p.x, p.y)
          },
          cancel: () => {
            // Escape / blur mid-draw must not leave the preview rectangle behind.
            cbRef.current.onZoneDrawCancel?.()
          },
        })
        return
      }

      // Nothing under the pointer: clear selection and start a rubber band.
      cb.onElementClick(null)
      cb.onSetupItemClick?.(null)
      cb.onZoneClick(null)
      cb.onSelRectStart?.(at.x, at.y)
      beginCanvasGesture('selecting', e, {
        move: (ev) => {
          const p = screenToWorld(viewRef.current, ev.globalX, ev.globalY)
          cbRef.current.onSelRectMove?.(p.x, p.y)
        },
        finish: (gesture) => {
          const p = screenToWorld(viewRef.current, gesture.lastX, gesture.lastY)
          cbRef.current.onSelRectEnd?.(p.x, p.y)
        },
        cancel: () => {
          // A zero-area end clears the rubber band without selecting anything.
          cbRef.current.onSelRectEnd?.(at.x, at.y)
        },
      })
    })

    // Mouse wheel zoom, anchored on the pointer so the plan does not drift.
    app.stage.on('wheel', (e: PIXI.FederatedWheelEvent) => {
      e.preventDefault()
      const view = viewRef.current
      const next = zoomAroundPoint(view, view.zoom * (e.deltaY > 0 ? 0.9 : 1.1), e.globalX, e.globalY)
      view.zoom = next.zoom
      view.panX = next.panX
      view.panY = next.panY
      applyRoomTransform(room, view)
      rescaleLabels(view.baseScale * view.zoom || 1)
      // Re-derive pxScale-baked strokes, hit areas and handle sizes for the new
      // zoom (otherwise 1/pxScale widths drift with zoom after this rebuild).
      setZoomRebuildTick((t) => t + 1)
      cbRef.current.onViewChange?.(next.zoom)
    })

    // One move/up path for every gesture (node drags included - node handlers
    // stop the pointerdown, but the pointerup still bubbles here).
    app.stage.on('globalpointermove', (e: PIXI.FederatedPointerEvent) => {
      const world = screenToWorld(viewRef.current, e.globalX, e.globalY)
      cbRef.current.onCursorMove?.({ x: world.x, y: world.y })
      const gesture = gestureHandlersRef.current
      if (!gesture) return
      gestureRef.current = moveGesture(gestureRef.current, e.globalX, e.globalY)
      gesture.move(e)
    })
    app.stage.on('pointerup', finishCanvasGesture)
    app.stage.on('pointerupoutside', finishCanvasGesture)

    // A pointer released outside the canvas, or a lost pointer, must never
    // leave a gesture running.
    const onWindowUp = () => finishCanvasGesture()
    const clearSpace = () => { spaceRef.current = false }
    const onWindowCancel = () => { clearSpace(); cancelCanvasGesture() }
    const clearCursor = () => cbRef.current.onCursorMove?.(null)
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') cancelCanvasGesture()
      if (ev.code === 'Space' || ev.key === ' ') {
        // Never steal Space from a panel input or focused button, and stop the
        // page scrolling when it is the pan modifier.
        const target = ev.target as HTMLElement | null
        const tag = (target?.tagName ?? '').toUpperCase()
        const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable === true
        const interactive = tag === 'BUTTON' || tag === 'A' || Boolean(target?.closest?.('button, a, input, select, textarea, [contenteditable="true"]'))
        if (!typing && !interactive) {
          ev.preventDefault()
          spaceRef.current = true
        }
      }
    }
    const onKeyUp = (ev: KeyboardEvent) => {
      if (ev.code === 'Space' || ev.key === ' ') spaceRef.current = false
    }
    window.addEventListener('pointerup', onWindowUp)
    window.addEventListener('pointercancel', onWindowCancel)
    window.addEventListener('blur', onWindowCancel)
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    const viewEl = app.view as unknown as HTMLCanvasElement
    if (viewEl && typeof viewEl.addEventListener === 'function') {
      viewEl.addEventListener('mouseleave', clearCursor)
    }

    // ResizeObserver: auto-resize renderer + recompute view
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const { width, height } = entry.contentRect
        if (width < 10 || height < 10) return
        app.renderer.resize(Math.round(width), Math.round(height))
        app.stage.hitArea = new PIXI.Rectangle(0, 0, width, height)
        const vs = viewRef.current
        const nv = computeView(width, height, dimsRef.current.roomWidth, dimsRef.current.roomDepth, vs.zoom, vs.panX, vs.panY)
        Object.assign(vs, nv)
        applyRoomTransform(room, vs)
        rescaleLabels(vs.baseScale * vs.zoom || 1)
      }
    })
    ro.observe(el)

    return () => {
      ro.disconnect()
      window.removeEventListener('pointerup', onWindowUp)
      window.removeEventListener('pointercancel', onWindowCancel)
      window.removeEventListener('blur', onWindowCancel)
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      if (viewEl && typeof viewEl.removeEventListener === 'function') {
        viewEl.removeEventListener('mouseleave', clearCursor)
      }
      clearSpace()
      gestureHandlersRef.current = null
      gestureRef.current = IDLE_GESTURE
      guideRef.current = null
      const cachedUnderlay = underlayTextureRef.current
      underlayTextureRef.current = null
      underlaySizeRef.current = null
      if (cachedUnderlay && !cachedUnderlay.texture.destroyed) {
        try {
          PIXI.Texture.removeFromCache(cachedUnderlay.texture)
          cachedUnderlay.texture.destroy(true)
        } catch {
          // Already disposed.
        }
      }
      app.destroy(true, { children: true })
      appRef.current = null
      roomRef.current = null
    }
  }, [])

  // Rebuild scene. Zoom changes (viewVersion from the toolbar/fit/selection,
  // zoomRebuildTick from the wheel) rebuild pxScale-baked strokes/handles and
  // rasterise labels at the new scale resolution so nothing drifts with zoom.
  useEffect(() => {
    const app = appRef.current; const room = roomRef.current
    const baseLayer = baseRef.current; const setupLayer = setupRef.current
    const boundaryLayer = boundaryRef.current
    if (!app || !room) return

    const sw = app.screen.width; const sh = app.screen.height
    const vs = viewRef.current
    const nv = computeView(sw, sh, roomWidth, roomDepth, vs.zoom, vs.panX, vs.panY)
    Object.assign(vs, nv)
    applyRoomTransform(room, vs)
    stateRef.current = { snap: snapEnabled, gu: gridUnit, snap45: snap45Enabled }
    // Fresh scene -> fresh text nodes, built for this pxScale. Destroy the old
    // label textures so zoom rebuilds never leak GPU canvases.
    const previousTextNodes = textNodesRef.current
    textNodesRef.current = []
    builtPxScaleRef.current = vs.baseScale * vs.zoom || 1

    room.removeChildren()
    if (baseLayer) { baseLayer.removeChildren(); room.addChild(baseLayer) }
    if (boundaryLayer) { boundaryLayer.removeChildren(); room.addChild(boundaryLayer) }
    if (setupLayer) { setupLayer.removeChildren(); room.addChild(setupLayer) }
    for (const old of previousTextNodes) {
      if (!old.destroyed) {
        try {
          old.destroy(true)
        } catch {
          // Already released by Pixi.
        }
      }
    }
    // The snap guide survives a rebuild and sits above every layer.
    if (guideRef.current) { guideRef.current.clear(); room.addChild(guideRef.current) }

    // Calibration mode: a transparent room-sized catcher above everything so
    // the two reference clicks are not stolen by an element or the #194
    // gesture state machine (which only starts on a stage-owned pointerdown).
    if (calibrating) {
      const calPxScale = vs.baseScale * vs.zoom || 1
      const catcher = new PIXI.Graphics()
      catcher.beginFill(0xFFFFFF, 0.001).drawRect(0, 0, roomWidth, roomDepth).endFill()
      catcher.eventMode = 'static'
      catcher.cursor = 'crosshair'
      catcher.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
        if (e.button !== 0) return
        e.stopPropagation()
        const p = screenToWorld(viewRef.current, e.globalX, e.globalY)
        onCalibrationPoint?.(p.x, p.y)
      })
      room.addChild(catcher)

      if (calibrationPoints && calibrationPoints.length > 0) {
        const marker = new PIXI.Graphics()
        marker.eventMode = 'none'
        marker.lineStyle(2 / calPxScale, 0x4488FF, 1)
        calibrationPoints.forEach((p, i) => {
          marker.beginFill(0x4488FF, 1).drawCircle(p.x, p.y, 6 / calPxScale).endFill()
          if (i > 0) {
            const prev = calibrationPoints[i - 1]
            marker.moveTo(prev.x, prev.y)
            marker.lineTo(p.x, p.y)
          }
        })
        room.addChild(marker)
      }
    }
    // Two-layer lock: dim + disable the base plan while a setup is active.
    // The reference image sits in this layer too, so it dims with the base plan
    // (intentional — it is a base-plan tracing aid during setup work).
    if (baseLayer) { baseLayer.alpha = setupActive ? 0.5 : 1; baseLayer.eventMode = setupActive ? 'none' : 'auto' }
    const pxScale = vs.baseScale * vs.zoom || 1

    // Background
    const bg = new PIXI.Graphics()
    bg.beginFill(0x1A1A1A).lineStyle(2 / pxScale, 0x4A4A4A).drawRect(0, 0, roomWidth, roomDepth).endFill()
    bg.eventMode = 'none'
    baseLayer?.addChild(bg)

    // Reference image underlay: below the grid and below every element, and
    // pure decoration (`eventMode: 'none'`) so it never owns a pointer gesture.
    const bgSpec = underlayRenderSpec(background, backgroundVisible)
    const bgUrl = background?.imageUrl ?? null
    if (!bgUrl && underlayTextureRef.current) {
      // The drawing was removed: release its texture (a hide is different —
      // the texture is kept so SHOW does not refetch the image).
      const previous = underlayTextureRef.current.texture
      underlayTextureRef.current = null
      underlaySizeRef.current = null
      if (!previous.destroyed) {
        try {
          PIXI.Texture.removeFromCache(previous)
          previous.destroy(true)
        } catch {
          // Already disposed.
        }
      }
    }
    if (bgSpec && bgUrl) {
      try {
        let texture = underlayTextureRef.current?.texture ?? null
        if (!underlayTextureRef.current || underlayTextureRef.current.url !== bgUrl) {
          const previous = underlayTextureRef.current?.texture ?? null
          texture = PIXI.Texture.from(bgUrl)
          underlayTextureRef.current = { url: bgUrl, texture }
          underlaySizeRef.current = null
          // The old drawing is gone; release its GPU memory (and the cache entry
          // so re-uploading the same URL builds a fresh texture).
          if (previous && !previous.destroyed) {
            try {
              PIXI.Texture.removeFromCache(previous)
              previous.destroy(true)
            } catch {
              // Already disposed by Pixi — nothing left to release.
            }
          }
        }
        if (texture) {
          const spriteTexture = texture
          const reportSize = () => {
            if (underlaySizeRef.current === bgUrl) return
            const btx = spriteTexture.baseTexture
            if (!btx?.valid || !btx.width || !btx.height) return
            underlaySizeRef.current = bgUrl
            onBackgroundImageLoad?.({ width: btx.width, height: btx.height })
          }
          if (spriteTexture.baseTexture?.valid) reportSize()
          else spriteTexture.baseTexture?.once('loaded', reportSize)

          const sprite = new PIXI.Sprite(spriteTexture)
          sprite.x = bgSpec.x
          sprite.y = bgSpec.y
          sprite.scale.set(bgSpec.scale)
          sprite.alpha = bgSpec.alpha
          sprite.eventMode = bgSpec.eventMode
          baseLayer?.addChild(sprite)
        }
      } catch {
        // A drawing that fails to load must never take the scene down.
      }
    }

    // Grid
    const gd = new PIXI.Graphics(); gd.lineStyle(1 / pxScale, 0x2E2E2E, 0.3)
    for (let i = 0; i <= roomWidth; i += gridUnit) { gd.moveTo(i, 0); gd.lineTo(i, roomDepth) }
    for (let j = 0; j <= roomDepth; j += gridUnit) { gd.moveTo(0, j); gd.lineTo(roomWidth, j) }
    gd.eventMode = 'none'; baseLayer?.addChild(gd)

    // Zone draw preview
    if (zoneDrawing && zoneDrawRect) {
      const pr = new PIXI.Graphics()
      pr.lineStyle(1 / pxScale, 0xFFFFFF, 0.3); pr.beginFill(0xFFFFFF, 0.05)
      pr.drawRect(zoneDrawRect.x, zoneDrawRect.y, zoneDrawRect.w, zoneDrawRect.h)
      pr.endFill(); pr.eventMode = 'none'; baseLayer?.addChild(pr)
    }
    // Zone polygon preview
    if (zonePolyMode && zonePolyPoints && zonePolyPoints.length >= 2) {
      const pg = new PIXI.Graphics()
      pg.lineStyle(1.5 / pxScale, 0xFFFFFF, 0.5); pg.beginFill(0xFFFFFF, 0.05)
      pg.moveTo(zonePolyPoints[0].x, zonePolyPoints[0].y)
      for (let i = 1; i < zonePolyPoints.length; i++) pg.lineTo(zonePolyPoints[i].x, zonePolyPoints[i].y)
      pg.lineTo(zonePolyPoints[0].x, zonePolyPoints[0].y)
      pg.endFill(); pg.eventMode = 'none'; baseLayer?.addChild(pg)
      zonePolyPoints.forEach((p) => {
        const dot = new PIXI.Graphics(); dot.beginFill(0xFFFFFF).drawCircle(0, 0, 3 / pxScale).endFill()
        dot.x = p.x; dot.y = p.y; dot.eventMode = 'none'; baseLayer?.addChild(dot)
      })
    }
    // Selection rectangle
    if (!zoneDrawing && selRect) {
      const sr = new PIXI.Graphics()
      sr.lineStyle(1.5 / pxScale, 0x4488FF, 0.6); sr.beginFill(0x4488FF, 0.1)
      sr.drawRect(selRect.x, selRect.y, selRect.w, selRect.h)
      sr.endFill(); sr.eventMode = 'none'; baseLayer?.addChild(sr)
    }

    // Zones
    zones.forEach((z) => {
      const c = new PIXI.Container(); c.x = z.x; c.y = z.y
      if (zoneDrawing) { c.eventMode = 'static'; c.cursor = 'move' }
      else { c.eventMode = 'static'; c.cursor = 'default' }
      const colour = sectionColours.get(z.sectionId) ?? '#4A4A4A'
      const nc = parseInt(colour.replace('#', ''), 16)
      const g = new PIXI.Graphics()
      const isSelected = z.id === selectedZoneId
      g.lineStyle((isSelected ? 2 : 1) / pxScale, isSelected ? 0xFFFFFF : nc, isSelected ? 0.6 : 0.4)
      if (z.vertices && Array.isArray(z.vertices) && z.vertices.length >= 3) {
        const verts = z.vertices
        g.beginFill(nc, 0.06); g.moveTo(verts[0].x, verts[0].y)
        for (let i = 1; i < verts.length; i++) g.lineTo(verts[i].x, verts[i].y)
        g.closePath(); g.endFill()
      } else {
        g.beginFill(nc, 0.06).drawRect(0, 0, z.width, z.height).endFill()
      }
      c.addChild(g)
      // Watermark (rotated if portrait)
      const secName = sectionNames.get(z.sectionId)
      if (secName) {
        const isPortrait = z.height > z.width * 1.2
        const lblScale = z.labelScale ?? 1
        const targetPx = (isPortrait ? Math.max(z.width, z.height) : Math.min(z.width, z.height)) * 0.25 * textScale * lblScale
        const wm = createLabel(secName, targetPx, pxScale, 0xFFFFFF)
        wm.anchor.set(0.5); wm.x = z.width / 2; wm.y = z.height / 2; wm.alpha = 0.15
        if (isPortrait) wm.rotation = -Math.PI / 2
        c.addChild(wm)
      }
      // Live totals badge
      const zt = zoneTotals?.[z.sectionId]
      if (zt && (zt.tables > 0 || zt.seats > 0)) {
        const badge = createLabel(`${zt.tables} TBL · ${zt.seats} PAX`, 12 * textScale, pxScale, 0xFFFFFF)
        badge.x = 6; badge.y = 6; badge.alpha = 1
        c.addChild(badge)
      }
      if (zoneDrawing) attachZoneDrag(c, z)
      if (zoneDrawing && isSelected) addZoneResizeHandles(c, z, pxScale)
      // Draggable vertex handles on the selected polygon zone (min 3 vertices)
      const zoneVerts = z.vertices
      if (zoneDrawing && isSelected && Array.isArray(zoneVerts) && zoneVerts.length >= 3 && cbRef.current.onZoneVertexMove) {
        addZoneVertexHandles(c, z, zoneVerts, pxScale)
      }
      baseLayer?.addChild(c)
    })

    // Section boundaries
    if (sectionBoundaries && boundaryLayer) {
      sectionBoundaries.forEach((b) => {
        const g = new PIXI.Graphics()
        const colour = sectionColours.get(b.sectionId) ?? '#4A4A4A'
        const nc = parseInt(colour.replace('#', ''), 16)
        g.lineStyle(1.5 / pxScale, nc, 0.35)
        g.beginFill(nc, 0.04)
        if (b.shape === 'CIRCLE') {
          g.drawCircle(b.x, b.y, b.width ?? 50)
        } else if (b.shape === 'POLYGON' && b.vertices) {
          g.moveTo(b.x + b.vertices[0].x, b.y + b.vertices[0].y)
          for (let i = 1; i < b.vertices.length; i++) {
            g.lineTo(b.x + b.vertices[i].x, b.y + b.vertices[i].y)
          }
          g.closePath()
        } else {
          g.drawRect(b.x, b.y, b.width ?? 100, b.height ?? 100)
        }
        g.endFill()
        g.eventMode = 'none'
        boundaryLayer.addChild(g)

        if (b.sectionName) {
          const bw = b.width ?? 100; const bh = b.height ?? 100
          const lbl = createLabel(b.sectionName, Math.min(bw, bh) * 0.2 * textScale, pxScale, nc)
          lbl.anchor.set(0.5); lbl.x = b.x + bw / 2; lbl.y = b.y + bh / 2
          lbl.alpha = 0.18
          boundaryLayer.addChild(lbl)
        }
      })
    }

    // Build section colour map from zones for element grouping
    const zoneSectionColour = new Map<string, string>()
    zones.forEach((z) => {
      const col = sectionColours.get(z.sectionId)
      if (col) zoneSectionColour.set(z.sectionId, col)
    })

    // Elements (fixtures below, furniture above)
    ;[...elements].sort((a, b) => {
      const aF = isFixture(a.type), bF = isFixture(b.type)
      if (aF && !bF) return -1
      if (!aF && bF) return 1
      return a.zIndex - b.zIndex
    }).forEach((el) => {
      const c = new PIXI.Container(); c.x = el.x; c.y = el.y
      c.rotation = (el.rotation ?? 0) * (Math.PI / 180)
      c.eventMode = 'static'; c.cursor = 'pointer'
      c.on('pointerover', () => { if (!selectedIds.includes(el.id!)) c.alpha = 0.75 })
      c.on('pointerout', () => { c.alpha = 1 })
      const fill = el.fillColour ?? '#6B6B6B'
      const nf = parseInt(fill.replace('#', ''), 16)
      const isElSelected = selectedIds.includes(el.id!)
      const ns = isElSelected ? 0xFFFFFF : parseInt('#4A4A4A'.replace('#', ''), 16)
      const sw2 = (isElSelected ? 2 : 1) / pxScale
      const isPolygon = el.shape === 'POLYGON' && el.vertices && el.vertices.length > 2
      const g = new PIXI.Graphics(); g.lineStyle(sw2, ns, el.opacity ?? 1); g.beginFill(nf, el.opacity ?? 1)
      if (isPolygon) {
        const verts = el.vertices!
        g.moveTo(verts[0].x, verts[0].y)
        for (let i = 1; i < verts.length; i++) g.lineTo(verts[i].x, verts[i].y)
        g.closePath(); g.endFill(); c.addChild(g)
        const cv: { x: number; y: number }[] = (el.style as any)?.cushionVertices
        if (cv && cv.length > 2) {
          const cg = new PIXI.Graphics()
          cg.lineStyle(sw2, ns, 0.5)
          cg.moveTo(cv[0].x, cv[0].y)
          for (let i = 1; i < cv.length; i++) cg.lineTo(cv[i].x, cv[i].y)
          cg.closePath(); cg.eventMode = 'none'; c.addChild(cg)
        }
      } else if (el.shape === 'CIRCLE') {
        g.drawCircle(0, 0, el.radius ?? Math.min(el.width, el.depth) / 2); g.endFill(); c.addChild(g)
      } else {
        const w = el.width; const h = el.depth
        const cr: number[] = ((el.style as any)?.cornerRadius) ?? [0, 0, 0, 0]
        const [tl, tr, br, bl] = cr
        if (tl > 0 || tr > 0 || br > 0 || bl > 0) {
          g.moveTo(tl, 0); g.lineTo(w - tr, 0); if (tr > 0) g.arcTo(w, 0, w, tr, tr)
          g.lineTo(w, h - br); if (br > 0) g.arcTo(w, h, w - br, h, br)
          g.lineTo(bl, h); if (bl > 0) g.arcTo(0, h, 0, h - bl, bl)
          g.lineTo(0, tl); if (tl > 0) g.arcTo(0, 0, tl, 0, tl); g.closePath()
        } else { g.drawRect(0, 0, w, h) }
        g.endFill(); c.addChild(g)
      }

      // Section grouping overlay
      const secCol = el.sectionId ? zoneSectionColour.get(el.sectionId) : undefined
      if (secCol) {
        const sc = parseInt(secCol.replace('#', ''), 16)
        const ov = new PIXI.Graphics()
        const w = el.shape === 'CIRCLE' ? (el.radius ?? Math.min(el.width, el.depth) / 2) * 2 : el.width
        const h = el.shape === 'CIRCLE' ? w : el.depth
        ov.lineStyle(1.5 / pxScale, sc, 0.3)
        ov.beginFill(sc, 0.08)
        if (el.shape === 'CIRCLE') { ov.drawCircle(w / 2, h / 2, w / 2) }
        else { ov.drawRect(0, 0, w, h) }
        ov.endFill(); ov.eventMode = 'none'; c.addChild(ov)
      }

      // Label (skip for polygon — drawn at centroid above)
      if (!isPolygon && el.labelVisible !== false && el.label) {
        const minDim = Math.min(el.width, el.depth); const maxDim = Math.max(el.width, el.depth)
        const base = maxDim / minDim > 2 ? maxDim * 0.15 : minDim * 0.3
        const lblScale = ((el.style as any)?.labelScale ?? 1) as number
        const t = createLabel(el.label, base * textScale * lblScale, pxScale, 0xCCCCCC)
        t.anchor.set(0.5); t.x = el.width / 2; t.y = el.depth / 2; c.addChild(t)
      }

      // Visual chairs around tables — one shared footprint renderer with setup/group chairs.
      if (el.type === 'TABLE' && (el.chairCount ?? 0) > 0) {
        const cc = el.chairCount ?? 0
        const chairSides = ((el.style as any)?.chairSides) as string[] | undefined
        const rects = baseTableChairRects(el.width, el.depth, cc, chairSides)
        for (const chair of chairFootprintNodes(pxScale, rects)) {
          c.addChild(chair)
        }
        if (rects.length > 0 && el.labelVisible !== false && el.label) {
          const capText = createLabel(`×${cc}`, Math.min(el.width, el.depth) * 0.18 * textScale, pxScale, 0xCCCCCC)
          capText.anchor.set(0, 0.5); capText.x = el.width / 2 + 2; capText.y = el.depth / 2; c.addChild(capText)
        }
      }

      // Dimension overlay for selected elements
      const showDim = cbRef.current.showDimensions
      if (isElSelected && showDim && el.shape !== 'CIRCLE') {
        const dimGap = 10 / pxScale
        const dimLine = new PIXI.Graphics()
        dimLine.lineStyle(0.5 / pxScale, 0x4488FF, 0.5)
        // Width dimension line (below element)
        const wMidY = el.depth + dimGap
        dimLine.moveTo(0, wMidY)
        dimLine.lineTo(el.width / 2 - 16 / pxScale, wMidY)
        dimLine.moveTo(el.width / 2 + 16 / pxScale, wMidY)
        dimLine.lineTo(el.width, wMidY)
        // Width end ticks
        dimLine.moveTo(0, wMidY - 4 / pxScale)
        dimLine.lineTo(0, wMidY + 4 / pxScale)
        dimLine.moveTo(el.width, wMidY - 4 / pxScale)
        dimLine.lineTo(el.width, wMidY + 4 / pxScale)
        // Depth dimension line (right of element)
        const dMidX = el.width + dimGap
        dimLine.moveTo(dMidX, 0)
        dimLine.lineTo(dMidX, el.depth / 2 - 16 / pxScale)
        dimLine.moveTo(dMidX, el.depth / 2 + 16 / pxScale)
        dimLine.lineTo(dMidX, el.depth)
        // Depth end ticks
        dimLine.moveTo(dMidX - 4 / pxScale, 0)
        dimLine.lineTo(dMidX + 4 / pxScale, 0)
        dimLine.moveTo(dMidX - 4 / pxScale, el.depth)
        dimLine.lineTo(dMidX + 4 / pxScale, el.depth)
        dimLine.eventMode = 'none'
        c.addChild(dimLine)
        // Width label
        const wLabel = createLabel(`${el.width}`, 10 * textScale, pxScale, 0x4488FF)
        wLabel.anchor.set(0.5)
        wLabel.x = el.width / 2
        wLabel.y = wMidY
        c.addChild(wLabel)
        // Depth label
        const dLabel = createLabel(`${el.depth}`, 10 * textScale, pxScale, 0x4488FF)
        dLabel.anchor.set(0.5)
        dLabel.x = dMidX
        dLabel.y = el.depth / 2
        c.addChild(dLabel)
      }

      attachElementDrag(c, el)
      const isFixtureEl = isFixture(el.type)
      if (isFixtureEl) { baseLayer?.addChild(c) } else { setupLayer?.addChild(c) }
    })

    // Door swing arcs / sliding arrows
    elements.filter((e) => e.type === 'DOOR').forEach((door) => {
      const isSliding = ((door.style as any)?.doorType) === 'SLIDING'
      const g = new PIXI.Graphics()
      const cx = door.x + door.width / 2
      const cy = door.y + door.depth / 2
      const r = Math.max(door.width, door.depth) * 1.2
      if (isSliding) {
        // Sliding door — draw arrow along the door's depth axis
        g.lineStyle(2 / pxScale, 0x6B4226, 0.7)
        const half = door.depth / 2
        g.moveTo(cx, cy - half); g.lineTo(cx, cy + half)
        const ah = 6 / pxScale
        g.moveTo(cx - ah, cy - half + ah); g.lineTo(cx, cy - half); g.lineTo(cx + ah, cy - half + ah)
        g.moveTo(cx - ah, cy + half - ah); g.lineTo(cx, cy + half); g.lineTo(cx + ah, cy + half - ah)
      } else {
        // Swing door — quarter circle arc
        g.lineStyle(1.5 / pxScale, 0x6B4226, 0.5)
        g.arc(cx, cy, r, 0, Math.PI / 2)
      }
      g.eventMode = 'none'
      const layer = isFixture(door.type) ? baseLayer : setupLayer
      if (layer) layer.addChild(g)
    })

    // Bench connectors (rectangular and polygon booths)
    elements.filter((e) => e.type === 'BOOTH_BENCH').forEach((bench) => {
      const served: string[] = (bench.style as any)?.servedTableIds ?? []
      served.forEach((tid) => {
        const table = elements.find((e) => e.id === tid); if (!table) return
        const l = new PIXI.Graphics(); l.lineStyle(1.5 / pxScale, 0xFFD700, 1)
        const bx = bench.x + bench.width / 2; const by = bench.y + bench.depth / 2
        const tx = table.x + table.width / 2; const ty = table.y + table.depth / 2
        const ddx = tx - bx; const ddy = ty - by; const dist = Math.sqrt(ddx * ddx + ddy * ddy)
        const ux = ddx / dist; const uy = ddy / dist; let p = 0
        while (p < dist) { const seg = Math.min(5, dist - p); l.moveTo(bx + ux * p, by + uy * p); l.lineTo(bx + ux * (p + seg), by + uy * (p + seg)); p += seg + 3 }
        l.eventMode = 'none'; setupLayer?.addChild(l)
      })
    })

    // Merged group outlines + redistributed chairs (room coords)
    const mergedGroupIds = new Set<string>()
    const groupGraphics = new Map<string, { outline: PIXI.Container; chairs: PIXI.Container }>()
    groupGraphicsRef.current = groupGraphics
    if (setupGroups && setupLayer) {
      setupGroups.forEach((grp) => {
        mergedGroupIds.add(grp.id)
        const og = new PIXI.Graphics()
        og.lineStyle(2.5 / pxScale, 0xFFD700, 0.85)
        grp.outline.forEach((ring) => {
          if (ring.length < 2) return
          og.moveTo(ring[0][0], ring[0][1])
          for (let i = 1; i < ring.length; i++) og.lineTo(ring[i][0], ring[i][1])
          og.closePath()
        })
        og.eventMode = 'none'; setupLayer.addChild(og)
        // Group chairs use the same footprint renderer as every other chair.
        const chairLayer = new PIXI.Container()
        chairLayer.eventMode = 'none'
        const gw = grp.chairWidth
        const gd = grp.chairDepth
        grp.chairs.forEach((ch) => {
          chairLayer.addChild(drawChairGraphic(pxScale, ch, gw, gd))
        })
        setupLayer.addChild(chairLayer)
        groupGraphics.set(grp.id, { outline: og, chairs: chairLayer })
      })
    }

    // Setup items
    if (setupItems && setupLayer) {
      // Read-only consumers (the worker floor plan) pass no handlers; showing a
      // drag cursor there would promise an interaction that cannot commit.
      const interactive = Boolean(cbRef.current.onSetupItemsDragEnd || cbRef.current.onSetupItemClick)
      const nodeMap = new Map<string, PIXI.Container>()
      nodeByIdRef.current = nodeMap
      setupItems.forEach((item) => {
        const c = new PIXI.Container()
        // Spin around the furniture's bounding-box centre (matching the room
        // maths in floorplan-pointer / furniture.toWorld), not its top-left.
        c.pivot.set(item.width / 2, item.depth / 2)
        c.position.set(item.x + item.width / 2, item.y + item.depth / 2)
        c.rotation = (item.rotation ?? 0) * (Math.PI / 180)
        nodeMap.set(item.id, c)
        if (ghostMode || !interactive) { c.alpha = ghostMode ? 0.2 : 1; c.eventMode = 'none'; c.cursor = 'default' }
        else { c.eventMode = 'static'; c.cursor = 'pointer' }
        c.on('pointerover', () => { if (!setupSelectedIds?.includes(item.id)) c.alpha = 0.75 })
        c.on('pointerout', () => { c.alpha = 1 })

        const fill = parseInt((item.colour ?? '#555').replace('#', ''), 16)
        const isSel = setupSelectedIds?.includes(item.id)

        // Draw the furniture's real outline — a rectangle, a circle, or the
        // freeform shape drawn in the furniture editor. Everything reduces to
        // one closed ring so there is a single drawing path.
        const geom = {
          shape: (item.shape as 'RECTANGLE' | 'CIRCLE' | 'POLYGON') ?? 'RECTANGLE',
          width: item.width,
          depth: item.depth,
          vertices: item.vertices ?? null,
        }
        const ring = outlineOf(geom)

        const g = new PIXI.Graphics()
        g.lineStyle((isSel ? 2 : 1) / pxScale, isSel ? 0xFFFFFF : 0x666666, 0.9)
        g.beginFill(fill, 0.7)
        g.drawPolygon(ring.flatMap((v) => [v.x, v.y]))
        g.endFill()
        c.addChild(g)

        // (Grouped items get a single merged outline drawn above, in room coords)

        // Label (assigned number or profile name)
        if (item.label) {
          const lbl = createLabel(item.label, Math.min(item.width, item.depth) * 0.25 * textScale, pxScale, 0xFFFFFF)
          lbl.anchor.set(0.5); lbl.x = item.width / 2; lbl.y = item.depth / 2
          c.addChild(lbl)
        }

        // Chairs — positioned around the outline and individually draggable.
        // Multi-member groups get one merged chair run drawn elsewhere; a
        // single-member group falls back to its normal per-table chairs.
        const chairs = item.chairs ?? []
        const hasMergedGroup = Boolean(item.tableGroupId && mergedGroupIds.has(item.tableGroupId))
        const groupMemberCount = item.tableGroupId
          ? (setupItems ?? []).filter((s) => s.tableGroupId === item.tableGroupId).length
          : 0
        const singleSel = isSel && (setupSelectedIds?.length ?? 0) === 1 && !hasMergedGroup && groupMemberCount <= 1
        const chairW = item.chairWidth ?? 45
        const chairD = item.chairDepth ?? 45

        if (chairs.length > 0 && !hasMergedGroup && !ghostMode) {
          // Chair positions are computed in the item's own local space, so the
          // container's rotation carries them without extra maths here.
          const placements = chairWorldPlacements(
            geom,
            { x: 0, y: 0, rotation: 0 },
            chairs,
            Math.max(4, chairD / 2),
          )

          placements.forEach((p) => {
            const chairG = drawChairGraphic(pxScale, p, chairW, chairD)
            if (singleSel) {
              chairG.eventMode = 'static'
              chairG.cursor = 'grab'
              attachChairDrag(chairG, item, p.id, geom)
            } else {
              chairG.eventMode = 'none'
            }
            c.addChild(chairG)
          })
        }

        // Clicking the outline of a selected table seats someone there.
        if (singleSel && cbRef.current.onSetupChairAdd) {
          const hit = new PIXI.Graphics()
          hit.lineStyle(10 / pxScale, 0x4488FF, 0.001) // invisible but hittable
          hit.drawPolygon(ring.flatMap((v) => [v.x, v.y]))
          hit.eventMode = 'static'
          hit.cursor = 'copy'
          hit.on('pointertap', (e: PIXI.FederatedPointerEvent) => {
            e.stopPropagation()
            const local = c.toLocal(e.global)
            cbRef.current.onSetupChairAdd?.(item.id, projectToPerimeter(ring, local.x, local.y).t)
          })
          c.addChild(hit)
        }

        // Chair total badge
        const cc = chairs.length > 0 ? chairs.length : (item.chairCount ?? 0)
        if (cc > 0 && item.label) {
          const badge = createLabel(`×${cc}`, Math.min(item.width, item.depth) * 0.14 * textScale, pxScale, 0xCCCCCC)
          badge.anchor.set(0, 0.5); badge.x = item.width / 2 + 3; badge.y = item.depth / 2
          c.addChild(badge)
        }

        attachSetupItemDrag(c, item)

        // Rotation handle for any selected placement (single, multi or grouped).
        // Dragging it rotates the selection / group as one unit about its centroid.
        if (isSel && interactive) {
          const rotOff = 34
          const stem = new PIXI.Graphics()
          stem.lineStyle(1 / pxScale, 0x4488FF, 0.8)
          stem.moveTo(item.width / 2, 0); stem.lineTo(item.width / 2, -rotOff)
          stem.eventMode = 'none'; c.addChild(stem)
          const handle = new PIXI.Graphics()
          handle.beginFill(0x4488FF, 0.9).lineStyle(1 / pxScale, 0xFFFFFF, 0.9)
          handle.drawCircle(item.width / 2, -rotOff, 7).endFill()
          handle.eventMode = 'static'; handle.cursor = 'grab'
          attachRotationHandle(handle, item)
          c.addChild(handle)
        }

        // 8 resize handles on a singly-selected (ungrouped) placement.
        if (singleSel && interactive && cbRef.current.onSetupItemResize) {
          addSetupItemResizeHandles(c, item, pxScale)
        }

        setupLayer.addChild(c)
      })
    }
  }, [elements, zones, selectedIds, selectedZoneId, zoneDrawing, zoneDrawRect, selRect, roomWidth, roomDepth, gridUnit, snapEnabled, snap45Enabled, rebuildKey, showDimensions, setupItems, setupSelectedIds, setupGroups, zoneTotals, setupActive, textScale, background, backgroundVisible, calibrating, calibrationPoints, viewVersion, zoomRebuildTick])

  /**
   * The section zone a dropped item's centre lands in, if any.
   *
   * `undefined` means "no boundary matched", so the editor keeps its own
   * zone-based tagging rather than clearing a section the user set.
   */
  function sectionForDrop(x: number, y: number, width: number, depth: number): string | undefined {
    if (!sectionBoundaries || sectionBoundaries.length === 0) return undefined
    const cx = x + width / 2
    const cy = y + depth / 2
    for (const b of sectionBoundaries) {
      const polyPoints = b.shape === 'POLYGON' && b.vertices
        ? b.vertices.map((v: { x: number; y: number }) => ({ x: b.x + v.x, y: b.y + v.y }))
        : b.shape === 'RECTANGLE'
          ? [{ x: b.x, y: b.y }, { x: b.x + (b.width ?? 0), y: b.y }, { x: b.x + (b.width ?? 0), y: b.y + (b.height ?? 0) }, { x: b.x, y: b.y + (b.height ?? 0) }]
          : []
      if (polyPoints.length >= 3 && pointInPolygon(cx, cy, polyPoints)) return b.sectionId
    }
    return undefined
  }

  /**
   * Drag a base-plan fixture.
   *
   * Selection is deferred to pointerup: selecting on pointerdown used to rebuild
   * the scene mid-gesture, detaching the very node being dragged. The node now
   * follows the pointer 1:1 (no snapping, clamped to the room) and the snap is
   * resolved once, on release.
   */
  function attachElementDrag(node: PIXI.Container, el: ElementData) {
    node.on('rightdown', (e: PIXI.FederatedPointerEvent) => {
      if (!cbRef.current.onContextMenu || !el.id) return
      e.stopPropagation()
      const rect = containerRef.current?.getBoundingClientRect()
      cbRef.current.onContextMenu({
        kind: 'element',
        id: el.id,
        clientX: (rect?.left ?? 0) + e.globalX,
        clientY: (rect?.top ?? 0) + e.globalY,
      })
    })
    node.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return // let the stage start a pan
      const inSectionsMode = cbRef.current.zoneDrawing
      const isFixtureEl = isFixture(el.type)
      if (inSectionsMode && !isFixtureEl) return
      if (!inSectionsMode && isFixtureEl) return
      e.stopPropagation()

      // Read-only canvas (the worker floor plan): click opens the info panel,
      // and there is no drag to commit.
      if (!cbRef.current.onElementDragEnd) {
        cbRef.current.onElementClick(el.id!, e.ctrlKey || e.shiftKey)
        return
      }

      const start = { x: node.x, y: node.y }
      const origin = { x: e.globalX, y: e.globalY }
      const additive = Boolean(e.ctrlKey || e.shiftKey)
      let allowSnap = stateRef.current.snap && !e.altKey
      const targets: Placement[] = isFixtureEl
        ? []
        : elements
            .filter((other) => other.id !== el.id && other.type === el.type)
            .map((other) => ({ x: other.x, y: other.y, width: other.width, depth: other.depth, rotation: other.rotation ?? 0 }))

      beginCanvasGesture('dragging', e, {
        move: (ev) => {
          allowSnap = stateRef.current.snap && !ev.altKey
          const d = dragDelta(origin, gestureRef.current)
          // Clamp every frame: a fast drag never leaves the room and jumps back.
          const nx = clampToRoom(start.x + d.x, el.width, dimsRef.current.roomWidth)
          const ny = clampToRoom(start.y + d.y, el.depth, dimsRef.current.roomDepth)
          node.x = nx
          node.y = ny
          const drop = resolveDrop(nx, ny, el.width, el.depth, el.rotation ?? 0, targets, allowSnap)
          showGuide(allowSnap && (drop.x !== nx || drop.y !== ny)
            ? { x: drop.x, y: drop.y, w: el.width, h: el.depth }
            : null)
        },
        finish: (gesture) => {
          showGuide(null)
          if (!gesture.moved) {
            // A click, not a drag: revert the sub-slop preview so the node
            // never drifts away from its committed position.
            node.x = start.x
            node.y = start.y
            cbRef.current.onElementClick(el.id!, additive)
            return
          }
          const d = dragDelta(origin, gesture)
          const raw = {
            x: clampToRoom(start.x + d.x, el.width, dimsRef.current.roomWidth),
            y: clampToRoom(start.y + d.y, el.depth, dimsRef.current.roomDepth),
          }
          const drop = resolveDrop(raw.x, raw.y, el.width, el.depth, el.rotation ?? 0, targets, allowSnap)
          const rx = clampToRoom(drop.x, el.width, dimsRef.current.roomWidth)
          const ry = clampToRoom(drop.y, el.depth, dimsRef.current.roomDepth)
          // Select as part of the same commit, so the scene rebuilds only once.
          // An additive drag of an item already in a multi-selection keeps that
          // selection instead of collapsing it to one.
          if (!(additive && selectedIds.includes(el.id!))) {
            cbRef.current.onElementClick(el.id!, additive)
          }
          cbRef.current.onElementDragEnd?.(el.id!, rx, ry, sectionForDrop(rx, ry, el.width, el.depth))
        },
        cancel: () => {
          node.x = start.x
          node.y = start.y
        },
      })
    })
  }

  /**
   * Drag a chair around its table's outline.
   *
   * The chair follows the pointer during the drag (no state write, so the table
   * is never rebuilt mid-gesture) and is projected onto the nearest point of the
   * outline once, on release. Right-click removes it.
   */
  function attachChairDrag(
    node: PIXI.Container,
    item: SetupItemP,
    chairId: string,
    geom: FurnitureGeometry,
  ) {
    const ring = outlineOf(geom)

    node.on('rightdown', (e: PIXI.FederatedPointerEvent) => {
      e.stopPropagation()
      cbRef.current.onSetupChairRemove?.(item.id, chairId)
    })

    node.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return // let the stage start a pan
      e.stopPropagation()
      const parent = node.parent
      const home = { x: node.x, y: node.y }

      beginCanvasGesture('dragging', e, {
        move: (ev) => {
          if (!parent) return
          const local = parent.toLocal(ev.global)
          node.x = local.x
          node.y = local.y
        },
        finish: (gesture) => {
          if (!gesture.moved || !parent) {
            // A click on the chair: nothing to commit, undo the preview offset.
            node.x = home.x
            node.y = home.y
            return
          }
          const local = parent.toLocal({ x: gesture.lastX, y: gesture.lastY })
          const hit = projectToPerimeter(ring, local.x, local.y)
          cbRef.current.onSetupChairMove?.(item.id, chairId, hit.t)
        },
        cancel: () => {
          node.x = home.x
          node.y = home.y
        },
      })
    })
  }

  /**
   * Drag a placed table (or the whole selection / group).
   *
   * Snap-only / join-on-demand (#633): the placement(s) track the pointer 1:1,
   * clamp as a single block, preview the snap target + gold join highlight, and
   * only join when Shift is held on drop (or via the toolbar GROUP button).
   * Multi-selection and group drags move every member live and exclude their
   * own groupmates from snapping.
   */
  function attachSetupItemDrag(node: PIXI.Container, item: SetupItemP) {
    node.on('rightdown', (e: PIXI.FederatedPointerEvent) => {
      if (!cbRef.current.onContextMenu) return
      e.stopPropagation()
      const rect = containerRef.current?.getBoundingClientRect()
      cbRef.current.onContextMenu({
        kind: 'setup',
        id: item.id,
        clientX: (rect?.left ?? 0) + e.globalX,
        clientY: (rect?.top ?? 0) + e.globalY,
      })
    })
    if (!cbRef.current.onSetupItemsDragEnd) {
      // Read-only canvas (the worker floor plan): a click is all there is.
      node.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
        if (e.button !== 0 || !cbRef.current.onSetupItemClick) return
        if (panRequested()) return
        e.stopPropagation()
        cbRef.current.onSetupItemClick(item.id, e.ctrlKey || e.shiftKey)
      })
      return
    }

    node.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return // let the stage start a pan
      e.stopPropagation()

      const allItems = setupItems ?? []
      const selectedIds = setupSelectedIds ?? []
      const selectedSet = new Set(selectedIds)
      const movingIds = new Set<string>([item.id])
      if (selectedSet.has(item.id)) for (const id of selectedSet) movingIds.add(id)
      const groupIds = new Set<string>()
      for (const s of allItems) {
        if (movingIds.has(s.id) && s.tableGroupId) groupIds.add(s.tableGroupId)
      }
      for (const s of allItems) {
        if (s.tableGroupId && groupIds.has(s.tableGroupId)) movingIds.add(s.id)
      }
      const movingItems = allItems.filter((s) => movingIds.has(s.id))
      if (!movingItems.some((s) => s.id === item.id)) movingItems.push(item)
      const initial = movingItems.map((s) => ({
        id: s.id, x: s.x, y: s.y,
        width: s.width, depth: s.depth, rotation: s.rotation ?? 0,
      }))
      const anchorInitial = initial.find((p) => p.id === item.id)!

      const origin = { x: e.globalX, y: e.globalY }
      const additive = Boolean(e.ctrlKey || e.shiftKey)
      let allowSnap = stateRef.current.snap && !e.altKey
      let shiftHeld = Boolean(e.shiftKey)

      // Match on the resolved key, never on tableProfileId alone: after the
      // furniture migration every placement has tableProfileId === null, so
      // comparing those directly would make every table snap/join to every
      // other one regardless of what it actually is. Own selection/group is
      // excluded too so a drag never snaps against its own old positions.
      const itemKey = item.furnitureItemId ?? item.tableProfileId ?? null
      const ownGroupIds = [...groupIds]
      const candidates = itemKey
        ? excludeOwnCandidates(
            allItems
              .filter((s) => (s.furnitureItemId ?? s.tableProfileId ?? null) === itemKey)
              .map((s) => ({
                id: s.id,
                groupId: s.tableGroupId ?? null,
                placement: { x: s.x, y: s.y, width: s.width, depth: s.depth, rotation: s.rotation ?? 0 } as Placement,
              })),
            movingIds,
            ownGroupIds,
          )
        : []
      const targets: Placement[] = candidates.map((c) => c.placement)
      const joinCandidates: JoinCandidate[] = candidates.map((c) => ({
        id: c.id, groupId: c.groupId, placement: c.placement,
      }))

      const applyGroupPreview = (dx: number, dy: number) => {
        for (const gid of groupIds) {
          const g = groupGraphicsRef.current.get(gid)
          if (!g) continue
          g.outline.position.set(dx, dy)
          g.chairs.position.set(dx, dy)
        }
      }
      const resetGroupPreview = () => {
        for (const gid of groupIds) {
          const g = groupGraphicsRef.current.get(gid)
          if (!g) continue
          g.outline.position.set(0, 0)
          g.outline.rotation = 0
          g.chairs.position.set(0, 0)
          g.chairs.rotation = 0
        }
      }
      const applyPreview = (dx: number, dy: number) => {
        for (const p of initial) {
          const n = nodeByIdRef.current.get(p.id)
          if (n) {
            n.x = p.x + dx + p.width / 2
            n.y = p.y + dy + p.depth / 2
          }
        }
        applyGroupPreview(dx, dy)
      }
      const restore = () => {
        for (const p of initial) {
          const n = nodeByIdRef.current.get(p.id)
          if (n) {
            n.x = p.x + p.width / 2
            n.y = p.y + p.depth / 2
            n.rotation = (p.rotation * Math.PI) / 180
          }
        }
        resetGroupPreview()
      }

      beginCanvasGesture('dragging', e, {
        move: (ev) => {
          allowSnap = stateRef.current.snap && !ev.altKey
          shiftHeld = Boolean(ev.shiftKey)
          const threshold = snapThresholdForView(viewRef.current)
          const d = dragDelta(origin, gestureRef.current)
          const rawDelta = clampDragDelta(
            initial, d.x, d.y, dimsRef.current.roomWidth, dimsRef.current.roomDepth,
          )
          applyPreview(rawDelta.x, rawDelta.y)
          const ax = anchorInitial.x + rawDelta.x
          const ay = anchorInitial.y + rawDelta.y
          const drop = resolveDrop(
            ax, ay, anchorInitial.width, anchorInitial.depth, anchorInitial.rotation,
            targets, allowSnap, threshold,
          )
          const previewDelta = clampDragDelta(
            initial,
            rawDelta.x + (drop.x - ax),
            rawDelta.y + (drop.y - ay),
            dimsRef.current.roomWidth,
            dimsRef.current.roomDepth,
          )
          const flush: Placement = {
            x: anchorInitial.x + previewDelta.x,
            y: anchorInitial.y + previewDelta.y,
            width: anchorInitial.width,
            depth: anchorInitial.depth,
            rotation: anchorInitial.rotation,
          }
          const joinTarget = pickJoinTarget(flush, joinCandidates, {
            allowSnap,
            shiftHeld,
            onlyIndex: drop.target,
            currentGroupId: item.tableGroupId ?? null,
          })
          const snapped = drop.target !== null || drop.x !== ax || drop.y !== ay
          if (joinTarget || (allowSnap && snapped)) {
            showGuide(
              { x: flush.x, y: flush.y, w: flush.width, h: flush.depth, rotation: flush.rotation },
              {
                target: drop.target !== null ? targets[drop.target] : null,
                join: joinTarget !== null,
              },
            )
          } else {
            showGuide(null)
          }
        },
        finish: (gesture) => {
          showGuide(null)
          if (!gesture.moved) {
            // A click, not a drag: revert the sub-slop preview so the nodes
            // never drift away from their committed positions.
            restore()
            if (!additive) {
              const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
              const last = lastSetupClickRef.current
              if (last && last.id === item.id && now - last.at < 350) {
                lastSetupClickRef.current = null
                cbRef.current.onSetupItemDoubleClick?.(item.id)
                return
              }
              lastSetupClickRef.current = { id: item.id, at: now }
            }
            cbRef.current.onSetupItemClick?.(item.id, additive)
            return
          }
          const threshold = snapThresholdForView(viewRef.current)
          const d = dragDelta(origin, gesture)
          const rawDelta = clampDragDelta(
            initial, d.x, d.y, dimsRef.current.roomWidth, dimsRef.current.roomDepth,
          )
          const ax = anchorInitial.x + rawDelta.x
          const ay = anchorInitial.y + rawDelta.y
          const drop = resolveDrop(
            ax, ay, anchorInitial.width, anchorInitial.depth, anchorInitial.rotation,
            targets, allowSnap, threshold,
          )
          const finalDelta = clampDragDelta(
            initial,
            rawDelta.x + (drop.x - ax),
            rawDelta.y + (drop.y - ay),
            dimsRef.current.roomWidth,
            dimsRef.current.roomDepth,
          )
          applyPreview(finalDelta.x, finalDelta.y)
          const moves = initial.map((p) => {
            const x = p.x + finalDelta.x
            const y = p.y + finalDelta.y
            return { id: p.id, x, y, sectionId: sectionForDrop(x, y, p.width, p.depth) }
          })
          const anchorMove = moves.find((m) => m.id === item.id)!
          const flush: Placement = {
            x: anchorMove.x, y: anchorMove.y,
            width: anchorInitial.width, depth: anchorInitial.depth, rotation: anchorInitial.rotation,
          }
          const joinTargetId = pickJoinTarget(flush, joinCandidates, {
            allowSnap,
            shiftHeld,
            onlyIndex: drop.target,
            currentGroupId: item.tableGroupId ?? null,
          })

          const wasSelected = selectedSet.has(item.id)
          const keepSelection = wasSelected && selectedIds.length > 1
          if (!keepSelection && !(additive && wasSelected)) {
            cbRef.current.onSetupItemClick?.(item.id, additive)
          }
          cbRef.current.onSetupItemsDragEnd?.(moves)
          if (joinTargetId) cbRef.current.onSetupItemsJoin?.(item.id, joinTargetId)
        },
        cancel: () => {
          restore()
        },
      })
    })
  }

  function attachRotationHandle(handle: PIXI.Graphics, item: SetupItemP) {
    handle.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return
      e.stopPropagation()

      const allItems = setupItems ?? []
      const selectedIds = setupSelectedIds ?? []
      const selectedSet = new Set(selectedIds)
      const movingIds = new Set<string>([item.id])
      if (selectedSet.has(item.id)) for (const id of selectedIds) movingIds.add(id)
      const groupIds = new Set<string>()
      for (const s of allItems) {
        if (movingIds.has(s.id) && s.tableGroupId) groupIds.add(s.tableGroupId)
      }
      for (const s of allItems) {
        if (s.tableGroupId && groupIds.has(s.tableGroupId)) movingIds.add(s.id)
      }
      const movingItems = allItems.filter((s) => movingIds.has(s.id))
      if (!movingItems.some((s) => s.id === item.id)) movingItems.push(item)
      const initial = movingItems.map((s) => ({
        id: s.id, x: s.x, y: s.y,
        width: s.width, depth: s.depth, rotation: s.rotation ?? 0,
      }))
      const pivot = selectionCentroid(initial)
      const room = roomRef.current
      if (!pivot || !room) return
      const origin = room.toGlobal(new PIXI.Point(pivot.x, pivot.y))
      const startAng = Math.atan2(e.globalY - origin.y, e.globalX - origin.x)
      let latest = 0

      const preview = (delta: number) => {
        const rotated = initial.map((p) => rotatePlacementAbout(p, pivot, delta))
        const shift = clampDragDelta(
          rotated, 0, 0, dimsRef.current.roomWidth, dimsRef.current.roomDepth,
        )
        for (let i = 0; i < rotated.length; i++) {
          const p = initial[i]
          const r = rotated[i]
          const n = nodeByIdRef.current.get(p.id)
          if (n) {
            n.x = r.x + shift.x + p.width / 2
            n.y = r.y + shift.y + p.depth / 2
            n.rotation = (r.rotation * Math.PI) / 180
          }
        }
        const rad = (delta * Math.PI) / 180
        const cos = Math.cos(rad)
        const sin = Math.sin(rad)
        for (const gid of groupIds) {
          const g = groupGraphicsRef.current.get(gid)
          if (!g) continue
          // Rotate the merged outline / chairs around the same selected pivot,
          // then apply the same room clamp shift as the member placements.
          const ox = pivot.x - (cos * pivot.x - sin * pivot.y) + shift.x
          const oy = pivot.y - (sin * pivot.x + cos * pivot.y) + shift.y
          for (const graphic of [g.outline, g.chairs]) {
            graphic.rotation = rad
            graphic.position.set(ox, oy)
          }
        }
      }
      const restore = () => {
        for (const p of initial) {
          const n = nodeByIdRef.current.get(p.id)
          if (n) {
            n.x = p.x + p.width / 2
            n.y = p.y + p.depth / 2
            n.rotation = (p.rotation * Math.PI) / 180
          }
        }
        for (const gid of groupIds) {
          const g = groupGraphicsRef.current.get(gid)
          if (!g) continue
          g.outline.position.set(0, 0)
          g.outline.rotation = 0
          g.chairs.position.set(0, 0)
          g.chairs.rotation = 0
        }
      }

      beginCanvasGesture('dragging', e, {
        move: (ev) => {
          if (!gestureRef.current.moved) return
          const ang = Math.atan2(ev.globalY - origin.y, ev.globalX - origin.x)
          let delta = (ang - startAng) * (180 / Math.PI)
          if (stateRef.current.snap) {
            const step = rotationSnapStep(stateRef.current.snap45)
            delta = Math.round(delta / step) * step
          }
          latest = delta
          preview(delta)
        },
        finish: (gesture) => {
          if (!gesture.moved) {
            restore()
            return
          }
          cbRef.current.onSetupSelectionRotate?.(item.id, latest)
        },
        cancel: () => {
          restore()
        },
      })
    })
  }

  // ── Setup item resize handles ──────────────────────────────────────────────
  function addSetupItemResizeHandles(node: PIXI.Container, item: SetupItemP, pxScale: number) {
    const hs = 7 / pxScale
    const w = item.width
    const d = item.depth
    const defs: { handle: ResizeHandle; x: number; y: number; cursor: string }[] = [
      { handle: 'nw', x: 0, y: 0, cursor: 'nwse-resize' },
      { handle: 'n', x: w / 2, y: 0, cursor: 'ns-resize' },
      { handle: 'ne', x: w, y: 0, cursor: 'nesw-resize' },
      { handle: 'e', x: w, y: d / 2, cursor: 'ew-resize' },
      { handle: 'se', x: w, y: d, cursor: 'nwse-resize' },
      { handle: 's', x: w / 2, y: d, cursor: 'ns-resize' },
      { handle: 'sw', x: 0, y: d, cursor: 'nesw-resize' },
      { handle: 'w', x: 0, y: d / 2, cursor: 'ew-resize' },
    ]
    for (const def of defs) {
      const hg = new PIXI.Graphics()
      hg.beginFill(0x4488FF, 0.95).lineStyle(1 / pxScale, 0xFFFFFF, 0.95)
      hg.drawRect(def.x - hs / 2, def.y - hs / 2, hs, hs).endFill()
      hg.eventMode = 'static'
      hg.cursor = def.cursor
      attachSetupItemResizeDrag(hg, item, def.handle)
      node.addChild(hg)
    }
  }

  function attachSetupItemResizeDrag(handle: PIXI.Graphics, item: SetupItemP, which: ResizeHandle) {
    handle.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return
      e.stopPropagation()
      const origin = { x: e.globalX, y: e.globalY }
      const start = {
        x: item.x, y: item.y, width: item.width, depth: item.depth, rotation: item.rotation ?? 0,
      }
      let started = false
      let latest = start

      const apply = (gesture: GestureState) => {
        if (!gesture.moved) return
        if (!started) {
          started = true
          cbRef.current.onSetupItemResizeStart?.(item.id)
        }
        const gu = stateRef.current.gu || 0
        const d = dragDelta(origin, gesture)
        const next = resizePlacement(start, which, d.x, d.y, {
          gridUnit: stateRef.current.snap ? gu : 0,
          minSize: gu || 10,
          roomWidth: dimsRef.current.roomWidth,
          roomDepth: dimsRef.current.roomDepth,
        })
        latest = next
        cbRef.current.onSetupItemResize?.(item.id, next.x, next.y, next.width, next.depth)
      }

      beginCanvasGesture('dragging', e, {
        move: () => apply(gestureRef.current),
        finish: (gesture) => {
          if (!gesture.moved) return
          apply(gesture)
          cbRef.current.onSetupItemResizeEnd?.(item.id, latest.width, latest.depth)
        },
        cancel: () => {
          if (started) cbRef.current.onSetupItemResizeCancel?.(item.id)
        },
      })
    })
  }

  // ── Polygon zone vertex handles ────────────────────────────────────────────
  function addZoneVertexHandles(
    node: PIXI.Container,
    z: ZoneP,
    verts: { x: number; y: number }[],
    pxScale: number,
  ) {
    if (verts.length < 3) return
    const size = 7 / pxScale
    verts.forEach((v, index) => {
      const hg = new PIXI.Graphics()
      hg.beginFill(0xFFD700, 0.95).lineStyle(1 / pxScale, 0x000000, 0.9)
      hg.drawCircle(v.x, v.y, size / 2).endFill()
      hg.eventMode = 'static'
      hg.cursor = 'move'
      attachZoneVertexDrag(hg, z, index)
      node.addChild(hg)
    })
  }

  function attachZoneVertexDrag(
    handle: PIXI.Graphics,
    z: ZoneP,
    index: number,
  ) {
    handle.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return
      e.stopPropagation()
      const verts = z.vertices
      const vert = verts?.[index]
      if (!vert) return
      const origin = { x: e.globalX, y: e.globalY }
      let started = false

      const moveTo = (gesture: GestureState) => {
        if (!gesture.moved) return
        if (!started) {
          started = true
          cbRef.current.onZoneResizeStart?.()
        }
        const gu = stateRef.current.snap ? (stateRef.current.gu || 0) : 0
        const d = dragDelta(origin, gesture)
        let wx = z.x + vert.x + d.x
        let wy = z.y + vert.y + d.y
        if (gu > 0) {
          wx = gridSnap(wx, gu)
          wy = gridSnap(wy, gu)
        }
        // Keep the vertex inside the room.
        wx = Math.max(0, Math.min(dimsRef.current.roomWidth, wx))
        wy = Math.max(0, Math.min(dimsRef.current.roomDepth, wy))
        cbRef.current.onZoneVertexMove?.(z.id, index, wx, wy)
      }

      beginCanvasGesture('dragging', e, {
        move: () => moveTo(gestureRef.current),
        finish: (gesture) => {
          if (!gesture.moved) return
          moveTo(gesture)
        },
        cancel: () => {
          if (started) {
            cbRef.current.onZoneVertexMove?.(z.id, index, z.x + vert.x, z.y + vert.y)
          }
        },
      })
    })
  }

  function addZoneResizeHandles(node: PIXI.Container, z: ZoneP, pxScale: number) {
    const hs = 6 / pxScale
    const defs = [
      { x: 0, y: 0, cursor: 'nwse-resize', dx_x: 1, dx_y: 1, dw: -1, dh: -1 },
      { x: z.width / 2, y: 0, cursor: 'ns-resize', dx_x: 0, dx_y: 1, dw: 0, dh: -1 },
      { x: z.width, y: 0, cursor: 'nesw-resize', dx_x: 0, dx_y: 1, dw: 1, dh: -1 },
      { x: 0, y: z.height / 2, cursor: 'ew-resize', dx_x: 1, dx_y: 0, dw: -1, dh: 0 },
      { x: z.width, y: z.height / 2, cursor: 'ew-resize', dx_x: 0, dx_y: 0, dw: 1, dh: 0 },
      { x: 0, y: z.height, cursor: 'nesw-resize', dx_x: 1, dx_y: 0, dw: -1, dh: 1 },
      { x: z.width / 2, y: z.height, cursor: 'ns-resize', dx_x: 0, dx_y: 0, dw: 0, dh: 1 },
      { x: z.width, y: z.height, cursor: 'nwse-resize', dx_x: 0, dx_y: 0, dw: 1, dh: 1 },
    ]
    for (const d of defs) {
      const hg = new PIXI.Graphics()
      hg.beginFill(0xFFFFFF).lineStyle(1 / pxScale, 0x000000).drawRect(d.x - hs / 2, d.y - hs / 2, hs, hs).endFill()
      hg.eventMode = 'static'; hg.cursor = d.cursor
      attachResizeHandleDrag(hg, z, d, pxScale)
      node.addChild(hg)
    }
  }

  function attachResizeHandleDrag(handle: PIXI.Graphics, z: ZoneP, cfg: { dx_x: number; dx_y: number; dw: number; dh: number }, pxScale: number) {
    handle.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return
      e.stopPropagation()
      const origin = { x: e.globalX, y: e.globalY }
      const start = { x: z.x, y: z.y, width: z.width, height: z.height }
      let started = false

      const resizeTo = (gesture: GestureState) => {
        // Sub-slop movement is still a click: no state change, no history entry.
        if (!gesture.moved) return
        if (!started) {
          // Snapshot undo state only when a real resize starts; a plain click
          // on the handle must not add a history entry.
          started = true
          cbRef.current.onZoneResizeStart?.()
        }
        const gu = stateRef.current.gu || 1
        const d = dragDelta(origin, gesture)
        const dx = gridSnap(d.x, gu)
        const dy = gridSnap(d.y, gu)
        let nx = start.x + dx * cfg.dx_x
        let ny = start.y + dy * cfg.dx_y
        let nw = start.width + dx * cfg.dw
        let nh = start.height + dy * cfg.dh
        if (nw < gu) { if (cfg.dw < 0) nx -= gu - nw; nw = gu }
        if (nh < gu) { if (cfg.dh < 0) ny -= gu - nh; nh = gu }
        cbRef.current.onZoneResize?.(z.id, nx, ny, nw, nh)
      }

      beginCanvasGesture('dragging', e, {
        move: () => resizeTo(gestureRef.current),
        finish: (gesture) => {
          if (!gesture.moved) return
          resizeTo(gesture)
        },
        cancel: () => {
          if (started) cbRef.current.onZoneResize?.(z.id, start.x, start.y, start.width, start.height)
        },
      })
    })
  }

  function attachZoneDrag(node: PIXI.Container, z: ZoneP) {
    node.on('pointerdown', (e: PIXI.FederatedPointerEvent) => {
      if (e.button !== 0) return
      if (panRequested()) return
      e.stopPropagation()
      const start = { x: node.x, y: node.y }

      beginCanvasGesture('dragging', e, {
        move: () => {
          const gu = stateRef.current.gu || 1
          const d = dragDelta({ x: gestureRef.current.startX, y: gestureRef.current.startY }, gestureRef.current)
          node.x = gridSnap(start.x + d.x, gu)
          node.y = gridSnap(start.y + d.y, gu)
        },
        finish: (gesture) => {
          if (!gesture.moved) {
            // A click: revert the sub-slop preview before selecting the zone.
            node.x = start.x
            node.y = start.y
            cbRef.current.onZoneClick(z.id)
            return
          }
          const gu = stateRef.current.gu || 1
          const d = dragDelta({ x: gesture.startX, y: gesture.startY }, gesture)
          cbRef.current.onZoneDragEnd(z.id, gridSnap(start.x + d.x, gu), gridSnap(start.y + d.y, gu))
        },
        cancel: () => {
          node.x = start.x
          node.y = start.y
        },
      })
    })
  }

  return null
}
