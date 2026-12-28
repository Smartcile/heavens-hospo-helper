'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { FloorPlanPixiCanvas, type ViewState } from '@/components/admin/floorplan-pixi'
import type { ElementData } from '@/components/admin/floorplan-elements'
import { defaultChairSlots, type FurnitureGeometry, type FurnitureShape } from '@/lib/furniture'
import { computeGroupRender } from '@/lib/floorplan-inventory'
import { Button } from '@/components/ui/Button'
import {
  RoomSetupModal,
  roomSetupDraftFrom,
  roomSetupPayload,
  type RoomSetupDraft,
} from '@/components/RoomSetupModal'
import { roomSetupLabel } from '@/lib/room-setup'

interface View { slug: string; name: string; isDefault: boolean }
interface SectionInfo { id: string; name: string; colour: string | null }
type WorkerElement = ElementData & { section?: SectionInfo | null }

interface WorkerSetupItem {
  id: string
  x: number
  y: number
  rotation: number
  width: number
  depth: number
  shape?: string | null
  vertices?: { x: number; y: number }[] | null
  colour?: string
  chairCount?: number
  seatingDensity?: number | null
  maxHeadChairs?: number
  chairs?: { id: string; t: number; offset?: number }[] | null
  tableGroupId?: string | null
  furnitureItemId?: string | null
  tableProfileId?: string | null
  label?: string | null
  sectionId?: string | null
  chairWidth?: number
  chairDepth?: number
}

function setupGeometry(item: WorkerSetupItem): FurnitureGeometry {
  return {
    shape: (item.shape as FurnitureShape | null | undefined) ?? 'RECTANGLE',
    width: item.width,
    depth: item.depth,
    vertices: item.vertices ?? null,
  }
}

interface FullPlan {
  id: string; name: string; slug: string; isDefault: boolean
  roomWidth: number; roomDepth: number; gridUnit: number
  elements: WorkerElement[]
  eventBanner?: { eventName: string; planName: string } | null
}

