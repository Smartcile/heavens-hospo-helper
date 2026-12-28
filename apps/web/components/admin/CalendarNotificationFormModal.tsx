'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { Modal } from '@/components/ui/Modal'
import { AudiencePicker, type AudienceRow } from '@/components/admin/AudiencePicker'
import { localDayKey } from '@/lib/date-nav'
import {
  CALENDAR_NOTIFICATION_KINDS,
  buildRecurrenceRule,
  describeNotificationRecurrence,
  parseRecurrenceBuilder,
  type CalendarVisibilityValue,
} from '@/lib/calendar-notifications'

interface Department { id: string; name: string; venueId: string }
interface Section { id: string; name: string; venueId: string }
interface Position { id: string; name: string; venueId: string }
interface StaffLite {
  id: string
  firstName: string
  lastName: string
  venueId: string
  accessTier: 'ADMIN' | 'MANAGER' | 'STAFF'
}

function tierEligible(tier: StaffLite['accessTier'], visibility: CalendarVisibilityValue): boolean {
  if (visibility === 'ADMIN') return tier === 'ADMIN'
  if (visibility === 'MANAGERS') return tier === 'ADMIN' || tier === 'MANAGER'
  return true
}

/** The admin-calendar shape the edit form is opened with. */
export interface CalendarNotificationEntry {
  id: string
  noticeId: string
  kind: string
  title: string
  body: string
  time: string | null
  allDay: boolean
  location: string | null
  visibility: string
  priority: string
  pinned: boolean
  requiresAck: boolean
  recurrenceRule: string | null
  repeats: boolean
  audiences: { kind: string; targetId: string }[]
  recipientIds: string[]
  startsAt: string
  endsAt: string | null
}

const PRIORITIES = [
  { value: 'INFO', label: 'INFO' },
  { value: 'IMPORTANT', label: 'IMPORTANT' },
  { value: 'URGENT', label: 'URGENT' },
]

const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

function todayKey(): string {
  // Device/venue-local today, not the UTC date (a NZ evening is already
  // "tomorrow" in UTC and would open the form on the wrong day).
  return localDayKey()
}

function dateOf(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : ''
}
function timeOf(iso: string | null | undefined): string {
  return iso ? iso.slice(11, 16) : ''
}

const EMPTY = {
  kind: 'ACCESS_CLOSURE',
  title: '',
  body: '',
  priority: 'INFO',
  pinned: false,
  requiresAck: false,
  date: todayKey(),
  startTime: '09:00',
  endTime: '17:00',
  endDate: '',
  allDay: false,
  location: '',
  visibility: 'EVERYONE' as CalendarVisibilityValue,
  audiences: [] as AudienceRow[],
  staffIds: [] as string[],
  recMode: 'NONE' as 'NONE' | 'DAILY' | 'WEEKLY',
  recInterval: 1,
  recByDay: [] as number[],
  recUntil: '',
}

