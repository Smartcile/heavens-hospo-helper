'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { groupWorkerNotices } from '@/lib/notice-groups'
import { formatDate } from '@/lib/utils'
import { Modal } from '@/components/ui/Modal'
import { useWorkerImmersive } from '@/components/worker/useWorkerImmersive'
import { StaffEventNoticeCard, type StaffEventNoticeData } from '@/components/worker/StaffEventNoticeCard'
import { WorkerStaffEventsPanel } from '@/components/worker/WorkerStaffEventsPanel'

interface Notice {
  id: string
  title: string
  body: string
  priority: string
  pinned: boolean
  requiresAck: boolean
  acked: boolean
  createdAt: string
  staffEvent?: StaffEventNoticeData
}

type AudienceKind = 'DEPARTMENT' | 'SECTION' | 'POSITION'
interface Audience { kind: AudienceKind; targetId: string }
interface RefOption { id: string; name: string }
interface NoticeOptions {
  departments: RefOption[]
  sections: RefOption[]
  positions: RefOption[]
}
interface ManageNotice {
  id: string
  title: string
  body: string
  priority: string
  pinned: boolean
  requiresAck: boolean
  isActive: boolean
  departmentId: string | null
  departmentName: string | null
  recipientCount: number
  audiences: Audience[]
  ackCount: number
  applicableCount: number
  createdAt: string
}
interface NoticeAccess { canView: boolean; canPost: boolean; canDelete: boolean }
interface CanViewResponses { noticeAcks: boolean; staffEventRsvps: boolean }
interface NoticeAckPerson { id: string; name: string; acked: boolean; ackedAt: string | null }
interface EventInviteRow {
  id: string
  staffName: string
  departmentName: string | null
  positionNames: string[]
  response: string
  reason: string | null
  respondedAt: string | null
}
interface AttendanceCounts {
  pending: number
  accepted: number
  declined: number
  maybe: number
  total: number
  responded: number
}
interface ResponsesModal {
  kind: 'notice' | 'event'
  title: string
  loading: boolean
  error: string
  noticeSummary?: { applicable: number; acked: number }
  noticeStaff?: NoticeAckPerson[]
  attendance?: AttendanceCounts
  invites?: EventInviteRow[]
}

const NONE_ACCESS: NoticeAccess = { canView: false, canPost: false, canDelete: false }
const NONE_CAN_VIEW: CanViewResponses = { noticeAcks: false, staffEventRsvps: false }
const EMPTY_OPTIONS: NoticeOptions = { departments: [], sections: [], positions: [] }
const EMPTY_FORM = {
  title: '',
  body: '',
  priority: 'INFO',
  pinned: false,
  requiresAck: false,
  isActive: true,
  departmentId: null as string | null,
  audiences: [] as Audience[],
}

const AUDIENCE_KINDS: { value: AudienceKind; label: string }[] = [
  { value: 'DEPARTMENT', label: 'DEPARTMENT' },
  { value: 'SECTION', label: 'SECTION' },
  { value: 'POSITION', label: 'ROLE' },
]

const PRIORITY_OPTIONS = ['INFO', 'IMPORTANT', 'URGENT']