export function WorkerFloorPlan() {
  const [plan, setPlan] = useState<FullPlan | null>(null)
  const [views, setViews] = useState<View[]>([])
  const [activeView, setActiveView] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [infoPanel, setInfoPanel] = useState<WorkerElement | null>(null)
  const [zoomLevel, setZoomLevel] = useState(1)
  const [rebuildKey, setRebuildKey] = useState(0)
  const [setups, setSetups] = useState<any[]>([])
  const [activeSetupId, setActiveSetupId] = useState<string | null>(null)
  const [setupItems, setSetupItems] = useState<WorkerSetupItem[]>([])
  const [setupBanner, setSetupBanner] = useState<string | null>(null)
  const [allowedKeys, setAllowedKeys] = useState<string[]>([])
  const [setupModalOpen, setSetupModalOpen] = useState(false)
  const [setupDraft, setSetupDraft] = useState<RoomSetupDraft>(roomSetupDraftFrom({ name: '' }))
  const [setupSaving, setSetupSaving] = useState(false)
  const [setupError, setSetupError] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const viewRef = useRef<ViewState>({ baseScale: 1, ox: 0, oy: 0, zoom: 1, panX: 0, panY: 0 })

  async function loadPlan(view?: string | null) {
    setLoading(true)
    const params = view ? `?view=${view}` : ''
    const r = await fetch(`/api/worker/floorplan${params}`)
    if (r.ok) {
      const data = await r.json()
      setPlan(data)
      loadSetups(data.id)
    }
    setLoading(false)
  }

  async function loadViews() {
    const r = await fetch('/api/worker/floorplan/views')
    if (r.ok) setViews(await r.json())
  }

  useEffect(() => {
    loadViews()
    loadPlan()
    // Profile-granted affordances are cosmetic; the API enforces the key.
    fetch('/api/worker/session')
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => setAllowedKeys(Array.isArray(s?.allowedKeys) ? s.allowedKeys : []))
      .catch(() => setAllowedKeys([]))
  }, [])

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setRebuildKey((k) => k + 1))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  function switchView(slug: string) {
    setActiveView(slug)
    loadPlan(slug)
    setInfoPanel(null)
  }

  async function loadSetups(planId: string) {
    const r = await fetch(`/api/worker/floorplan/setups?planId=${planId}`)
    if (r.ok) setSetups(await r.json())
  }

  async function handleSetupChange(setupId: string | null) {
    setActiveSetupId(setupId)
    if (!setupId) { setSetupItems([]); setSetupBanner(null); return }
    const r = await fetch(`/api/worker/floorplan/setups/${setupId}`)
    if (r.ok) {
      const data = await r.json()
      setSetupItems(data.items ?? [])
      setSetupBanner(data.name)
    }
  }

  const activeSetup = setups.find((s) => s.id === activeSetupId) ?? null
  const canManage = allowedKeys.includes('worker.floorplan.manage')

  // Fill in default chairs for untouched placements, matching the admin
  // editor so tables never render chair-less just because `chairs` is null.
  const canvasSetupItems = useMemo(() => setupItems.map((item) => ({
    ...item,
    shape: item.shape ?? 'RECTANGLE',
    vertices: item.vertices ?? null,
    chairs: Array.isArray(item.chairs)
      ? item.chairs
      : defaultChairSlots(setupGeometry(item), {
          seatingDensity: item.seatingDensity ?? null,
          maxHeadChairs: item.maxHeadChairs ?? 1,
          capacity: item.chairCount || undefined,
        }),
    chairWidth: item.chairWidth ?? 45,
    chairDepth: item.chairDepth ?? 45,
  })), [setupItems])

  // Same merged group outline + derived chairs the editor draws.
  const setupGroups = useMemo(() => {
    const groups = new Map<string, WorkerSetupItem[]>()
    for (const item of setupItems) {
      if (!item.tableGroupId) continue
      if (!groups.has(item.tableGroupId)) groups.set(item.tableGroupId, [])
      groups.get(item.tableGroupId)!.push(item)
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
      const first = members[0]
      const tables = members.map((m) => ({
        x: m.x, y: m.y, width: m.width, depth: m.depth, rotation: m.rotation ?? 0,
        shape: m.shape ?? null, vertices: m.vertices ?? null,
      }))
      const res = computeGroupRender(tables, {
        chairCount: first.chairCount ?? 0,
        seatingDensity: first.seatingDensity ?? null,
        width: first.width,
        depth: first.depth,
        maxHeadChairs: first.maxHeadChairs ?? 1,
      })
      out.push({
        id: gid,
        outline: res.outline,
        chairs: res.chairs.map((c) => ({ x: c.x, y: c.y, rotation: c.rotation })),
        chairWidth: first.chairWidth ?? 45,
        chairDepth: first.chairDepth ?? 45,
      })
    }
    return out
  }, [setupItems])

  function openEditSetup() {
    if (!activeSetup) return
    setSetupDraft(roomSetupDraftFrom(activeSetup))
    setSetupError('')
    setSetupModalOpen(true)
  }

  async function saveSetup() {
    if (!activeSetup) return
    const payload = roomSetupPayload(setupDraft)
    if (!payload.name) { setSetupError('A SETUP NAME IS REQUIRED.'); return }
    setSetupSaving(true)
    setSetupError('')
    const r = await fetch(`/api/worker/floorplan/setups/${activeSetup.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setSetupSaving(false)
    if (!r.ok) {
      const err = await r.json().catch(() => ({}))
      setSetupError(err.error ?? 'COULD NOT SAVE THE SETUP.')
      return
    }
    const saved = await r.json()
    setSetups((prev) => prev.map((s) => (s.id === saved.id ? { ...s, ...saved } : s)))
    setSetupBanner(saved.name)
    setSetupModalOpen(false)
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
      </div>
    )
  }

  if (!plan) {
    return (
      <div className="min-h-screen bg-black flex flex-col items-center justify-center p-6">
        <p className="font-mono text-sm text-grey-light">NO FLOOR PLAN AVAILABLE.</p>
      </div>
    )
  }

  const sectionColours = new Map<string, string>()
  const sectionNames = new Map<string, string>()
  plan.elements.forEach((el) => {
    if (el.section?.colour) sectionColours.set(el.section.id, el.section.colour)
    if (el.section?.name) sectionNames.set(el.section.id, el.section.name)
  })

  return (
    <div className="min-h-screen bg-black flex flex-col">
      {plan.eventBanner && (
        <div className="bg-accent/20 border-b border-accent px-4 py-2">
          <p className="font-mono text-xs text-accent uppercase text-center">
            EVENT MODE — {plan.eventBanner.planName} LAYOUT ACTIVE · {plan.eventBanner.eventName}
          </p>
        </div>
      )}
      {setupBanner && (
        <div className="bg-accent/20 border-b border-accent px-4 py-2">
          <p className="font-mono text-xs text-accent uppercase text-center">
            SETUP — {setupBanner}
          </p>
        </div>
      )}
        <div className="flex items-center justify-between px-4 py-3 border-b border-grey-mid">
          <div>
            <h1 className="font-mono text-sm font-bold uppercase tracking-widest text-white">FLOOR PLAN</h1>
            <p className="font-mono text-xs text-grey-light uppercase">{plan.name}</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs text-grey-light">ZOOM: {Math.round(zoomLevel * 100)}%</span>
            {views.length > 1 && (
              <select value={activeView ?? plan.slug} onChange={(e) => switchView(e.target.value)}
                className="bg-grey-dark border border-grey-mid text-white font-mono text-xs uppercase p-2">
                {views.map((v) => <option key={v.slug} value={v.slug}>{v.name}{v.isDefault ? ' (DEFAULT)' : ''}</option>)}
              </select>
            )}
            {setups.length > 0 && (
              <select
                value={activeSetupId ?? ''}
                onChange={(e) => handleSetupChange(e.target.value || null)}
                className="bg-grey-dark border border-grey-mid text-white font-mono text-xs uppercase p-2"
              >
                <option value="">— DEFAULT —</option>
                {setups.map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            )}
          </div>
        </div>

      {activeSetup && (
        <div className="border-b border-grey-mid bg-grey-dark/60 px-4 py-2 flex items-start gap-3 flex-wrap">
          <div className="min-w-0 space-y-1">
            <p className="font-mono text-sm font-bold uppercase text-white truncate">{roomSetupLabel(activeSetup)}</p>
            <p className="font-mono text-xs uppercase text-grey-light">
              {activeSetup.guestCapacity ? `${activeSetup.guestCapacity} PAX` : 'PAX NOT SET'}
              {activeSetup.setupStyle ? ` · ${String(activeSetup.setupStyle).toUpperCase()}` : ''}
            </p>
            {activeSetup.notes && (
              <p className="font-mono text-xs text-grey-light max-w-xl">{activeSetup.notes}</p>
            )}
          </div>
          <span className="flex-1" />
          {Array.isArray(activeSetup.imageUrls) && activeSetup.imageUrls.length > 0 && (
            <div className="flex gap-1 flex-wrap">
              {activeSetup.imageUrls.map((url: string) => (
                // eslint-disable-next-line @next/next/no-img-element
                <img key={url} src={url} alt="" className="h-14 w-14 object-cover border border-grey-mid" />
              ))}
            </div>
          )}
          {canManage && (
            <Button size="sm" variant="ghost" onClick={openEditSetup}>EDIT SETUP</Button>
          )}
        </div>
      )}

      <div className="flex-1 flex items-center justify-center p-4 overflow-hidden">
        <div ref={containerRef} className="w-full h-full" />
        <FloorPlanPixiCanvas
            roomWidth={plan.roomWidth} roomDepth={plan.roomDepth} gridUnit={plan.gridUnit}
            elements={plan.elements} zones={[]}
            selectedIds={[]} snapEnabled={false}
            sectionColours={sectionColours}
            sectionNames={sectionNames}
            zoneDrawing={false}
            zoneDrawStart={null}
            zoneDrawRect={null}
            selectedZoneId={null}
            containerRef={containerRef}
            viewRef={viewRef}
            onElementClick={(id) => {
              if (id) { const el = plan.elements.find((e) => e.id === id); if (el) setInfoPanel(el) }
              else setInfoPanel(null)
            }}
            onZoneClick={() => {}}
            onZoneDragEnd={() => {}}
            onZoneDrawStart={() => {}}
            onZoneDrawMove={() => {}}
            onZoneDrawEnd={() => {}}
            onViewChange={(z) => setZoomLevel(z)}
            rebuildKey={rebuildKey}
            setupItems={canvasSetupItems}
            setupSelectedIds={[]}
            setupGroups={setupGroups}
          />
      </div>

      <RoomSetupModal
        isOpen={setupModalOpen}
        title="EDIT ROOM SETUP"
        value={setupDraft}
        onChange={setSetupDraft}
        onClose={() => setSetupModalOpen(false)}
        onSave={saveSetup}
        saving={setupSaving}
        error={setupError}
        uploadEndpoint="/api/worker/upload"
      />

      {infoPanel && (
        <div className="fixed bottom-0 inset-x-0 bg-grey-dark border-t border-grey-mid p-4 z-50">
          <div className="flex items-start justify-between">
            <div className="space-y-1">
              <div className="font-mono text-sm font-bold uppercase text-white">{infoPanel.label ?? infoPanel.type}</div>
              {infoPanel.section && (
                <div className="flex items-center gap-2">
                  <div className="w-2 h-2" style={{ backgroundColor: infoPanel.section.colour ?? '#555' }} />
                  <span className="font-mono text-xs text-grey-light">{infoPanel.section.name}</span>
                </div>
              )}
              {infoPanel.capacity && <div className="font-mono text-xs text-grey-light">CAPACITY: {infoPanel.capacity}</div>}
              <div className="font-mono text-xs text-grey-light">{Math.round(infoPanel.width)} × {Math.round(infoPanel.depth)} cm</div>
            </div>
            <button onClick={() => setInfoPanel(null)} className="font-mono text-xs text-grey-light hover:text-white">CLOSE</button>
          </div>
        </div>
      )}
    </div>
  )
}
