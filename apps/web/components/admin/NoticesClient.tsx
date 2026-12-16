'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { getActiveVenueId } from '@/lib/active-venue'
import { formatDate } from '@/lib/utils'
import { StaffEventsPanel } from '@/components/admin/StaffEventsPanel'
import { AudiencePicker, type AudienceRow } from '@/components/admin/AudiencePicker'
import type { NoticeResponseVisibility } from '@/lib/notice-visibility'

interface CalendarNoticeSummary {
  id: string
  kind: string
  visibility: string
  startsAt: string
  endsAt: string | null
  recurrenceRule: string | null
}

interface Notice {
  id: string
  title: string
  body: string
  priority: string
  pinned: boolean
  requiresAck: boolean
  isActive: boolean
  venueId: string
  venueName?: string
  departmentId: string | null
  departmentName: string | null
  audiences: { kind: string; targetId: string }[]
  /** Per-person targeting (retrain notices). 0 = not recipient-targeted. */
  recipientCount?: number
  /** Present when this notice is a calendar notification; edit it in the calendar. */
  calendarNotification?: CalendarNoticeSummary | null
  ackCount: number
  applicableCount: number
  createdAt: string
}
interface Venue { id: string; name: string }
interface Department { id: string; name: string; venueId: string }
interface Section { id: string; name: string; venueId: string; departmentId: string }
interface Position { id: string; name: string; venueId: string }
interface AckRow { id: string; name: string; acked: boolean; ackedAt: string | null }

const PRIORITY_OPTIONS = [
  { value: 'INFO', label: 'INFO' },
  { value: 'IMPORTANT', label: 'IMPORTANT' },
  { value: 'URGENT', label: 'URGENT' },
]

const EMPTY = { title: '', body: '', priority: 'INFO', pinned: false, requiresAck: false, audiences: [] as AudienceRow[] }


