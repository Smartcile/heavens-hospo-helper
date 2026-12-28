'use client'

import { useEffect, useRef, useState, useMemo, type ReactNode } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Combobox } from '@/components/ui/Combobox'
import { ImagePicker } from '@/components/ui/ImagePicker'
import { FloorplanCalibrationPanel } from '@/components/admin/FloorplanCalibrationPanel'
import {
  calibrateUnderlay,
  formatUnderlayScale,
  normaliseUnderlay,
  roomToImage,
  type UnderlayPoint,
  type UnderlayState,
} from '@/lib/floorplan-underlay'
import { computeSectionSummary, type ElementData } from '@/components/admin/floorplan-elements'
import type { SetupItemInput, FurnitureView } from '@hospo-ops/types'
import { FurniturePalette, FURNITURE_DRAG_PREFIX } from '@/components/admin/FurniturePalette'
import {
  defaultChairSlots,
  chairWorldPlacements,
  chairTFromWorld,
  addChair,
  removeChair,
  moveChair,
  redistributeChairs,
  type FurnitureShape,
} from '@/lib/furniture'
import type { SectionBoundaryP } from '@/components/admin/floorplan-pixi'
import { ElementInventoryPanel } from '@/components/admin/ElementInventoryPanel'
import { SetupInventoryPanel } from '@/components/admin/SetupInventoryPanel'
import { FloorPlanPixiCanvas, type ViewState } from '@/components/admin/floorplan-pixi'
import { FloorplanToolbar } from '@/components/admin/FloorplanToolbar'
import { FloorplanInspector } from '@/components/admin/FloorplanInspector'
import { computeGroupRender, arrangeTablesNeatly, computeSetupSectionTotals, type TableProfileWithBom, type InventoryStock } from '@/lib/floorplan-inventory'
import { computeSetupItemTotals } from '@/lib/table-top'
import { TableTopPreview } from '@/components/TableTopPreview'
import { defaultEdgeChairs, adjustEdgeChairs, emptyEdgeChairs, type TableEdge } from '@/lib/floorplan-chairs'
import { pushToast, ToastContainer } from '@/components/ui/Toast'
import {
  pushHistory as recordHistory,
  undoHistory,
  redoHistory,
  remapHistoryIds,
} from '@/lib/floorplan-history'
import {
  clampToRoom,
  clampDragDelta,
  zoomAroundCenter,
  fitView,
  zoomToBounds,
  placementsBounds,
  screenToWorld,
  worldToScreen,
  rotatePlacements,
  nudgeDirectionForKey,
  nudgeStep,
  nudgeDelta,
  isTypingTarget,
} from '@/lib/floorplan-pointer'
import { moveZoneVertex, scaleVertices, uniformChairSize } from '@/lib/floorplan-render'
import { cloneSetupItems, selectedSetupItems } from '@/lib/floorplan-edit'
import {
  RoomSetupModal,
  emptyRoomSetupDraft,
  roomSetupDraftFrom,
  roomSetupPayload,
  type RoomSetupDraft,
} from '@/components/RoomSetupModal'
import { roomSetupLabel } from '@/lib/room-setup'
import { InUseBlockersModal } from '@/components/ui/InUseBlockersModal'
import { FLOORPLAN_IN_USE_ERROR, summariseFloorPlanBlockers, type FloorPlanBlocker } from '@/lib/floorplan-usage'

interface SectionZone {
  id: string
  x: number
  y: number
  width: number
  height: number
  sectionId: string
  label?: string
  labelScale?: number
  vertices?: { x: number; y: number }[] | null
}

/** Collapsible sidebar section. Children stay mounted (hidden via CSS) so
 *  existing panel controls and tests keep working when collapsed. */
function CollapsibleSection({
  title,
  defaultOpen = true,
  testId,
  children,
}: {
  title: string
  defaultOpen?: boolean
  testId?: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section data-testid={testId} className="border border-grey-mid">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between px-2 py-1.5 bg-grey-dark/40 border-b border-grey-mid font-mono text-xs font-bold uppercase text-white tracking-wider"
      >
        <span>{title}</span>
        <span className="text-grey-light">{open ? '▾' : '▸'}</span>
      </button>
      <div className={open ? 'p-2 space-y-3' : 'hidden p-2 space-y-3'}>{children}</div>
    </section>
  )
}

/** Free-text inline editor used for canvas rename + inspector table number. */
function InlineRenameInput({
  initial,
  left,
  top,
  onCommit,
  onCancel,
}: {
  initial: string
  left: number
  top: number
  onCommit: (value: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  const inputRef = useRef<HTMLInputElement>(null)
  const doneRef = useRef(false)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [])
  const finish = (fn: () => void) => {
    if (doneRef.current) return
    doneRef.current = true
    fn()
  }
  return (
    <input
      ref={inputRef}
      value={value}
      data-testid="inline-rename"
      aria-label="Table number or label"
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') {
          e.preventDefault()
          finish(() => onCommit(value))
        } else if (e.key === 'Escape') {
          e.preventDefault()
          finish(onCancel)
        }
      }}
      onBlur={() => finish(() => onCommit(value))}
      style={{ left, top }}
      className="absolute -translate-x-1/2 -translate-y-1/2 z-20 w-28 bg-black border border-accent text-white font-mono text-xs px-1 py-0.5 outline-none text-center"
    />
  )
}

/** Local-draft text field that commits on blur/Enter. */
function CommitTextField({
  label,
  value,
  onCommit,
}: {
  label: string
  value: string
  onCommit: (value: string) => void
}) {
  const [draft, setDraft] = useState(value)
  const handledRef = useRef<'commit' | 'cancel' | null>(null)
  useEffect(() => setDraft(value), [value])
  return (
    <label className="block">
      <span className="font-mono text-xs text-grey-light uppercase tracking-wider block mb-1">{label}</span>
      <input
        value={draft}
        onChange={(e) => {
          handledRef.current = null
          setDraft(e.target.value)
        }}
        onBlur={() => {
          if (handledRef.current === 'cancel') {
            handledRef.current = null
            setDraft(value)
            return
          }
          if (handledRef.current === 'commit') {
            handledRef.current = null
            return
          }
          if (draft !== value) onCommit(draft)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            handledRef.current = 'commit'
            if (draft !== value) onCommit(draft)
            else setDraft(value)
            ;(e.target as HTMLInputElement).blur()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            handledRef.current = 'cancel'
            setDraft(value)
            ;(e.target as HTMLInputElement).blur()
          }
        }}
        className="w-full bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1 outline-none focus:border-white"
      />
    </label>
  )
}

interface Section { id: string; name: string; colour: string | null; departmentId: string; department?: { id: string; name: string; colour: string | null } }

interface FullPlan {
  id: string; venueId: string; name: string; slug: string; isDefault: boolean
  roomWidth: number; roomDepth: number; gridUnit: number
}

function snap(v: number, unit: number) { return Math.round(v / unit) * unit }