export function CalendarNotificationFormModal({
  venueId,
  role,
  notification,
  defaultDate,
  onClose,
  onSaved,
}: {
  venueId: string
  role: string
  /** null/undefined = create. */
  notification?: CalendarNotificationEntry | null
  defaultDate?: string
  onClose: () => void
  onSaved: () => void
}) {
  const [form, setForm] = useState(() => {
    if (!notification) return { ...EMPTY, date: defaultDate || EMPTY.date }
    const rec = parseRecurrenceBuilder(notification.recurrenceRule)
    const startDate = dateOf(notification.startsAt)
    const endDate = dateOf(notification.endsAt)
    return {
      kind: notification.kind,
      title: notification.title,
      body: notification.body,
      priority: notification.priority,
      pinned: notification.pinned,
      requiresAck: notification.requiresAck,
      date: startDate,
      startTime: timeOf(notification.startsAt) || '09:00',
      endTime: timeOf(notification.endsAt) || '17:00',
      endDate: endDate && endDate !== startDate ? endDate : '',
      allDay: notification.allDay,
      location: notification.location ?? '',
      visibility: notification.visibility as CalendarVisibilityValue,
      audiences: notification.audiences.map((a) => ({
        kind: a.kind as AudienceRow['kind'],
        targetId: a.targetId,
      })),
      staffIds: notification.recipientIds,
      recMode: rec.mode,
      recInterval: rec.interval,
      recByDay: rec.byDay,
      recUntil: rec.until,
    }
  })

  const [departments, setDepartments] = useState<Department[]>([])
  const [sections, setSections] = useState<Section[]>([])
  const [positions, setPositions] = useState<Position[]>([])
  const [staff, setStaff] = useState<StaffLite[]>([])
  const [pickerError, setPickerError] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    let cancelled = false
    async function load() {
      const venueParam = `?venueId=${encodeURIComponent(venueId)}`
      const [dR, secR, pR, sR] = await Promise.all([
        fetch('/api/admin/departments'),
        fetch('/api/admin/sections'),
        fetch(`/api/admin/positions${venueParam}`),
        fetch(`/api/admin/staff${venueParam}`),
      ])
      const [dData, secData, pData, sData] = await Promise.all([
        dR.json().catch(() => []),
        secR.json().catch(() => []),
        pR.json().catch(() => []),
        sR.json().catch(() => []),
      ])
      if (cancelled) return
      const misses: string[] = []
      if (!dR.ok) misses.push('DEPARTMENTS')
      if (!secR.ok) misses.push('SECTIONS')
      if (!pR.ok) misses.push('POSITIONS')
      if (!sR.ok) misses.push('STAFF')
      setPickerError(misses.length ? `SOME PICKERS COULD NOT LOAD (${misses.join(', ')}).` : '')
      setDepartments(Array.isArray(dData) ? dData : [])
      setSections(Array.isArray(secData) ? secData : [])
      setPositions(Array.isArray(pData) ? pData : [])
      setStaff(Array.isArray(sData) ? sData : [])
    }
    load()
    return () => { cancelled = true }
  }, [venueId])

  const audienceOptions: Record<AudienceRow['kind'], { value: string; label: string }[]> = {
    DEPARTMENT: departments.filter((d) => d.venueId === venueId).map((d) => ({ value: d.id, label: d.name })),
    SECTION: sections.filter((s) => s.venueId === venueId).map((s) => ({ value: s.id, label: s.name })),
    POSITION: positions.filter((p) => p.venueId === venueId).map((p) => ({ value: p.id, label: p.name })),
  }

  const eligibleStaff = staff.filter(
    (s) => s.venueId === venueId && tierEligible(s.accessTier, form.visibility),
  )
  const staffLabel = (id: string) => {
    const p = staff.find((s) => s.id === id)
    return p ? `${p.firstName} ${p.lastName}` : 'STAFF'
  }
  const recurrenceRule = buildRecurrenceRule({
    mode: form.recMode,
    interval: form.recInterval,
    byDay: form.recByDay,
    until: form.recUntil,
  })
  const recurrencePreview = recurrenceRule
    ? describeNotificationRecurrence({
        startsAt: new Date(`${form.date}T00:00:00Z`),
        recurrenceRule,
      })
    : null
  // A NO END DATE rule keeps the notice active until the notification is deleted.
  const infinite = form.recMode !== 'NONE' && !form.recUntil

  function changeVisibility(visibility: CalendarVisibilityValue) {
    setForm((f) => ({
      ...f,
      visibility,
      // Drop people who are no longer eligible so the server never has to
      // reject a stale selection.
      staffIds: f.staffIds.filter((id) => {
        const p = staff.find((s) => s.id === id)
        return Boolean(p) && tierEligible(p!.accessTier, visibility)
      }),
    }))
  }

  function changeRecurrenceMode(mode: 'NONE' | 'DAILY' | 'WEEKLY') {
    setForm((f) => ({
      ...f,
      recMode: mode,
      recByDay:
        mode === 'WEEKLY' && f.recByDay.length === 0
          ? [new Date(`${f.date}T00:00:00Z`).getUTCDay()]
          : f.recByDay,
    }))
  }

  async function save() {
    setError('')
    if (!form.title.trim()) { setError('TITLE IS REQUIRED'); return }
    if (!form.body.trim()) { setError('BODY IS REQUIRED'); return }
    if (form.recMode !== 'NONE' && !recurrenceRule) {
      setError('PICK AT LEAST ONE DAY AND A VALID REPEAT')
      return
    }
    setSaving(true)
    const url = notification
      ? `/api/admin/calendar-notifications/${notification.id}`
      : '/api/admin/calendar-notifications'
    const r = await fetch(url, {
      method: notification ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        kind: form.kind,
        title: form.title,
        body: form.body,
        priority: form.priority,
        pinned: form.pinned,
        requiresAck: form.requiresAck,
        date: form.date,
        startTime: form.startTime,
        endTime: form.endTime,
        endDate: form.endDate,
        allDay: form.allDay,
        location: form.location,
        visibility: form.visibility,
        audiences: form.audiences,
        staffIds: form.staffIds,
        recurrenceRule,
      }),
    })
    const data = await r.json().catch(() => ({}))
    setSaving(false)
    if (!r.ok) { setError(data.error ?? 'SAVE FAILED'); return }
    onSaved()
  }

  const visibilityOptions = [
    { value: 'EVERYONE', label: 'EVERYONE TARGETED' },
    { value: 'MANAGERS', label: 'MANAGERS ONLY' },
    ...(role === 'ADMIN' ? [{ value: 'ADMIN', label: 'ADMIN ONLY' }] : []),
  ]

  return (
    <Modal isOpen onClose={onClose} title={notification ? 'EDIT CALENDAR NOTIFICATION' : 'NEW CALENDAR NOTIFICATION'} size="md">
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Select
            label="Kind"
            value={form.kind}
            onChange={(e) => setForm({ ...form, kind: e.target.value })}
            options={CALENDAR_NOTIFICATION_KINDS.map((k) => ({ value: k.key, label: k.label }))}
          />
          <Select
            label="Visibility"
            value={form.visibility}
            onChange={(e) => changeVisibility(e.target.value as CalendarVisibilityValue)}
            options={visibilityOptions}
          />
        </div>

        <Input label="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="BAR ROAD CLOSURE" />
        <Textarea label="Body" value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} placeholder="What staff need to know..." />

        <div className="grid grid-cols-2 gap-3">
          <Select label="Priority" value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })} options={PRIORITIES} />
          <Input label="Location" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} placeholder="ACCESS ROAD" />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Input label="Date" type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          <Input label="End date (optional)" type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} />
        </div>

        <label className="flex items-center gap-2 cursor-pointer">
          <input type="checkbox" checked={form.allDay} onChange={(e) => setForm({ ...form, allDay: e.target.checked })} className="w-4 h-4 accent-white" />
          <span className="font-mono text-xs uppercase text-white">ALL DAY</span>
        </label>

        {!form.allDay && (
          <div className="grid grid-cols-2 gap-3">
            <Input label="Start" type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
            <Input label="End" type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
          </div>
        )}

        <div className="flex flex-wrap gap-4">
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={form.pinned} onChange={(e) => setForm({ ...form, pinned: e.target.checked })} className="w-4 h-4 accent-white" />
            <span className="font-mono text-xs uppercase text-white">PIN TO TOP</span>
          </label>
          <label className="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" checked={form.requiresAck} onChange={(e) => setForm({ ...form, requiresAck: e.target.checked })} className="w-4 h-4 accent-white" />
            <span className="font-mono text-xs uppercase text-white">REQUIRE GOT IT</span>
          </label>
        </div>

        <AudiencePicker
          audiences={form.audiences}
          onChange={(audiences) => setForm((f) => ({ ...f, audiences }))}
          options={audienceOptions}
          wholeVenueHint={
            form.visibility === 'EVERYONE'
              ? 'WHOLE VENUE — ADD TARGETS OR PICK SPECIFIC PEOPLE.'
              : 'EVERYONE IN THE CHOSEN AUDIENCE — EMPTY = ALL ELIGIBLE MANAGERS.'
          }
        />

        <div className="border border-grey-mid p-3 space-y-2">
          <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Specific people</label>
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
            onChange={(e) => {
              const id = e.target.value
              if (!id) return
              setForm((f) => f.staffIds.includes(id) ? f : { ...f, staffIds: [...f.staffIds, id] })
              e.currentTarget.value = ''
            }}
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
          >
            <option value="">+ ADD A PERSON</option>
            {eligibleStaff.filter((s) => !form.staffIds.includes(s.id)).map((s) => (
              <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>
            ))}
          </select>
        </div>

        <div className="border border-grey-mid p-3 space-y-2">
          <label className="font-mono text-xs uppercase text-grey-light tracking-wider">Repeats</label>
          <div className="grid grid-cols-2 gap-3">
            <Select
              value={form.recMode}
              onChange={(e) => changeRecurrenceMode(e.target.value as 'NONE' | 'DAILY' | 'WEEKLY')}
              options={[
                { value: 'NONE', label: 'DOES NOT REPEAT' },
                { value: 'DAILY', label: 'DAILY' },
                { value: 'WEEKLY', label: 'WEEKLY' },
              ]}
            />
            {form.recMode !== 'NONE' && (
              <Input
                label="Every N"
                type="number"
                min={1}
                max={52}
                value={String(form.recInterval)}
                onChange={(e) => setForm({ ...form, recInterval: Math.max(1, Number(e.target.value) || 1) })}
              />
            )}
          </div>
          {form.recMode === 'WEEKLY' && (
            <div className="flex flex-wrap gap-1.5">
              {DOW.map((label, index) => {
                const active = form.recByDay.includes(index)
                return (
                  <button
                    key={label}
                    type="button"
                    onClick={() => setForm((f) => ({
                      ...f,
                      recByDay: active ? f.recByDay.filter((d) => d !== index) : [...f.recByDay, index].sort((a, b) => a - b),
                    }))}
                    className={`font-mono text-2xs uppercase px-2 py-1 border transition-colors ${active ? 'bg-white text-black border-white' : 'border-grey-mid text-grey-light hover:border-white hover:text-white'}`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}
          {form.recMode !== 'NONE' && (
            <Input
              label="Ends on (optional)"
              type="date"
              value={form.recUntil}
              onChange={(e) => setForm({ ...form, recUntil: e.target.value })}
            />
          )}
          {recurrencePreview && <p className="font-mono text-2xs uppercase text-grey-light">{recurrencePreview}</p>}
          {infinite && (
            <p className="font-mono text-2xs uppercase text-warning">
              NO END DATE — THE NOTICE STAYS ACTIVE UNTIL THIS NOTIFICATION IS DELETED.
            </p>
          )}
        </div>

        {pickerError && <p className="font-mono text-xs uppercase text-warning">{pickerError}</p>}
        {error && <p className="font-mono text-xs text-danger">{error}</p>}
        <div className="flex gap-2 pt-2">
          <Button onClick={save} loading={saving}>SAVE</Button>
          <Button variant="ghost" onClick={onClose}>CANCEL</Button>
        </div>
      </div>
    </Modal>
  )
}