export function NoticesClient({ role, sessionVenueId, defaultVenueId }: { role: string; sessionVenueId: string; defaultVenueId?: string }) {
  const activeVenueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [view, setView] = useState<'notices' | 'staff'>('notices')
  const [notices, setNotices] = useState<Notice[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [departments, setDepartments] = useState<Department[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [positions, setPositions] = useState<Position[]>([])
  const [loading, setLoading] = useState(true)

  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<Notice | null>(null)
  const [form, setForm] = useState({ ...EMPTY, venueId: getActiveVenueId(role, sessionVenueId, defaultVenueId) })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const [acksFor, setAcksFor] = useState<Notice | null>(null)
  const [ackRows, setAckRows] = useState<AckRow[]>([])

  const [visibility, setVisibility] = useState<NoticeResponseVisibility | null>(null)
  const [canEditVisibility, setCanEditVisibility] = useState(false)
  const [savingVisibility, setSavingVisibility] = useState(false)
  const [visibilityError, setVisibilityError] = useState('')
  const [visibilitySaved, setVisibilitySaved] = useState(false)

  async function load() {
    const venueParam = activeVenueId ? `?venueId=${encodeURIComponent(activeVenueId)}` : ''
    const [nR, vR, dR, secR, pR] = await Promise.all([
      fetch(`/api/admin/notices${venueParam}`),
      fetch('/api/admin/venues'),
      fetch('/api/admin/departments'),
      fetch('/api/admin/sections'),
      fetch(`/api/admin/positions${venueParam}`),
    ])
    const [nData, vData, dData, secData, pData] = await Promise.all([
      nR.json(), vR.json(), dR.json(), secR.json(), pR.json(),
    ])
    setNotices(Array.isArray(nData) ? nData : [])
    setVenues(vData)
    setDepartments(dData)
    setSections(Array.isArray(secData) ? secData : [])
    setPositions(Array.isArray(pData) ? pData : [])
    // Response visibility is a VENUE setting. Under ALL VENUES there is no
    // single venue to read, so never show (or silently read) home data.
    if (!activeVenueId) {
      setVisibility(null)
      setCanEditVisibility(false)
      setVisibilityError('')
    } else {
      const settingsR = await fetch(`/api/admin/notices/settings${venueParam}`)
      const settingsData = await settingsR.json().catch(() => ({}))
      if (settingsR.ok && settingsData?.visibility) {
        setVisibility(settingsData.visibility)
        setCanEditVisibility(!!settingsData.canEdit)
      } else {
        setVisibilityError(settingsData?.error ?? 'COULD NOT LOAD RESPONSE SETTINGS')
      }
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  useEffect(() => {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('tab') === 'staff') setView('staff')
  }, [])

  function openCreate() {
    if (!activeVenueId) return
    setEditing(null)
    setForm({ ...EMPTY, venueId: activeVenueId })
    setError(''); setOpen(true)
  }
  function openEdit(n: Notice) {
    setEditing(n)
    setForm({
      title: n.title, body: n.body, priority: n.priority, pinned: n.pinned, requiresAck: n.requiresAck, venueId: n.venueId,
      audiences: (n.audiences ?? []).length
        ? n.audiences.map((a) => ({ kind: a.kind as AudienceRow['kind'], targetId: a.targetId }))
        : n.departmentId
          ? [{ kind: 'DEPARTMENT' as const, targetId: n.departmentId }]
          : [],
    })
    setError(''); setOpen(true)
  }

  async function save() {
    if (!form.title.trim() || !form.body.trim()) { setError('TITLE AND BODY ARE REQUIRED'); return }
    if (!form.venueId) { setError('SELECT A VENUE'); return }
    setSaving(true); setError('')
    const url = editing ? `/api/admin/notices/${editing.id}` : '/api/admin/notices'
    const method = editing ? 'PUT' : 'POST'
    const r = await fetch(url, {
      method, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...form, departmentId: null, audiences: form.audiences }),
    })
    setSaving(false)
    if (!r.ok) { const d = await r.json(); setError(d.error ?? 'SAVE FAILED'); return }
    setOpen(false); load()
  }

  async function toggleActive(n: Notice) {
    if (!activeVenueId) return
    await fetch(`/api/admin/notices/${n.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ isActive: !n.isActive }) })
    load()
  }
  async function remove(n: Notice) {
    if (!activeVenueId) return
    if (!confirm(`DELETE NOTICE "${n.title}"?`)) return
    await fetch(`/api/admin/notices/${n.id}`, { method: 'DELETE' })
    load()
  }
  async function showAcks(n: Notice) {
    setAcksFor(n)
    const r = await fetch(`/api/admin/notices/${n.id}/acks`)
    const d = await r.json()
    setAckRows(d.staff ?? [])
  }

  function toggleVisibility(kind: 'noticeAcks' | 'staffEventRsvps', target: 'MANAGER' | 'STAFF') {
    setVisibility((v) => v ? { ...v, [kind]: { ...v[kind], [target]: !v[kind][target] } } : v)
    setVisibilitySaved(false)
    setVisibilityError('')
  }

  async function saveVisibility() {
    if (!visibility) return
    if (!activeVenueId) { setVisibilityError('SELECT A VENUE IN THE LEFT PANEL'); return }
    setSavingVisibility(true)
    setVisibilityError('')
    setVisibilitySaved(false)
    const r = await fetch('/api/admin/notices/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId: activeVenueId, ...visibility }),
    })
    const d = await r.json().catch(() => ({}))
    setSavingVisibility(false)
    if (!r.ok) { setVisibilityError(d.error ?? 'SAVE FAILED'); return }
    if (d.visibility) setVisibility(d.visibility)
    setVisibilitySaved(true)
  }

  const audienceOptions: Record<AudienceRow['kind'], { value: string; label: string }[]> = {
    DEPARTMENT: departments.filter((d) => d.venueId === form.venueId).map((d) => ({ value: d.id, label: d.name })),
    SECTION: sections.filter((s) => s.venueId === form.venueId).map((s) => ({ value: s.id, label: s.name })),
    POSITION: positions.filter((p) => p.venueId === form.venueId).map((p) => ({ value: p.id, label: p.name })),
  }

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest">NOTICES</h1>
          <p className="font-mono text-xs text-grey-light mt-1 uppercase">POST WHAT&apos;S GOING ON — STAFF SEE IT ON THEIR PHONE</p>
        </div>
        {view === 'notices' && <Button size="sm" onClick={openCreate} disabled={!activeVenueId} title={!activeVenueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}>+ NEW NOTICE</Button>}
      </div>

      <div className="flex gap-2 border-b border-grey-mid pb-2">
        <button
          onClick={() => setView('notices')}
          className={`font-mono text-xs uppercase tracking-wider px-3 py-1.5 border ${view === 'notices' ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'} transition-colors`}
        >
          NOTICES
        </button>
        <button
          onClick={() => setView('staff')}
          className={`font-mono text-xs uppercase tracking-wider px-3 py-1.5 border ${view === 'staff' ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'} transition-colors`}
        >
          STAFF EVENTS
        </button>
      </div>

      <div className="border border-grey-mid p-3 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">NOTICE RESPONSES</h3>
          <span className="font-mono text-2xs uppercase text-grey-light border border-grey-mid px-1.5 py-0.5">WORKER APP ONLY</span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light">
          WHO CAN SEE ACKNOWLEDGEMENTS AND STAFF-EVENT RSVPS ON THEIR PHONE. ADMIN IS ALWAYS ON; THIS NEVER HIDES RESPONSES FROM THE ADMIN PANEL.
        </p>
        <p className="font-mono text-2xs uppercase text-danger">
          TURNING STAFF-EVENT RSVPS ON FOR STAFF EXPOSES EVERY STAFF MEMBER&apos;S DECLINE REASON.
        </p>
        {!activeVenueId ? (
          <p className="font-mono text-xs uppercase text-warning">
            SELECT A VENUE IN THE LEFT PANEL TO MANAGE NOTICE RESPONSES
          </p>
        ) : !visibility ? (
          visibilityError ? (
            <p className="font-mono text-xs uppercase text-danger">{visibilityError}</p>
          ) : (
            <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
          )
        ) : (
          <div className="space-y-2">
            {([
              { key: 'noticeAcks' as const, label: 'NOTICE ACKNOWLEDGEMENTS' },
              { key: 'staffEventRsvps' as const, label: 'STAFF-EVENT RSVPS' },
            ]).map((row) => (
              <div key={row.key} className="flex items-center justify-between gap-2 flex-wrap border border-grey-mid p-2">
                <span className="font-mono text-xs uppercase text-white">{row.label}</span>
                <div className="flex items-center gap-4">
                  {(['MANAGER', 'STAFF'] as const).map((target) => (
                    canEditVisibility ? (
                      <label key={target} className="flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={visibility[row.key][target]}
                          onChange={() => toggleVisibility(row.key, target)}
                          className="w-4 h-4 accent-white"
                        />
                        <span className="font-mono text-2xs uppercase text-grey-light">{target}</span>
                      </label>
                    ) : (
                      <span key={target} className="font-mono text-2xs uppercase text-grey-light">
                        {target} {visibility[row.key][target] ? 'ON' : 'OFF'}
                      </span>
                    )
                  ))}
                  <label className="flex items-center gap-1.5 opacity-60">
                    <input type="checkbox" checked disabled className="w-4 h-4 accent-white" />
                    <span className="font-mono text-2xs uppercase text-grey-light">ADMIN ON</span>
                  </label>
                </div>
              </div>
            ))}
            <div className="flex items-center gap-3 flex-wrap">
              {canEditVisibility && (
                <Button size="sm" onClick={saveVisibility} loading={savingVisibility} disabled={!activeVenueId}>SAVE RESPONSE SETTINGS</Button>
              )}
              {visibilitySaved && <span className="font-mono text-xs uppercase text-success">SAVED</span>}
              {visibilityError && <span className="font-mono text-xs uppercase text-danger">{visibilityError}</span>}
            </div>
          </div>
        )}
      </div>

      {view === 'staff' ? (
        <StaffEventsPanel role={role} sessionVenueId={sessionVenueId} defaultVenueId={defaultVenueId} />
      ) : (
        <>
      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : notices.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">NO NOTICES YET.</p>
      ) : (
        <div className="space-y-2">
          {notices.map((n) => (
            <div key={n.id} className={`bg-grey-dark border border-grey-mid p-4 ${!n.isActive ? 'opacity-50' : ''} ${n.priority === 'URGENT' ? 'status-bar-danger' : n.priority === 'IMPORTANT' ? 'status-bar-warning' : ''}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    {n.pinned && <span className="font-mono text-xs text-accent">📌</span>}
                    <span className="font-mono text-sm font-semibold uppercase text-white">{n.title}</span>
                    <Badge variant={n.priority === 'URGENT' ? 'danger' : n.priority === 'IMPORTANT' ? 'warning' : 'default'}>{n.priority}</Badge>
                    {n.calendarNotification && <Badge variant="warning">CALENDAR</Badge>}
                    <Badge>
                      {(n.recipientCount ?? 0) > 0
                        ? `${n.recipientCount} ${n.recipientCount === 1 ? 'PERSON' : 'PEOPLE'}`
                        : n.audiences.length === 0
                          ? n.departmentName ?? 'WHOLE VENUE'
                          : `${n.audiences.length} TARGET${n.audiences.length === 1 ? '' : 'S'}`}
                    </Badge>
                    {!n.isActive && <Badge variant="danger">INACTIVE</Badge>}
                  </div>
                  <p className="font-sans text-xs text-grey-light mt-1 whitespace-pre-wrap">{n.body}</p>
                  <p className="font-mono text-xs text-grey-light mt-1">{formatDate(n.createdAt)}</p>
                  {!activeVenueId && (
                    <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
                      VENUE: {n.venueName ?? n.venueId}
                    </p>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-3 pt-2 mt-2 border-t border-grey-mid">
                {n.requiresAck && (
                  <button onClick={() => showAcks(n)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                    READ {n.ackCount}/{n.applicableCount}
                  </button>
                )}
                {n.calendarNotification ? (
                  <>
                    <Link
                      href={`/admin/calendar?notification=${n.calendarNotification.id}&month=${n.calendarNotification.startsAt.slice(0, 7)}`}
                      className="font-mono text-xs uppercase text-accent hover:text-white transition-colors"
                    >
                      OPEN IN CALENDAR →
                    </Link>
                    <span className="font-mono text-2xs uppercase text-grey-light self-center">
                      EDIT THIS IN THE CALENDAR
                    </span>
                  </>
                ) : activeVenueId ? (
                  <>
                    <button onClick={() => toggleActive(n)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">{n.isActive ? 'DEACTIVATE' : 'ACTIVATE'}</button>
                    <button onClick={() => openEdit(n)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">EDIT</button>
                  </>
                ) : null}
                {activeVenueId ? (
                  <button onClick={() => remove(n)} className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors">DELETE</button>
                ) : (
                  <span className="font-mono text-2xs uppercase text-grey-light self-center">
                    SELECT A VENUE IN THE LEFT PANEL TO EDIT
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
        </>
      )}

      {/* Editor */}
      <Modal isOpen={open} onClose={() => setOpen(false)} title={editing ? 'EDIT NOTICE' : 'NEW NOTICE'} size="md">
        <div className="space-y-4">
          <Input label="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="STAFF MEETING FRIDAY 3PM" />
          <Textarea label="Body" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder="Details staff need to know..." />
          <div className="grid grid-cols-2 gap-3">
            <div>
              <div className="font-mono text-xs uppercase text-grey-light tracking-wider">Venue</div>
              <div className="font-mono text-xs text-white uppercase">
                {venues.find((v) => v.id === form.venueId)?.name ?? 'SELECT A VENUE IN THE LEFT PANEL'}
              </div>
            </div>
            <Select label="Priority" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} options={PRIORITY_OPTIONS} />
          </div>

          <AudiencePicker
            audiences={form.audiences}
            onChange={(audiences) => setForm((f) => ({ ...f, audiences }))}
            options={audienceOptions}
          />
          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.pinned} onChange={(e) => setForm({ ...form, pinned: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">PIN TO TOP</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input type="checkbox" checked={form.requiresAck} onChange={(e) => setForm({ ...form, requiresAck: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">REQUIRE ACKNOWLEDGEMENT</span>
            </label>
          </div>
          {error && <p className="font-mono text-xs text-danger">{error}</p>}
          <div className="flex gap-2 pt-2">
            <Button onClick={save} loading={saving}>SAVE</Button>
            <Button variant="ghost" onClick={() => setOpen(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      {/* Acks */}
      <Modal isOpen={!!acksFor} onClose={() => setAcksFor(null)} title={`READ BY — ${acksFor?.title ?? ''}`} size="sm">
        <div className="space-y-1">
          {ackRows.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NO APPLICABLE STAFF.</p>
          ) : (
            ackRows.map((s) => (
              <div key={s.id} className="flex items-center justify-between border border-grey-mid p-2">
                <span className="font-mono text-xs text-white">{s.name}</span>
                {s.acked ? (
                  <span className="font-mono text-xs text-success">✓ {s.ackedAt ? formatDate(s.ackedAt) : ''}</span>
                ) : (
                  <span className="font-mono text-xs text-grey-light">NOT YET</span>
                )}
              </div>
            ))
          )}
        </div>
      </Modal>
    </div>
  )
}