export function FloorPlanEditor({ plan, sections, onBack }: { plan: FullPlan; sections: Section[]; onBack: () => void }) {
  const [elements, setElements] = useState<ElementData[]>([])
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [snapEnabled, setSnapEnabled] = useState(true)
  const [snap45Enabled, setSnap45Enabled] = useState(false)
  const [showSummary, setShowSummary] = useState(false)
  const [showInvTab, setShowInvTab] = useState(false)
  const [zones, setZones] = useState<SectionZone[]>([])
  const [zoneDrawing, setZoneDrawing] = useState(false)
  const [zonePolyMode, setZonePolyMode] = useState(false)
  const [zonePolyPoints, setZonePolyPoints] = useState<{ x: number; y: number }[]>([])
  const [wallDrawing, setWallDrawing] = useState(false)
  const [wallPoints, setWallPoints] = useState<{ x: number; y: number }[]>([])
  const [wallThickness, setWallThickness] = useState(15)
  const [zoneDrawStart, setZoneDrawStart] = useState<{ x: number; y: number } | null>(null)
  const [zoneDrawRect, setZoneDrawRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [zoneSectionId, setZoneSectionId] = useState(sections[0]?.id ?? '')
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null)
  const [selRect, setSelRect] = useState<{ x: number; y: number; w: number; h: number } | null>(null)

  const containerRef = useRef<HTMLDivElement>(null)
  const nextIdCounter = useRef(1)
  const viewRef = useRef<ViewState>({ baseScale: 1, ox: 0, oy: 0, zoom: 1, panX: 0, panY: 0 })
  const zdStartRef = useRef<{ x: number; y: number } | null>(null)
  const [zoomLevel, setZoomLevel] = useState(1)
  const [showDimensions, setShowDimensions] = useState(false)
  const [textScale, setTextScale] = useState(1)
  const [panMode, setPanMode] = useState(false)
  const [viewVersion, setViewVersion] = useState(0)
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null)
  const [contextMenu, setContextMenu] = useState<{ kind: 'setup' | 'element'; id: string; x: number; y: number } | null>(null)
  const [renamingSetupId, setRenamingSetupId] = useState<string | null>(null)
  /** In-memory clipboard for setup-item copy/paste. */
  const clipboardRef = useRef<SetupItemInput[]>([])
  const pasteCountRef = useRef(0)
  /** Pre-resize copy so a cancelled/failed furniture-master resize reverts. */
  const resizeOriginRef = useRef<{ item: SetupItemInput } | null>(null)
  const keyHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {})

  // Room dimensions are held locally as well as saved, so calibration and the
  // top-bar APPLY are visible to the canvas immediately (it reads these, not the
  // `plan` prop, which only changes when the parent reloads).
  const [planDims, setPlanDims] = useState({
    roomWidth: plan.roomWidth,
    roomDepth: plan.roomDepth,
    gridUnit: plan.gridUnit,
  })

  // ── Reference image underlay (editor only) ──
  const [underlay, setUnderlay] = useState<UnderlayState>(normaliseUnderlay(null))
  const [underlayVisible, setUnderlayVisible] = useState(true)
  const [underlayLocked, setUnderlayLocked] = useState(true)
  const [underlayDirty, setUnderlayDirty] = useState(false)
  const [bgImageSize, setBgImageSize] = useState<{ width: number; height: number } | null>(null)
  const [scaleInput, setScaleInput] = useState(normaliseUnderlay(null).scale.toString())
  const [calibrationOpen, setCalibrationOpen] = useState(false)
  const [calibrationPoints, setCalibrationPoints] = useState<UnderlayPoint[]>([])
  const [calibrationDistance, setCalibrationDistance] = useState('')
  const [calibrationError, setCalibrationError] = useState('')

  // ── Setup layer state ──
  type SetupRow = {
    id: string
    name: string
    eventDate?: string
    isDefault?: boolean
    roomName?: string | null
    guestCapacity?: number | null
    setupStyle?: string | null
    imageUrls?: string[] | null
    notes?: string | null
  }
  const [setups, setSetups] = useState<SetupRow[]>([])
  const [activeSetupId, setActiveSetupId] = useState<string | null>(null)
  const [setupItems, setSetupItems] = useState<SetupItemInput[]>([])
  const [ghostItems, setGhostItems] = useState<SetupItemInput[]>([])
  const [setupSelectedIds, setSetupSelectedIds] = useState<string[]>([])
  const [furniture, setFurniture] = useState<FurnitureView[]>([])
  /** Armed palette tile — click the plan to drop it. */
  const [armedFurnitureId, setArmedFurnitureId] = useState<string | null>(null)
  const [sectionBoundaries, setSectionBoundaries] = useState<SectionBoundaryP[]>([])
  const [allInventoryItems, setAllInventoryItems] = useState<any[]>([])

  type HistorySnapshot = { elements: ElementData[]; setupItems: SetupItemInput[]; zones: SectionZone[] }
  const historyRef = useRef<{ past: HistorySnapshot[]; future: HistorySnapshot[] }>({ past: [], future: [] })
  /** Real TableGroup rows loaded for the active setup, so SAVE can clean up emptied ones. */
  const existingGroupIdsRef = useRef<string[]>([])
  /** Per-action save feedback: what changed, and whether SAVE has run since. */
  const [dirty, setDirty] = useState(false)
  const [lastAction, setLastAction] = useState('')

  // Load ghost tables from first setup for base plan preview
  useEffect(() => {
    if (!activeSetupId && setups.length > 0 && plan) {
      const firstSetupId = setups[0].id
      fetch(`/api/admin/floorplan/${plan.id}/setups/${firstSetupId}/items`)
        .then(r => r.ok ? r.json() : [])
        .then(items => setGhostItems(Array.isArray(items) ? items : []))
        .catch(() => setGhostItems([]))
    }
  }, [activeSetupId, setups, plan])

  function snapshot(): HistorySnapshot {
    return {
      elements: JSON.parse(JSON.stringify(elements)),
      setupItems: JSON.parse(JSON.stringify(setupItems)),
      zones: JSON.parse(JSON.stringify(zones)),
    }
  }

  function restore(s: HistorySnapshot) {
    setElements(s.elements)
    setSetupItems(s.setupItems)
    setZones(s.zones)
  }

  function pushHistory(label?: string) {
    recordHistory(historyRef.current, snapshot())
    setDirty(true)
    setLastAction(label ?? '')
  }

  function undo() {
    const previous = undoHistory(historyRef.current, snapshot())
    if (!previous) return
    restore(previous)
    // Undo is itself an unsaved change: the saved scene no longer matches.
    setDirty(true)
    setLastAction('UNDO')
  }

  function redo() {
    const next = redoHistory(historyRef.current, snapshot())
    if (!next) return
    restore(next)
    setDirty(true)
    setLastAction('REDO')
  }

  function updateZones(fn: (prev: SectionZone[]) => SectionZone[]) {
    setDirty(true)
    setZones(fn)
  }

  /** Edit one zone from the inspector; keeps the unsaved indicator honest. */
  function patchZone(id: string, patch: Partial<SectionZone>) {
    updateZones((prev) => prev.map((z) => (z.id === id ? { ...z, ...patch } : z)))
  }

  // ── Reference image underlay ──

  /** Change underlay settings and flag the plan as unsaved. */
  function patchUnderlay(patch: Partial<UnderlayState>) {
    setUnderlay((prev) => normaliseUnderlay({ ...prev, ...patch }))
    setUnderlayDirty(true)
    setDirty(true)
    setLastAction('IMAGE UNDERLAY')
  }

  function handleUnderlayImage(url: string | null) {
    // Replacing keeps the calibration; removing keeps the geometry.
    if (url !== underlay.imageUrl) setBgImageSize(null)
    if (url) setUnderlayVisible(true)
    patchUnderlay({ imageUrl: url })
  }

  function openCalibration() {
    if (!underlay.imageUrl) {
      pushToast('ADD A REFERENCE IMAGE FIRST.', 'error')
      return
    }
    setUnderlayVisible(true)
    setCalibrationOpen(true)
    setCalibrationPoints([])
    setCalibrationDistance('')
    setCalibrationError('')
  }

  function handleCalibrationPoint(x: number, y: number) {
    // A third click starts a fresh measurement rather than being ignored.
    setCalibrationPoints((prev) => (prev.length >= 2 ? [{ x, y }] : [...prev, { x, y }]))
    setCalibrationError('')
  }

  function applyCalibration() {
    if (!bgImageSize) { setCalibrationError('IMAGE IS STILL LOADING.'); return }
    if (calibrationPoints.length < 2) { setCalibrationError('CLICK TWO POINTS ON THE IMAGE.'); return }
    const real = parseFloat(calibrationDistance)
    if (!Number.isFinite(real) || real <= 0) { setCalibrationError('ENTER A REAL DISTANCE IN CM.'); return }

    const [p1, p2] = calibrationPoints
    const result = calibrateUnderlay({
      p1: roomToImage(p1.x, p1.y, underlay),
      p2: roomToImage(p2.x, p2.y, underlay),
      realDistanceCm: real,
      imageWidthPx: bgImageSize.width,
      imageHeightPx: bgImageSize.height,
      offsetX: underlay.offsetX,
      offsetY: underlay.offsetY,
    })
    if (!result) { setCalibrationError('CHECK THE TWO POINTS AND THE DISTANCE.'); return }

    // Round to whole centimetres for a readable plan size; the room never
    // shrinks below one grid square.
    const roomWidth = Math.max(planDims.gridUnit, Math.round(result.roomWidth))
    const roomDepth = Math.max(planDims.gridUnit, Math.round(result.roomDepth))
    const nextUnderlay = normaliseUnderlay({ ...underlay, scale: result.scale })

    setUnderlay(nextUnderlay)
    setScaleInput(String(nextUnderlay.scale))
    setPlanDims((prev) => ({ ...prev, roomWidth, roomDepth }))
    setEditRoomW(String(roomWidth))
    setEditRoomD(String(roomDepth))
    setUnderlayDirty(false)
    setCalibrationOpen(false)
    setCalibrationPoints([])
    setCalibrationDistance('')
    setRebuildKey((k) => k + 1)

    // Calibration is its own commit: persist the derived scale + room size now.
    fetch(`/api/admin/floorplan/${plan.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        roomWidth,
        roomDepth,
        backgroundImageUrl: nextUnderlay.imageUrl,
        backgroundOpacity: nextUnderlay.opacity,
        backgroundOffsetX: nextUnderlay.offsetX,
        backgroundOffsetY: nextUnderlay.offsetY,
        backgroundScale: nextUnderlay.scale,
      }),
    }).then((r) => {
      if (!r.ok) {
        setUnderlayDirty(true)
        pushToast('CALIBRATION APPLIED — SAVE THE PLAN TO COMMIT IT.', 'error')
      }
    }).catch(() => {
      setUnderlayDirty(true)
      pushToast('CALIBRATION APPLIED — SAVE THE PLAN TO COMMIT IT.', 'error')
    })
    pushToast(`CALIBRATED · ${formatUnderlayScale(result.scale)}`, 'success')
  }

  // ── Setup layer functions ──

  const furnitureById = useMemo(() => new Map(furniture.map((f) => [f.id, f])), [furniture])

  /** The furniture a placement is an instance of, old key or new. */
  function furnitureFor(item: SetupItemInput): FurnitureView | undefined {
    const key = item.furnitureItemId ?? item.tableProfileId
    return key ? furnitureById.get(key) : undefined
  }

  function geometryOf(f: FurnitureView) {
    return {
      shape: (f.shape as FurnitureShape) ?? 'RECTANGLE',
      width: f.width,
      depth: f.depth,
      vertices: f.vertices,
    }
  }

  /**
   * Claim the next free number from the furniture's pool.
   *
   * Numbers are scoped to the whole layout, not to one furniture type: table 12
   * is a spot in the room, so two different table types must never both claim
   * it. The default layout is where real numbering lives; event layouts inherit
   * and can be overridden per table.
   */
  function assignTableNumber(furnitureId: string, existingItems: SetupItemInput[]): string | null {
    const pool = furnitureById.get(furnitureId)?.tableNumbers
    if (!Array.isArray(pool) || pool.length === 0) return null
    const used = new Set(existingItems.map((i) => i.assignedNumber).filter(Boolean) as string[])
    const sorted = [...pool].map(String).sort((a, b) => (Number(a) || 0) - (Number(b) || 0))
    for (const num of sorted) { if (!used.has(num)) return num }
    return null
  }

  async function handleSetupChange(setupId: string | null) {
    setActiveSetupId(setupId)
    setSetupSelectedIds([])
    if (!setupId) { setSetupItems([]); existingGroupIdsRef.current = []; return }
    const r = await fetch(`/api/admin/floorplan/${plan.id}/setups/${setupId}`)
    if (!r.ok) return
    const data = await r.json()
    existingGroupIdsRef.current = Array.isArray(data.groups)
      ? data.groups.map((g: { id: string }) => g.id)
      : []
    // Geometry comes off the furniture item; the deprecated profile is still
    // read so a layout saved before the migration still draws at the right size.
    const items: SetupItemInput[] = (data.items || []).map((i: any) => {
      const f = i.furnitureItem
      return {
        id: i.id,
        furnitureItemId: i.furnitureItemId ?? null,
        tableProfileId: i.tableProfileId ?? null,
        x: i.x, y: i.y, rotation: i.rotation ?? 0,
        width: f?.elementWidth ?? i.tableProfile?.width ?? 80,
        depth: f?.elementDepth ?? i.tableProfile?.depth ?? 80,
        shape: f?.elementShape ?? 'RECTANGLE',
        vertices: Array.isArray(f?.elementVertices) ? f.elementVertices : null,
        tableGroupId: i.tableGroupId ?? null,
        assignedNumber: i.assignedNumber ?? null,
        label: i.assignedNumber ?? i.label ?? null,
        chairEdges: i.chairEdges ?? null,
        chairs: Array.isArray(i.chairs) ? i.chairs : null,
      }
    })
    setSetupItems(items)
  }

  const [setupModalOpen, setSetupModalOpen] = useState(false)
  const [editingSetupId, setEditingSetupId] = useState<string | null>(null)
  const [setupDraft, setSetupDraft] = useState<RoomSetupDraft>(emptyRoomSetupDraft())
  const [setupSaving, setSetupSaving] = useState(false)
  const [setupError, setSetupError] = useState('')
  const [deleteBlocked, setDeleteBlocked] = useState<{ name: string; blockers: FloorPlanBlocker[] } | null>(null)

  function openNewSetup() {
    setEditingSetupId(null)
    setSetupDraft(emptyRoomSetupDraft())
    setSetupError('')
    setSetupModalOpen(true)
  }

  function openEditSetup() {
    const target = setups.find((s) => s.id === activeSetupId)
    if (!target) return
    setEditingSetupId(target.id)
    setSetupDraft(roomSetupDraftFrom(target))
    setSetupError('')
    setSetupModalOpen(true)
  }

  async function saveSetupModal() {
    const payload = roomSetupPayload(setupDraft)
    if (!payload.name) {
      setSetupError('A SETUP NAME IS REQUIRED.')
      return
    }
    setSetupSaving(true)
    setSetupError('')
    const isEdit = Boolean(editingSetupId)
    const url = isEdit
      ? `/api/admin/floorplan/${plan.id}/setups/${editingSetupId}`
      : `/api/admin/floorplan/${plan.id}/setups`
    const r = await fetch(url, {
      method: isEdit ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      // The plan's own venue makes the setup PUT's photo guard explicit (#353).
      body: JSON.stringify(isEdit ? { ...payload, venueId: plan.venueId } : payload),
    })
    setSetupSaving(false)
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      setSetupError(err.error ?? 'COULD NOT SAVE THE SETUP.')
      return
    }
    const saved = await r.json()
    setSetups((prev) => isEdit
      ? prev.map((s) => (s.id === saved.id ? { ...s, ...saved } : s))
      : [...prev, saved])
    setSetupModalOpen(false)
    if (!isEdit) handleSetupChange(saved.id)
  }

  async function handleDeleteSetup() {
    if (!activeSetupId) return
    const target = setups.find(s => s.id === activeSetupId)
    if (target?.isDefault) {
      pushToast('THE DEFAULT LAYOUT CANNOT BE DELETED — EDIT IT INSTEAD.', 'error')
      return
    }
    if (!confirm(`Delete the layout "${target?.name ?? ''}"?`)) return

    const r = await fetch(`/api/admin/floorplan/${plan.id}/setups/${activeSetupId}`, { method: 'DELETE' })
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      if (r.status === 409 && err.error === FLOORPLAN_IN_USE_ERROR && Array.isArray(err.blockers)) {
        // Still referenced: list what uses it instead of a generic toast.
        setDeleteBlocked({ name: target?.name ?? '', blockers: err.blockers })
        return
      }
      pushToast(err.error ?? 'COULD NOT DELETE THE LAYOUT.', 'error')
      return
    }
    setSetups(prev => prev.filter(s => s.id !== activeSetupId))
    // Fall back to the default layout — the room always has one to revert to.
    const fallback = setups.find(s => s.isDefault && s.id !== activeSetupId)
    handleSetupChange(fallback?.id ?? null)
  }

  function handleSetupItemsDragEnd(
    moves: { id: string; x: number; y: number; sectionId?: string | null }[],
  ) {
    if (moves.length === 0) return
    pushHistory('MOVED')
    const byId = new Map(moves.map((m) => [m.id, m]))
    setSetupItems(prev => prev.map(i => {
      const m = byId.get(i.id)
      if (!m) return i
      return {
        ...i,
        x: m.x,
        y: m.y,
        sectionId: m.sectionId !== undefined
          ? m.sectionId
          : sectionForPoint(m.x + i.width / 2, m.y + i.depth / 2),
      }
    }))
  }

  // Join two same-profile tables. Deliberate only: the canvas requires Shift
  // on drop now; a plain snap never joins.
  // Uses a temporary group id; real TableGroup rows are materialised on save.
  //
  // No snapshot here on purpose: the canvas calls this immediately after
  // `handleSetupItemsDragEnd`, which already pushed one. Coalescing the move and
  // the join into a single history entry makes undo one meaningful step.
  function handleSetupItemsJoin(draggedId: string, targetId: string) {
    setSetupItems(prev => {
      const dragged = prev.find(i => i.id === draggedId)
      const target = prev.find(i => i.id === targetId)
      if (!dragged || !target) return prev
      const groupId = target.tableGroupId ?? dragged.tableGroupId ?? `new_group_${nextIdCounter.current++}`
      const draggedOldGroup = dragged.tableGroupId
      return prev.map(i => {
        if (i.id === draggedId || i.id === targetId) return { ...i, tableGroupId: groupId }
        // pull along any members of the dragged table's previous group
        if (draggedOldGroup && i.tableGroupId === draggedOldGroup) return { ...i, tableGroupId: groupId }
        return i
      })
    })
  }

  /** Selection ids plus every member of any table group represented. */
  function expandSelectionWithGroups(ids: string[]): string[] {
    const out = new Set(ids)
    const groupIds = new Set<string>()
    for (const item of setupItems) {
      if (out.has(item.id) && item.tableGroupId) groupIds.add(item.tableGroupId)
    }
    if (groupIds.size > 0) {
      for (const item of setupItems) {
        if (item.tableGroupId && groupIds.has(item.tableGroupId)) out.add(item.id)
      }
    }
    return [...out]
  }

  /**
   * GROUP is a local, undoable mutation: assigns membership, auto-arranges the
   * group into a neat joined run/block and redistributes chairs (group chairs
   * are derived on render). SAVE reconciles the temp group id / emptied groups.
   */
  function handleGroup() {
    if (!activeSetupId) return
    // Expand selection through every represented group, so merging a selection
    // that touches two existing groups moves ALL their members into one group.
    const memberIds = new Set(expandSelectionWithGroups(setupSelectedIds))
    const selected = setupItems.filter(i => memberIds.has(i.id))
    if (selected.length < 2) return
    const keys = new Set(selected.map(i => i.furnitureItemId ?? i.tableProfileId ?? null))
    if (keys.has(null)) {
      pushToast('EACH TABLE NEEDS A FURNITURE ITEM TO GROUP.', 'error')
      return
    }
    if (keys.size > 1) {
      pushToast('JOINED TABLES MUST ALL BE THE SAME FURNITURE.', 'error')
      return
    }

    const existingGroup = selected.find(i => i.tableGroupId)?.tableGroupId ?? null
    const groupId = existingGroup ?? `new_group_${nextIdCounter.current++}`
    const arranged = arrangeTablesNeatly(
      selected.map(i => ({
        id: i.id, x: i.x, y: i.y, width: i.width, depth: i.depth,
        rotation: i.rotation ?? 0, shape: i.shape, vertices: i.vertices,
      })),
      { roomWidth: planDims.roomWidth, roomDepth: planDims.roomDepth },
    )
    const moved = new Map(arranged.map(t => [t.id!, { x: t.x, y: t.y }]))

    pushHistory('GROUPED')
    setSetupItems(prev => prev.map(i => {
      const next: SetupItemInput = {
        ...i,
        tableGroupId: memberIds.has(i.id) ? groupId : (i.tableGroupId ?? null),
      }
      const pos = moved.get(i.id)
      if (!pos) return next
      return {
        ...next,
        x: pos.x,
        y: pos.y,
        sectionId: sectionForPoint(pos.x + next.width / 2, pos.y + next.depth / 2),
      }
    }))
    setSetupSelectedIds([])
  }

  /** UNGROUP clears membership locally and is undoable like any other edit. */
  function handleUngroup() {
    if (!activeSetupId) return
    const selected = setupItems.filter(i => setupSelectedIds.includes(i.id))
    const groupIds = new Set(
      selected.map(i => i.tableGroupId).filter((g): g is string => Boolean(g)),
    )
    if (groupIds.size === 0) return
    pushHistory('UNGROUPED')
    setSetupItems(prev => prev.map(i =>
      i.tableGroupId && groupIds.has(i.tableGroupId) ? { ...i, tableGroupId: null } : i
    ))
    setSetupSelectedIds([])
  }

  function deleteSetupSelected() {
    if (setupSelectedIds.length === 0) return
    pushHistory()
    const idSet = new Set(setupSelectedIds)
    setSetupItems(prev => prev.filter(i => !idSet.has(i.id)))
    setSetupSelectedIds([])
  }

  /** Keep a rotated selection/group inside the room as one translated block. */
  function clampRotatedPlacements<
    T extends { x: number; y: number; width: number; depth: number; rotation: number },
  >(items: T[]): T[] {
    const shift = clampDragDelta(items, 0, 0, planDims.roomWidth, planDims.roomDepth)
    if (shift.x === 0 && shift.y === 0) return items
    return items.map(item => ({ ...item, x: item.x + shift.x, y: item.y + shift.y }))
  }

  /**
   * Rotation presets: a single solo table gets the exact angle; a multi-select
   * or group rotates as one unit around its centroid so the anchor lands on the
   * requested angle.
   */
  function rotateSetupSelected(rotation: number) {
    if (setupSelectedIds.length === 0) return
    const ids = expandSelectionWithGroups(setupSelectedIds)
    const idSet = new Set(ids)
    const targets = setupItems.filter(i => idSet.has(i.id))
    if (targets.length === 0) return

    if (targets.length === 1) {
      pushHistory('ROTATED')
      setSetupItems(prev => {
        const moving = prev.filter(i => idSet.has(i.id)).map(i => ({
          id: i.id, x: i.x, y: i.y, width: i.width, depth: i.depth, rotation,
        }))
        const clamped = clampRotatedPlacements(moving)
        const byId = new Map(clamped.map(r => [r.id, r]))
        return prev.map(i => {
          const r = byId.get(i.id)
          return r ? { ...i, x: r.x, y: r.y, rotation: r.rotation } : i
        })
      })
      return
    }

    const anchor = targets.find(i => i.id === setupSelectedIds[0]) ?? targets[0]
    const delta = rotation - (anchor.rotation ?? 0)
    if (delta === 0) return
    pushHistory('ROTATED')
    setSetupItems(prev => {
      const moving = prev.filter(i => idSet.has(i.id)).map(i => ({
        id: i.id, x: i.x, y: i.y, width: i.width, depth: i.depth, rotation: i.rotation ?? 0,
      }))
      const rotated = clampRotatedPlacements(rotatePlacements(moving, delta))
      const byId = new Map(rotated.map(r => [r.id, r]))
      return prev.map(i => {
        const r = byId.get(i.id)
        return r ? { ...i, x: r.x, y: r.y, rotation: r.rotation } : i
      })
    })
  }

  /** Live rotation handle drag: rotate the selection/group about its centroid. */
  function handleSetupSelectionRotate(anchorId: string, deltaDeg: number) {
    if (!deltaDeg) return
    const baseIds = setupSelectedIds.includes(anchorId) ? setupSelectedIds : [anchorId]
    const ids = expandSelectionWithGroups(baseIds)
    const idSet = new Set(ids)
    if (idSet.size === 0) return
    pushHistory('ROTATED')
    setSetupItems(prev => {
      const moving = prev.filter(i => idSet.has(i.id)).map(i => ({
        id: i.id, x: i.x, y: i.y, width: i.width, depth: i.depth, rotation: i.rotation ?? 0,
      }))
      const rotated = clampRotatedPlacements(rotatePlacements(moving, deltaDeg))
      const byId = new Map(rotated.map(r => [r.id, r]))
      return prev.map(i => {
        const r = byId.get(i.id)
        return r ? { ...i, x: r.x, y: r.y, rotation: r.rotation } : i
      })
    })
  }

  /**
   * Drop a piece of furniture onto the active layout at room coordinates.
   *
   * Shared by the palette's drag-and-drop and its click-to-place mode, so both
   * routes get the same number assignment, section tagging and default chairs.
   */
  function placeFurniture(furnitureId: string, roomX: number, roomY: number) {
    if (!activeSetupId) {
      pushToast('PICK A LAYOUT FIRST — FURNITURE GOES ON A LAYOUT, NOT THE BASE PLAN.', 'error')
      return
    }
    const f = furnitureById.get(furnitureId)
    if (!f) return

    const available = f.totalQty - f.placedCount - setupItems.filter(i => i.furnitureItemId === f.id && i.id.startsWith('new_setup_')).length
    if (f.totalQty > 0 && available <= 0) {
      pushToast(`ALL ${f.totalQty} × ${f.name} ARE ALREADY PLACED.`, 'error')
      return
    }

    const hasPool = Array.isArray(f.tableNumbers) && f.tableNumbers.length > 0
    const assignedNumber = assignTableNumber(f.id, setupItems)
    if (hasPool && assignedNumber === null) {
      pushToast(`EVERY TABLE NUMBER FOR ${f.name} IS TAKEN ON THIS LAYOUT.`, 'error')
      return
    }

    const gu = planDims.gridUnit
    const cx = snapEnabled ? snap(roomX, gu) : roomX
    const cy = snapEnabled ? snap(roomY, gu) : roomY
    const itemX = cx - f.width / 2
    const itemY = cy - f.depth / 2

    const item: SetupItemInput = {
      id: `new_setup_${nextIdCounter.current++}`,
      furnitureItemId: f.id,
      assignedNumber,
      x: itemX,
      y: itemY,
      rotation: 0,
      width: f.width,
      depth: f.depth,
      shape: f.shape,
      vertices: f.vertices,
      sectionId: sectionForPoint(cx, cy),
      label: assignedNumber ?? f.name,
      chairs: defaultChairSlots(geometryOf(f), {
        seatingDensity: f.seatingDensity,
        maxHeadChairs: f.maxHeadChairs,
        capacity: f.defaultChairCount || undefined,
      }),
    }

    pushHistory()
    setSetupItems(prev => [...prev, item])
  }

  // ── Chairs ──
  // Chairs live at a position `t` (0..1) around the furniture's outline rather
  // than as per-edge counts, so they can sit anywhere on any shape and be
  // dragged. `chairsOf` fills in the default layout for a table that has never
  // had its chairs touched.

  function chairsOf(item: SetupItemInput) {
    if (Array.isArray(item.chairs)) return item.chairs
    const f = furnitureFor(item)
    if (!f) return []
    return defaultChairSlots(geometryOf(f), {
      seatingDensity: f.seatingDensity,
      maxHeadChairs: f.maxHeadChairs,
      capacity: f.defaultChairCount || undefined,
    })
  }

  function updateChairs(
    id: string,
    fn: (chairs: NonNullable<SetupItemInput['chairs']>, item: SetupItemInput) => NonNullable<SetupItemInput['chairs']>,
  ) {
    setSetupItems(prev => prev.map(i => (i.id === id ? { ...i, chairs: fn(chairsOf(i), i) } : i)))
  }

  /** Drag a chair to a new spot around its table. */
  function handleChairMove(itemId: string, chairId: string, t: number) {
    // The chair is committed once, on release, so this is a single undo step.
    pushHistory('MOVED CHAIR')
    updateChairs(itemId, (chairs) => moveChair(chairs, chairId, t))
  }

  /** Click the outline to seat someone there. */
  function handleChairAdd(itemId: string, t: number) {
    pushHistory()
    updateChairs(itemId, (chairs) => addChair(chairs, t))
  }

  function handleChairRemove(itemId: string, chairId: string) {
    pushHistory()
    updateChairs(itemId, (chairs) => removeChair(chairs, chairId))
  }

  /** Even out the spacing after a lot of manual dragging. */
  function handleChairsTidy(itemId: string) {
    pushHistory()
    updateChairs(itemId, (chairs, item) => {
      const f = furnitureFor(item)
      return f ? redistributeChairs(geometryOf(f), chairs) : chairs
    })
  }

  /** Put the chairs back to what the furniture says it seats. */
  function handleChairsReset(itemId: string) {
    pushHistory()
    setSetupItems(prev => prev.map(i => (i.id === itemId ? { ...i, chairs: null } : i)))
  }

  function handleChairsClear(itemId: string) {
    pushHistory()
    setSetupItems(prev => prev.map(i => (i.id === itemId ? { ...i, chairs: [] } : i)))
  }

  // ── Resize handles (furniture master) ─────────────────────────────────────
  // NOTE: no schema change — a placement has no width/depth columns, so a
  // resize updates the furniture master (`PUT /api/admin/furniture/[id]`),
  // which resizes every placement of that furniture. The user confirms first.

  function handleSetupItemResizeStart(id: string) {
    const item = setupItems.find(i => i.id === id)
    if (!item) return
    // Capture the pre-resize placement for live polygon scaling + cancel/revert.
    // No history push: SAVE updates the furniture master (all placements), so a
    // layout-only undo snapshot would be misleading; cancel/confirm covers it.
    resizeOriginRef.current = { item: JSON.parse(JSON.stringify(item)) as SetupItemInput }
  }

  function handleSetupItemResize(id: string, x: number, y: number, width: number, depth: number) {
    const origin = resizeOriginRef.current?.item
    setSetupItems(prev => prev.map(i => {
      if (i.id !== id) return i
      const next: SetupItemInput = { ...i, x, y, width, depth }
      const f = furnitureFor(i)
      const shape = (i.shape ?? f?.shape ?? 'RECTANGLE').toUpperCase()
      if (shape === 'POLYGON' && origin) {
        const sourceVerts = origin.vertices ?? f?.vertices ?? i.vertices ?? null
        const scaled = scaleVertices(sourceVerts, origin.width, origin.depth, width, depth)
        if (scaled) next.vertices = scaled
      }
      return next
    }))
    setDirty(true)
    setLastAction('RESIZED')
  }

  function handleSetupItemResizeCancel(id: string) {
    const origin = resizeOriginRef.current
    resizeOriginRef.current = null
    if (!origin) return
    setSetupItems(prev => prev.map(i => (i.id === id ? origin.item : i)))
  }

  async function handleSetupItemResizeEnd(id: string, width: number, depth: number) {
    const origin = resizeOriginRef.current
    resizeOriginRef.current = null
    if (!origin) return
    const furnitureId = origin.item.furnitureItemId ?? origin.item.tableProfileId ?? null
    const f = furnitureId ? furnitureById.get(furnitureId) : undefined
    if (!f) {
      setSetupItems(prev => prev.map(i => (i.id === id ? origin.item : i)))
      pushToast('THIS TABLE HAS NO FURNITURE MASTER TO RESIZE.', 'error')
      return
    }
    const placements = setupItems.filter(i => (i.furnitureItemId ?? i.tableProfileId) === f.id).length || 1
    const ok = confirm(
      `Resize "${f.name}" to ${Math.round(width)} × ${Math.round(depth)} cm?\n\n` +
      `This updates the furniture master, so ALL ${placements} placement${placements === 1 ? '' : 's'} of ${f.name} (on every layout) resize too.`,
    )
    if (!ok) {
      setSetupItems(prev => prev.map(i => (i.id === id ? origin.item : i)))
      return
    }

    const oldWidth = f.width
    const oldDepth = f.depth
    const polygon = (f.shape ?? '').toUpperCase() === 'POLYGON'
    const scaledMasterVertices = polygon && f.vertices
      ? scaleVertices(f.vertices, oldWidth, oldDepth, width, depth)
      : null

    try {
      const r = await fetch(`/api/admin/furniture/${f.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          width,
          depth,
          shape: f.shape,
          ...(polygon ? { vertices: scaledMasterVertices ?? f.vertices } : {}),
        }),
      })
      if (!r.ok) throw new Error('resize failed')
      const body = await r.json().catch(() => ({}))
      const nextMaster: FurnitureView = body && typeof body.id === 'string' && body.id
        ? body as FurnitureView
        : { ...f, width, depth, ...(polygon ? { vertices: scaledMasterVertices } : {}) }
      setFurniture(prev => prev.map(x => (x.id === f.id ? nextMaster : x)))

      setSetupItems(prev => prev.map(i => {
        const belongs = (i.furnitureItemId ?? i.tableProfileId) === f.id
        if (!belongs) return i
        const isSelected = i.id === id
        // The selected item was live-scaled during the drag, so its vertices
        // are already at the new size. Re-scale from the pre-drag origin (never
        // from `i.vertices`) or the shape would double-scale on confirm.
        const fromW = isSelected ? origin.item.width : i.width
        const fromD = isSelected ? origin.item.depth : i.depth
        const shape = (i.shape ?? f.shape ?? 'RECTANGLE') as FurnitureShape
        let vertices = i.vertices ?? null
        if (polygon) {
          const sourceVerts = isSelected
            ? (origin.item.vertices ?? f.vertices ?? i.vertices ?? null)
            : (i.vertices ?? f.vertices ?? null)
          vertices = scaleVertices(sourceVerts, fromW, fromD, width, depth)
        }
        const geom = { shape, width, depth, vertices }
        const chairs = Array.isArray(i.chairs) ? redistributeChairs(geom, i.chairs) : i.chairs
        if (isSelected) {
          return { ...i, width, depth, shape: polygon ? f.shape : i.shape, vertices, chairs }
        }
        return {
          ...i,
          width,
          depth,
          shape: polygon ? f.shape : i.shape,
          vertices,
          chairs,
          x: clampToRoom(i.x, width, planDims.roomWidth),
          y: clampToRoom(i.y, depth, planDims.roomDepth),
        }
      }))
      setDirty(true)
      setLastAction('RESIZED')
      pushToast(`${f.name} RESIZED — EVERY PLACEMENT UPDATED`, 'success')
    } catch {
      setSetupItems(prev => prev.map(i => (i.id === id ? origin.item : i)))
      pushToast('COULD NOT RESIZE THE FURNITURE — TRY AGAIN.', 'error')
    }
  }

  // ── Polygon zone vertex edit ──────────────────────────────────────────────
  function handleZoneVertexMove(id: string, index: number, worldX: number, worldY: number) {
    const clampedX = Math.max(0, Math.min(planDims.roomWidth, worldX))
    const clampedY = Math.max(0, Math.min(planDims.roomDepth, worldY))
    setDirty(true)
    setZones(prev => prev.map(z => {
      if (z.id !== id) return z
      return moveZoneVertex(z, index, clampedX, clampedY, 0) ?? z
    }))
  }

  // ── Inline rename / table number override ─────────────────────────────────
  function commitSetupLabel(id: string, raw: string) {
    const item = setupItems.find(i => i.id === id)
    if (!item) return
    const text = raw.trim()
    const current = (item.assignedNumber ?? item.label ?? '').trim()
    if (text === current) return
    const f = furnitureFor(item)
    const label = text || f?.name || null
    pushHistory('RENAMED')
    setSetupItems(prev => prev.map(i => (
      i.id === id ? { ...i, assignedNumber: text || null, label } : i
    )))
  }

  // ── Duplicate / copy / paste / select-all ────────────────────────────────
  const TABLE_NUMBERS_TAKEN = (name: string) => `EVERY TABLE NUMBER FOR ${name} IS TAKEN ON THIS LAYOUT.`

  /** Return false (and toast) when the source needs more numbers than remain. */
  function hasFreeTableNumbers(source: SetupItemInput[], existing: SetupItemInput[]): boolean {
    const used = new Set(existing.map(i => i.assignedNumber).filter(Boolean) as string[])
    const need = new Map<string, number>()
    for (const item of source) {
      const f = furnitureFor(item)
      if (f && Array.isArray(f.tableNumbers) && f.tableNumbers.length > 0) {
        need.set(f.id, (need.get(f.id) ?? 0) + 1)
      }
    }
    for (const [fid, count] of need) {
      const f = furnitureById.get(fid)
      if (!f || !Array.isArray(f.tableNumbers)) continue
      const free = f.tableNumbers.map(String).filter(n => !used.has(n)).length
      if (free < count) {
        pushToast(TABLE_NUMBERS_TAKEN(f.name), 'error')
        return false
      }
    }
    return true
  }

  function nextNumberForClone(item: SetupItemInput, existing: SetupItemInput[]): string | null | undefined {
    const f = furnitureFor(item)
    if (f && Array.isArray(f.tableNumbers) && f.tableNumbers.length > 0) {
      return assignTableNumber(f.id, existing)
    }
    return undefined
  }

  function makeCloneGroupRemapper() {
    const groupMap = new Map<string, string>()
    return (old: string) => {
      let next = groupMap.get(old)
      if (!next) {
        next = `new_group_${nextIdCounter.current++}`
        groupMap.set(old, next)
      }
      return next
    }
  }

  function duplicateSetupSelected() {
    if (!activeSetupId || setupSelectedIds.length === 0) return
    const source = setupItems.filter(i => setupSelectedIds.includes(i.id))
    if (source.length === 0) return
    if (!hasFreeTableNumbers(source, setupItems)) return
    const clones = cloneSetupItems(source, setupItems, {
      makeId: () => `new_setup_${nextIdCounter.current++}`,
      offsetX: planDims.gridUnit,
      offsetY: planDims.gridUnit,
      roomWidth: planDims.roomWidth,
      roomDepth: planDims.roomDepth,
      nextNumber: nextNumberForClone,
      remapGroupId: makeCloneGroupRemapper(),
    })
    if (clones.length === 0) return
    pushHistory('DUPLICATED')
    setSetupItems(prev => [...prev, ...clones])
    setSetupSelectedIds(clones.map(c => c.id))
    setContextMenu(null)
  }

  function copySetupSelected() {
    if (!activeSetupId || setupSelectedIds.length === 0) return
    clipboardRef.current = selectedSetupItems(setupItems, setupSelectedIds)
    pasteCountRef.current = 0
  }

  function pasteSetupClipboard() {
    if (!activeSetupId || clipboardRef.current.length === 0) return
    const source = clipboardRef.current
    if (!hasFreeTableNumbers(source, setupItems)) return
    pasteCountRef.current += 1
    const offset = planDims.gridUnit * pasteCountRef.current
    const clones = cloneSetupItems(source, setupItems, {
      makeId: () => `new_setup_${nextIdCounter.current++}`,
      offsetX: offset,
      offsetY: offset,
      roomWidth: planDims.roomWidth,
      roomDepth: planDims.roomDepth,
      nextNumber: nextNumberForClone,
      remapGroupId: makeCloneGroupRemapper(),
    })
    if (clones.length === 0) return
    pushHistory('PASTED')
    setSetupItems(prev => [...prev, ...clones])
    setSetupSelectedIds(clones.map(c => c.id))
    setContextMenu(null)
  }

  function duplicateSelectedElements() {
    if (selectedIds.length === 0) return
    const source = elements.filter(e => e.id && selectedIds.includes(e.id))
    if (source.length === 0) return
    const offset = planDims.gridUnit
    pushHistory('DUPLICATED')
    const clones = source.map((el) => ({
      ...(JSON.parse(JSON.stringify(el)) as ElementData),
      id: `new_${nextIdCounter.current++}`,
      x: clampToRoom(el.x + offset, el.width, planDims.roomWidth),
      y: clampToRoom(el.y + offset, el.depth, planDims.roomDepth),
      _clientId: undefined,
    }))
    setElements(prev => [...prev, ...clones])
    setSelectedIds(clones.map(c => c.id!))
    setContextMenu(null)
  }

  function duplicateCurrentSelection() {
    if (activeSetupId) duplicateSetupSelected()
    else duplicateSelectedElements()
  }

  function selectAllCanvas() {
    if (activeSetupId) {
      setSetupSelectedIds(setupItems.map(i => i.id))
    } else {
      setSelectedIds(elements.map(e => e.id!).filter(Boolean))
    }
  }

  function deleteCurrentSelection() {
    if (activeSetupId && setupSelectedIds.length > 0) { deleteSetupSelected(); return }
    if (selectedIds.length > 0) { deleteSelected(); return }
    if (zoneDrawing && selectedZoneId) {
      pushHistory('DELETED')
      setZones(prev => prev.filter(z => z.id !== selectedZoneId))
      setSelectedZoneId(null)
    }
  }

  function rotateCurrentSelection90() {
    setContextMenu(null)
    if (activeSetupId && setupSelectedIds.length > 0) {
      const anchor = setupSelectedIds[0]
      handleSetupSelectionRotate(anchor, 90)
      return
    }
    if (!activeSetupId && selectedIds.length > 0) {
      pushHistory('ROTATED')
      const ids = new Set(selectedIds)
      setElements(prev => prev.map(el => (
        ids.has(el.id!) ? { ...el, rotation: ((el.rotation ?? 0) + 90) % 360 } : el
      )))
    }
  }

  const [rebuildKey, setRebuildKey] = useState(0)
  const [editRoomW, setEditRoomW] = useState(plan.roomWidth.toString())
  const [editRoomD, setEditRoomD] = useState(plan.roomDepth.toString())
  const [editGridUnit, setEditGridUnit] = useState(plan.gridUnit.toString())

  useEffect(() => {
    const load = async () => {
      try {
        const r = await fetch(`/api/admin/floorplan/${plan.id}`)
        let loadedElements: any[] = []
        if (r.ok) {
          const data = await r.json()
          if (data.elements) {
            loadedElements = data.elements
            setElements(loadedElements.map((el: any) => ({
              ...el,
              labelVisible: el.labelVisible ?? true,
              sortOrder: el.sortOrder ?? 0,
              isActive: el.isActive ?? true,
              chairCount: el.chairCount ?? 0,
            })))
            nextIdCounter.current = (data.elements.length || 0) + 1
          }
          if (data.zones) setZones(data.zones)
          if (typeof data.roomWidth === 'number' && typeof data.roomDepth === 'number') {
            const nextDims = {
              roomWidth: data.roomWidth,
              roomDepth: data.roomDepth,
              gridUnit: typeof data.gridUnit === 'number' ? data.gridUnit : plan.gridUnit,
            }
            setPlanDims(nextDims)
            setEditRoomW(String(nextDims.roomWidth))
            setEditRoomD(String(nextDims.roomDepth))
            setEditGridUnit(String(nextDims.gridUnit))
          }
          setUnderlay(normaliseUnderlay({
            imageUrl: data.backgroundImageUrl ?? null,
            opacity: data.backgroundOpacity,
            offsetX: data.backgroundOffsetX,
            offsetY: data.backgroundOffsetY,
            scale: data.backgroundScale,
          }))
          setScaleInput(String(normaliseUnderlay({ scale: data.backgroundScale }).scale))
          if (data.backgroundImageUrl) setUnderlayVisible(true)
        }
      } catch (e) {
        console.error('FloorPlanEditor load error:', e)
      }
      // Background loads for setup layer
      fetch(`/api/admin/floorplan/${plan.id}/setups`).then(r => { if (r.ok) r.json().then((d: any[]) => setSetups(d)) }).catch(() => {})
      fetch('/api/admin/furniture').then(r => { if (r.ok) r.json().then((d: FurnitureView[]) => setFurniture(d)) }).catch(() => {})
      fetch(`/api/admin/floorplan/${plan.id}/section-boundaries`).then(r => { if (r.ok) r.json().then((d: any[]) => setSectionBoundaries(d)) }).catch(() => {})
      fetch('/api/admin/inventory').then(r => { if (r.ok) r.json().then((d: any[]) => setAllInventoryItems(d)) }).catch(() => {})
      setLoading(false)
    }
    load()
  }, [plan.id])

  // ResizeObserver triggers rebuild via rebuildKey
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setRebuildKey((k) => k + 1))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Window-level shortcuts: the root tabIndex div only has focus after a click,
  // so a window listener is what makes Ctrl+A/D/C/V/G/Z work from anywhere.
  useEffect(() => {
    const onKeyDown = (ev: KeyboardEvent) => keyHandlerRef.current(ev)
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const selected = elements.find((e) => selectedIds.includes(e.id!)) ?? null

  const sectionMap = new Map(sections.map((s) => [s.id, s]))

  function updateElement(id: string, patch: Partial<ElementData>) {
    setDirty(true)
    setElements((prev) => prev.map((e) => e.id === id ? { ...e, ...patch } : e))
  }

  function deleteSelected() {
    if (selectedIds.length === 0) return
    pushHistory()
    const idSet = new Set(selectedIds)
    setElements((prev) => prev.filter((e) => !idSet.has(e.id!)))
    setSelectedIds([])
  }

  /**
   * Fine placement without mouse precision: arrow keys nudge the selection by
   * one grid unit (Shift = 1 cm). Typing in a dimension field is never hijacked.
   */
  function nudgeSelection(direction: 'up' | 'down' | 'left' | 'right', shift: boolean) {
    const step = nudgeStep(shift, planDims.gridUnit)
    const delta = nudgeDelta(direction, step)

    if (setupSelectedIds.length > 0) {
      pushHistory('NUDGED')
      const ids = new Set(expandSelectionWithGroups(setupSelectedIds))
      setSetupItems((prev) => {
        const moving = prev.filter(item => ids.has(item.id)).map(item => ({
          x: item.x, y: item.y, width: item.width, depth: item.depth, rotation: item.rotation ?? 0,
        }))
        const d = clampDragDelta(moving, delta.x, delta.y, planDims.roomWidth, planDims.roomDepth)
        return prev.map((item) => {
          if (!ids.has(item.id)) return item
          return { ...item, x: item.x + d.x, y: item.y + d.y }
        })
      })
      return
    }

    if (selectedIds.length > 0) {
      pushHistory('NUDGED')
      const ids = new Set(selectedIds)
      setElements((prev) => prev.map((el) => {
        if (!ids.has(el.id!)) return el
        return {
          ...el,
          x: clampToRoom(el.x + delta.x, el.width, planDims.roomWidth),
          y: clampToRoom(el.y + delta.y, el.depth, planDims.roomDepth),
        }
      }))
      return
    }

    if (zoneDrawing && selectedZoneId) {
      pushHistory('NUDGED')
      setZones((prev) => prev.map((z) => z.id === selectedZoneId
        ? {
            ...z,
            x: clampToRoom(z.x + delta.x, z.width, planDims.roomWidth),
            y: clampToRoom(z.y + delta.y, z.height, planDims.roomDepth),
          }
        : z))
    }
  }

  function handleKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      // Inline rename / panel inputs own their Escape.
      if (isTypingTarget(e.target)) return
      if (armedFurnitureId) {
        e.preventDefault()
        setArmedFurnitureId(null)
        return
      }
      if (calibrationOpen) {
        e.preventDefault()
        setCalibrationOpen(false)
        setCalibrationPoints([])
        setCalibrationError('')
        return
      }
      if (contextMenu) {
        e.preventDefault()
        setContextMenu(null)
        return
      }
      if (renamingSetupId) {
        e.preventDefault()
        setRenamingSetupId(null)
        return
      }
      const hadSelection = setupSelectedIds.length > 0 || selectedIds.length > 0 || selectedZoneId !== null
      if (hadSelection) {
        e.preventDefault()
        setSetupSelectedIds([])
        setSelectedIds([])
        setSelectedZoneId(null)
      }
      return
    }
    // Arrow keys, Delete, undo and editing shortcuts belong to a text field while typing.
    if (isTypingTarget(e.target)) return
    const direction = nudgeDirectionForKey(e.key)
    if (direction) {
      e.preventDefault()
      nudgeSelection(direction, e.shiftKey)
      return
    }
    if (e.key === 'Delete') {
      const hasTarget = setupSelectedIds.length > 0 || selectedIds.length > 0 || (zoneDrawing && selectedZoneId)
      if (hasTarget) {
        e.preventDefault()
        deleteCurrentSelection()
      }
      return
    }
    if (e.ctrlKey || e.metaKey) {
      const key = e.key.toLowerCase()
      if (key === 'z') {
        e.preventDefault()
        if (e.shiftKey) redo()
        else undo()
        return
      }
      if (key === 'y') {
        e.preventDefault()
        redo()
        return
      }
      if (key === 'a') {
        e.preventDefault()
        selectAllCanvas()
        return
      }
      if (key === 'd') {
        e.preventDefault()
        duplicateCurrentSelection()
        return
      }
      if (!activeSetupId) return
      if (key === 'c') {
        e.preventDefault()
        copySetupSelected()
      } else if (key === 'v') {
        e.preventDefault()
        pasteSetupClipboard()
      } else if (key === 'g') {
        e.preventDefault()
        if (e.shiftKey) handleUngroup()
        else handleGroup()
      }
    }
  }
  keyHandlerRef.current = handleKeyDown

  async function handleSave() {
    // Check for overlapping section zones
    for (let i = 0; i < zones.length; i++) {
      for (let j = i + 1; j < zones.length; j++) {
        const a = zones[i]; const b = zones[j]
        if (a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y) {
          pushToast(`ZONES "${sectionMap.get(a.sectionId)?.name ?? '?'}" AND "${sectionMap.get(b.sectionId)?.name ?? '?'}" OVERLAP`, 'error')
          setSaving(false); return
        }
      }
    }
    setSaving(true)
    /** Temp client id → real DB id for every entity saved in this SAVE. */
    const savedIds = new Map<string, string>()
    const saveElements = elements.map((el) => {
      const isNew = el.id?.startsWith('new_')
      const clientId = el._clientId ?? el.id ?? ''
      return { ...el, _clientId: clientId, id: isNew ? undefined : el.id }
    })
    const r = await fetch(`/api/admin/floorplan/${plan.id}/elements`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        elements: saveElements,
        zones: zones.length > 0 ? zones : undefined,
      }),
    })
    if (!r.ok) {
      setSaving(false)
      pushToast('COULD NOT SAVE THE PLAN — TRY AGAIN.', 'error')
      return
    }
    if (r.ok) {
      const res = await r.json()
      const saved: { id: string; _clientId: string }[] = res.saved ?? []
      const clientToReal = new Map(saved.map((s) => [s._clientId, s.id]))
      clientToReal.forEach((realId, clientId) => savedIds.set(clientId, realId))
      setElements((prev) =>
        prev.map((el) => {
          const realId = clientToReal.get(el._clientId ?? el.id!)
          if (realId && realId !== el.id) return { ...el, id: realId, _clientId: undefined }
          return { ...el, _clientId: undefined }
        })
      )
    }
    // Save setup items (always when a setup is active, so deletions persist)
    let failed = false
    let groupFailed = false
    if (activeSetupId) {
      try {
        // Collect temp groups (client-side joins not yet materialised as TableGroup rows)
        const tempGroups = new Map<string, string[]>()
        for (const i of setupItems) {
          if (i.tableGroupId?.startsWith('new_group_')) {
            if (!tempGroups.has(i.tableGroupId)) tempGroups.set(i.tableGroupId, [])
            tempGroups.get(i.tableGroupId)!.push(i.id)
          }
        }
        const saveItems = setupItems.map(i => ({
          ...i,
          id: i.id.startsWith('new_setup_') ? undefined : i.id,
          _clientId: i.id,
          furnitureItemId: i.furnitureItemId ?? null,
          chairs: chairsOf(i),
          assignedNumber: i.assignedNumber ?? null,
          label: i.assignedNumber ?? i.label ?? undefined,
          sectionId: i.sectionId ?? null,
          // Temp group ids aren't real FKs yet — save null, then create the group below
          tableGroupId: i.tableGroupId?.startsWith('new_group_') ? null : (i.tableGroupId ?? null),
        }))
        const r = await fetch(`/api/admin/floorplan/${plan.id}/setups/${activeSetupId}/items`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ items: saveItems }),
        })
        if (r.ok) {
          const res = await r.json()
          const clientToReal = new Map<string, string>((res.saved ?? []).map((s: any) => [s._clientId, s.id]))
          // Materialise real TableGroups for temp groups now that items have real ids
          const tempToRealGroup = new Map<string, string>()
          const failedTempGroups = new Set<string>()
          for (const [tempId, memberClientIds] of tempGroups) {
            const realIds = memberClientIds.map(cid => clientToReal.get(cid)).filter((v): v is string => !!v)
            if (realIds.length >= 2) {
              const gr = await fetch(`/api/admin/floorplan/${plan.id}/setups/${activeSetupId}/groups`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name: null, itemIds: realIds }),
              })
              if (gr.ok) {
                const g = await gr.json()
                tempToRealGroup.set(tempId, g.id)
              } else {
                // Keep the temp id in local state so the next SAVE retries
                // instead of silently dropping the membership.
                failedTempGroups.add(tempId)
              }
            }
          }
          if (failedTempGroups.size > 0) groupFailed = true

          const resolveGroupId = (raw: string | null | undefined): string | null => {
            if (!raw) return null
            if (tempToRealGroup.has(raw)) return tempToRealGroup.get(raw)!
            if (raw.startsWith('new_group_')) return failedTempGroups.has(raw) ? raw : null
            return raw
          }

          // Soft-delete any setup group left with zero live members after an
          // ungroup / delete / merge. Only groups loaded for this setup count.
          const liveGroupIds = new Set<string>()
          for (const i of setupItems) {
            const gid = resolveGroupId(i.tableGroupId)
            if (gid && !gid.startsWith('new_group_')) liveGroupIds.add(gid)
          }
          for (const gid of existingGroupIdsRef.current) {
            if (liveGroupIds.has(gid)) continue
            await fetch(`/api/admin/floorplan/${plan.id}/setups/${activeSetupId}/groups/${gid}`, {
              method: 'DELETE',
            })
          }
          existingGroupIdsRef.current = [...liveGroupIds]

          // Remember every temp→real id so history snapshots can be remapped
          // instead of clearing the undo stack on SAVE.
          clientToReal.forEach((realId, clientId) => savedIds.set(clientId, realId))
          tempToRealGroup.forEach((realId, tempId) => savedIds.set(tempId, realId))

          setSetupItems(prev => prev.map(i => {
            const realId = clientToReal.get(i.id) ?? i.id
            return { ...i, id: realId, tableGroupId: resolveGroupId(i.tableGroupId) }
          }))
        } else {
          failed = true
        }
      } catch {
        failed = true
      }
    }
    // Persist the reference-image settings (and any calibration offsets) in the
    // same commit as the layout.
    let underlayFailed = false
    if (underlayDirty) {
      try {
        const ur = await fetch(`/api/admin/floorplan/${plan.id}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            roomWidth: planDims.roomWidth,
            roomDepth: planDims.roomDepth,
            gridUnit: planDims.gridUnit,
            backgroundImageUrl: underlay.imageUrl,
            backgroundOpacity: underlay.opacity,
            backgroundOffsetX: underlay.offsetX,
            backgroundOffsetY: underlay.offsetY,
            backgroundScale: underlay.scale,
          }),
        })
        if (ur.ok) setUnderlayDirty(false)
        else underlayFailed = true
      } catch {
        underlayFailed = true
      }
    }
    setSaving(false)
    if (underlayFailed) {
      pushToast('COULD NOT SAVE THE IMAGE SETTINGS - TRY AGAIN.', 'error')
      return
    }
    if (failed) {
      pushToast('COULD NOT SAVE THE LAYOUT ITEMS — TRY AGAIN.', 'error')
      return
    }
    if (groupFailed) {
      pushToast('SOME GROUPS COULD NOT BE JOINED — SAVE AGAIN TO RETRY.', 'error')
      return
    }
    // SAVE keeps the undo stack (#635): temp client ids in every past/future
    // snapshot are rewritten to the real DB ids just saved, so undo/redo after
    // SAVE works without resurrecting `new_*`/`new_setup_*` ids.
    remapHistoryIds(historyRef.current, savedIds)
    setDirty(false)
    setLastAction('')
    pushToast('PLAN SAVED', 'success')
  }

  const summary = showSummary ? computeSectionSummary(elements, sections) : null

  // Merged-group outlines + redistributed chairs (shared with the worker view).
  // Single-member groups fall back to normal per-item chairs, so they are skipped.
  const setupGroupRenders = useMemo(() => {
    if (!activeSetupId) return []
    const groups = new Map<string, SetupItemInput[]>()
    for (const i of setupItems) {
      if (!i.tableGroupId) continue
      if (!groups.has(i.tableGroupId)) groups.set(i.tableGroupId, [])
      groups.get(i.tableGroupId)!.push(i)
    }
    const out: {
      id: string
      outline: [number, number][][]
      chairs: { x: number; y: number; rotation: number }[]
      chairWidth: number
      chairDepth: number
    }[] = []
    for (const [gid, members] of groups) {
      if (members.length < 2) continue
      const f = furnitureFor(members[0])
      const chairItem = f?.chairItemId ? furnitureById.get(f.chairItemId) : undefined
      const tables = members.map(m => ({
        x: m.x, y: m.y, width: m.width, depth: m.depth, rotation: m.rotation ?? 0,
        shape: m.shape ?? f?.shape ?? null,
        vertices: m.vertices ?? f?.vertices ?? null,
      }))
      const res = computeGroupRender(
        tables,
        f
          ? {
              chairCount: f.defaultChairCount,
              seatingDensity: f.seatingDensity,
              width: f.width,
              depth: f.depth,
              maxHeadChairs: f.maxHeadChairs,
            }
          : null,
      )
      out.push({
        id: gid,
        outline: res.outline,
        chairs: res.chairs.map(p => ({ x: p.x, y: p.y, rotation: p.rotation })),
        chairWidth: chairItem?.width ?? 45,
        chairDepth: chairItem?.depth ?? 45,
      })
    }
    return out
  }, [activeSetupId, setupItems, furnitureById])

  const profilesForCalc = useMemo(() => {
    return new Map<string, TableProfileWithBom>(
      furniture.map((f) => [f.id, {
        id: f.id, name: f.name, chairCount: f.defaultChairCount,
        seatingDensity: f.seatingDensity, width: f.width, depth: f.depth, maxHeadChairs: f.maxHeadChairs,
        bomItems: f.bomItems,
      }])
    )
  }, [furniture])

  // Live inventory totals for the active layout (#634): every required BOM line
  // with required/available/shortage, derived from the same tally as shortages.
  const inventoryForCalc = useMemo(() => {
    return new Map<string, InventoryStock>(
      allInventoryItems.map((i: any) => [i.id, {
        itemId: i.id,
        name: i.name ?? i.id,
        available: i.totalQty ?? 0,
        unit: i.unit ?? null,
      }]),
    )
  }, [allInventoryItems])

  const setupTotals = useMemo(() => {
    if (!activeSetupId) return null
    return computeSetupItemTotals(setupItems, profilesForCalc, inventoryForCalc)
  }, [activeSetupId, setupItems, profilesForCalc, inventoryForCalc])

  // Live per-section totals keyed by sectionId (for the zone badges + summary)
  const zoneTotals = useMemo(() => {
    if (!activeSetupId) return {}
    const zoneRects = zones.map(z => ({ sectionId: z.sectionId, x: z.x, y: z.y, width: z.width, height: z.height }))
    const totals = computeSetupSectionTotals(setupItems, zoneRects, profilesForCalc)
    const map: Record<string, { tables: number; seats: number }> = {}
    for (const t of totals) if (t.sectionId) map[t.sectionId] = { tables: t.tables, seats: t.seats }
    return map
  }, [activeSetupId, setupItems, zones, profilesForCalc])

  const activeSetup = setups.find(s => s.id === activeSetupId) ?? null

  const setupGrand = useMemo(() => {
    if (!activeSetupId) return { tables: 0, seats: 0 }
    const zoneRects = zones.map(z => ({ sectionId: z.sectionId, x: z.x, y: z.y, width: z.width, height: z.height }))
    const totals = computeSetupSectionTotals(setupItems, zoneRects, profilesForCalc)
    return totals.reduce((acc, t) => ({ tables: acc.tables + t.tables, seats: acc.seats + t.seats }), { tables: 0, seats: 0 })
  }, [activeSetupId, setupItems, zones, profilesForCalc])

  /**
   * Flatten placements into what the canvas draws (memoised so wheel-zoom
   * state updates do not rebuild the Pixi scene). Geometry and chair
   * dimensions are resolved here so the renderer never has to look anything up
   * mid-draw, and chairs fall back to the furniture's default layout.
   */
  const canvasSetupItems = useMemo(() => {
    const mapItem = (i: SetupItemInput) => {
      const key = i.furnitureItemId ?? i.tableProfileId
      const f = key ? furnitureById.get(key) : undefined
      const chairItem = f?.chairItemId ? furnitureById.get(f.chairItemId) : undefined
      const chairs = Array.isArray(i.chairs)
        ? i.chairs
        : f
          ? defaultChairSlots(
              { shape: (f.shape as FurnitureShape) ?? 'RECTANGLE', width: f.width, depth: f.depth, vertices: f.vertices },
              {
                seatingDensity: f.seatingDensity,
                maxHeadChairs: f.maxHeadChairs,
                capacity: f.defaultChairCount || undefined,
              },
            )
          : []
      return {
        ...i,
        shape: i.shape ?? f?.shape ?? 'RECTANGLE',
        vertices: i.vertices ?? f?.vertices ?? null,
        colour: f?.colour ?? '#e6c347',
        chairCount: f?.defaultChairCount ?? 0,
        chairs,
        chairWidth: chairItem?.width ?? 45,
        chairDepth: chairItem?.depth ?? 45,
      }
    }
    if (activeSetupId) return setupItems.map(mapItem)
    if (ghostItems.length > 0) return ghostItems.map(mapItem)
    return undefined
  }, [activeSetupId, setupItems, ghostItems, furnitureById])

  const sectionColours = useMemo(
    () => new Map(sections.filter((s) => s.colour).map((s) => [s.id, s.colour!])),
    [sections],
  )
  const sectionNames = useMemo(
    () => new Map(sections.map((s) => [s.id, s.name])),
    [sections],
  )

  const canvasHasSelection = activeSetupId
    ? setupSelectedIds.length > 0
    : selectedIds.length > 0 || Boolean(selectedZoneId)

  function applyCanvasView(next: { zoom: number; panX: number; panY: number }) {
    const vs = viewRef.current
    vs.zoom = next.zoom
    vs.panX = next.panX
    vs.panY = next.panY
    setZoomLevel(next.zoom)
    setViewVersion((v) => v + 1)
  }

  function handleCanvasZoom(z: number) {
    const el = containerRef.current
    const next = zoomAroundCenter(viewRef.current, z, el?.clientWidth ?? 0, el?.clientHeight ?? 0)
    applyCanvasView(next)
  }

  function handleZoomToFit() {
    applyCanvasView(fitView())
  }

  function handleZoomToSelection() {
    const el = containerRef.current
    const w = el?.clientWidth ?? 0
    const h = el?.clientHeight ?? 0
    if (!w || !h) return
    let bounds = null
    if (activeSetupId && setupSelectedIds.length > 0) {
      const ids = new Set(expandSelectionWithGroups(setupSelectedIds))
      bounds = placementsBounds(setupItems.filter(i => ids.has(i.id)).map(i => ({
        x: i.x, y: i.y, width: i.width, depth: i.depth, rotation: i.rotation ?? 0,
      })))
    } else if (!activeSetupId && selectedIds.length > 0) {
      bounds = placementsBounds(elements.filter(e => e.id && selectedIds.includes(e.id)).map(e => ({
        x: e.x, y: e.y, width: e.width, depth: e.depth, rotation: e.rotation ?? 0,
      })))
    } else if (!activeSetupId && selectedZoneId) {
      const z = zones.find(x => x.id === selectedZoneId)
      if (z) bounds = { x: z.x, y: z.y, width: z.width, height: z.height }
    }
    if (!bounds) return
    const next = zoomToBounds(viewRef.current, bounds, w, h, 60)
    if (next) applyCanvasView(next)
  }

  function handleCursorMove(pos: { x: number; y: number } | null) {
    if (!pos) {
      setCursor((prev) => (prev === null ? prev : null))
      return
    }
    const x = Math.round(pos.x)
    const y = Math.round(pos.y)
    setCursor((prev) => (prev && prev.x === x && prev.y === y ? prev : { x, y }))
  }

  function handleCanvasContextMenu(info: { kind: 'setup' | 'element'; id: string; clientX: number; clientY: number }) {
    if (info.kind === 'setup') {
      setSetupSelectedIds((prev) => (prev.includes(info.id) ? prev : [info.id]))
      setSelectedIds([])
    } else {
      setSelectedIds((prev) => (prev.includes(info.id) ? prev : [info.id]))
      setSetupSelectedIds([])
    }
    setRenamingSetupId(null)
    setContextMenu({ kind: info.kind, id: info.id, x: info.clientX, y: info.clientY })
  }

  function handleSetupItemDoubleClick(id: string) {
    setContextMenu(null)
    setSetupSelectedIds([id])
    setRenamingSetupId(id)
  }

  function sectionForPoint(cx: number, cy: number): string | null {
    for (const z of zones) {
      if (cx >= z.x && cx <= z.x + z.width && cy >= z.y && cy <= z.y + z.height) return z.sectionId
    }
    return null
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  const renamingItem = renamingSetupId ? setupItems.find((i) => i.id === renamingSetupId) : null
  const renamePos = renamingItem
    ? worldToScreen(
        viewRef.current,
        renamingItem.x + renamingItem.width / 2,
        renamingItem.y + renamingItem.depth / 2,
      )
    : null

  return (
    <div tabIndex={0} className="flex flex-col h-full outline-none">
      <ToastContainer />
      <RoomSetupModal
        isOpen={setupModalOpen}
        title={editingSetupId ? 'EDIT ROOM SETUP' : 'NEW ROOM SETUP'}
        value={setupDraft}
        onChange={setSetupDraft}
        onClose={() => setSetupModalOpen(false)}
        onSave={saveSetupModal}
        saving={setupSaving}
        error={setupError}
      />
      <InUseBlockersModal
        open={!!deleteBlocked}
        title="LAYOUT IS STILL IN USE"
        name={deleteBlocked?.name ?? ''}
        summary={deleteBlocked ? summariseFloorPlanBlockers(deleteBlocked.blockers, 'layout') : ''}
        blockers={deleteBlocked?.blockers ?? []}
        onClose={() => setDeleteBlocked(null)}
      />
      <FloorplanCalibrationPanel
        isOpen={calibrationOpen}
        points={calibrationPoints}
        distance={calibrationDistance}
        imageSize={bgImageSize}
        error={calibrationError}
        onDistanceChange={setCalibrationDistance}
        onReset={() => { setCalibrationPoints([]); setCalibrationError('') }}
        onApply={applyCalibration}
        onCancel={() => { setCalibrationOpen(false); setCalibrationPoints([]); setCalibrationError('') }}
      />
      {/* ── TOP BAR ── */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-grey-mid bg-black">
        <div className="flex items-center gap-3">
          <button onClick={onBack} className="font-mono text-xs uppercase text-grey-light hover:text-white">← BACK</button>
          <h1 className="font-mono text-sm font-bold uppercase tracking-widest text-white">{plan.name}</h1>
          <div className="flex items-center gap-1">
            <input type="number" step="10" value={editRoomW} onChange={(e) => setEditRoomW(e.target.value)}
              className="w-14 bg-grey-dark border border-grey-mid text-white font-mono text-xs px-1 py-0.5 text-center outline-none focus:border-white" />
            <span className="font-mono text-xs text-grey-light">×</span>
            <input type="number" step="10" value={editRoomD} onChange={(e) => setEditRoomD(e.target.value)}
              className="w-14 bg-grey-dark border border-grey-mid text-white font-mono text-xs px-1 py-0.5 text-center outline-none focus:border-white" />
            <span className="font-mono text-xs text-grey-light">cm ·</span>
            <input type="number" step="10" value={editGridUnit} onChange={(e) => setEditGridUnit(e.target.value)}
              className="w-14 bg-grey-dark border border-grey-mid text-white font-mono text-xs px-1 py-0.5 text-center outline-none focus:border-white" />
            <span className="font-mono text-xs text-grey-light">cm grid</span>
            <button onClick={async () => {
              const nextDims = {
                roomWidth: parseFloat(editRoomW) || planDims.roomWidth,
                roomDepth: parseFloat(editRoomD) || planDims.roomDepth,
                gridUnit: parseFloat(editGridUnit) || planDims.gridUnit,
              }
              const r = await fetch(`/api/admin/floorplan/${plan.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(nextDims),
              })
              if (r.ok) {
                // The canvas reads local dimensions, so APPLY is visible at once.
                setPlanDims(nextDims)
                setRebuildKey((k) => k + 1)
              }
            }}
              className="font-mono text-xs text-success hover:text-white uppercase px-1 py-0.5 border border-success">
              APPLY
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`font-mono text-xs uppercase tracking-wider ${dirty ? 'text-warning' : 'text-success'}`}
            data-testid="save-state"
          >
            {dirty ? `UNSAVED${lastAction ? ` · ${lastAction}` : ''}` : 'SAVED'}
          </span>
          <Button onClick={handleSave} loading={saving} size="sm">SAVE</Button>
          <button onClick={undo} className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-2 py-1">↶</button>
          <button onClick={redo} className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-2 py-1">↷</button>
        </div>
      </div>

      {/* ── LAYER TOGGLE ── */}
      <div className="flex items-center justify-between px-4 py-1.5 border-b border-grey-mid bg-grey-dark">
        <div className="flex items-center">
          <button onClick={() => handleSetupChange(null)}
            className={`font-mono text-xs uppercase px-3 py-1 border-l border-t border-b ${!activeSetupId ? 'border-white text-white bg-grey-mid' : 'border-grey-mid text-grey-light hover:border-white'}`}>
            BASE PLAN
          </button>
          <button onClick={() => {
            // Always land on the default layout — the everyday arrangement — so
            // the button never dumps you into somebody's wedding setup.
            if (!activeSetupId) handleSetupChange((setups.find(s => s.isDefault) ?? setups[0])?.id ?? null)
          }}
            className={`font-mono text-xs uppercase px-3 py-1 border ${activeSetupId ? 'border-white text-white bg-grey-mid' : 'border-grey-mid text-grey-light hover:border-white'}`}>
            TABLE LAYOUT
          </button>
          {activeSetupId && setups.length > 0 && (
            <div className="flex items-center ml-3 gap-1">
              <select
                value={activeSetupId}
                onChange={(e) => handleSetupChange(e.target.value || null)}
                className="bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1 outline-none"
              >
                {setups.map(s => (
                  <option key={s.id} value={s.id}>
                    {s.isDefault ? `★ ${roomSetupLabel(s)} (DEFAULT)` : roomSetupLabel(s)}
                  </option>
                ))}
              </select>
              <button onClick={openEditSetup}
                className="font-mono text-xs text-grey-light hover:text-white uppercase px-1.5 py-0.5 border border-grey-mid">
                EDIT SETUP
              </button>
              <button onClick={openNewSetup}
                className="font-mono text-xs text-grey-light hover:text-white uppercase px-1.5 py-0.5 border border-grey-mid">
                + NEW SETUP
              </button>
              {/* The default layout is what the room reverts to between events,
                  so it is editable but never removable. */}
              {!activeSetup?.isDefault && (
                <button onClick={handleDeleteSetup}
                  className="font-mono text-xs text-danger hover:text-white uppercase px-1.5 py-0.5 border border-red-800/50">
                  DELETE
                </button>
              )}
            </div>
          )}
        </div>
        {activeSetup && (
          <div className="flex items-center gap-2 min-w-0">
            {activeSetup?.isDefault && (
              <span className="font-mono text-xs uppercase text-grey-light tracking-wider">
                EVERYDAY LAYOUT
              </span>
            )}
            <span className="font-mono text-xs uppercase text-white tracking-wider truncate">
              {roomSetupLabel(activeSetup)}
            </span>
            {(activeSetup.imageUrls ?? []).slice(0, 4).map((url) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={url} src={url} alt="" className="h-7 w-7 object-cover border border-grey-mid" />
            ))}
          </div>
        )}
        {activeSetupId && (
          <span className="font-mono text-xs uppercase text-success tracking-wider">
            {setupGrand.tables} TBL · {setupGrand.seats} PAX
          </span>
        )}
      </div>

      {/* ── CONTEXT TOOLBAR ── */}
      <div className="flex items-center gap-2 px-4 py-1.5 border-b border-grey-mid bg-black flex-wrap">
        <label className="flex items-center gap-1 font-mono text-xs text-grey-light cursor-pointer select-none"
          title="Snap a released item to the grid and flush to a neighbour. Hold Alt while dragging to ignore it. Snap never joins on its own - use GROUP or hold Shift on drop.">
          <input type="checkbox" checked={snapEnabled} onChange={() => setSnapEnabled(!snapEnabled)} className="accent-white" />
          GRID
        </label>
        <label className="flex items-center gap-1 font-mono text-xs text-grey-light cursor-pointer select-none"
          title="Rotation handle snaps in 45° steps instead of 15° (still gated by GRID).">
          <input type="checkbox" checked={snap45Enabled} onChange={() => setSnap45Enabled(!snap45Enabled)} className="accent-white" />
          45°
        </label>
        {activeSetupId ? (
          <>
            {setupSelectedIds.length >= 2 && (
              <button onClick={handleGroup}
                className="font-mono text-xs uppercase px-2 py-1 border border-grey-mid text-grey-light hover:border-white">
                GROUP
              </button>
            )}
            {setupSelectedIds.some(id => setupItems.find(i => i.id === id)?.tableGroupId) && (
              <button onClick={handleUngroup}
                className="font-mono text-xs uppercase px-2 py-1 border border-red-800/50 text-danger hover:border-red-700">
                UNGROUP
              </button>
            )}
            {setupSelectedIds.length >= 2 && (
              <button onClick={duplicateSetupSelected}
                title="Duplicate selection (Ctrl/Cmd+D)"
                className="font-mono text-xs uppercase px-2 py-1 border border-grey-mid text-grey-light hover:border-white">
                DUPLICATE
              </button>
            )}
            <span className="font-mono text-xs text-grey-light ml-1">BASE PLAN LOCKED</span>
          </>
        ) : (
          <>
            <button onClick={() => {
              if (zoneDrawing) { setZoneDrawing(false); setZoneDrawStart(null); setZoneDrawRect(null); setSelectedZoneId(null) }
              else { setZoneDrawing(true); setZonePolyMode(false); setZonePolyPoints([]); setSelectedZoneId(null) }
            }}
              className={`font-mono text-xs uppercase px-2 py-1 border ${zoneDrawing && !zonePolyMode ? 'border-accent text-accent bg-accent/10' : 'border-grey-mid text-grey-light'} hover:border-accent transition-colors`}>
              SECTIONS {zoneDrawing && !zonePolyMode ? '· ON' : ''}
            </button>
            <button onClick={() => {
              if (zonePolyMode) { setZonePolyMode(false); setZonePolyPoints([]); setZoneDrawing(false); setSelectedZoneId(null) }
              else { setZonePolyMode(true); setZoneDrawing(false); setZonePolyPoints([]); setSelectedZoneId(null) }
            }}
              className={`font-mono text-xs uppercase px-2 py-1 border ${zonePolyMode ? 'border-accent text-accent bg-accent/10' : 'border-grey-mid text-grey-light'} hover:border-accent transition-colors`}>
              POLYGON {zonePolyMode ? '· ON' : ''}
            </button>
            <button onClick={() => {
              if (wallDrawing) { setWallDrawing(false); setWallPoints([]) }
              else { setWallDrawing(true); setZoneDrawing(false); setSelectedZoneId(null) }
            }}
              className={`font-mono text-xs uppercase px-2 py-1 border ${wallDrawing ? 'border-accent text-accent bg-accent/10' : 'border-grey-mid text-grey-light'} hover:border-accent transition-colors`}>
              WALLS {wallDrawing ? '· ON' : ''}
            </button>
            <button onClick={() => setShowSummary(!showSummary)}
              className={`font-mono text-xs uppercase px-2 py-1 border ${showSummary ? 'border-success text-success' : 'border-grey-mid text-grey-light hover:border-success'}`}>
              SUMMARY
            </button>
          </>
        )}
        <span className="flex-1" />
        <div className="flex items-center gap-1">
          <span className="font-mono text-xs text-grey-light">TEXT</span>
          <input type="range" min="0.5" max="3" step="0.1" value={textScale} onChange={(e) => setTextScale(parseFloat(e.target.value))}
            className="w-16 accent-white" />
          <span className="font-mono text-xs text-grey-light w-5">{textScale.toFixed(1)}×</span>
        </div>
        <FloorplanToolbar
          zoom={zoomLevel}
          onZoomChange={handleCanvasZoom}
          showDimensions={showDimensions}
          onShowDimensionsChange={setShowDimensions}
          onZoomToFit={handleZoomToFit}
          onZoomToSelection={handleZoomToSelection}
          canZoomToSelection={canvasHasSelection}
          panMode={panMode}
          onPanModeChange={setPanMode}
        />
      </div>

      <div className="flex flex-1 min-h-0">
        <div className="relative flex-1 min-w-0">
        <div
          ref={containerRef}
          className="absolute inset-0 overflow-hidden bg-black"
          onContextMenu={(e) => e.preventDefault()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            const type = e.dataTransfer.getData('text/plain')
            if (!type.startsWith(FURNITURE_DRAG_PREFIX)) return
            const rect = containerRef.current!.getBoundingClientRect()
            // Same conversion as every other pointer path (pan included).
            const p = screenToWorld(viewRef.current, e.clientX - rect.left, e.clientY - rect.top)
            placeFurniture(type.slice(FURNITURE_DRAG_PREFIX.length), p.x, p.y)
          }}
        >
          <FloorPlanPixiCanvas
            roomWidth={planDims.roomWidth} roomDepth={planDims.roomDepth} gridUnit={planDims.gridUnit}
            elements={elements} zones={zones}
            selectedIds={selectedIds} snapEnabled={snapEnabled}
            snap45Enabled={snap45Enabled}
            panMode={panMode}
            viewVersion={viewVersion}
            onCursorMove={handleCursorMove}
            sectionColours={sectionColours}
            sectionNames={sectionNames}
            zoneDrawing={zoneDrawing}
            zoneDrawStart={zoneDrawStart}
            zoneDrawRect={zoneDrawRect}
            selectedZoneId={selectedZoneId}
            containerRef={containerRef}
            viewRef={viewRef}
            onElementClick={(id, ctrlKey) => {
              if (!id) { setSelectedIds([]); return }
              if (ctrlKey) {
                const el = elements.find((e) => e.id === id)
                if (el?.type === 'TABLE') {
                  setSelectedIds((prev) => prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id])
                }
              } else {
                setSelectedIds((prev) => prev.length === 1 && prev[0] === id ? prev : [id])
              }
            }}
            onElementDragEnd={(id, x, y, sectionId) => {
              pushHistory('MOVED')
              updateElement(id, { x, y, ...(sectionId ? { sectionId } : {}) })
            }}
            onZoneClick={(id) => setSelectedZoneId(id)}
            onZoneDragEnd={(id, x, y) => {
              pushHistory('MOVED ZONE')
              setZones((prev) => prev.map((z) => z.id === id ? { ...z, x, y } : z))
            }}
            onZoneResizeStart={() => pushHistory('RESIZED ZONE')}
            onZoneResize={(id, x, y, w, h) => setZones((prev) => prev.map((z) => z.id === id ? { ...z, x, y, width: w, height: h } : z))}
            onZoneVertexMove={handleZoneVertexMove}
            onZoneDrawStart={(x, y) => {
              const gu = planDims.gridUnit
              const sx = snap(x, gu); const sy = snap(y, gu)
              zdStartRef.current = { x: sx, y: sy }
              setZoneDrawStart({ x: sx, y: sy }); setZoneDrawRect(null); setSelectedZoneId(null)
            }}
            onZoneDrawMove={(cx, cy) => {
              const s = zdStartRef.current
              if (!s) return
              const gu = planDims.gridUnit
              const sx = snap(cx, gu); const sy = snap(cy, gu)
              setZoneDrawRect({ x: Math.min(s.x, sx), y: Math.min(s.y, sy), w: Math.abs(sx - s.x), h: Math.abs(sy - s.y) })
            }}
            onZoneDrawEnd={(cx, cy) => {
              const s = zdStartRef.current
              zdStartRef.current = null
              if (!s) { setZoneDrawRect(null); return }
              const gu = planDims.gridUnit
              const sx = snap(cx, gu); const sy = snap(cy, gu)
              const w = Math.abs(sx - s.x); const h = Math.abs(sy - s.y)
              if (w > gu && h > gu) {
                pushHistory('DREW ZONE')
                setZones((pz) => [...pz, { id: `zone_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, x: Math.min(s.x, sx), y: Math.min(s.y, sy), width: w, height: h, sectionId: zoneSectionId }])
              }
              setZoneDrawRect(null); setSelectedZoneId(null); setZoneDrawStart(null)
            }}
            onZoneDrawCancel={() => {
              // Escape / pointercancel mid-draw: drop the preview, create nothing.
              zdStartRef.current = null
              setZoneDrawRect(null); setZoneDrawStart(null)
            }}
            textScale={textScale}
            onViewChange={(z) => setZoomLevel(z)}
            selRect={selRect}
            onSelRectStart={(x, y) => { setSelRect({ x, y, w: 0, h: 0 }); setSelectedIds([]) }}
            onSelRectMove={(cx, cy) => setSelRect((prev) => prev ? { ...prev, w: cx - prev.x, h: cy - prev.y } : prev)}
            onSelRectEnd={(cx, cy) => {
              setSelRect((prev) => {
                if (!prev) return prev
                const rx = Math.min(prev.x, cx); const ry = Math.min(prev.y, cy)
                const rw = Math.abs(cx - prev.x); const rh = Math.abs(cy - prev.y)
                if (rw < 5 && rh < 5) return null
                const hits = elements.filter((e) => {
                  const ex = e.x; const ey = e.y; const ew = e.width; const ed = e.depth
                  return ex < rx + rw && ex + ew > rx && ey < ry + rh && ey + ed > ry
                })
                setSelectedIds(hits.map((e) => e.id!))
                // Also select setup items intersecting the rectangle
                if (activeSetupId) {
                  const selected = setupItems.filter(item =>
                    item.x < rx + rw && item.x + item.width > rx &&
                    item.y < ry + rh && item.y + item.depth > ry
                  ).map(i => i.id)
                  setSetupSelectedIds(selected)
                }
                return null
              })
            }}
            rebuildKey={rebuildKey}
            showDimensions={showDimensions}
            setupItems={canvasSetupItems}
            setupSelectedIds={activeSetupId ? setupSelectedIds : []}
            ghostMode={!activeSetupId && setups.length > 0}
            wallDrawing={wallDrawing}
            wallPoints={wallPoints}
            onWallPoint={(x, y) => setWallPoints((prev) => [...prev, { x: Math.round(x), y: Math.round(y) }])}
            zonePolyMode={zonePolyMode}
            zonePolyPoints={zonePolyPoints}
            onZonePolyAdd={(x, y) => setZonePolyPoints((prev) => [...prev, { x: Math.round(x), y: Math.round(y) }])}
            armedPlacement={!!armedFurnitureId}
            onCanvasPlace={(x, y) => {
              if (!armedFurnitureId) return
              placeFurniture(armedFurnitureId, x, y)
            }}
            onSetupItemClick={(id, ctrlKey) => {
              if (!id) { setSetupSelectedIds([]); return }
              setRenamingSetupId(null)
              setSetupSelectedIds(prev =>
                ctrlKey ? (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
                  : prev.length === 1 && prev[0] === id ? prev : [id]
              )
            }}
            onSetupItemDoubleClick={handleSetupItemDoubleClick}
            onContextMenu={handleCanvasContextMenu}
            onSetupItemResizeStart={handleSetupItemResizeStart}
            onSetupItemResize={handleSetupItemResize}
            onSetupItemResizeEnd={handleSetupItemResizeEnd}
            onSetupItemResizeCancel={handleSetupItemResizeCancel}
            onSetupItemsDragEnd={handleSetupItemsDragEnd}
            onSetupChairMove={handleChairMove}
            onSetupChairAdd={handleChairAdd}
            onSetupChairRemove={handleChairRemove}
            onSetupSelectionRotate={handleSetupSelectionRotate}
            onSetupItemsJoin={handleSetupItemsJoin}
            setupGroups={activeSetupId ? setupGroupRenders : undefined}
            zoneTotals={activeSetupId ? zoneTotals : undefined}
            setupActive={!!activeSetupId}
            sectionBoundaries={activeSetupId ? sectionBoundaries : undefined}
            background={underlay}
            backgroundVisible={underlayVisible}
            onBackgroundImageLoad={(size) => setBgImageSize((prev) =>
              prev && prev.width === size.width && prev.height === size.height ? prev : size
            )}
            calibrating={calibrationOpen}
            calibrationPoints={calibrationPoints}
            onCalibrationPoint={handleCalibrationPoint}
          />
        </div>
        {renamingItem && renamePos && (
          <InlineRenameInput
            key={renamingItem.id}
            initial={renamingItem.assignedNumber ?? renamingItem.label ?? ''}
            left={renamePos.x}
            top={renamePos.y}
            onCommit={(value) => {
              const id = renamingItem.id
              setRenamingSetupId(null)
              commitSetupLabel(id, value)
            }}
            onCancel={() => setRenamingSetupId(null)}
          />
        )}
        {contextMenu && (() => {
          const isSetup = contextMenu.kind === 'setup'
          const selectedGrouped = isSetup && setupSelectedIds.some(id => setupItems.find(i => i.id === id)?.tableGroupId)
          const canGroup = isSetup && setupSelectedIds.length >= 2
          const menuBtn = 'block w-full text-left px-3 py-1 font-mono text-xs uppercase text-grey-light hover:bg-grey-mid hover:text-white'
          return (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setContextMenu(null)} onContextMenu={(e) => { e.preventDefault(); setContextMenu(null) }} />
              <div
                data-testid="canvas-context-menu"
                className="fixed z-40 bg-grey-dark border border-grey-mid py-1 min-w-[160px] shadow-lg"
                style={{ left: contextMenu.x, top: contextMenu.y }}
              >
                <button className={menuBtn} onClick={() => { setContextMenu(null); duplicateCurrentSelection() }}>DUPLICATE</button>
                <button className={menuBtn} onClick={() => { setContextMenu(null); deleteCurrentSelection() }}>DELETE</button>
                {canGroup && <button className={menuBtn} onClick={() => { setContextMenu(null); handleGroup() }}>GROUP</button>}
                {selectedGrouped && <button className={menuBtn} onClick={() => { setContextMenu(null); handleUngroup() }}>UNGROUP</button>}
                <button className={menuBtn} onClick={rotateCurrentSelection90}>ROTATE 90°</button>
              </div>
            </>
          )
        })()}
        </div>

        {/* Right panel — mode-aware collapsible sections */}
        <div
          data-testid="right-panel"
          data-mode={activeSetupId ? 'table-layout' : 'base-plan'}
          className="w-64 flex-shrink-0 border-l border-grey-mid overflow-y-auto bg-grey-dark p-3 space-y-3"
        >
          {wallDrawing && (
            <div className="border border-info p-3 space-y-2">
              <h2 className="font-mono text-xs font-bold text-info uppercase tracking-wider">WALL DRAWING</h2>
              <p className="font-mono text-xs text-grey-light">{wallPoints.length} POINT{wallPoints.length !== 1 ? 'S' : ''}</p>
              <Input label="THICKNESS (CM)" type="number" value={wallThickness.toString()} onChange={(e) => setWallThickness(Math.max(2, parseInt(e.target.value) || 15))} />
              <div className="flex gap-1">
                <Button size="sm" onClick={() => {
                  pushHistory()
                  const newElements: ElementData[] = []
                  const t = wallThickness
                  for (let i = 0; i < wallPoints.length - 1; i++) {
                    const a = wallPoints[i]; const b = wallPoints[i + 1]
                    const dx = b.x - a.x; const dy = b.y - a.y
                    const isHorizontal = Math.abs(dx) >= Math.abs(dy)
                    newElements.push({
                      id: `w-${Math.random().toString(36).slice(2)}`, type: 'WALL', shape: 'RECTANGLE',
                      x: isHorizontal ? Math.min(a.x, b.x) : Math.min(a.x, b.x) - t / 2 + (Math.abs(dx) || t) / 2,
                      y: isHorizontal ? Math.min(a.y, b.y) - t / 2 + (Math.abs(dy) || t) / 2 : Math.min(a.y, b.y),
                      width: isHorizontal ? Math.abs(dx) || t : t,
                      depth: isHorizontal ? t : Math.abs(dy) || t,
                      rotation: 0, fillColour: '#4A4A4A', opacity: 1, zIndex: 0, sortOrder: 0, isActive: true,
                      label: '',
                    })
                  }
                  setElements((prev) => [...prev, ...newElements])
                  setWallDrawing(false); setWallPoints([])
                }} disabled={wallPoints.length < 2}>
                  SAVE WALLS
                </Button>
                <Button size="sm" variant="ghost" onClick={() => { setWallDrawing(false); setWallPoints([]) }}>
                  CANCEL
                </Button>
              </div>
            </div>
          )}
          {!activeSetupId && (
          <CollapsibleSection title="REFERENCE IMAGE" defaultOpen={false} testId="underlay-section">
          <Panel variant="outline" className="space-y-2" data-testid="underlay-panel">
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-xs text-grey-light uppercase tracking-wider">REFERENCE IMAGE</p>
              <span className="font-mono text-xs uppercase text-grey-light">
                {underlay.imageUrl ? (underlayVisible ? 'SHOWN' : 'HIDDEN') : 'NONE'}
              </span>
            </div>
            <ImagePicker
              value={underlay.imageUrl}
              onChange={handleUnderlayImage}
              label="DRAWING"
            />
            <p className="font-mono text-xs text-grey-light/70 leading-snug">
              UPLOADS ARE DOWNSCALED TO 2000 PX. CALIBRATION STAYS ACCURATE, BUT FINE LINE DETAIL MAY BLUR.
            </p>
            {underlay.imageUrl && (
              <>
                <div className="flex gap-1">
                  <button
                    onClick={() => setUnderlayVisible((v) => !v)}
                    className="font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white"
                  >
                    {underlayVisible ? 'HIDE' : 'SHOW'}
                  </button>
                  <button
                    onClick={() => setUnderlayLocked((v) => !v)}
                    className={`font-mono text-xs uppercase border px-2 py-1 ${
                      underlayLocked
                        ? 'border-success text-success'
                        : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                    }`}
                  >
                    {underlayLocked ? 'LOCKED' : 'UNLOCKED'}
                  </button>
                </div>
                <p className="font-mono text-xs text-grey-light uppercase">
                  {formatUnderlayScale(underlay.scale)} · {Math.round(underlay.opacity * 100)}%
                </p>
                <Input
                  label="OPACITY (%)"
                  type="number"
                  min="0"
                  max="100"
                  disabled={underlayLocked}
                  value={Math.round(underlay.opacity * 100).toString()}
                  onChange={(e) => patchUnderlay({ opacity: (parseFloat(e.target.value) || 0) / 100 })}
                />
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    label="OFFSET X CM"
                    type="number"
                    step="1"
                    disabled={underlayLocked}
                    value={underlay.offsetX.toString()}
                    onChange={(e) => patchUnderlay({ offsetX: parseFloat(e.target.value) || 0 })}
                  />
                  <Input
                    label="OFFSET Y CM"
                    type="number"
                    step="1"
                    disabled={underlayLocked}
                    value={underlay.offsetY.toString()}
                    onChange={(e) => patchUnderlay({ offsetY: parseFloat(e.target.value) || 0 })}
                  />
                </div>
                <Input
                  label="SCALE (CM/PX)"
                  type="number"
                  step="0.01"
                  min="0.01"
                  disabled={underlayLocked}
                  value={scaleInput}
                  onChange={(e) => {
                    // Keep the typed string so clearing/typing does not snap
                    // straight back to the default mid-edit.
                    setScaleInput(e.target.value)
                    const next = Number(e.target.value)
                    if (e.target.value.trim() !== '' && Number.isFinite(next) && next > 0) {
                      patchUnderlay({ scale: next })
                    }
                  }}
                  onBlur={() => {
                    const next = normaliseUnderlay({ ...underlay, scale: Number(scaleInput) }).scale
                    setScaleInput(String(next))
                    if (next !== underlay.scale) patchUnderlay({ scale: next })
                  }}
                />
                <button
                  onClick={openCalibration}
                  className="font-mono text-xs uppercase w-full border border-accent text-accent px-2 py-1"
                >
                  CALIBRATE
                </button>
                <p className="font-mono text-xs text-grey-light leading-snug">
                  THE DRAWING SITS UNDER THE GRID AND TABLE LAYOUT. IT NEVER TAKES CLICKS OR DRAGS.
                </p>
                {underlayDirty && (
                  <p className="font-mono text-xs text-warning uppercase">UNSAVED — SAVE THE PLAN TO COMMIT</p>
                )}
              </>
            )}
          </Panel>
          </CollapsibleSection>
          )}
          {!activeSetupId && zones.length > 0 && (
            <CollapsibleSection title="ZONES" defaultOpen={false} testId="zones-section">
              <div className="space-y-1">
                {zones.map((z) => {
                  const sec = sectionMap.get(z.sectionId)
                  return (
                    <div
                      key={z.id}
                      onClick={() => {
                        setZoneDrawing(true)
                        setZonePolyMode(false)
                        setZonePolyPoints([])
                        setSelectedZoneId(z.id)
                        setSelectedIds([])
                      }}
                      className={`flex items-center gap-2 p-1.5 cursor-pointer font-mono text-xs ${z.id === selectedZoneId ? 'bg-grey-mid text-white' : 'text-grey-light hover:text-white'}`}
                    >
                      <div className="w-3 h-3 flex-shrink-0" style={{ backgroundColor: sec?.colour ?? '#666' }} />
                      <span className="truncate flex-1">{sec?.name ?? '?'}</span>
                      <span>{Math.round(z.width)}×{Math.round(z.height)}</span>
                    </div>
                  )
                })}
              </div>
            </CollapsibleSection>
          )}
          {activeSetupId && (
            <CollapsibleSection title="FURNITURE" defaultOpen testId="palette-section">
              <FurniturePalette
                furniture={furniture}
                armedId={armedFurnitureId}
                onArm={setArmedFurnitureId}
              />
            </CollapsibleSection>
          )}

          {activeSetupId && (
            <CollapsibleSection title="INVENTORY" defaultOpen testId="inventory-section">
              <p className="font-mono text-xs uppercase text-grey-light">
                {setupGrand.tables} TABLES · {setupGrand.seats} SEATS ON LAYOUT
              </p>
              <SetupInventoryPanel
                activeSetupId={activeSetupId}
                totals={setupTotals}
              />
            </CollapsibleSection>
          )}
          {activeSetupId && setupSelectedIds.length > 0 ? (() => {
            const sel = setupItems.filter(i => setupSelectedIds.includes(i.id))
            const first = sel[0]
            const profile = first ? furnitureFor(first) : undefined
            const sectionName = first?.sectionId ? sectionMap.get(first.sectionId)?.name : null
            const totalChairs = first ? chairsOf(first).length : 0
            const groupSize = first?.tableGroupId
              ? setupItems.filter(i => i.tableGroupId === first.tableGroupId).length
              : 0
            // Single-table place-setting preview (#634). Grouped tables draw
            // merged chairs on the canvas, so the card is hidden for them.
            const previewGeom = first ? {
              shape: ((first.shape ?? profile?.shape ?? 'RECTANGLE') as FurnitureShape),
              width: first.width ?? profile?.width ?? 80,
              depth: first.depth ?? profile?.depth ?? 80,
              vertices: first.vertices ?? profile?.vertices ?? null,
            } : null
            const previewChairItem = profile?.chairItemId ? furnitureById.get(profile.chairItemId) : undefined
            const previewChairs = previewGeom && first
              ? chairWorldPlacements(
                  previewGeom,
                  { x: 0, y: 0, rotation: 0 },
                  chairsOf(first),
                  Math.max(4, uniformChairSize(previewChairItem?.width, previewChairItem?.depth).depth / 2),
                )
              : []
            const previewBom = (profile?.bomItems ?? []).map((b) => ({
              ...b,
              name: b.name ?? inventoryForCalc.get(b.inventoryItemId)?.name ?? b.inventoryItemId,
            }))
            return (
              <>
                {/* ── TABLE IDENTITY ── */}
                <Panel variant="outline" className="space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 flex-shrink-0 border border-grey-mid" style={{ backgroundColor: profile?.colour ?? '#555' }} />
                    <div className="min-w-0 flex-1">
                      <p className="font-mono text-xs font-bold text-white uppercase truncate">
                        {sel.length > 1 ? `${sel.length} TABLES` : (first?.label || profile?.name || 'TABLE')}
                      </p>
                      {profile && (
                        <p className="font-mono text-xs text-grey-light">
                          {profile.name} · {Math.round(profile.width)}×{Math.round(profile.depth)}
                        </p>
                      )}
                    </div>
                    <button onClick={deleteSetupSelected}
                      className="font-mono text-xs text-danger hover:text-white uppercase border border-red-800/50 px-1.5 py-0.5 flex-shrink-0">
                      ×
                    </button>
                  </div>
                  {sel.length === 1 && (
                    <p className="font-mono text-xs text-grey-light uppercase pt-1 border-t border-grey-mid">
                      SECTION: {sectionName ?? 'NONE'}
                      {first.tableGroupId && <span className="text-accent ml-1">· GROUPED</span>}
                    </p>
                  )}
                  {sel.length === 1 && first && (
                    <CommitTextField
                      label="TABLE NUMBER / LABEL"
                      value={first.assignedNumber ?? first.label ?? ''}
                      onCommit={(value) => commitSetupLabel(first.id, value)}
                    />
                  )}
                </Panel>

                {/* ── TABLE TOP PREVIEW ── */}
                {sel.length === 1 && groupSize <= 1 && first && previewGeom && (
                  <Panel variant="outline" className="space-y-2" data-testid="table-top-card">
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider">
                      TABLE TOP
                    </p>
                    <TableTopPreview
                      shape={previewGeom.shape}
                      width={previewGeom.width}
                      depth={previewGeom.depth}
                      vertices={previewGeom.vertices}
                      chairs={previewChairs}
                      chairWidth={previewChairItem?.width}
                      chairDepth={previewChairItem?.depth}
                      bomItems={previewBom}
                      className="w-full border border-grey-mid bg-black"
                      testId="table-top-preview"
                    />
                  </Panel>
                )}

                {/* ── ROTATION ── */}
                {sel.length >= 1 && (
                  <Panel variant="outline" className="space-y-2">
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider">ROTATION</p>
                    <div className="flex flex-wrap gap-1">
                      {[0, 45, 90, 135, 180, 270].map((angle) => (
                        <button key={angle} onClick={() => rotateSetupSelected(angle)}
                          className={`font-mono text-xs px-2 py-1 border ${first && Math.round(first.rotation) === angle ? 'border-white text-white bg-grey-mid' : 'border-grey-mid text-grey-light hover:border-white'} transition-colors`}>
                          {angle}°
                        </button>
                      ))}
                    </div>
                  </Panel>
                )}

                {/* ── CHAIRS ── */}
                {sel.length === 1 && groupSize <= 1 && (
                  <Panel variant="outline" className="space-y-2">
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider">
                      CHAIRS ({totalChairs})
                    </p>
                    <p className="font-mono text-xs text-grey-light leading-snug">
                      DRAG A CHAIR TO MOVE IT · CLICK THE TABLE EDGE TO ADD · RIGHT-CLICK A CHAIR TO REMOVE
                    </p>
                    <div className="grid grid-cols-3 gap-1">
                      <button onClick={() => handleChairsTidy(first.id)}
                        className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid hover:border-white px-1 py-1">
                        TIDY
                      </button>
                      <button onClick={() => handleChairsReset(first.id)}
                        className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid hover:border-white px-1 py-1">
                        RESET
                      </button>
                      <button onClick={() => handleChairsClear(first.id)}
                        className="font-mono text-xs uppercase text-danger hover:text-white border border-red-800/50 hover:border-danger px-1 py-1">
                        CLEAR
                      </button>
                    </div>
                  </Panel>
                )}

                {sel.length >= 2 && (
                  <Panel variant="outline">
                    <p className="font-mono text-xs text-grey-light">
                      Press GROUP to join and auto-arrange these tables into a neat run or block. Hold Shift while dropping a table to join it on drop.
                    </p>
                  </Panel>
                )}
              </>
            )
          })() : !activeSetupId && selectedIds.length > 0 && selected ? (
            <>
              {selectedIds.length > 1 && (
                <Panel variant="outline">
                  <p className="font-mono text-xs text-accent uppercase">{selectedIds.length} ELEMENTS SELECTED</p>
                  <button onClick={deleteSelected}
                    className="mt-2 font-mono text-xs text-danger hover:text-white uppercase border border-red-800/50 px-2 py-1 w-full">
                    DELETE {selectedIds.length}
                  </button>
                </Panel>
              )}
              {selectedIds.length === 1 && (
                <>
                  <Panel variant="outline" className="space-y-2">
                    <div className="flex items-center gap-2">
                      <div className="w-8 h-8 flex-shrink-0 border border-grey-mid" style={{ backgroundColor: selected.fillColour ?? '#666' }} />
                      <div className="min-w-0 flex-1">
                        <input value={selected.type}
                          onChange={(e) => updateElement(selected.id!, { type: e.target.value.toUpperCase() || 'OTHER' })}
                          className="font-mono text-xs font-bold text-white bg-transparent border-0 p-0 outline-none w-full" />
                      </div>
                      <button onClick={deleteSelected}
                        className="font-mono text-xs text-danger hover:text-white uppercase border border-red-800/50 px-1.5 py-0.5 flex-shrink-0">
                        ×
                      </button>
                    </div>
                    {selected.sectionId && (
                      <p className="font-mono text-xs text-grey-light uppercase pt-1 border-t border-grey-mid">
                        {sectionMap.get(selected.sectionId)?.name ?? selected.sectionId}
                      </p>
                    )}
                  </Panel>
                  <Panel variant="outline" className="space-y-2">
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider">SIZE</p>
                    <FloorplanInspector selectedElement={selected} elements={elements}
                      onChange={(patch) => updateElement(selected.id!, patch)} />
                  </Panel>
                  <Panel variant="outline" className="space-y-2">
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider">LABEL & STYLE</p>
                    <div className="flex items-center gap-2">
                      <div className="w-6 h-6 flex-shrink-0 border border-grey-mid" style={{ backgroundColor: selected.fillColour ?? '#666' }} />
                      <Input label="Fill" value={selected.fillColour ?? ''}
                        onChange={(e) => updateElement(selected.id!, { fillColour: e.target.value || null })} placeholder="#555" />
                    </div>
                    <Input label="Label" value={selected.label ?? ''}
                      onChange={(e) => updateElement(selected.id!, { label: e.target.value.toUpperCase() || null })} />
                    <label className="flex items-center gap-2 font-mono text-xs text-grey-light cursor-pointer select-none">
                      <input type="checkbox" checked={selected.labelVisible !== false}
                        onChange={(e) => updateElement(selected.id!, { labelVisible: e.target.checked })}
                        className="accent-white" />
                      SHOW LABEL
                    </label>
                    {selected.shape === 'RECTANGLE' && (
                      <div>
                        <p className="font-mono text-xs text-grey-light uppercase mb-1">Corner Radius</p>
                        <div className="grid grid-cols-4 gap-1">
                          {['TL', 'TR', 'BR', 'BL'].map((label, idx) => {
                            const cr: number[] = ((selected.style as any)?.cornerRadius) ?? [0, 0, 0, 0]
                            return (
                              <Input key={label} label={label} type="number" min="0" max={Math.min(selected.width, selected.depth) / 2}
                                value={cr[idx]?.toString() ?? '0'}
                                onChange={(e) => {
                                  const next = [...cr]
                                  next[idx] = Math.min(parseInt(e.target.value) || 0, Math.min(selected.width, selected.depth) / 2)
                                  updateElement(selected.id!, { style: { ...(selected.style ?? {}), cornerRadius: next } })
                                }} />
                            )
                          })}
                        </div>
                      </div>
                    )}
                    <Input label="Opacity" type="number" min="0" max="1" step="0.1"
                      value={selected.opacity.toString()}
                      onChange={(e) => updateElement(selected.id!, { opacity: Math.min(1, Math.max(0, parseFloat(e.target.value) || 1)) })} />
                    <Input label="Label Scale" type="number" min="0.5" max="3" step="0.1" value={((selected.style as any)?.labelScale ?? 1).toString()}
                      onChange={(e) => updateElement(selected.id!, { style: { ...(selected.style ?? {}), labelScale: Math.max(0.5, Math.min(3, parseFloat(e.target.value) || 1)) } })} />
                  </Panel>
                  <Panel variant="outline" className="space-y-2">
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider">ROTATION</p>
                    <div className="flex flex-wrap gap-1">
                      {[0, 45, 90, 135, 180, 270].map((angle) => (
                        <button key={angle} onClick={() => { pushHistory('ROTATED'); updateElement(selected.id!, { rotation: angle }) }}
                          className={`font-mono text-xs px-2 py-1 border ${Math.round(selected.rotation ?? 0) === angle ? 'border-white text-white bg-grey-mid' : 'border-grey-mid text-grey-light hover:border-white'} transition-colors`}>
                          {angle}°
                        </button>
                      ))}
                    </div>
                  </Panel>
                  <Panel variant="outline" className="space-y-2">
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider">POSITION</p>
                    <p className="font-mono text-xs text-grey-light">ARROWS NUDGE · SHIFT = 1 CM</p>
                    <div className="grid grid-cols-2 gap-2">
                      <Input label="X (cm)" type="number" step="10" value={Math.round(selected.x).toString()}
                        onChange={(e) => updateElement(selected.id!, { x: parseFloat(e.target.value) || 0 })}
                        onBlur={() => { if (selected.id) updateElement(selected.id, { x: snap(selected.x, planDims.gridUnit) }) }} />
                      <Input label="Y (cm)" type="number" step="10" value={Math.round(selected.y).toString()}
                        onChange={(e) => updateElement(selected.id!, { y: parseFloat(e.target.value) || 0 })}
                        onBlur={() => { if (selected.id) updateElement(selected.id, { y: snap(selected.y, planDims.gridUnit) }) }} />
                    </div>
                  </Panel>
                  <Panel variant="outline">
                    <button onClick={() => setShowInvTab(!showInvTab)}
                      className="font-mono text-xs text-grey-light hover:text-white uppercase w-full text-left mb-2">
                      {showInvTab ? '▼ INVENTORY' : '▶ INVENTORY'}
                    </button>
                    {showInvTab && selected.id ? (
                      <ElementInventoryPanel elementId={selected.id} floorPlanId={plan.id} />
                    ) : showInvTab ? null : null}
                    <div className="space-y-2">
                      <Select label="Section" value={selected.sectionId ?? ''}
                        onChange={(e) => updateElement(selected.id!, { sectionId: e.target.value || null })}
                        options={sections.map((s) => ({ value: s.id, label: s.name }))} placeholder="NONE" />
                      <Input label="Capacity" type="number" value={selected.capacity?.toString() ?? ''}
                        onChange={(e) => updateElement(selected.id!, { capacity: e.target.value ? parseInt(e.target.value) : null })} />
                    </div>
                  </Panel>
                  {selected.type === 'TABLE' && (
                    <Panel variant="outline" className="space-y-2">
                      <p className="font-mono text-xs text-grey-light uppercase tracking-wider">CHAIRS</p>
                      <Input label="Count" type="number" min="0" value={(selected.chairCount ?? 0).toString()}
                        onChange={(e) => updateElement(selected.id!, { chairCount: parseInt(e.target.value) || 0 })} />
                      <p className="font-mono text-xs text-grey-light uppercase">On Sides</p>
                      <div className="grid grid-cols-2 gap-1">
                        {['top', 'bottom', 'left', 'right'].map((side) => {
                          const sides: string[] = ((selected.style as any)?.chairSides) ?? ['top', 'bottom', 'left', 'right']
                          const checked = sides.includes(side)
                          return (
                            <label key={side} className="flex items-center gap-1 font-mono text-xs text-grey-light cursor-pointer select-none">
                              <input type="checkbox" checked={checked}
                                onChange={() => {
                                  const next = checked ? sides.filter((s) => s !== side) : [...sides, side]
                                  updateElement(selected.id!, { style: { ...(selected.style ?? {}), chairSides: next.length > 0 ? next : ['top'] } })
                                }}
                                className="accent-white" />
                              {side.toUpperCase()}
                            </label>
                          )
                        })}
                      </div>
                    </Panel>
                  )}
                  {selected.type === 'BOOTH_BENCH' && (
                    <Panel variant="outline" className="space-y-2">
                      <p className="font-mono text-xs text-grey-light uppercase tracking-wider">SERVES TABLES</p>
                      {elements.filter((e) => e.type === 'TABLE').map((t) => {
                        const served: string[] = (selected.style as any)?.servedTableIds ?? []
                        const checked = served.includes(t.id!)
                        return (
                          <label key={t.id} className="flex items-center gap-2 font-mono text-xs text-grey-light cursor-pointer select-none py-0.5">
                            <input type="checkbox" checked={checked}
                              onChange={() => {
                                const s: string[] = [...served]
                                if (checked) { const idx = s.indexOf(t.id!); if (idx >= 0) s.splice(idx, 1) }
                                else { s.push(t.id!) }
                                updateElement(selected.id!, { style: { ...(selected.style ?? {}), servedTableIds: s } })
                              }}
                              className="accent-white" />
                            <span>{t.label || t.type}</span>
                          </label>
                        )
                      })}
                      {elements.filter((e) => e.type === 'TABLE').length === 0 && (
                        <p className="font-mono text-xs text-grey-light italic">No tables on plan</p>
                      )}
                    </Panel>
                  )}
                  {selected.style !== undefined && (
                    <button onClick={() => updateElement(selected.id!, { style: null })}
                      className="font-mono text-xs text-grey-light hover:text-white uppercase border border-grey-mid px-2 py-1 w-full">
                      RESET STYLE
                    </button>
                  )}
                </>
              )}
            </>
          ) : !activeSetupId && showSummary ? (
            <>
              <h2 className="font-mono text-xs font-bold text-white uppercase tracking-wider mb-3">SECTION SUMMARY</h2>
              {summary && summary.entries.length === 0 && (
                <p className="font-mono text-xs text-grey-light">No elements placed yet.</p>
              )}
              {summary && summary.entries.map((entry) => (
                <div key={entry.sectionName} className="mb-3 pb-2 border-b border-grey-mid last:border-0">
                  <div className="flex items-center gap-2 mb-1">
                    {entry.sectionColour && <div className="w-2 h-2 flex-shrink-0" style={{ backgroundColor: entry.sectionColour }} />}
                    <span className="font-mono text-xs text-white uppercase">{entry.sectionName}</span>
                  </div>
                  {Object.entries(entry.byType).map(([type, info]) => (
                    <div key={type}>
                      <div className="flex justify-between font-mono text-xs text-grey-light pl-3">
                        <span>{type}{info.totalCapacity > 0 ? ` (${info.totalCapacity} seats)` : ''}</span>
                        <span>×{info.count}</span>
                      </div>
                      {type === 'BOOTH_BENCH' && elements.filter((e) => e.type === 'BOOTH_BENCH').map((bench) => {
                        const served: string[] = (bench.style as any)?.servedTableIds ?? []
                        if (served.length === 0) return null
                        const tableLabels = served.map((tid) => {
                          const t = elements.find((e) => e.id === tid)
                          return t?.label || '?'
                        })
                        return (
                          <div key={bench.id} className="font-mono text-xs text-accent pl-5">
                            {bench.label || '?'} serves {tableLabels.join(', ')}
                          </div>
                        )
                      })}
                    </div>
                  ))}
                  <div className="flex justify-between font-mono text-xs text-white mt-1 pl-3">
                    <span>TOTAL</span>
                    <span>{entry.itemCount} items{entry.totalCapacity > 0 ? ` · ${entry.totalCapacity} seats` : ''}</span>
                  </div>
                </div>
              ))}
              {summary && summary.entries.length > 0 && (
                <div className="pt-2 border-t border-grey-light">
                  <div className="flex justify-between font-mono text-xs font-bold text-white">
                    <span>GRAND TOTAL</span>
                    <span>{summary.grandTotal.itemCount} items{summary.grandTotal.totalCapacity > 0 ? ` · ${summary.grandTotal.totalCapacity} seats` : ''}</span>
                  </div>
                  {Object.entries(summary.grandTotal.byType).map(([type, info]) => (
                    <div key={type} className="flex justify-between font-mono text-xs text-grey-light">
                      <span>{type}</span>
                      <span>×{info.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : !activeSetupId && (zoneDrawing || zonePolyMode) ? (
            <>
              <h2 className="font-mono text-xs font-bold text-white uppercase tracking-wider">{zonePolyMode ? 'POLYGON ZONE' : 'RECTANGLE ZONE'}</h2>
              <p className="font-mono text-xs text-grey-light">
                {zonePolyMode
                  ? 'Click canvas to place vertices. Double-click or click SAVE below when done.'
                  : 'Drag on canvas to draw a rectangle zone.'}
              </p>
              {zonePolyMode && (
                <div className="border border-accent/30 p-2 space-y-1">
                  <p className="font-mono text-xs text-grey-light">{zonePolyPoints.length} VERTEX{zonePolyPoints.length !== 1 ? 'TICES' : ''}</p>
                  <div className="flex gap-1">
                    <Button size="sm" onClick={() => {
                      if (zonePolyPoints.length < 3) return
                      const xs = zonePolyPoints.map((p) => p.x); const ys = zonePolyPoints.map((p) => p.y)
                      const id = crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)
                      pushHistory('DREW ZONE')
                      setZones((prev) => [...prev, {
                        id, sectionId: zoneSectionId,
                        x: Math.min(...xs), y: Math.min(...ys),
                        width: Math.max(...xs) - Math.min(...xs),
                        height: Math.max(...ys) - Math.min(...ys),
                        vertices: zonePolyPoints.map((p) => ({ x: p.x - Math.min(...xs), y: p.y - Math.min(...ys) })),
                      }])
                      setZonePolyPoints([]); setZonePolyMode(false)
                    }} disabled={zonePolyPoints.length < 3}>SAVE</Button>
                    <Button size="sm" variant="ghost" onClick={() => { setZonePolyMode(false); setZonePolyPoints([]) }}>CANCEL</Button>
                  </div>
                </div>
              )}
              <Combobox label="Section"
                options={sections.map((s) => ({ value: s.id, label: s.name }))}
                selected={zoneSectionId ? [zoneSectionId] : []}
                onChange={(ids) => setZoneSectionId(ids[0] || '')}
                placeholder="Search sections..."
                multiple={false}
              />
              <div className="mt-2 space-y-1 max-h-48 overflow-y-auto">
                {(() => {
                  const deptMap = new Map<string, { name: string; zones: typeof zones }>()
                  for (const z of zones) {
                    const sec = sectionMap.get(z.sectionId)
                    const deptName = sec?.department?.name ?? sec?.departmentId ?? 'UNSORTED'
                    if (!deptMap.has(deptName)) deptMap.set(deptName, { name: deptName, zones: [] })
                    deptMap.get(deptName)!.zones.push(z)
                  }
                  return Array.from(deptMap.entries()).map(([dept, grp]) => (
                    <div key={dept}>
                      <div className="font-mono text-xs uppercase text-grey-light px-1 py-0.5 border-b border-grey-mid/30">{dept}</div>
                      {grp.zones.map((z) => {
                        const sec = sectionMap.get(z.sectionId)
                        return (
                          <div key={z.id} onClick={() => setSelectedZoneId(z.id)}
                            className={`flex items-center gap-2 p-1.5 cursor-pointer font-mono text-xs ${z.id === selectedZoneId ? 'bg-grey-mid text-white' : 'text-grey-light hover:text-white'}`}>
                            <div className="w-3 h-3 flex-shrink-0" style={{ backgroundColor: sec?.colour ?? '#666' }} />
                            <span className="truncate flex-1">{sec?.name ?? '?'}</span>
                            <span>{Math.round(z.width)}×{Math.round(z.height)}</span>
                          </div>
                        )
                      })}
                    </div>
                  ))
                })()}
              </div>
              {selectedZoneId && (() => {
                const z = zones.find((x) => x.id === selectedZoneId)
                if (!z) return null
                return (
                  <div className="border-t border-grey-mid pt-2 space-y-2">
                    <Input label="X (cm)" type="number" step="10" value={Math.round(z.x).toString()}
                      onChange={(e) => patchZone(z.id, { x: parseFloat(e.target.value) || 0 })}
                      onBlur={() => patchZone(z.id, { x: snap(z.x, planDims.gridUnit) })} />
                    <Input label="Y (cm)" type="number" step="10" value={Math.round(z.y).toString()}
                      onChange={(e) => patchZone(z.id, { y: parseFloat(e.target.value) || 0 })}
                      onBlur={() => patchZone(z.id, { y: snap(z.y, planDims.gridUnit) })} />
                    <div className="grid grid-cols-2 gap-2">
                    <Input label="W" type="number" step="10" value={Math.round(z.width).toString()}
                      onChange={(e) => patchZone(z.id, { width: Math.max(parseFloat(e.target.value) || planDims.gridUnit, planDims.gridUnit) })}
                      onBlur={() => patchZone(z.id, { width: Math.max(snap(z.width, planDims.gridUnit), planDims.gridUnit) })} />
                    <Input label="H" type="number" step="10" value={Math.round(z.height).toString()}
                      onChange={(e) => patchZone(z.id, { height: Math.max(parseFloat(e.target.value) || planDims.gridUnit, planDims.gridUnit) })}
                      onBlur={() => patchZone(z.id, { height: Math.max(snap(z.height, planDims.gridUnit), planDims.gridUnit) })} />
                    </div>
                    <Input label="Label Scale" type="number" min="0.5" max="3" step="0.1" value={((z as any).labelScale ?? 1).toString()}
                      onChange={(e) => patchZone(z.id, { labelScale: Math.max(0.5, Math.min(3, parseFloat(e.target.value) || 1)) })} />
                    <Select label="Section" value={z.sectionId}
                      onChange={(e) => patchZone(z.id, { sectionId: e.target.value })}
                      options={sections.map((s) => ({ value: s.id, label: s.name }))} />
                    <button onClick={() => {
                      pushHistory('DELETED ZONE')
                      setZones((prev) => prev.filter((x) => x.id !== selectedZoneId))
                      setSelectedZoneId(null)
                    }}
                      className="font-mono text-xs text-danger hover:text-white uppercase border border-danger px-2 py-1 w-full">
                      DELETE ZONE
                    </button>
                  </div>
                )
              })()}
            </>
          ) : (
            // Layer list (default when nothing selected)
            <CollapsibleSection
              key={activeSetupId ? 'layers-setup' : 'layers-base'}
              title="LAYERS"
              defaultOpen={!activeSetupId}
              testId="layers-section"
            >
              {elements.length === 0 && (
                <p className="font-mono text-xs text-grey-light">No elements on this plan.</p>
              )}
              {(() => {
                const grouped: Record<string, ElementData[]> = {}
                for (const el of elements) {
                  if (!grouped[el.type]) grouped[el.type] = []
                  grouped[el.type].push(el)
                }
                return Object.entries(grouped).map(([type, els]) => (
                  <div key={type}>
                    <p className="font-mono text-xs text-grey-light uppercase tracking-wider border-b border-grey-mid pb-0.5 mb-0.5">{type} ({els.length})</p>
                    {els.map((el) => (
                      <div key={el.id} onClick={() => setSelectedIds([el.id!])}
                        className="flex items-center gap-2 py-0.5 cursor-pointer hover:bg-grey-mid px-1 rounded-sm">
                        <div className="w-2.5 h-2.5 flex-shrink-0 border border-grey-light" style={{ backgroundColor: el.fillColour ?? '#666' }} />
                        <span className="font-mono text-xs text-white truncate flex-1">{el.label || el.type}</span>
                        <span className="font-mono text-xs text-grey-light">{Math.round(el.width)}×{Math.round(el.depth)}</span>
                      </div>
                    ))}
                  </div>
                ))
              })()}
            </CollapsibleSection>
          )}
        </div>
      </div>
      {/* ── STATUS BAR ── */}
      <div
        data-testid="status-bar"
        className="flex items-center justify-between gap-3 px-4 py-1 border-t border-grey-mid bg-grey-dark font-mono text-xs text-grey-light uppercase"
      >
        <div className="flex items-center gap-4 flex-shrink-0">
          <span data-testid="cursor-position">
            CURSOR {cursor ? `${cursor.x}, ${cursor.y} CM` : '—'}
          </span>
          <span data-testid="zoom-level">ZOOM {Math.round(zoomLevel * 100)}%</span>
        </div>
        <div className="flex items-center gap-1.5 min-w-0 overflow-hidden" data-testid="selection-tray">
          {activeSetupId ? (
            setupSelectedIds.length > 0 ? (
              <>
                <span className="text-white flex-shrink-0">{setupSelectedIds.length} SELECTED</span>
                {setupItems.filter(i => setupSelectedIds.includes(i.id)).slice(0, 5).map((i) => (
                  <button
                    key={i.id}
                    onClick={() => setSetupSelectedIds(prev => prev.filter(x => x !== i.id))}
                    title="Remove from selection"
                    className="px-1 border border-grey-mid text-grey-light hover:border-white hover:text-white truncate max-w-[90px] normal-case"
                  >
                    {i.label || furnitureFor(i)?.name || 'TABLE'} ×
                  </button>
                ))}
                <button
                  onClick={() => setSetupSelectedIds([])}
                  className="px-1 border border-grey-mid text-grey-light hover:border-white hover:text-white flex-shrink-0"
                >
                  CLEAR
                </button>
              </>
            ) : (
              <span>NO SELECTION</span>
            )
          ) : (
            selectedIds.length > 0 || selectedZoneId ? (
              <>
                <span className="text-white flex-shrink-0">
                  {selectedIds.length > 0
                    ? `${selectedIds.length} SELECTED`
                    : `${sectionMap.get(zones.find(z => z.id === selectedZoneId)?.sectionId ?? '')?.name ?? 'ZONE'} ZONE`}
                </span>
                <button
                  onClick={() => { setSelectedIds([]); setSelectedZoneId(null) }}
                  className="px-1 border border-grey-mid text-grey-light hover:border-white hover:text-white flex-shrink-0"
                >
                  CLEAR
                </button>
              </>
            ) : (
              <span>NO SELECTION</span>
            )
          )}
        </div>
      </div>
    </div>
  )
}
