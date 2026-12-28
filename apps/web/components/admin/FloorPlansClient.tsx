'use client'

import { useEffect, useState } from 'react'
import dynamic from 'next/dynamic'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { InUseBlockersModal } from '@/components/ui/InUseBlockersModal'
import { FLOORPLAN_IN_USE_ERROR, summariseFloorPlanBlockers, type FloorPlanBlocker } from '@/lib/floorplan-usage'

const FloorPlanEditor = dynamic(
  () => import('@/components/admin/FloorPlanEditor').then((m) => m.FloorPlanEditor),
  { ssr: false }
)

interface Section { id: string; name: string; colour: string | null; departmentId: string }

interface PlanSummary {
  id: string; venueId: string; name: string; slug: string; isDefault: boolean
  roomWidth: number; roomDepth: number; gridUnit: number
  _count: { elements: number }
}

interface FullPlan {
  id: string; venueId: string; name: string; slug: string; isDefault: boolean
  roomWidth: number; roomDepth: number; gridUnit: number
}

export function FloorPlansClient({ venueId }: { role?: string; venueId: string }) {
  const [plans, setPlans] = useState<PlanSummary[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [editingPlan, setEditingPlan] = useState<FullPlan | null>(null)
  const [deleteBlocked, setDeleteBlocked] = useState<{ name: string; blockers: FloorPlanBlocker[] } | null>(null)

  const [createOpen, setCreateOpen] = useState(false)
  const [createForm, setCreateForm] = useState({ name: '', slug: '', roomWidth: '2000', roomDepth: '1500', gridUnit: '50' })
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)
  const [restoredBanner, setRestoredBanner] = useState('')

  useEffect(() => { setRestoredBanner(''); loadPlans(); loadSections() }, [venueId])

  async function loadPlans() {
    if (!venueId) { setPlans([]); return }
    const r = await fetch(`/api/admin/floorplan?venueId=${venueId}`)
    if (r.ok) setPlans(await r.json())
  }

  async function loadSections() {
    if (!venueId) { setSections([]); return }
    const r = await fetch(`/api/admin/sections?venueId=${venueId}`)
    if (r.ok) setSections(await r.json())
  }

  async function handleCreate() {
    if (!venueId) { setCreateError('SELECT A VENUE IN THE LEFT PANEL'); return }
    const { name, slug, roomWidth, roomDepth, gridUnit } = createForm
    if (!name.trim() || !slug.trim()) { setCreateError('NAME AND SLUG REQUIRED'); return }
    setCreating(true); setCreateError(''); setRestoredBanner('')
    const r = await fetch('/api/admin/floorplan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, name: name.trim(), slug: slug.trim().toLowerCase().replace(/\s+/g, '-'), roomWidth: parseFloat(roomWidth) || 2000, roomDepth: parseFloat(roomDepth) || 1500, gridUnit: parseFloat(gridUnit) || 50 }),
    })
    setCreating(false)
    if (r.ok) {
      // Creating a plan with a deleted plan's slug restores that plan and its
      // saved layouts (#291); say so instead of silently reloading. When the
      // older-format delete matched no cascade, be honest that the layout list
      // comes back blank.
      const data = await r.json().catch(() => null) as { name?: string; restored?: boolean; restoredLayouts?: number } | null
      if (data?.restored) {
        const restoredName = data.name ?? name.toUpperCase()
        const layouts = data.restoredLayouts ?? 0
        setRestoredBanner(
          layouts > 0
            ? `RESTORED ${restoredName} — ${layouts} SAVED LAYOUT${layouts === 1 ? '' : 'S'} BACK`
            : `RESTORED ${restoredName} — NO SAVED LAYOUTS MATCHED; A DEFAULT WAS CREATED`,
        )
      }
      setCreateOpen(false)
      setCreateForm({ name: '', slug: '', roomWidth: '2000', roomDepth: '1500', gridUnit: '50' })
      loadPlans()
    } else {
      let err = 'CREATE FAILED'
      try { const d = await r.json(); err = d.error ?? err } catch { /* body is not JSON */ }
      setCreateError(err)
    }
  }

  async function handleDeletePlan(id: string, name: string) {
    if (!confirm('DELETE THIS FLOOR PLAN, ITS SAVED LAYOUTS, ELEMENTS, BOUNDARIES AND GROUPS?')) return
    const r = await fetch(`/api/admin/floorplan/${id}`, { method: 'DELETE' })
    if (r.status === 409) {
      const body = await r.json().catch(() => null)
      if (body?.error === FLOORPLAN_IN_USE_ERROR && Array.isArray(body.blockers)) {
        // Still referenced: show what uses it instead of pretending it deleted.
        setDeleteBlocked({ name, blockers: body.blockers })
        return
      }
    }
    loadPlans()
  }

  if (editingPlan) {
    return <FloorPlanEditor plan={editingPlan} sections={sections} onBack={() => setEditingPlan(null)} />
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest">FLOOR PLAN</h1>
          <p className="font-mono text-xs text-grey-light mt-1">TO-SCALE VENUE LAYOUT EDITOR</p>
        </div>
        <div className="flex items-center gap-3">
          {!venueId && (
            <span className="font-mono text-2xs uppercase border border-warning px-2 py-1 text-warning">
              SELECT A VENUE IN THE LEFT PANEL
            </span>
          )}
          <Button onClick={() => setCreateOpen(true)} size="sm" disabled={!venueId} title={!venueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>+ NEW PLAN</Button>
        </div>
      </div>

      {restoredBanner && (
        <div className="border border-success p-3 font-mono text-xs uppercase tracking-wider text-success">
          {restoredBanner}
        </div>
      )}

      {plans.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">NO FLOOR PLANS YET.</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {plans.map((p) => (
            <div key={p.id} className="bg-grey-dark border border-grey-mid p-4 space-y-3">
              <div className="flex items-start justify-between">
                <div>
                  <div className="font-mono font-semibold text-sm uppercase text-white">{p.name}</div>
                  <div className="font-mono text-xs text-grey-light">/{p.slug}</div>
                </div>
                {p.isDefault && <span className="font-mono text-xs uppercase text-accent">DEFAULT</span>}
              </div>
              <div className="font-mono text-xs text-grey-light space-y-1">
                <div>ROOM: {p.roomWidth} × {p.roomDepth} cm</div>
                <div>ELEMENTS: {p._count.elements}</div>
              </div>
              <div className="flex flex-wrap gap-3 pt-1">
                <button onClick={() => setEditingPlan({ id: p.id, venueId: p.venueId, name: p.name, slug: p.slug, isDefault: p.isDefault, roomWidth: p.roomWidth, roomDepth: p.roomDepth, gridUnit: p.gridUnit })} className="font-mono text-xs uppercase text-grey-light hover:text-white">EDIT</button>
                <button onClick={() => handleDeletePlan(p.id, p.name)} className="font-mono text-xs uppercase text-grey-light hover:text-danger">DELETE</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal isOpen={createOpen} onClose={() => setCreateOpen(false)} title="CREATE FLOOR PLAN">
        <div className="space-y-4">
          <Input label="Name" value={createForm.name} onChange={(e) => setCreateForm({ ...createForm, name: e.target.value })} placeholder="MAIN DINING" />
          <Input label="Slug" value={createForm.slug} onChange={(e) => setCreateForm({ ...createForm, slug: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} placeholder="main-dining" />
          <div className="grid grid-cols-2 gap-3">
            <Input label="Room Width (cm)" type="number" value={createForm.roomWidth} onChange={(e) => setCreateForm({ ...createForm, roomWidth: e.target.value })} />
            <Input label="Room Depth (cm)" type="number" value={createForm.roomDepth} onChange={(e) => setCreateForm({ ...createForm, roomDepth: e.target.value })} />
          </div>
          <Input label="Grid Unit (cm)" type="number" value={createForm.gridUnit} onChange={(e) => setCreateForm({ ...createForm, gridUnit: e.target.value })} />
          {createError && <p className="font-mono text-xs text-danger">{createError}</p>}
          <div className="flex gap-2 pt-2">
            <Button onClick={handleCreate} loading={creating}>CREATE</Button>
            <Button variant="ghost" onClick={() => setCreateOpen(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      <InUseBlockersModal
        open={!!deleteBlocked}
        title="FLOOR PLAN IS STILL IN USE"
        name={deleteBlocked?.name ?? ''}
        summary={deleteBlocked ? summariseFloorPlanBlockers(deleteBlocked.blockers, 'plan') : ''}
        blockers={deleteBlocked?.blockers ?? []}
        onClose={() => setDeleteBlocked(null)}
      />
    </div>
  )
}
