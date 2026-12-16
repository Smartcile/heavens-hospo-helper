'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { Modal } from '@/components/ui/Modal'
import { AudiencePicker, type AudienceRow } from '@/components/admin/AudiencePicker'
import { StaffEventResponses, type StaffEventResponseRow } from '@/components/StaffEventResponses'
import { useWorkerImmersive } from '@/components/worker/useWorkerImmersive'
import { formatDateDMY } from '@/lib/date-nav'
import { staffEventRangeLabel, type AttendanceCounts } from '@/lib/staff-events'

type Audience = AudienceRow

interface WorkerNoticeAccess {
  canView: boolean
  canPost: boolean
  canDelete: boolean
}

interface RefOption {
  id: string
  name: string
}

interface StaffLite {
  id: string
  firstName: string
  lastName: string
  departmentId: string | null
  sections: { sectionId: string }[]
  positions: { positionId: string }[]
}

interface StaffEventRow {
  id: string
  title: string
  description: string | null
  location: string | null
  startsAt: string
  endsAt: string | null
  allDay: boolean
  attendanceRequired: boolean
  allowMaybe: boolean
  requireDeclineReason: boolean
  responseDeadline: string | null
  notes: string | null
  status: string
  reminderSentAt: string | null
  audiences: Audience[]
  inviteCount: number
  attendance?: AttendanceCounts
}

interface ManageDetail extends StaffEventRow {
  venueTimezone?: string | null
  invites: {
    id: string
    staffId: string
    staffName: string
    departmentName: string | null
    positionNames?: string[]
    response?: string
    reason?: string | null
    respondedAt?: string | null
  }[]
}

interface Refs {
  departments: RefOption[]
  sections: RefOption[]
  positions: RefOption[]
  staff: StaffLite[]
}

const EMPTY_REFS: Refs = { departments: [], sections: [], positions: [], staff: [] }

const STATUS_TONE: Record<string, string> = {
  DRAFT: 'text-warning border-warning/50',
  PUBLISHED: 'text-success border-success/50',
  CANCELLED: 'text-danger border-danger/50',
}

function todayKey(): string {
  return new Date().toISOString().slice(0, 10)
}

function dateOf(iso: string): string {
  return iso.slice(0, 10)
}

function timeOf(iso: string | null): string {
  return iso ? iso.slice(11, 16) : ''
}

/** Day-first label; a multi-day event names both days. */
function whenLabel(e: Pick<StaffEventRow, 'startsAt' | 'endsAt' | 'allDay'>): string {
  const range = staffEventRangeLabel(e.startsAt, e.endsAt, e.allDay)
  if (range) return e.allDay ? `${range} · ALL DAY` : range
  const day = formatDateDMY(dateOf(e.startsAt))
  if (e.allDay) return `${day} · ALL DAY`
  return `${day} · ${timeOf(e.startsAt)}–${timeOf(e.endsAt)}`
}

const EMPTY_FORM = {
  title: '',
  description: '',
  location: '',
  date: todayKey(),
  /** "" = the event closes on `date` (the everyday single-day event). */
  endDate: '',
  startTime: '18:00',
  endTime: '20:00',
  allDay: false,
  attendanceRequired: true,
  allowMaybe: true,
  requireDeclineReason: false,
  responseDeadlineDate: '',
  responseDeadlineTime: '',
  notes: '',
  audiences: [] as Audience[],
  staffIds: [] as string[],
  publish: true,
}

const FIELD =
  'w-full h-11 bg-black border border-grey-mid text-white font-mono text-xs px-2 outline-none focus:border-white'
const LABEL = 'block font-mono text-xs uppercase text-grey-light mb-1'

/**
 * Phone-first staff-event management, rendered inside `/w/notices`. Mirrors the
 * admin editor but calls the venue-locked worker routes; import-from-email and
 * the attendance PDF deliberately stay in the admin panel.
 */
