'use client'

import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import {
  MEETING_BLOCK_TYPES,
  defaultMeetingConfig,
  meetingBlockLabel,
  moveMeetingBlock,
  summariseMeetingBlock,
} from '@/lib/meeting-blocks'
import {
  capturedLabel,
  formatMeetingMetric,
  summariseMeetingMetricGroup,
  type MeetingMetricsSnapshot,
} from '@/lib/meeting-metrics'
import { getActiveVenueId } from '@/lib/active-venue'
import { MeetingActionsPanel } from '@/components/admin/MeetingActionsPanel'
import { MeetingTemplatesPanel } from '@/components/admin/MeetingTemplatesPanel'
import type {
  MeetingAttendeeDTO,
  MeetingBlockDTO,
  MeetingDetailDTO,
  MeetingListRowDTO,
  MeetingMetricsPreviewDTO,
  MeetingStaffOption,
  MeetingTemplateDTO,
} from '@/components/admin/meeting-types'

interface MeetingsClientProps {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  canManage: boolean
}

async function send(url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    method,
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'REQUEST FAILED')
  return data
}

function keyOf(iso: string): string {
  return iso.slice(0, 10)
}

function timeOf(iso: string | null): string {
  return iso ? iso.slice(11, 16) : ''
}

function whenLabel(startsAt: string, endsAt: string | null, allDay: boolean): string {
  const start = keyOf(startsAt)
  if (allDay) {
    const end = endsAt ? keyOf(endsAt) : ''
    return end && end > start ? `${formatDateDMY(start)} – ${formatDateDMY(end)} · ALL DAY` : `${formatDateDMY(start)} · ALL DAY`
  }
  const end = endsAt ? timeOf(endsAt) : ''
  return `${formatDateDMY(start)} · ${timeOf(startsAt)}${end ? `–${end}` : ''}`
}

function defaultPeriod(dateKey: string): { from: string; to: string } {
  const day = new Date(`${dateKey}T00:00:00Z`)
  const from = new Date(day.getTime() - 6 * 86_400_000)
  return { from: from.toISOString().slice(0, 10), to: dateKey }
}