// Module-level so it isn't remounted on every parent render (keeps focus).
function AddAudience({
  options,
  onAdd,
}: {
  options: Record<AudienceKind, RefOption[]>
  onAdd: (kind: AudienceKind, targetId: string) => void
}) {
  const [kind, setKind] = useState<AudienceKind>('DEPARTMENT')
  const [targetId, setTargetId] = useState('')
  const opts = options[kind] ?? []
  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={kind}
        onChange={(e) => { setKind(e.target.value as AudienceKind); setTargetId('') }}
        className="h-11 bg-black border border-grey-mid text-white font-mono text-xs uppercase px-2 outline-none focus:border-white"
      >
        {AUDIENCE_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
      </select>
      <select
        value={targetId}
        onChange={(e) => setTargetId(e.target.value)}
        className="h-11 flex-1 min-w-[8rem] bg-black border border-grey-mid text-white font-mono text-xs px-2 outline-none focus:border-white"
      >
        <option value="">{opts.length ? 'SELECT…' : 'NONE AVAILABLE'}</option>
        {opts.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
      </select>
      <button
        type="button"
        disabled={!targetId}
        onClick={() => { onAdd(kind, targetId); setTargetId('') }}
        className="h-11 font-mono text-xs uppercase border border-grey-mid px-3 text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-40"
      >
        + ADD
      </button>
    </div>
  )
}

function priorityBar(priority: string): string {
  return priority === 'URGENT' ? 'status-bar-danger' : priority === 'IMPORTANT' ? 'status-bar-warning' : ''
}

export function WorkerNoticesClient() {
  const router = useRouter()
  const [items, setItems] = useState<Notice[]>([])
  const [firstName, setFirstName] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState('')

  const [access, setAccess] = useState<NoticeAccess>(NONE_ACCESS)
  const [canViewResponses, setCanViewResponses] = useState<CanViewResponses>(NONE_CAN_VIEW)

  const [tab, setTab] = useState<'notices' | 'staff-events'>('notices')
  const [mode, setMode] = useState<'inbox' | 'manage'>('inbox')
  const [manageNotices, setManageNotices] = useState<ManageNotice[]>([])
  const [manageOptions, setManageOptions] = useState<NoticeOptions>(EMPTY_OPTIONS)
  const [manageLoading, setManageLoading] = useState(false)
  const [manageError, setManageError] = useState('')

  const [editorOpen, setEditorOpen] = useState(false)
  const [editing, setEditing] = useState<ManageNotice | null>(null)
  const [form, setForm] = useState({ ...EMPTY_FORM })
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')

  const [responses, setResponses] = useState<ResponsesModal | null>(null)

  useWorkerImmersive(editorOpen || !!responses)

  async function load() {
    const r = await fetch('/api/worker/notices')
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json()
    setItems(data.items ?? [])
    setFirstName(data.firstName ?? '')
    setAccess(data.access ?? NONE_ACCESS)
    setCanViewResponses(data.canViewResponses ?? NONE_CAN_VIEW)
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  async function loadManage() {
    setManageLoading(true)
    setManageError('')
    const r = await fetch('/api/worker/notices?manage=1')
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setManageError(data.error ?? 'COULD NOT LOAD NOTICES')
      setManageLoading(false)
      return
    }
    setManageNotices(Array.isArray(data.notices) ? data.notices : [])
    setManageOptions(data.options ?? EMPTY_OPTIONS)
    setAccess(data.access ?? NONE_ACCESS)
    setCanViewResponses(data.canViewResponses ?? NONE_CAN_VIEW)
    setManageLoading(false)
  }

  function openManage() {
    setMode('manage')
    setManageError('')
    loadManage()
  }

  function openInbox() {
    setMode('inbox')
    setEditorOpen(false)
  }

  async function ack(id: string) {
    setBusy(id)
    await fetch(`/api/worker/notices/${id}/ack`, { method: 'POST' })
    await load()
    setBusy(null)
  }

  async function respond(id: string, response: 'ACCEPTED' | 'DECLINED' | 'MAYBE', reason?: string) {
    setBusy(id)
    setError('')
    const r = await fetch(`/api/worker/staff-events/${id}/respond`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response, reason }),
    })
    if (r.status === 401) { router.push('/w/login'); return }
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setError(data.error ?? 'COULD NOT SAVE YOUR RESPONSE')
    }
    await load()
    setBusy(null)
  }

  function openCreate() {
    setEditing(null)
    setForm({ ...EMPTY_FORM })
    setFormError('')
    setEditorOpen(true)
  }

  function openEdit(n: ManageNotice) {
    setEditing(n)
    setForm({
      title: n.title,
      body: n.body,
      priority: n.priority,
      pinned: n.pinned,
      requiresAck: n.requiresAck,
      isActive: n.isActive,
      // Sending this back preserves a legacy department target exactly; the
      // editor can clear it explicitly, nothing else widens/narrows it.
      departmentId: n.departmentId,
      audiences: (n.audiences ?? []).map((a) => ({ kind: a.kind, targetId: a.targetId })),
    })
    setFormError('')
    setEditorOpen(true)
  }

  async function saveNotice() {
    if (!form.title.trim() || !form.body.trim()) {
      setFormError('TITLE AND BODY ARE REQUIRED')
      return
    }
    setSaving(true)
    setFormError('')
    const url = editing ? `/api/worker/notices/${editing.id}` : '/api/worker/notices'
    const r = await fetch(url, {
      method: editing ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form),
    })
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json().catch(() => ({}))
    setSaving(false)
    if (!r.ok) {
      setFormError(data.error ?? 'SAVE FAILED')
      return
    }
    setEditorOpen(false)
    await Promise.all([load(), loadManage()])
  }

  async function removeNotice(n: ManageNotice) {
    if (!confirm(`DELETE NOTICE "${n.title}"?`)) return
    setManageError('')
    const r = await fetch(`/api/worker/notices/${n.id}`, { method: 'DELETE' })
    if (r.status === 401) { router.push('/w/login'); return }
    if (!r.ok) {
      const data = await r.json().catch(() => ({}))
      setManageError(data.error ?? 'DELETE FAILED')
      return
    }
    await Promise.all([load(), loadManage()])
  }

  async function showNoticeResponses(n: Notice) {
    setResponses({ kind: 'notice', title: n.title, loading: true, error: '' })
    const r = await fetch(`/api/worker/notices/${n.id}/acks`)
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setResponses({ kind: 'notice', title: n.title, loading: false, error: data.error ?? 'COULD NOT LOAD RESPONSES' })
      return
    }
    setResponses({
      kind: 'notice',
      title: n.title,
      loading: false,
      error: '',
      noticeSummary: { applicable: data.applicable ?? 0, acked: data.acked ?? 0 },
      noticeStaff: Array.isArray(data.staff) ? data.staff : [],
    })
  }

  async function showEventResponses(event: StaffEventNoticeData) {
    setResponses({ kind: 'event', title: event.title, loading: true, error: '' })
    const r = await fetch(`/api/worker/staff-events/${event.id}/attendance`)
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json().catch(() => ({}))
    if (!r.ok) {
      setResponses({ kind: 'event', title: event.title, loading: false, error: data.error ?? 'COULD NOT LOAD RESPONSES' })
      return
    }
    setResponses({
      kind: 'event',
      title: event.title,
      loading: false,
      error: '',
      attendance: data.attendance,
      invites: Array.isArray(data.invites) ? data.invites : [],
    })
  }

  if (loading) {
    return <div className="min-h-screen bg-black flex items-center justify-center"><p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p></div>
  }

  const { pinned, unread, acknowledged } = groupWorkerNotices(items)

  const card = (n: Notice) => {
    if (n.staffEvent) {
      return (
        <StaffEventNoticeCard
          key={n.id}
          event={n.staffEvent}
          busy={busy === n.staffEvent.id}
          onRespond={respond}
          canViewResponses={canViewResponses.staffEventRsvps}
          onViewResponses={() => showEventResponses(n.staffEvent as StaffEventNoticeData)}
        />
      )
    }
    return (
      <div key={n.id} className={`bg-grey-dark border border-grey-mid p-4 ${priorityBar(n.priority)}`}>
        <div className="flex items-center gap-2 flex-wrap">
          {n.pinned && <span className="font-mono text-xs text-accent">📌</span>}
          <span className="font-mono text-sm font-semibold uppercase text-white">{n.title}</span>
          {n.priority !== 'INFO' && (
            <span className={`font-mono text-xs uppercase ${n.priority === 'URGENT' ? 'text-danger' : 'text-warning'}`}>{n.priority}</span>
          )}
        </div>
        <p className="font-sans text-sm text-grey-light mt-1 whitespace-pre-wrap">{n.body}</p>
        {n.requiresAck && (
          n.acked ? (
            <div className="mt-2 font-mono text-xs text-success uppercase">✓ ACKNOWLEDGED</div>
          ) : (
            <button
              onClick={() => ack(n.id)}
              disabled={busy === n.id}
              className="mt-3 w-full h-11 bg-white text-black font-mono font-bold text-xs uppercase tracking-widest hover:bg-accent transition-colors disabled:opacity-40"
            >
              {busy === n.id ? 'SAVING_' : 'GOT IT'}
            </button>
          )
        )}
        {n.requiresAck && canViewResponses.noticeAcks && (
          <button
            onClick={() => showNoticeResponses(n)}
            className="mt-3 h-11 px-3 border border-grey-mid font-mono text-xs uppercase text-grey-light hover:border-white hover:text-white transition-colors"
          >
            RESPONSES
          </button>
        )}
      </div>
    )
  }

  const sectionHead = (label: string) => (
    <div className="pt-2 font-mono text-xs uppercase tracking-widest text-grey-light">{label}</div>
  )

  const audienceOptions: Record<AudienceKind, RefOption[]> = {
    DEPARTMENT: manageOptions.departments ?? [],
    SECTION: manageOptions.sections ?? [],
    POSITION: manageOptions.positions ?? [],
  }
  const audienceLabel = (a: Audience) =>
    audienceOptions[a.kind].find((o) => o.id === a.targetId)?.name ?? 'REMOVED'
  function manageTargetLabel(n: ManageNotice): string {
    const parts: string[] = []
    if (n.departmentId) parts.push(`DEPARTMENT: ${n.departmentName ?? 'REMOVED'}`)
    if (n.audiences.length > 0) parts.push(n.audiences.map((a) => `${a.kind} ${audienceLabel(a)}`).join(', '))
    if (n.recipientCount > 0) parts.push(`RECIPIENTS (${n.recipientCount})`)
    return parts.length > 0 ? parts.join(' · ') : 'WHOLE VENUE'
  }
  function addAudience(kind: AudienceKind, targetId: string) {
    if (!targetId) return
    setForm((f) =>
      f.audiences.some((x) => x.kind === kind && x.targetId === targetId)
        ? f
        : { ...f, audiences: [...f.audiences, { kind, targetId }] },
    )
  }

  const canManage = access.canPost || access.canDelete

  return (
    <div className="min-h-screen bg-black">
      <div className="px-4 pt-6 pb-4 border-b border-grey-mid flex items-start justify-between gap-2 flex-wrap">
        <div>
          <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">
            {tab === 'staff-events' ? 'STAFF EVENTS' : mode === 'manage' ? 'MANAGE NOTICES' : 'NOTICES'}
          </h1>
          {firstName && tab === 'notices' && mode === 'inbox' && (
            <p className="font-mono text-xs uppercase text-grey-light mt-1">HI {firstName}</p>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {tab === 'notices' && canManage && mode === 'inbox' && (
            <button
              onClick={openManage}
              className="h-11 px-3 border border-grey-mid font-mono text-xs uppercase text-grey-light hover:border-white hover:text-white transition-colors"
            >
              MANAGE
            </button>
          )}
          {tab === 'notices' && mode === 'manage' && (
            <>
              <button
                onClick={openInbox}
                className="h-11 px-3 border border-grey-mid font-mono text-xs uppercase text-grey-light hover:border-white hover:text-white transition-colors"
              >
                ← INBOX
              </button>
              {access.canPost && (
                <button
                  onClick={openCreate}
                  className="h-11 px-3 bg-white text-black border border-white font-mono font-bold text-xs uppercase tracking-wider"
                >
                  + NEW NOTICE
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {access.canView && (
        <div className="px-4 flex gap-4 border-b border-grey-mid">
          {([
            { value: 'notices', label: 'NOTICES' },
            { value: 'staff-events', label: 'STAFF EVENTS' },
          ] as const).map((t) => (
            <button
              key={t.value}
              onClick={() => { setTab(t.value); setMode('inbox') }}
              aria-pressed={tab === t.value}
              className={`h-11 font-mono text-xs uppercase tracking-wider border-b-2 transition-colors ${
                tab === t.value ? 'border-white text-white' : 'border-transparent text-grey-light hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      )}

      {tab === 'staff-events' ? (
        <div className="px-4 py-4">
          <WorkerStaffEventsPanel access={access} canViewResponses={canViewResponses.staffEventRsvps} />
        </div>
      ) : mode === 'manage' ? (
        <div className="px-4 py-4 space-y-2">
          {manageError && <p className="font-mono text-xs uppercase text-danger">{manageError}</p>}
          {manageLoading ? (
            <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
          ) : manageNotices.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NO NOTICES YET.</p>
          ) : (
            manageNotices.map((n) => (
              <div
                key={n.id}
                className={`bg-grey-dark border border-grey-mid p-3 ${!n.isActive ? 'opacity-50' : ''} ${priorityBar(n.priority)}`}
              >
                <div className="flex items-center gap-2 flex-wrap">
                  {n.pinned && <span className="font-mono text-xs text-accent">📌</span>}
                  <span className="font-mono text-sm font-semibold uppercase text-white">{n.title}</span>
                  <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">{n.priority}</span>
                  {!n.isActive && <span className="font-mono text-2xs uppercase text-danger">INACTIVE</span>}
                </div>
                <p className="font-sans text-xs text-grey-light mt-1 whitespace-pre-wrap">{n.body}</p>
                <p className="font-mono text-2xs uppercase text-grey-light mt-1">
                  {manageTargetLabel(n)}
                </p>
                {n.requiresAck && (
                  <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
                    READ {n.ackCount}/{n.applicableCount}
                  </p>
                )}
                <div className="flex flex-wrap gap-3 pt-2 mt-2 border-t border-grey-mid">
                  {access.canPost && (
                    <button onClick={() => openEdit(n)} className="h-11 font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">
                      EDIT
                    </button>
                  )}
                  {access.canDelete && (
                    <button onClick={() => removeNotice(n)} className="h-11 font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors">
                      DELETE
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="px-4 py-4 space-y-2">
          {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}
          {items.length === 0 ? (
            <p className="font-mono text-xs text-grey-light">NO NOTICES RIGHT NOW.</p>
          ) : (
            <>
              {pinned.length > 0 && (
                <>
                  {sectionHead('PINNED')}
                  {pinned.map(card)}
                </>
              )}
              {unread.map(card)}
              {acknowledged.length > 0 && (
                <>
                  {sectionHead('READ / ACKNOWLEDGED')}
                  {acknowledged.map(card)}
                </>
              )}
            </>
          )}
        </div>
      )}

      <Modal isOpen={editorOpen} onClose={() => setEditorOpen(false)} title={editing ? 'EDIT NOTICE' : 'NEW NOTICE'} size="md">
        <div className="space-y-4">
          <div>
            <label className="block font-mono text-xs uppercase text-grey-light mb-1">Title</label>
            <input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="STAFF MEETING FRIDAY 3PM"
              className="w-full h-11 bg-black border border-grey-mid text-white font-mono text-xs px-2 outline-none focus:border-white"
            />
          </div>
          <div>
            <label className="block font-mono text-xs uppercase text-grey-light mb-1">Body</label>
            <textarea
              value={form.body}
              onChange={(e) => setForm({ ...form, body: e.target.value })}
              rows={4}
              placeholder="Details staff need to know..."
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
          </div>
          <div>
            <label className="block font-mono text-xs uppercase text-grey-light mb-1">Priority</label>
            <select
              value={form.priority}
              onChange={(e) => setForm({ ...form, priority: e.target.value })}
              className="w-full h-11 bg-black border border-grey-mid text-white font-mono text-xs uppercase px-2 outline-none focus:border-white"
            >
              {PRIORITY_OPTIONS.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>

          <div className="border border-grey-mid p-3 space-y-2">
            <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Applies to</label>
            {(form.departmentId || (editing?.recipientCount ?? 0) > 0) && (
              <div className="flex flex-wrap gap-1.5">
                {form.departmentId && (
                  <span className="inline-flex items-center gap-1.5 border border-grey-mid px-2 py-0.5 font-mono text-xs uppercase text-white">
                    <span className="text-grey-light">DEPARTMENT:</span>
                    {editing?.departmentName ?? 'REMOVED'}
                    <button
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, departmentId: null }))}
                      className="text-grey-light hover:text-danger transition-colors"
                      aria-label="CLEAR DEPARTMENT TARGET"
                    >
                      ✕
                    </button>
                  </span>
                )}
                {(editing?.recipientCount ?? 0) > 0 && (
                  <span className="inline-flex items-center border border-grey-mid px-2 py-0.5 font-mono text-xs uppercase text-white">
                    RECIPIENTS ({editing?.recipientCount}) — KEPT
                  </span>
                )}
              </div>
            )}
            {form.audiences.length > 0 ? (
              <div className="flex flex-wrap gap-1.5">
                {form.audiences.map((a) => (
                  <span key={`${a.kind}:${a.targetId}`} className="inline-flex items-center gap-1.5 border border-grey-mid px-2 py-0.5 font-mono text-xs uppercase text-white">
                    <span className="text-grey-light">{a.kind}</span>
                    {audienceLabel(a)}
                    <button
                      type="button"
                      onClick={() => setForm((f) => ({ ...f, audiences: f.audiences.filter((x) => !(x.kind === a.kind && x.targetId === a.targetId)) }))}
                      className="text-grey-light hover:text-danger transition-colors"
                    >
                      ✕
                    </button>
                  </span>
                ))}
              </div>
            ) : (
              <p className="font-mono text-xs uppercase text-grey-light">WHOLE VENUE — ADD TARGETS TO NARROW IT.</p>
            )}
            <AddAudience options={audienceOptions} onAdd={addAudience} />
          </div>

          <div className="flex flex-wrap gap-4">
            <label className="flex items-center gap-2 cursor-pointer min-h-11">
              <input type="checkbox" checked={form.pinned} onChange={(e) => setForm({ ...form, pinned: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">PIN TO TOP</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer min-h-11">
              <input type="checkbox" checked={form.requiresAck} onChange={(e) => setForm({ ...form, requiresAck: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">REQUIRE ACKNOWLEDGEMENT</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer min-h-11">
              <input type="checkbox" checked={form.isActive} onChange={(e) => setForm({ ...form, isActive: e.target.checked })} className="w-4 h-4 accent-white" />
              <span className="font-mono text-xs uppercase text-white">ACTIVE</span>
            </label>
          </div>

          {formError && <p className="font-mono text-xs uppercase text-danger">{formError}</p>}
          <div className="flex gap-2 pt-2">
            <button
              onClick={saveNotice}
              disabled={saving}
              className="h-11 px-4 bg-white text-black border border-white font-mono font-bold text-xs uppercase tracking-wider disabled:opacity-40"
            >
              {saving ? 'SAVING…' : 'SAVE'}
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

      <Modal isOpen={!!responses} onClose={() => setResponses(null)} title={`RESPONSES — ${responses?.title ?? ''}`} size="md">
        <div className="space-y-3">
          {responses?.loading ? (
            <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
          ) : responses?.error ? (
            <p className="font-mono text-xs uppercase text-danger">{responses.error}</p>
          ) : responses?.kind === 'notice' ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <div className="border border-grey-mid p-2">
                  <div className="font-mono text-xs uppercase text-grey-light">ACKNOWLEDGED</div>
                  <div className="font-mono text-lg text-success">{responses.noticeSummary?.acked ?? 0}</div>
                </div>
                <div className="border border-grey-mid p-2">
                  <div className="font-mono text-xs uppercase text-grey-light">APPLIES TO</div>
                  <div className="font-mono text-lg text-white">{responses.noticeSummary?.applicable ?? 0}</div>
                </div>
              </div>
              <div className="border border-grey-mid divide-y divide-grey-mid max-h-[45vh] overflow-y-auto">
                {(responses.noticeStaff ?? []).length === 0 ? (
                  <p className="p-2 font-mono text-xs text-grey-light">NO APPLICABLE STAFF.</p>
                ) : (responses.noticeStaff ?? []).map((s) => (
                  <div key={s.id} className="p-2 flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-white">{s.name}</span>
                    {s.acked ? (
                      <span className="font-mono text-xs text-success">✓ {s.ackedAt ? formatDate(s.ackedAt) : ''}</span>
                    ) : (
                      <span className="font-mono text-xs text-grey-light">NOT YET</span>
                    )}
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { label: 'YES', value: responses?.attendance?.accepted ?? 0, colour: 'text-success' },
                  { label: 'NO', value: responses?.attendance?.declined ?? 0, colour: 'text-danger' },
                  { label: 'MAYBE', value: responses?.attendance?.maybe ?? 0, colour: 'text-warning' },
                  { label: 'NO REPLY', value: responses?.attendance?.pending ?? 0, colour: 'text-white' },
                ].map((s) => (
                  <div key={s.label} className="border border-grey-mid p-2">
                    <div className="font-mono text-xs uppercase text-grey-light">{s.label}</div>
                    <div className={`font-mono text-lg ${s.colour}`}>{s.value}</div>
                  </div>
                ))}
              </div>
              <div className="border border-grey-mid divide-y divide-grey-mid max-h-[45vh] overflow-y-auto">
                {(responses?.invites ?? []).length === 0 ? (
                  <p className="p-2 font-mono text-xs text-grey-light">NOBODY INVITED.</p>
                ) : (responses?.invites ?? []).map((i) => (
                  <div key={i.id} className="p-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono text-xs text-white">{i.staffName}</div>
                      {(i.departmentName || i.positionNames.length > 0) && (
                        <div className="font-mono text-2xs uppercase text-grey-light">
                          {[i.departmentName, ...i.positionNames].filter(Boolean).join(' / ')}
                        </div>
                      )}
                      {i.respondedAt && (
                        <div className="font-mono text-2xs uppercase text-grey-light">
                          RESPONDED {formatDate(i.respondedAt)}
                        </div>
                      )}
                      {i.reason && <div className="font-mono text-2xs text-grey-light mt-0.5">REASON: {i.reason}</div>}
                    </div>
                    <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 shrink-0 ${
                      i.response === 'ACCEPTED' ? 'text-success border-success/50'
                        : i.response === 'DECLINED' ? 'text-danger border-danger/50'
                          : i.response === 'MAYBE' ? 'text-warning border-warning/50'
                            : 'text-grey-light border-grey-mid'
                    }`}>{i.response}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </Modal>
    </div>
  )
}
