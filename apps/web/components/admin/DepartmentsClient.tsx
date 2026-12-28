'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'

interface Department {
  id: string
  name: string
  venueId: string
  colour: string | null
  isActive: boolean
  venue: { id: string; name: string }
}

interface Venue { id: string; name: string }

interface FormState {
  name: string
  venueId: string
  colour: string
}

const EMPTY_FORM: FormState = { name: '', venueId: '', colour: '#6B6B6B' }

const DEPT_COLOURS = [
  { value: '#F87171', label: 'RED' }, { value: '#FB923C', label: 'ORANGE' }, { value: '#FACC15', label: 'AMBER' },
  { value: '#A3E635', label: 'LIME' }, { value: '#4ADE80', label: 'GREEN' }, { value: '#34D399', label: 'EMERALD' },
  { value: '#2DD4BF', label: 'TEAL' }, { value: '#22D3EE', label: 'CYAN' }, { value: '#38BDF8', label: 'SKY' },
  { value: '#60A5FA', label: 'BLUE' }, { value: '#818CF8', label: 'INDIGO' }, { value: '#A78BFA', label: 'VIOLET' },
  { value: '#C084FC', label: 'PURPLE' }, { value: '#E879F9', label: 'FUCHSIA' }, { value: '#F472B6', label: 'PINK' },
  { value: '#FB7185', label: 'ROSE' }, { value: '#78716C', label: 'BROWN' }, { value: '#A3A3A3', label: 'SILVER' },
  { value: '#6B6B6B', label: 'GREY' }, { value: '#F5F5F5', label: 'WHITE' },
]

export function DepartmentsClient({ venueId }: { role?: string; venueId: string }) {
  const [departments, setDepartments] = useState<Department[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [loading, setLoading] = useState(true)
  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<Department | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const requestSeq = useRef(0)

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    const qs = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
    const [dR, vR] = await Promise.all([
      fetch(`/api/admin/departments${qs}`),
      fetch('/api/admin/venues'),
    ])
    const [depts, vens] = await Promise.all([dR.json(), vR.json()])
    // Ignore a response from a previous scope (or after unmount).
    if (seq !== requestSeq.current) return
    setDepartments(depts)
    setVenues(vens)
    setLoading(false)
  }, [venueId])

  useEffect(() => {
    // A scope change closes any open modal so a department can never be saved
    // against the previously selected venue.
    setModalOpen(false)
    setEditing(null)
    setForm(EMPTY_FORM)
    setError('')
    setLoading(true)
    load()
    return () => { requestSeq.current += 1 }
  }, [load])

  function openCreate() {
    if (!venueId) return
    setEditing(null)
    const usedHexes = new Set(departments.map((d) => d.colour).filter(Boolean) as string[])
    const avail = DEPT_COLOURS.filter((c) => !usedHexes.has(c.value) && c.value !== '#6B6B6B')
    if (avail.length === 0) {
      const fallback = DEPT_COLOURS.find((c) => !usedHexes.has(c.value))
      setForm({ ...EMPTY_FORM, venueId, colour: fallback ? fallback.value : DEPT_COLOURS[Math.floor(Math.random() * DEPT_COLOURS.length)].value })
    } else {
      setForm({ ...EMPTY_FORM, venueId, colour: avail[Math.floor(Math.random() * avail.length)].value })
    }
    setError('')
    setModalOpen(true)
  }

  function openEdit(d: Department) {
    setEditing(d)
    setForm({ name: d.name, venueId: d.venueId, colour: d.colour ?? '#6B6B6B' })
    setError('')
    setModalOpen(true)
  }

  async function handleSave() {
    if (!form.name.trim() || !form.venueId) { setError('Name and venue are required'); return }
    setSaving(true)
    setError('')

    const url = editing ? `/api/admin/departments/${editing.id}` : '/api/admin/departments'
    const method = editing ? 'PUT' : 'POST'
    const body = editing
      ? { name: form.name, colour: form.colour }
      : { name: form.name, venueId: form.venueId, colour: form.colour }

    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    if (!r.ok) {
      const data = await r.json()
      setError(data.error ?? 'SAVE FAILED')
      setSaving(false)
      return
    }

    setSaving(false)
    setModalOpen(false)
    load()
  }

  async function handleDelete(id: string) {
    if (!confirm('SOFT-DELETE THIS DEPARTMENT?')) return
    await fetch(`/api/admin/departments/${id}`, { method: 'DELETE' })
    load()
  }

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">DEPARTMENTS</h1>
        <Button onClick={openCreate} size="sm" disabled={!venueId} title={!venueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>+ NEW DEPARTMENT</Button>
      </div>

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="space-y-2">
          {departments.length === 0 && (
            <p className="font-mono text-xs text-grey-light">NO DEPARTMENTS FOUND.</p>
          )}
          {departments.map((d) => (
            <div key={d.id} className="bg-grey-dark border border-grey-mid p-4 flex items-center justify-between gap-4">
              <div className="flex items-center gap-3">
                {d.colour && (
                  <div className="w-3 h-3 flex-shrink-0 border border-grey-mid" style={{ backgroundColor: d.colour }} />
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold uppercase text-sm text-white">{d.name}</span>
                    <Badge variant={d.isActive ? 'success' : 'danger'}>
                      {d.isActive ? 'ACTIVE' : 'INACTIVE'}
                    </Badge>
                  </div>
                  {!venueId && (
                    <p className="font-mono text-xs text-grey-light">{d.venue.name}</p>
                  )}
                </div>
              </div>
              <div className="flex gap-3">
                <button onClick={() => openEdit(d)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                  EDIT
                </button>
                <button onClick={() => handleDelete(d.id)} className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors">
                  DELETE
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <Modal isOpen={modalOpen} onClose={() => setModalOpen(false)} title={editing ? 'EDIT DEPARTMENT' : 'NEW DEPARTMENT'}>
        <div className="space-y-4">
          {!editing && (
            <div>
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Venue</div>
              <div className="font-mono text-xs text-white uppercase">
                {venues.find((v) => v.id === form.venueId)?.name ?? 'SELECT A VENUE IN THE LEFT PANEL'}
              </div>
            </div>
          )}
          <Input
            label="Department Name"
            value={form.name}
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            placeholder="e.g. BAR"
          />
          <div className="flex flex-col gap-1">
            <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Colour</label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={form.colour}
                onChange={(e) => setForm({ ...form, colour: e.target.value })}
                className="w-10 h-8 bg-grey-dark border border-grey-mid cursor-pointer"
              />
              <Input
                value={form.colour}
                onChange={(e) => setForm({ ...form, colour: e.target.value })}
                className="font-mono"
              />
            </div>
          </div>
          {error && <p className="font-mono text-xs text-danger">{error}</p>}
          <div className="flex gap-2 pt-2">
            <Button onClick={handleSave} loading={saving}>SAVE</Button>
            <Button variant="ghost" onClick={() => setModalOpen(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>
    </div>
  )
}