export function WorkerStaffEventsPanel({
  access,
  canViewResponses,
}: {
  access: WorkerNoticeAccess
  /** Venue setting for the STAFF_EVENT_RSVPS response kind. */
  canViewResponses: boolean
}) {
  const router = useRouter()
  const [events, setEvents] = useState<StaffEventRow[]>([])
  const [refs, setRefs] = useState<Refs>(EMPTY_REFS)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<StaffEventRow | null>(null)
  const [form, setForm] = useState({ ...EMPTY_FORM })
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  // A create has no existing invitees to protect. An edit only knows the real
  // specific-people list once the manage detail lands; until then SAVE omits
  // `staffIds` so the server derives them from the existing rows instead of
  // treating an empty list as "whole venue".
  const [staffIdsLoaded, setStaffIdsLoaded] = useState(true)

  const [busy, setBusy] = useState<string | null>(null)
  const [attendance, setAttendance] = useState<{
    title: string
    loading: boolean
    error: string
    attendance?: AttendanceCounts
    invites?: StaffEventResponseRow[]
    venueTimezone?: string | null
  } | null>(null)

  useWorkerImmersive(editorOpen || !!attendance)

  async function load() {
    const [eR, rR] = await Promise.all([
      fetch('/api/worker/staff-events'),
      fetch('/api/worker/staff-events/refs'),
    ])
    if (eR.status === 401) { router.push('/w/login'); return }
    const eData = await eR.json().catch(() => ({}))
    if (!eR.ok) {
      setError(eData.error ?? 'COULD NOT LOAD STAFF EVENTS')
      setLoading(false)
      return
    }
    setEvents(Array.isArray(eData.events) ? eData.events : [])
    if (rR.ok) {
      const rData = await rR.json().catch(() => ({}))
      setRefs({
        departments: Array.isArray(rData.departments) ? rData.departments : [],
        sections: Array.isArray(rData.sections) ? rData.sections : [],
        positions: Array.isArray(rData.positions) ? rData.positions : [],
        staff: Array.isArray(rData.staff) ? rData.staff : [],
      })
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  function openCreate() {
    setEditing(null)
    setForm({ ...EMPTY_FORM })
    setFormError('')
    setError('')
    setStaffIdsLoaded(true)
    setEditorOpen(true)
  }

  async function openEdit(e: StaffEventRow) {
    setEditing(e)
    setStaffIdsLoaded(false)
    setForm({
      title: e.title,
      description: e.description ?? '',
      location: e.location ?? '',
      date: dateOf(e.startsAt),
      endDate: e.endsAt && dateOf(e.endsAt) !== dateOf(e.startsAt) ? dateOf(e.endsAt) : '',
      startTime: timeOf(e.startsAt) || '18:00',
      endTime: timeOf(e.endsAt) || '20:00',
      allDay: e.allDay,
      attendanceRequired: e.attendanceRequired,
      allowMaybe: e.allowMaybe,
      requireDeclineReason: e.requireDeclineReason,
      responseDeadlineDate: e.responseDeadline ? dateOf(e.responseDeadline) : '',
      responseDeadlineTime: e.responseDeadline ? timeOf(e.responseDeadline) : '',
      notes: e.notes ?? '',
      audiences: e.audiences ?? [],
      staffIds: [],
      publish: true,
    })
    setFormError('')
    setError('')
    setEditorOpen(true)

    // Only people NOT already covered by the event's audiences are "specific
    // people"; sending every invite back would freeze removed audiences.
    const r = await fetch(`/api/worker/staff-events/${e.id}?manage=1`)
    if (!r.ok) return
    const detail = (await r.json().catch(() => null)) as ManageDetail | null
    if (!detail || !Array.isArray(detail.audiences) || !Array.isArray(detail.invites)) return
    const byId = new Map(refs.staff.map((s) => [s.id, s]))
    const covered = (s: StaffLite | undefined) => !s || detail.audiences.some((a) =>
      a.kind === 'DEPARTMENT' ? s.departmentId === a.targetId
        : a.kind === 'SECTION' ? s.sections.some((x) => x.sectionId === a.targetId)
          : s.positions.some((x) => x.positionId === a.targetId))
    setForm((f) => ({
      ...f,
      // If the staff list is unavailable, keep every invite rather than
      // silently dropping people on save.
      staffIds: refs.staff.length === 0
        ? detail.invites.map((i) => i.staffId)
        : detail.invites.filter((i) => !covered(byId.get(i.staffId))).map((i) => i.staffId),
    }))
    setStaffIdsLoaded(true)
  }

  const audienceOptions: Record<Audience['kind'], { value: string; label: string }[]> = {
    DEPARTMENT: refs.departments.map((d) => ({ value: d.id, label: d.name })),
    SECTION: refs.sections.map((s) => ({ value: s.id, label: s.name })),
    POSITION: refs.positions.map((p) => ({ value: p.id, label: p.name })),
  }

  function staffLabel(id: string): string {
    const p = refs.staff.find((s) => s.id === id)
    return p ? `${p.firstName} ${p.lastName}` : 'STAFF'
  }

  function addStaff(id: string) {
    if (!id) return
    setForm((f) => f.staffIds.includes(id) ? f : { ...f, staffIds: [...f.staffIds, id] })
  }

  async function save() {
    if (!form.title.trim()) { setFormError('TITLE IS REQUIRED'); return }
    setSaving(true)
    setFormError('')
    const payload: Record<string, unknown> = {
      ...form,
      publish: editing ? undefined : form.publish,
    }
    // The manage detail has not landed: omit the list entirely so the server
    // keeps the existing invitees. Sending `[]` on an audience-less event would
    // widen it to the whole venue.
    if (editing && !staffIdsLoaded) delete payload.staffIds
    const url = editing ? `/api/worker/staff-events/${editing.id}` : '/api/worker/staff-events'
    const r = await fetch(url, {
      method: editing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json().catch(() => ({}))
    setSaving(false)
    if (!r.ok) { setFormError(data.error ?? 'SAVE FAILED'); return }
    setEditorOpen(false)
    await load()
  }

  async function publish(e: StaffEventRow) {
    setBusy(e.id)
    setError('')
    const r = await fetch(`/api/worker/staff-events/${e.id}/publish`, { method: 'POST' })
    if (r.status === 401) { router.push('/w/login'); return }
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError(d.error ?? 'PUBLISH FAILED')
    }
    setBusy(null)
    await load()
  }

  async function remind(e: StaffEventRow) {
    setBusy(e.id)
    setError('')
    const r = await fetch(`/api/worker/staff-events/${e.id}/remind`, { method: 'POST' })
    if (r.status === 401) { router.push('/w/login'); return }
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError(d.error ?? 'REMIND FAILED')
    }
    setBusy(null)
    await load()
  }

  async function remove(e: StaffEventRow) {
    if (!confirm(`DELETE STAFF EVENT "${e.title}"? THE NOTICE IS REMOVED TOO.`)) return
    setBusy(e.id)
    setError('')
    const r = await fetch(`/api/worker/staff-events/${e.id}`, { method: 'DELETE' })
    if (r.status === 401) { router.push('/w/login'); return }
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError(d.error ?? 'DELETE FAILED')
    }
    setBusy(null)
    await load()
  }

  async function showAttendance(e: StaffEventRow) {
    setAttendance({ title: e.title, loading: true, error: '' })
    const r = await fetch(`/api/worker/staff-events/${e.id}/attendance`)
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setAttendance({ title: e.title, loading: false, error: data.error ?? 'COULD NOT LOAD RESPONSES' })
      return
    }
    setAttendance({
      title: e.title,
      loading: false,
      error: '',
      attendance: data.attendance,
      invites: Array.isArray(data.invites) ? data.invites : [],
      // `respondedAt` is a real instant; the shared list renders it in the
      // venue's wall clock, not the phone's or the server's.
      venueTimezone: data.venueTimezone ?? null,
    })
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <p className="font-mono text-xs uppercase text-grey-light">INVITE STAFF, TRACK ATTENDANCE, SEND REMINDERS</p>
        {access.canPost && (
          <button
            onClick={openCreate}
            className="h-11 px-3 bg-white text-black border border-white font-mono font-bold text-xs uppercase tracking-wider"
          >
            + NEW STAFF EVENT
          </button>
        )}
      </div>

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : events.length === 0 ? (
        <p className="font-mono text-xs text-grey-light">NO STAFF EVENTS YET.</p>
      ) : (
        <div className="space-y-2">
          {events.map((e) => {
            // The server strips the counts for a role that may not see RSVPs;
            // gate again here so a stale payload can never leak them.
            const showCounts = canViewResponses && !!e.attendance
            const pending = showCounts ? e.attendance?.pending ?? 0 : 0
            return (
              <div key={e.id} className="bg-grey-dark border border-grey-mid p-3 space-y-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-sm font-semibold uppercase text-white">{e.title}</span>
                  <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${STATUS_TONE[e.status] ?? 'text-grey-light border-grey-mid'}`}>
                    {e.status}
                  </span>
                  <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
                    {e.attendanceRequired ? 'REQUIRED' : 'OPTIONAL'}
                  </span>
                  {e.allowMaybe && (
                    <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">MAYBE</span>
                  )}
                  {e.reminderSentAt && (
                    <span className="font-mono text-2xs uppercase text-warning">REMINDER SENT</span>
                  )}
                </div>
                <p className="font-mono text-xs uppercase text-grey-light">
                  {whenLabel(e)} · {e.location?.trim() || 'LOCATION TBC'}
                </p>
                {showCounts && e.attendance ? (
                  <p className="font-mono text-xs text-grey-light">
                    <span className="text-success">{e.attendance.accepted} YES</span> ·{' '}
                    <span className="text-danger">{e.attendance.declined} NO</span> ·{' '}
                    <span className="text-warning">{e.attendance.maybe} MAYBE</span> ·{' '}
                    <span>{e.attendance.pending} NO REPLY</span>
                  </p>
                ) : (
                  <p className="font-mono text-xs uppercase text-grey-light">{e.inviteCount} INVITED</p>
                )}
                <div className="flex flex-wrap gap-3 pt-2 border-t border-grey-mid">
                  {/* The attendance route only serves PUBLISHED events, so a
                      DRAFT/CANCELLED row must not offer a dead action. */}
                  {canViewResponses && e.status === 'PUBLISHED' && (
                    <button onClick={() => showAttendance(e)} className="h-11 font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                      ATTENDANCE
                    </button>
                  )}
                  {access.canPost && e.status === 'DRAFT' && (
                    <button onClick={() => publish(e)} disabled={busy === e.id} className="h-11 font-mono text-xs uppercase text-success hover:text-white transition-colors disabled:opacity-40">
                      PUBLISH
                    </button>
                  )}
                  {access.canPost && e.status === 'PUBLISHED' && (!showCounts || pending > 0) && (
                    <button onClick={() => remind(e)} disabled={busy === e.id} className="h-11 font-mono text-xs uppercase text-warning hover:text-white transition-colors disabled:opacity-40">
                      {busy === e.id ? 'REMINDING…' : 'REMIND NO-REPLIES'}
                    </button>
                  )}
                  {access.canPost && (
                    <button onClick={() => openEdit(e)} className="h-11 font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                      EDIT
                    </button>
                  )}
                  {access.canDelete && (
                    <button onClick={() => remove(e)} disabled={busy === e.id} className="h-11 font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors disabled:opacity-40">
                      DELETE
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}

      <Modal isOpen={editorOpen} onClose={() => setEditorOpen(false)} title={editing ? 'EDIT STAFF EVENT' : 'NEW STAFF EVENT'} size="md">
        <div className="space-y-4">
          <div>
            <label className={LABEL}>Title</label>
            <input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="TEAM BRIEFING" className={FIELD} />
          </div>
          <div>
            <label className={LABEL}>Description / agenda</label>
            <textarea
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              rows={3}
              placeholder="What the event is about"
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
          </div>
          <div>
            <label className={LABEL}>Location</label>
            <input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="FUNCTION ROOM / ONLINE / TBC" className={FIELD} />
          </div>
          <div>
            <label className={LABEL}>Date</label>
            <input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className={FIELD} />
          </div>
          <label className="flex items-center gap-2 cursor-pointer min-h-11">
            <input type="checkbox" checked={form.allDay} onChange={(e) => setForm({ ...form, allDay: e.target.checked })} className="w-4 h-4 accent-white" />
            <span className="font-mono text-xs uppercase text-white">ALL DAY</span>
          </label>
          {!form.allDay && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={LABEL}>Start</label>
                <input type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} className={FIELD} />
              </div>
              <div>
                <label className={LABEL}>End</label>
                <input type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} className={FIELD} />
              </div>
            </div>
          )}
          <div>
            <label className={LABEL}>End date (optional — blank = same day)</label>
            <input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} className={FIELD} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={LABEL}>Response deadline (optional)</label>
              <input type="date" value={form.responseDeadlineDate} onChange={(e) => setForm({ ...form, responseDeadlineDate: e.target.value })} className={FIELD} />
            </div>
            <div>
              <label className={LABEL}>Deadline time</label>
              <input type="time" value={form.responseDeadlineTime} onChange={(e) => setForm({ ...form, responseDeadlineTime: e.target.value })} className={FIELD} />
            </div>
          </div>
          <div>
            <label className={LABEL}>Notes (dress code, what to bring)</label>
            <textarea
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              rows={2}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
          </div>

          <div className="flex flex-wrap gap-x-4">
            <label className="flex items-center gap-2 cursor-pointer min-h-11">
              <input type="checkbox" checked={form.attendanceRequired} onChange={(e) => setForm({ ...form, attendanceRequired: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">ATTENDANCE REQUIRED</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer min-h-11">
              <input type="checkbox" checked={form.allowMaybe} onChange={(e) => setForm({ ...form, allowMaybe: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">ALLOW MAYBE</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer min-h-11">
              <input type="checkbox" checked={form.requireDeclineReason} onChange={(e) => setForm({ ...form, requireDeclineReason: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">REQUIRE DECLINE REASON</span>
            </label>
            {!editing && (
              <label className="flex items-center gap-2 cursor-pointer min-h-11">
                <input type="checkbox" checked={form.publish} onChange={(e) => setForm({ ...form, publish: e.target.checked })} className="w-4 h-4 accent-white" />
                <span className="font-mono text-xs uppercase text-white">PUBLISH &amp; NOTIFY NOW</span>
              </label>
            )}
          </div>

          <AudiencePicker
            audiences={form.audiences}
            onChange={(audiences) => setForm((f) => ({ ...f, audiences }))}
            options={audienceOptions}
            wholeVenueHint="WHOLE VENUE — ADD TARGETS OR PICK SPECIFIC PEOPLE."
          />

          <div className="border border-grey-mid p-3 space-y-2">
            <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Specific people</label>
            {editing && !staffIdsLoaded && (
              <p className="font-mono text-2xs uppercase text-warning">
                INVITEES ARE NOT LOADED YET — SAVING KEEPS THE EXISTING ONES.
              </p>
            )}
            {form.staffIds.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {form.staffIds.map((id) => (
                  <span key={id} className="inline-flex items-center gap-1.5 border border-grey-mid px-2 py-0.5 font-mono text-xs uppercase text-white">
                    {staffLabel(id)}
                    <button type="button" onClick={() => setForm((f) => ({ ...f, staffIds: f.staffIds.filter((x) => x !== id) }))} className="text-grey-light hover:text-danger transition-colors">✕</button>
                  </span>
                ))}
              </div>
            )}
            <select
              value=""
              disabled={editing !== null && !staffIdsLoaded}
              onChange={(e) => { addStaff(e.target.value); e.currentTarget.value = '' }}
              className={FIELD}
            >
              <option value="">+ ADD A PERSON</option>
              {refs.staff.filter((s) => !form.staffIds.includes(s.id)).map((s) => (
                <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>
              ))}
            </select>
          </div>

          {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
          <div className="flex gap-2 pt-2">
            <button
              onClick={save}
              disabled={saving}
              className="h-11 px-4 bg-white text-black border border-white font-mono font-bold text-xs uppercase tracking-wider disabled:opacity-40"
            >
              {saving ? 'SAVING…' : editing ? 'SAVE' : form.publish ? 'CREATE & NOTIFY' : 'SAVE DRAFT'}
            </button>
            <button
              onClick={() => setEditorOpen(false)}
              className="h-11 px-4 border border-grey-mid font-mono text-xs uppercase text-grey-light hover:border-white hover:text-white transition-colors"
            >
              CANCEL
            </button>
          </div>
        </div>
      </Modal>

      <Modal isOpen={!!attendance} onClose={() => setAttendance(null)} title={`ATTENDANCE — ${attendance?.title ?? ''}`} size="md">
        <div className="space-y-3">
          {attendance?.loading ? (
            <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
          ) : attendance?.error ? (
            <p className="font-mono text-xs uppercase text-danger">{attendance.error}</p>
          ) : attendance?.attendance ? (
            <StaffEventResponses
              attendance={attendance.attendance}
              invites={attendance.invites ?? []}
              venueTimezone={attendance.venueTimezone}
            />
          ) : (
            <p className="font-mono text-xs text-grey-light">NO RESPONSES.</p>
          )}
        </div>
      </Modal>
    </div>
  )
}