function MetricsGroups({
  groups,
  timezone,
}: {
  groups: MeetingMetricsSnapshot['groups']
  timezone?: string
}) {
  if (groups.length === 0) {
    return <p className="font-mono text-xs text-grey-light">NO METRIC GROUPS CAPTURED.</p>
  }
  return (
    <div className="space-y-2">
      {groups.map((group) => (
        <div key={group.key} className="border border-grey-mid p-2 space-y-1">
          <div className="flex items-center justify-between gap-2">
            <div className="font-mono text-xs uppercase text-white">{group.label}</div>
            <div className="flex items-center gap-2 shrink-0">
              {group.status !== 'OK' && (
                <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
                  group.status === 'UNAVAILABLE' ? 'text-danger border-danger/50' : 'text-grey-light border-grey-mid'
                }`}>
                  {group.status}
                </span>
              )}
              {group.complete === false && (
                <span className="font-mono text-2xs uppercase border border-warning/50 px-1.5 py-0.5 text-warning">PARTIAL</span>
              )}
              {capturedLabel(group.capturedAt, timezone) && (
                <span className="font-mono text-2xs uppercase text-grey-light">{capturedLabel(group.capturedAt, timezone)}</span>
              )}
            </div>
          </div>
          {group.status === 'OK' ? (
            <div className="grid grid-cols-2 gap-x-4 gap-y-1">
              {group.values.map((value) => (
                <div key={value.key} className="flex items-baseline justify-between gap-2">
                  <span className="font-mono text-2xs uppercase text-grey-light">{value.label}</span>
                  <span className="font-mono text-xs text-white">{formatMeetingMetric(value.value, value.unit)}</span>
                </div>
              ))}
            </div>
          ) : (
            <p className="font-mono text-2xs uppercase text-grey-light">
              {group.note ?? summariseMeetingMetricGroup(group)}
            </p>
          )}
          {group.note && group.status === 'OK' && (
            <p className="font-mono text-2xs uppercase text-warning">{group.note}</p>
          )}
        </div>
      ))}
    </div>
  )
}

export function MeetingsClient({ role, sessionVenueId, defaultVenueId, canManage }: MeetingsClientProps) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const searchParams = useSearchParams()
  const initialMeetingId = useRef(searchParams.get('meeting'))
  const [loading, setLoading] = useState(true)
  const [meetings, setMeetings] = useState<MeetingListRowDTO[]>([])
  const [templates, setTemplates] = useState<MeetingTemplateDTO[]>([])
  const [staff, setStaff] = useState<MeetingStaffOption[]>([])
  const [canCreateTask, setCanCreateTask] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [showTemplates, setShowTemplates] = useState(false)

  // Editor
  const [detail, setDetail] = useState<MeetingDetailDTO | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [form, setForm] = useState<MeetingDetailDTO | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  // New meeting
  const [newOpen, setNewOpen] = useState(false)
  const [newForm, setNewForm] = useState({
    title: '',
    templateId: '',
    date: localDayKey(),
    startTime: '09:00',
    endTime: '10:00',
    allDay: false,
    location: '',
    description: '',
    from: localDayKey(new Date(Date.now() - 6 * 86_400_000)),
    to: localDayKey(),
  })
  const [preview, setPreview] = useState<MeetingMetricsPreviewDTO | null>(null)

  async function load() {
    if (!venueId) {
      setMeetings([])
      setTemplates([])
      setStaff([])
      setLoading(false)
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/meetings?venueId=${encodeURIComponent(venueId)}`)
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'COULD NOT LOAD MEETINGS')
      setMeetings((data.meetings as MeetingListRowDTO[]) ?? [])
      setTemplates((data.templates as MeetingTemplateDTO[]) ?? [])
      setStaff((data.staff as MeetingStaffOption[]) ?? [])
      setCanCreateTask(data.canCreateTask === true)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    if (initialMeetingId.current) {
      void openMeeting(initialMeetingId.current)
      initialMeetingId.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venueId])

  async function openMeeting(id: string) {
    setDetailLoading(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/admin/meetings/${id}`)
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'COULD NOT LOAD THE MEETING')
      const meeting = data.meeting as MeetingDetailDTO
      setDetail(meeting)
      setForm(JSON.parse(JSON.stringify(meeting)) as MeetingDetailDTO)
      if (typeof data.canCreateTask === 'boolean') setCanCreateTask(data.canCreateTask)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setDetailLoading(false)
    }
  }

  async function reloadDetail() {
    if (detail) await openMeeting(detail.id)
  }

  async function createMeeting() {
    setBusy('create')
    setError('')
    setNotice('')
    try {
      const created = await send('/api/admin/meetings', 'POST', {
        venueId,
        title: newForm.title,
        templateId: newForm.templateId || null,
        date: newForm.date,
        startTime: newForm.startTime,
        endTime: newForm.endTime,
        allDay: newForm.allDay,
        location: newForm.location,
        description: newForm.description,
        metricsPeriod: { from: newForm.from, to: newForm.to },
      })
      setNewOpen(false)
      setNewForm((current) => ({ ...current, title: '', templateId: '', location: '', description: '' }))
      setPreview(null)
      await load()
      if (typeof created.id === 'string') await openMeeting(created.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function previewMetrics() {
    setBusy('preview')
    setError('')
    try {
      const res = await fetch(
        `/api/admin/meetings/metrics-preview?venueId=${encodeURIComponent(venueId)}&from=${encodeURIComponent(newForm.from)}&to=${encodeURIComponent(newForm.to)}`,
      )
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!res.ok) throw new Error(typeof data.error === 'string' ? data.error : 'PREVIEW FAILED')
      setPreview(data.preview as MeetingMetricsPreviewDTO)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function saveMeeting() {
    if (!form) return
    setBusy('save')
    setError('')
    setNotice('')
    try {
      await send(`/api/admin/meetings/${form.id}`, 'PUT', {
        title: form.title,
        date: keyOf(form.startsAt),
        startTime: timeOf(form.startsAt),
        endTime: timeOf(form.endsAt),
        endDate: form.endsAt ? keyOf(form.endsAt) : null,
        allDay: form.allDay,
        location: form.location,
        description: form.description,
        minutes: form.minutes,
        blocks: form.blocks.map((block) => ({
          id: block.id,
          type: block.type,
          title: block.title,
          config: block.config,
        })),
        attendees: form.attendees.map((attendee) => ({
          staffId: attendee.staffId,
          present: attendee.present,
          note: attendee.note,
        })),
      })
      setNotice('MEETING SAVED')
      await load()
      await openMeeting(form.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function completeMeeting() {
    if (!form) return
    if (!confirm('MARK THIS MEETING COMPLETED?')) return
    setBusy('complete')
    setError('')
    try {
      await send(`/api/admin/meetings/${form.id}/complete`, 'POST')
      await load()
      await openMeeting(form.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function deleteMeeting() {
    if (!form) return
    if (!confirm('DELETE THIS MEETING AND ITS BLOCKS/ACTIONS? THE LINKED TASKS STAY.')) return
    setBusy('delete')
    setError('')
    try {
      await send(`/api/admin/meetings/${form.id}`, 'DELETE')
      setDetail(null)
      setForm(null)
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function refreshMetrics(block: MeetingBlockDTO) {
    if (!form) return
    setBusy(block.id)
    setError('')
    try {
      await send(`/api/admin/meetings/${form.id}/refresh-metrics`, 'POST', { blockId: block.id })
      await openMeeting(form.id)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  async function saveAsTemplate() {
    if (!form) return
    const name = window.prompt('TEMPLATE NAME', `${form.title} TEMPLATE`)
    if (!name?.trim()) return
    setBusy('template')
    setError('')
    try {
      await send('/api/admin/meeting-templates', 'POST', {
        venueId,
        name,
        description: form.description,
        blocks: form.blocks.map((block) => ({ type: block.type, title: block.title, config: block.config })),
        defaultAttendees: { staffIds: form.attendees.map((attendee) => attendee.staffId) },
      })
      setNotice('TEMPLATE SAVED')
      await load()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  function updateBlock(index: number, patch: Partial<MeetingBlockDTO>) {
    setForm((current) => {
      if (!current) return current
      const blocks = current.blocks.map((block, i) => (i === index ? { ...block, ...patch } : block))
      return { ...current, blocks }
    })
  }

  function addBlock(type: string) {
    setForm((current) => {
      if (!current) return current
      return {
        ...current,
        blocks: [
          ...current.blocks,
          {
            id: '',
            type,
            title: null,
            config: defaultMeetingConfig(type),
            sortOrder: current.blocks.length,
          },
        ],
      }
    })
  }

  function removeBlock(index: number) {
    setForm((current) => {
      if (!current) return current
      return { ...current, blocks: current.blocks.filter((_, i) => i !== index) }
    })
  }

  function moveBlock(index: number, direction: -1 | 1) {
    setForm((current) => {
      if (!current) return current
      return { ...current, blocks: moveMeetingBlock(current.blocks, index, direction) }
    })
  }

  function setAttendee(staffId: string, patch: Partial<MeetingAttendeeDTO>) {
    setForm((current) => {
      if (!current) return current
      return {
        ...current,
        attendees: current.attendees.map((attendee) =>
          attendee.staffId === staffId ? { ...attendee, ...patch } : attendee,
        ),
      }
    })
  }

  function addAttendee(staffId: string) {
    if (!staffId) return
    const person = staff.find((option) => option.id === staffId)
    if (!person) return
    setForm((current) => {
      if (!current || current.attendees.some((attendee) => attendee.staffId === staffId)) return current
      return {
        ...current,
        attendees: [
          ...current.attendees,
          { staffId, name: person.name, present: null, note: null },
        ],
      }
    })
  }

  function removeAttendee(staffId: string) {
    setForm((current) =>
      current
        ? { ...current, attendees: current.attendees.filter((attendee) => attendee.staffId !== staffId) }
        : current,
    )
  }

  const now = Date.now()
  const upcoming = meetings.filter((row) => new Date(row.startsAt).getTime() >= now - 86_400_000)
  const past = meetings.filter((row) => new Date(row.startsAt).getTime() < now - 86_400_000)

  function renderList(rows: MeetingListRowDTO[], emptyText: string) {
    if (rows.length === 0) return <p className="font-mono text-xs text-grey-light">{emptyText}</p>
    return (
      <div className="space-y-1">
        {rows.map((row) => (
          <button
            key={row.id}
            onClick={() => openMeeting(row.id)}
            className="w-full text-left border border-grey-mid p-2 hover:border-white transition-colors space-y-1"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-xs text-white truncate">{row.title}</span>
              <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 shrink-0 ${
                row.status === 'COMPLETED'
                  ? 'text-success border-success/50'
                  : row.status === 'CANCELLED'
                    ? 'text-danger border-danger/50'
                    : 'text-accent border-accent/50'
              }`}>
                {row.status}
              </span>
            </div>
            <div className="font-mono text-2xs uppercase text-grey-light">
              {whenLabel(row.startsAt, row.endsAt, row.allDay)}
              {row.location ? ` · ${row.location}` : ''}
              {row.templateName ? ` · ${row.templateName}` : ''}
            </div>
            <div className="font-mono text-2xs uppercase text-grey-light">
              {row.attendeeCount} ATTENDEE{row.attendeeCount === 1 ? '' : 'S'}
              {row.actionCount > 0 ? ` · ${row.openActionCount}/${row.actionCount} ACTIONS OPEN` : ''}
            </div>
          </button>
        ))}
      </div>
    )
  }

  if (!venueId) {
    return (
      <p className="font-mono text-xs uppercase border border-warning px-3 py-2 text-warning">
        SELECT A VENUE IN THE LEFT PANEL TO VIEW MEETINGS
      </p>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="font-mono text-lg font-bold uppercase tracking-widest text-white">MANAGER MEETINGS</h2>
          <p className="font-mono text-xs uppercase text-grey-light">
            AGENDA, APP METRICS, ATTENDANCE, MINUTES AND ACTION ITEMS.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowTemplates((v) => !v)}
            className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white transition-colors"
          >
            {showTemplates ? 'HIDE TEMPLATES' : 'TEMPLATES'}
          </button>
          {canManage && (
            <button
              onClick={() => setNewOpen((v) => !v)}
              className="border border-white bg-white text-black px-3 py-1.5 font-mono text-xs uppercase hover:opacity-80 transition-colors"
            >
              {newOpen ? 'CANCEL NEW' : '+ NEW MEETING'}
            </button>
          )}
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {notice && <p className="font-mono text-xs text-success">{notice}</p>}

      {showTemplates && (
        <div className="border border-grey-mid p-3 space-y-3">
          <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">TEMPLATES</h3>
          <MeetingTemplatesPanel
            venueId={venueId}
            templates={templates}
            canManage={canManage}
            onChanged={load}
          />
        </div>
      )}

      {newOpen && canManage && (
        <div className="border border-grey-mid p-3 space-y-3">
          <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">NEW MEETING</h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <input
              value={newForm.title}
              onChange={(e) => setNewForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="MEETING TITLE"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
            />
            <select
              value={newForm.templateId}
              onChange={(e) => setNewForm((f) => ({ ...f, templateId: e.target.value }))}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="">NO TEMPLATE — DEFAULT BLOCKS</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}{template.isBuiltIn ? ' (BUILT-IN)' : ''}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={newForm.date}
              onChange={(e) => {
                const date = e.target.value
                const period = defaultPeriod(date)
                setNewForm((f) => ({ ...f, date, from: period.from, to: period.to }))
              }}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            />
            <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light">
              <input
                type="checkbox"
                checked={newForm.allDay}
                onChange={(e) => setNewForm((f) => ({ ...f, allDay: e.target.checked }))}
              />
              ALL DAY
            </label>
            <input
              type="time"
              value={newForm.startTime}
              onChange={(e) => setNewForm((f) => ({ ...f, startTime: e.target.value }))}
              disabled={newForm.allDay}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
            />
            <input
              type="time"
              value={newForm.endTime}
              onChange={(e) => setNewForm((f) => ({ ...f, endTime: e.target.value }))}
              disabled={newForm.allDay}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
            />
            <input
              value={newForm.location}
              onChange={(e) => setNewForm((f) => ({ ...f, location: e.target.value }))}
              placeholder="LOCATION"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
            />
            <input
              value={newForm.description}
              onChange={(e) => setNewForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="DESCRIPTION"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
            />
          </div>
          <div className="border-t border-grey-mid pt-3 space-y-2">
            <div className="font-mono text-xs uppercase tracking-wider text-grey-light">DATA WINDOW</div>
            <div className="flex items-center gap-2 flex-wrap">
              <input
                type="date"
                value={newForm.from}
                onChange={(e) => setNewForm((f) => ({ ...f, from: e.target.value }))}
                className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
              <span className="font-mono text-xs text-grey-light">→</span>
              <input
                type="date"
                value={newForm.to}
                onChange={(e) => setNewForm((f) => ({ ...f, to: e.target.value }))}
                className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              />
              <button
                onClick={previewMetrics}
                disabled={busy === 'preview'}
                className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white transition-colors disabled:opacity-40"
              >
                {busy === 'preview' ? 'READING_' : 'PREVIEW DATA'}
              </button>
            </div>
            {preview && <MetricsGroups groups={preview.groups} timezone={preview.timezone} />}
          </div>
          <div className="border-t border-grey-mid pt-3">
            <button
              onClick={createMeeting}
              disabled={busy === 'create' || !newForm.title.trim()}
              className="border border-white bg-white text-black px-3 py-1.5 font-mono text-xs uppercase hover:opacity-80 disabled:opacity-40"
            >
              {busy === 'create' ? 'CREATING_' : 'CREATE MEETING'}
            </button>
          </div>
        </div>
      )}

      {detailLoading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : form ? (
        <div className="border border-grey-mid p-3 space-y-4">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <h3 className="font-mono text-sm uppercase tracking-widest text-white">{form.title}</h3>
              <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
                {form.status}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => { setDetail(null); setForm(null) }}
                className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white transition-colors"
              >
                ← BACK
              </button>
              {canManage && form.status === 'SCHEDULED' && (
                <button
                  onClick={completeMeeting}
                  disabled={busy === 'complete'}
                  className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-success hover:border-success transition-colors disabled:opacity-40"
                >
                  MARK COMPLETED
                </button>
              )}
              {canManage && (
                <button
                  onClick={saveAsTemplate}
                  disabled={busy === 'template'}
                  className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white transition-colors disabled:opacity-40"
                >
                  SAVE AS TEMPLATE
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            <input
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              disabled={!canManage}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
            />
            <input
              type="date"
              value={keyOf(form.startsAt)}
              onChange={(e) => {
                const date = e.target.value
                const startsAt = `${date}T${timeOf(form.startsAt) || '00:00'}:00.000Z`
                setForm({ ...form, startsAt })
              }}
              disabled={!canManage}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
            />
            <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light">
              <input
                type="checkbox"
                checked={form.allDay}
                onChange={(e) => setForm({ ...form, allDay: e.target.checked })}
                disabled={!canManage}
              />
              ALL DAY
            </label>
            <input
              type="time"
              value={timeOf(form.startsAt)}
              onChange={(e) => {
                const startsAt = `${keyOf(form.startsAt)}T${e.target.value}:00.000Z`
                setForm({ ...form, startsAt })
              }}
              disabled={!canManage || form.allDay}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
            />
            <input
              type="time"
              value={timeOf(form.endsAt)}
              onChange={(e) => {
                const endDate = form.endsAt ? keyOf(form.endsAt) : keyOf(form.startsAt)
                setForm({
                  ...form,
                  endsAt: e.target.value ? `${endDate}T${e.target.value}:00.000Z` : null,
                })
              }}
              disabled={!canManage || form.allDay}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
            />
            <input
              value={form.location ?? ''}
              onChange={(e) => setForm({ ...form, location: e.target.value })}
              placeholder="LOCATION"
              disabled={!canManage}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40"
            />
            <input
              value={form.description ?? ''}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="DESCRIPTION"
              disabled={!canManage}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40 md:col-span-2"
            />
          </div>

          <div>
            <div className="font-mono text-xs uppercase tracking-wider text-grey-light mb-1">MINUTES / OUTCOMES</div>
            <textarea
              value={form.minutes ?? ''}
              onChange={(e) => setForm({ ...form, minutes: e.target.value })}
              rows={3}
              disabled={!canManage}
              placeholder="WHAT WAS DECIDED"
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40"
            />
          </div>

          <div className="space-y-2">
            {form.blocks.map((block, index) => (
              <div key={block.id || `${block.type}-${index}`} className="border border-grey-mid p-2 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-xs uppercase tracking-wider text-grey-light">
                    {meetingBlockLabel(block.type)}
                    <span className="ml-2 text-2xs normal-case tracking-normal">{summariseMeetingBlock(block)}</span>
                  </div>
                  {canManage && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button onClick={() => moveBlock(index, -1)} className="font-mono text-2xs uppercase text-grey-light hover:text-white">↑</button>
                      <button onClick={() => moveBlock(index, 1)} className="font-mono text-2xs uppercase text-grey-light hover:text-white">↓</button>
                      <button onClick={() => removeBlock(index)} className="font-mono text-2xs uppercase text-grey-light hover:text-danger">DEL</button>
                    </div>
                  )}
                </div>

                {block.type === 'ATTENDEES' && (
                  <div className="space-y-2">
                    <div className="space-y-1">
                      {form.attendees.length === 0 ? (
                        <p className="font-mono text-xs text-grey-light">NO ATTENDEES.</p>
                      ) : (
                        form.attendees.map((attendee) => (
                          <div key={attendee.staffId} className="flex items-center gap-2 flex-wrap border border-grey-mid/60 p-1.5">
                            <span className="font-mono text-xs text-white">{attendee.name}</span>
                            <div className="flex items-center gap-1">
                              {([
                                [true, 'YES'],
                                [false, 'NO'],
                                [null, '—'],
                              ] as [boolean | null, string][]).map(([value, label]) => (
                                <button
                                  key={label}
                                  onClick={() => setAttendee(attendee.staffId, { present: value })}
                                  disabled={!canManage}
                                  aria-pressed={attendee.present === value}
                                  className={`font-mono text-2xs uppercase border px-1.5 py-0.5 disabled:opacity-40 ${
                                    attendee.present === value
                                      ? value === true
                                        ? 'border-success text-success'
                                        : value === false
                                          ? 'border-danger text-danger'
                                          : 'border-grey-mid text-white'
                                      : 'border-grey-mid text-grey-light'
                                  }`}
                                >
                                  {label}
                                </button>
                              ))}
                            </div>
                            <input
                              value={attendee.note ?? ''}
                              onChange={(e) => setAttendee(attendee.staffId, { note: e.target.value })}
                              placeholder="NOTE"
                              disabled={!canManage}
                              className="flex-1 min-w-24 bg-black border border-grey-mid text-white font-mono text-2xs px-2 py-1 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40"
                            />
                            {canManage && (
                              <button
                                onClick={() => removeAttendee(attendee.staffId)}
                                className="font-mono text-2xs uppercase text-grey-light hover:text-danger"
                              >
                                REMOVE
                              </button>
                            )}
                          </div>
                        ))
                      )}
                    </div>
                    {canManage && (
                      <select
                        defaultValue=""
                        onChange={(e) => { addAttendee(e.target.value); e.currentTarget.value = '' }}
                        className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
                      >
                        <option value="">+ ADD ATTENDEE</option>
                        {staff
                          .filter((person) => !form.attendees.some((attendee) => attendee.staffId === person.id))
                          .map((person) => (
                            <option key={person.id} value={person.id}>
                              {person.name} · {person.role}
                            </option>
                          ))}
                      </select>
                    )}
                  </div>
                )}

                {block.type === 'METRICS' && (
                  <div className="space-y-2">
                    {canManage && (
                      <button
                        onClick={() => refreshMetrics(block)}
                        disabled={busy === block.id}
                        className="border border-grey-mid px-3 py-1.5 font-mono text-xs uppercase text-white hover:border-white transition-colors disabled:opacity-40"
                      >
                        {busy === block.id ? 'REFRESHING_' : 'REFRESH DATA'}
                      </button>
                    )}
                    <MetricsGroups
                      groups={((block.config as unknown as MeetingMetricsSnapshot)?.groups ?? [])}
                      timezone={(block.config as unknown as MeetingMetricsSnapshot)?.timezone}
                    />
                  </div>
                )}

                {block.type === 'AGENDA' && (
                  <div className="space-y-1">
                    {((block.config.rows as { topic?: string; presenter?: string; minutes?: string }[] | undefined) ?? []).map((row, rowIndex) => (
                      <div key={rowIndex} className="flex items-center gap-1 flex-wrap">
                        {(['topic', 'presenter', 'minutes'] as const).map((field) => (
                          <input
                            key={field}
                            value={row[field] ?? ''}
                            placeholder={field.toUpperCase()}
                            disabled={!canManage}
                            onChange={(e) => {
                              const rows = [...(((block.config.rows as Record<string, string>[] | undefined) ?? []))]
                              rows[rowIndex] = { ...rows[rowIndex], [field]: e.target.value }
                              updateBlock(index, { config: { ...block.config, rows } })
                            }}
                            className="flex-1 min-w-20 bg-black border border-grey-mid text-white font-mono text-2xs px-2 py-1 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40"
                          />
                        ))}
                        {canManage && (
                          <button
                            onClick={() => {
                              const rows = ((block.config.rows as Record<string, string>[] | undefined) ?? []).filter((_, i) => i !== rowIndex)
                              updateBlock(index, { config: { ...block.config, rows } })
                            }}
                            className="font-mono text-2xs uppercase text-grey-light hover:text-danger"
                          >
                            DEL
                          </button>
                        )}
                      </div>
                    ))}
                    {canManage && (
                      <button
                        onClick={() => {
                          const rows = [...((block.config.rows as Record<string, string>[] | undefined) ?? []), { topic: '', presenter: '', minutes: '' }]
                          updateBlock(index, { config: { ...block.config, rows } })
                        }}
                        className="font-mono text-2xs uppercase text-accent hover:text-white"
                      >
                        + ADD ROW
                      </button>
                    )}
                  </div>
                )}

                {(block.type === 'DISCUSSION' || block.type === 'NOTES') && (
                  <textarea
                    value={(block.config.text as string | undefined) ?? ''}
                    onChange={(e) => updateBlock(index, { config: { ...block.config, text: e.target.value } })}
                    rows={3}
                    disabled={!canManage}
                    className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
                  />
                )}

                {block.type === 'CUSTOM_FIELDS' && (
                  <div className="space-y-1">
                    {((block.config.fields as { label?: string; value?: string }[] | undefined) ?? []).map((field, fieldIndex) => (
                      <div key={fieldIndex} className="flex items-center gap-1">
                        <input
                          value={field.label ?? ''}
                          placeholder="LABEL"
                          disabled={!canManage}
                          onChange={(e) => {
                            const fields = [...(((block.config.fields as Record<string, string>[] | undefined) ?? []))]
                            fields[fieldIndex] = { ...fields[fieldIndex], label: e.target.value }
                            updateBlock(index, { config: { ...block.config, fields } })
                          }}
                          className="flex-1 bg-black border border-grey-mid text-white font-mono text-2xs px-2 py-1 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40"
                        />
                        <input
                          value={field.value ?? ''}
                          placeholder="VALUE"
                          disabled={!canManage}
                          onChange={(e) => {
                            const fields = [...(((block.config.fields as Record<string, string>[] | undefined) ?? []))]
                            fields[fieldIndex] = { ...fields[fieldIndex], value: e.target.value }
                            updateBlock(index, { config: { ...block.config, fields } })
                          }}
                          className="flex-1 bg-black border border-grey-mid text-white font-mono text-2xs px-2 py-1 outline-none focus:border-white placeholder:text-grey-light disabled:opacity-40"
                        />
                        {canManage && (
                          <button
                            onClick={() => {
                              const fields = ((block.config.fields as Record<string, string>[] | undefined) ?? []).filter((_, i) => i !== fieldIndex)
                              updateBlock(index, { config: { ...block.config, fields } })
                            }}
                            className="font-mono text-2xs uppercase text-grey-light hover:text-danger"
                          >
                            DEL
                          </button>
                        )}
                      </div>
                    ))}
                    {canManage && (
                      <button
                        onClick={() => {
                          const fields = [...((block.config.fields as Record<string, string>[] | undefined) ?? []), { label: '', value: '' }]
                          updateBlock(index, { config: { ...block.config, fields } })
                        }}
                        className="font-mono text-2xs uppercase text-accent hover:text-white"
                      >
                        + ADD FIELD
                      </button>
                    )}
                  </div>
                )}

                {block.type === 'ACTIONS' && (
                  <MeetingActionsPanel
                    meetingId={form.id}
                    actions={form.actions}
                    staff={staff}
                    canManage={canManage}
                    canCreateTask={canCreateTask}
                    onChanged={reloadDetail}
                  />
                )}
              </div>
            ))}
            {canManage && (
              <select
                defaultValue=""
                onChange={(e) => { addBlock(e.target.value); e.currentTarget.value = '' }}
                className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
              >
                <option value="">+ ADD BLOCK</option>
                {MEETING_BLOCK_TYPES.filter(
                  (type) => !form.blocks.some((block) => block.type === type),
                ).map((type) => (
                  <option key={type} value={type}>{meetingBlockLabel(type)}</option>
                ))}
              </select>
            )}
          </div>

          <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
            {canManage && (
              <>
                <button
                  onClick={saveMeeting}
                  disabled={busy === 'save'}
                  className="border border-white bg-white text-black px-3 py-1.5 font-mono text-xs uppercase hover:opacity-80 disabled:opacity-40"
                >
                  {busy === 'save' ? 'SAVING_' : 'SAVE MEETING'}
                </button>
                <button
                  onClick={deleteMeeting}
                  disabled={busy === 'delete'}
                  className="border border-danger text-danger px-3 py-1.5 font-mono text-xs uppercase hover:bg-danger hover:text-black transition-colors disabled:opacity-40"
                >
                  DELETE
                </button>
              </>
            )}
            {form.templateName && (
              <span className="font-mono text-2xs uppercase text-grey-light">TEMPLATE: {form.templateName}</span>
            )}
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="border border-grey-mid p-3 space-y-2">
            <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">UPCOMING</h3>
            {loading ? <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p> : renderList(upcoming, 'NO UPCOMING MEETINGS.')}
          </div>
          <div className="border border-grey-mid p-3 space-y-2">
            <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">PAST</h3>
            {loading ? <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p> : renderList(past, 'NO PAST MEETINGS.')}
          </div>
        </div>
      )}
    </div>
  )
}
