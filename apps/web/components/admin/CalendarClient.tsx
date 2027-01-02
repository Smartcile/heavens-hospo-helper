'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Select } from '@/components/ui/Select'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Badge } from '@/components/ui/Badge'
import { CalendarEventFormModal } from '@/components/admin/CalendarEventFormModal'
import {
  CalendarNotificationFormModal,
  type CalendarNotificationEntry,
} from '@/components/admin/CalendarNotificationFormModal'
import { IvvyBeoPanel } from '@/components/admin/IvvyBeoPanel'
import { PdfViewerModal, type PdfViewerTarget } from '@/components/ui/PdfViewerModal'
import { ClosedDayModal, type ClosedDayModalMode } from '@/components/admin/ClosedDayModal'
import { describeClosedDay, describeDeselectedAreas, type ClosedDayAreas, type ClosedDayRecord } from '@/lib/closed-days'
import { inlinePdfUrl } from '@/lib/pdf-actions'
import { formatBreaks } from '@/lib/breaks'
import { calendarNotificationKind, describeNotificationRecurrence } from '@/lib/calendar-notifications'
import { getActiveVenueId } from '@/lib/active-venue'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import {
  managerChangeKindLabel,
  type ManagerChangeCalendarPhase,
  type ManagerChangeKind,
  type ManagerChangeRecipient,
  type NotificationDeadlineStatus,
} from '@/lib/manager-changes'
import { groupEventsByBooking, type EventGroup } from '@/lib/event-groups'
import { WeatherDayIcon, WeatherStrip, useWeatherForecast } from '@/components/admin/WeatherStrip'
import {
  SupplierDeliveryExceptionModal,
  type SupplierDeliveryExceptionRow,
  type SupplierDeliveryModalSupplier,
} from '@/components/admin/SupplierDeliveryExceptionModal'
import {
  describeDelivery,
  type ResolvedDelivery,
  type ResolvedDeliveryStatus,
} from '@/lib/supplier-deliveries'

interface ShiftItem { id: string; staffId: string; staffName: string; departmentName: string | null; startTime: string; endTime: string }
interface TimeOffItem { id: string; staffId: string; staffName: string; status: string }
interface EventItem {
  id: string
  title: string
  description: string | null
  time: string | null
  allDay: boolean
  location: string | null
  source: string
  areaId: string | null
  areaName: string | null
  areaColour: string | null
  pax: number | null
  pdfPath: string | null
  pdfUrl: string | null
  startsAt: string
  endsAt: string | null
  /** iVvy booking behind this session — opens the BEO panel. */
  ivvyBookingId?: number | null
  /** iVvy room blockout (`BLOCKED — <name>`). */
  blockout?: boolean
  /** A live clash row references this imported iVvy event (#306). */
  clash?: boolean
  floorPlanSlug?: string | null
  floorPlanName?: string | null
}

interface StaffEventItem {
  id: string
  title: string
  time: string | null
  allDay: boolean
  location: string | null
  attendanceRequired: boolean
  startsAt: string
  endsAt: string | null
}

interface MeetingItem {
  id: string
  title: string
  time: string | null
  allDay: boolean
  location: string | null
  status: string
  startsAt: string
  endsAt: string | null
}

interface LicenceExpiryItem {
  id: string
  /** STAFF certificate or VENUE liquor licence (#431). Missing = STAFF. */
  kind?: 'STAFF' | 'VENUE'
  staffId?: string | null
  staffName?: string | null
  typeName: string
  expiresOn: string
}

interface ManagerChangeItem {
  id: string
  staffName: string
  kind: ManagerChangeKind
  phase: ManagerChangeCalendarPhase
  effectiveFrom: string
  effectiveTo: string | null
  deadline: string | null
  deadlineStatus: NotificationDeadlineStatus
  outstanding: ManagerChangeRecipient[]
}

interface FloorPlanLite { slug: string; name: string }
interface DayData { shifts: ShiftItem[]; timeOff: TimeOffItem[]; events: EventItem[]; staffEvents: StaffEventItem[]; notifications: CalendarNotificationEntry[]; meetings?: MeetingItem[]; licenceExpiries?: LicenceExpiryItem[]; managerChanges?: ManagerChangeItem[]; closedDay?: ClosedDayRecord | null; dutiesRequired: boolean }

interface SupplierDeliveryOverlay {
  canEdit: boolean
  suppliers: SupplierDeliveryModalSupplier[]
  exceptions: SupplierDeliveryExceptionRow[]
  deliveriesByDay: Record<string, ResolvedDelivery[]>
}

interface Venue {
  id: string
  name: string
  loadedRosterUrl?: string | null
  googleCalendarUrl?: string | null
  icalFeedUrl?: string | null
  externalRefreshMinutes?: number
}
interface StaffLite { id: string; firstName: string; lastName: string; venueId: string }
interface LiveFloorStaff { id: string; staffName: string; departmentName: string | null; clockIn: string; isActive: boolean; geoValid: boolean }
type CalView = 'planner' | 'loaded' | 'events'

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']
const DOW = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

function keyOf(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function notificationToneClass(kind: string): string {
  const tone = calendarNotificationKind(kind).tone
  return tone === 'danger' ? 'text-danger' : tone === 'success' ? 'text-success' : 'text-grey-light'
}

function describeRecurrenceLabel(n: { startsAt: string; recurrenceRule: string | null }): string {
  return describeNotificationRecurrence({
    startsAt: new Date(n.startsAt),
    recurrenceRule: n.recurrenceRule,
  }) ?? 'REPEATS'
}

/** Venue wall-clock end `HH:mm` for an event row (UTC parts, same as `time`). */
function eventEndClock(ev: EventItem): string | null {
  if (ev.allDay || !ev.endsAt) return null
  const d = new Date(ev.endsAt)
  if (Number.isNaN(d.getTime())) return null
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

function eventRoomLabel(ev: EventItem): string {
  return ev.areaName?.trim() || ev.location?.trim() || 'OTHER'
}

function eventTimeRange(ev: EventItem): string {
  if (ev.allDay) return 'ALL DAY'
  const end = eventEndClock(ev)
  if (ev.time && end && end !== ev.time) return `${ev.time}–${end}`
  return ev.time ?? end ?? ''
}

export function CalendarClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canNotify = false,
  canViewMeetings = false,
  canViewLicences = false,
  canViewSupplierDeliveries = false,
  canEditClosures = false,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  canNotify?: boolean
  canViewMeetings?: boolean
  canViewLicences?: boolean
  canViewSupplierDeliveries?: boolean
  canEditClosures?: boolean
}) {
  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  const [month, setMonth] = useState(now.getMonth() + 1) // 1-12
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [days, setDays] = useState<Record<string, DayData>>({})
  const [pendingCount, setPendingCount] = useState(0)
  const [venues, setVenues] = useState<Venue[]>([])
  const [staff, setStaff] = useState<StaffLite[]>([])
  const [floorPlans, setFloorPlans] = useState<FloorPlanLite[]>([])
  const [loading, setLoading] = useState(true)
  const [liveFloor, setLiveFloor] = useState<LiveFloorStaff[]>([])

  const [view, setView] = useState<CalView>('planner')
  const [refreshTick, setRefreshTick] = useState(0)
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)

  // Day modal
  const [openDay, setOpenDay] = useState<string | null>(null)
  const [closureModal, setClosureModal] = useState<{ mode: ClosedDayModalMode; date: string } | null>(null)
  const [closureBusy, setClosureBusy] = useState(false)
  const [closureError, setClosureError] = useState('')
  const [newStaffId, setNewStaffId] = useState('')
  const [newStart, setNewStart] = useState('09:00')
  const [newEnd, setNewEnd] = useState('17:00')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [editEventId, setEditEventId] = useState<string | null>(null)
  const [createEventOpen, setCreateEventOpen] = useState(false)
  const [notificationOpen, setNotificationOpen] = useState(false)
  const [editNotification, setEditNotification] = useState<CalendarNotificationEntry | null>(null)
  const [showNotifications, setShowNotifications] = useState(true)
  const pendingNotificationRef = useRef<string | null>(null)
  const pendingDayRef = useRef<string | null>(null)
  const [queryReady, setQueryReady] = useState(false)
  const [pdfTarget, setPdfTarget] = useState<PdfViewerTarget | null>(null)
  const [beoBookingId, setBeoBookingId] = useState<number | null>(null)
  // Selected day for the compact weather strip. Empty = the venue-local today
  // from the forecast payload (falling back to the device day only while the
  // payload is loading), so a device in another timezone does not start on a
  // day with no forecast. A day-cell click pins that date.
  const [weatherDay, setWeatherDay] = useState('')
  const { weather } = useWeatherForecast('/api/admin/weather', { venueId, days: 16 })
  const weatherDayKey = weatherDay || weather?.days[0]?.day.date || localDayKey()

  // Supplier deliveries overlay (#680) — opt-in, separate fetch; the existing
  // /api/admin/calendar payload is untouched.
  const [showSupplierDeliveries, setShowSupplierDeliveries] = useState(() => {
    if (typeof window === 'undefined') return false
    try {
      return window.localStorage.getItem('calendar-supplier-deliveries') === '1'
    } catch {
      return false
    }
  })
  const [supplierDeliveries, setSupplierDeliveries] = useState<SupplierDeliveryOverlay | null>(null)
  const [supplierDeliveryError, setSupplierDeliveryError] = useState('')
  const [supplierDeliveryModal, setSupplierDeliveryModal] = useState<{
    supplierId?: string
    date: string
    exception?: SupplierDeliveryExceptionRow | null
    quick?: boolean
  } | null>(null)
  const supplierOverlayOn = canViewSupplierDeliveries && showSupplierDeliveries && !!venueId

  function toggleSupplierDeliveries() {
    if (!canViewSupplierDeliveries || !venueId) return
    setShowSupplierDeliveries((current) => {
      const next = !current
      try {
        window.localStorage.setItem('calendar-supplier-deliveries', next ? '1' : '0')
      } catch {
        // storage unavailable — keep the in-memory toggle
      }
      return next
    })
  }

  async function loadSupplierDeliveries() {
    if (!supplierOverlayOn || !venueId) {
      setSupplierDeliveries(null)
      setSupplierDeliveryError('')
      return
    }
    setSupplierDeliveryError('')
    try {
      const last = new Date(year, month, 0).getDate()
      const params = new URLSearchParams({
        venueId,
        from: keyOf(year, month, 1),
        to: keyOf(year, month, last),
      })
      const r = await fetch(`/api/admin/supplier-delivery-exceptions?${params.toString()}`)
      if (!r.ok) {
        setSupplierDeliveries(null)
        setSupplierDeliveryError('COULD NOT LOAD SUPPLIER DELIVERIES')
        return
      }
      const data = await r.json()
      if (!data || typeof data !== 'object' || !data.deliveriesByDay) {
        setSupplierDeliveries(null)
        return
      }
      setSupplierDeliveries({
        canEdit: Boolean(data.canEdit),
        suppliers: Array.isArray(data.suppliers) ? data.suppliers : [],
        exceptions: Array.isArray(data.exceptions) ? data.exceptions : [],
        deliveriesByDay: data.deliveriesByDay,
      })
    } catch {
      setSupplierDeliveries(null)
      setSupplierDeliveryError('COULD NOT LOAD SUPPLIER DELIVERIES')
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void loadSupplierDeliveries() }, [supplierOverlayOn, venueId, year, month])

  function openDeliveryChip(delivery: ResolvedDelivery, dayKey: string) {
    if (supplierDeliveries?.canEdit === false) return
    if (delivery.exceptionId) {
      const exception = supplierDeliveries?.exceptions.find((row) => row.id === delivery.exceptionId)
      if (exception) {
        setSupplierDeliveryModal({
          supplierId: exception.supplierId,
          date: exception.date,
          exception,
        })
        return
      }
    }
    setSupplierDeliveryModal({ supplierId: delivery.supplierId, date: dayKey, quick: true })
  }

  async function removeDeliveryException(id: string) {
    if (!venueId) return
    if (!window.confirm('REMOVE THIS DELIVERY EXCEPTION?')) return
    setSupplierDeliveryError('')
    try {
      const r = await fetch(
        `/api/admin/supplier-delivery-exceptions/${id}?venueId=${encodeURIComponent(venueId)}`,
        { method: 'DELETE' },
      )
      if (!r.ok) {
        setSupplierDeliveryError('COULD NOT REMOVE THE DELIVERY EXCEPTION')
        return
      }
      await loadSupplierDeliveries()
    } catch {
      setSupplierDeliveryError('COULD NOT REMOVE THE DELIVERY EXCEPTION')
    }
  }

  function deliveryChipTone(status: ResolvedDeliveryStatus): string {
    if (status === 'NO_DELIVERY') return 'text-danger line-through'
    if (status === 'REGULAR') return 'text-success'
    if (status === 'CHANGED') return 'text-warning'
    return 'text-accent'
  }

  async function load() {
    setLoading(true)
    const params = new URLSearchParams({ year: String(year), month: String(month) })
    if (venueId) params.set('venueId', venueId)
    const r = await fetch(`/api/admin/calendar?${params}`)
    const data = await r.json()
    setDays(data.days ?? {})
    setPendingCount(data.pendingCount ?? 0)
    setLastSyncedAt(data.lastSyncedAt ?? null)
    setLoading(false)
  }

  // Pull external feeds (Google / iCal) into the planner, then reload the grid.
  async function syncNow(silent = false) {
    if (!venueId) {
      if (!silent) setError('SELECT A VENUE IN THE LEFT PANEL')
      return
    }
    if (!silent) setSyncing(true)
    try {
      await fetch('/api/admin/calendar/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(venueId ? { venueId } : {}),
      })
    } finally {
      if (!silent) setSyncing(false)
      load()
    }
  }

  async function loadMeta() {
    const staffVenueParam = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
    const [vR, sR, fR] = await Promise.all([
      fetch('/api/admin/venues'),
      fetch(`/api/admin/staff${staffVenueParam}`),
      venueId ? fetch(`/api/admin/floorplan?venueId=${venueId}`) : Promise.resolve(null),
    ])
    const [vData, sData] = await Promise.all([vR.json(), sR.json()])
    setVenues(vData)
    setStaff(sData)
    if (fR) {
      const fpData = await fR.json()
      setFloorPlans(fpData.map((fp: any) => ({ slug: fp.slug, name: fp.name })))
    }
  }

  async function loadLiveFloor() {
    if (!venueId) { setLiveFloor([]); return }
    try {
      const r = await fetch(`/api/admin/timeclock?venueId=${venueId}&active=1`)
      const data = await r.json()
      setLiveFloor(data.map((t: any) => ({
        id: t.id,
        staffName: `${t.staff.firstName} ${t.staff.lastName}`,
        departmentName: t.staff.department?.name ?? null,
        clockIn: new Date(t.clockIn).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        isActive: t.isActive,
        geoValid: t.geoValid,
      })))
    } catch { setLiveFloor([]) }
  }

  // Auto-refresh live floor every 30s
  useEffect(() => {
    if (view !== 'planner' || !venueId) return
    const interval = setInterval(loadLiveFloor, 30000)
    return () => clearInterval(interval)
  }, [view, venueId])

  async function linkEventToPlan(eventId: string, slug: string, name: string) {
    await fetch(`/api/admin/calendar/${eventId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ floorPlanSlug: slug || null, floorPlanName: name || null }),
    })
    load()
  }

  useEffect(() => { loadMeta() }, [venueId])
  useEffect(() => { load(); loadLiveFloor() }, [year, month, venueId])

  // Auto-refresh the embedded views at the venue's chosen interval.
  useEffect(() => {
    if (view === 'planner') return
    const v = venues.find((x) => x.id === venueId) ?? (venues.length === 1 ? venues[0] : undefined)
    const mins = v?.externalRefreshMinutes ?? 0
    if (!mins) return
    const t = setInterval(() => setRefreshTick((n) => n + 1), mins * 60 * 1000)
    return () => clearInterval(t)
  }, [view, venueId, venues])

  // On the planner: import external feeds on open / venue change, then re-sync
  // on the venue's chosen interval so changed events stay current.
  useEffect(() => {
    if (view !== 'planner' || venues.length === 0 || !venueId) return
    syncNow(true)
    const v = venues.find((x) => x.id === venueId) ?? (venues.length === 1 ? venues[0] : undefined)
    const mins = v?.externalRefreshMinutes ?? 0
    if (!mins) return
    const t = setInterval(() => syncNow(true), mins * 60 * 1000)
    return () => clearInterval(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, venueId, venues, year, month])

  function prevMonth() {
    if (month === 1) { setYear(year - 1); setMonth(12) } else setMonth(month - 1)
  }
  function nextMonth() {
    if (month === 12) { setYear(year + 1); setMonth(1) } else setMonth(month + 1)
  }

  async function addShift() {
    if (!openDay || !newStaffId) { setError('PICK A STAFF MEMBER'); return }
    setBusy(true); setError('')
    const r = await fetch('/api/admin/shifts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId: newStaffId, date: openDay, startTime: newStart, endTime: newEnd }),
    })
    setBusy(false)
    if (!r.ok) { const d = await r.json(); setError(d.error ?? 'FAILED'); return }
    setNewStaffId('')
    load()
  }

  async function deleteShift(id: string) {
    await fetch(`/api/admin/shifts/${id}`, { method: 'DELETE' })
    load()
  }

  async function deleteEvent(id: string) {
    if (!confirm('DELETE THIS EVENT? LISTED SHIFTS ARE PULLED.')) return
    setBusy(true); setError('')
    const r = await fetch(`/api/admin/calendar-events/${id}`, { method: 'DELETE' })
    setBusy(false)
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError((d.error ?? 'DELETE FAILED').toUpperCase())
      return
    }
    load()
  }

  async function deleteNotification(id: string) {
    if (!confirm('DELETE THIS NOTIFICATION? THE LINKED NOTICE IS REMOVED TOO.')) return
    setBusy(true); setError('')
    const r = await fetch(`/api/admin/calendar-notifications/${id}`, { method: 'DELETE' })
    setBusy(false)
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError((d.error ?? 'DELETE FAILED').toUpperCase())
      return
    }
    setOpenDay(null)
    load()
  }

  // OPEN IN CALENDAR from the Notices hub: `?notification=<id>&month=YYYY-MM`.
  // A room-clash link also carries `?day=YYYY-MM-DD`, which opens that day's
  // modal once the month has loaded.
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const monthParam = params.get('month')
    if (monthParam && /^\d{4}-\d{2}$/.test(monthParam)) {
      const [y, m] = monthParam.split('-').map(Number)
      if (y && m >= 1 && m <= 12) {
        setYear(y)
        setMonth(m)
      }
    }
    const dayParam = params.get('day')
    if (dayParam && /^\d{4}-\d{2}-\d{2}$/.test(dayParam)) {
      const [y, m] = dayParam.split('-').map(Number)
      if (y && m >= 1 && m <= 12) {
        setYear(y)
        setMonth(m)
      }
      pendingDayRef.current = dayParam
    }
    pendingNotificationRef.current = params.get('notification')
    setQueryReady(true)
  }, [])

  useEffect(() => {
    if (!queryReady || !pendingDayRef.current || loading) return
    const day = pendingDayRef.current
    if (days[day]) {
      pendingDayRef.current = null
      setOpenDay(day)
    }
  }, [days, loading, queryReady])

  useEffect(() => {
    if (!queryReady || !pendingNotificationRef.current || loading) return
    const id = pendingNotificationRef.current
    for (const day of Object.values(days)) {
      const hit = day.notifications.find((n) => n.id === id)
      if (hit) {
        pendingNotificationRef.current = null
        setEditNotification(hit)
        setNotificationOpen(true)
        return
      }
    }
  }, [days, loading, queryReady])

  // Group each day's iVvy sessions by booking for the month cell and day modal
  // (#376). Storage rows stay per session; cross-day sessions group per day.
  const groupedEventsByDay = useMemo(() => {
    const out: Record<string, EventGroup<EventItem>[]> = {}
    for (const [dayKey, day] of Object.entries(days)) {
      out[dayKey] = groupEventsByBooking(day.events)
    }
    return out
  }, [days])

  const daysInMonth = new Date(year, month, 0).getDate()
  const firstDow = new Date(year, month - 1, 1).getDay()
  const cells: (number | null)[] = [...Array(firstDow).fill(null), ...Array.from({ length: daysInMonth }, (_, i) => i + 1)]
  while (cells.length % 7 !== 0) cells.push(null)

  const staffOptions = staff
    .filter((s) => !venueId || s.venueId === venueId)
    .map((s) => ({ value: s.id, label: `${s.firstName} ${s.lastName}` }))
  const openDayData = openDay ? days[openDay] : null
  const openDayClosure = openDayData?.closedDay ?? null
  // Events need a concrete venue — hidden while an admin views ALL VENUES.
  const canCreateEvent = !!venueId

  function openClosureModal(mode: ClosedDayModalMode) {
    if (!openDay) return
    setClosureError('')
    setClosureModal({ mode, date: openDay })
  }

  async function handleClosureConfirm(values: { label: string | null; areas: ClosedDayAreas }) {
    if (!closureModal || !venueId) return
    setClosureBusy(true)
    setClosureError('')
    try {
      if (closureModal.mode === 'REOPEN') {
        const id = days[closureModal.date]?.closedDay?.id
        if (!id) {
          setClosureError('THIS CLOSED DAY COULD NOT BE FOUND')
          return
        }
        const r = await fetch(`/api/admin/closed-days/${id}`, { method: 'DELETE' })
        if (!r.ok) {
          setClosureError('REOPEN FAILED')
          return
        }
      } else {
        const r = await fetch('/api/admin/closed-days', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            venueId,
            date: closureModal.date,
            label: values.label,
            areas: values.areas,
          }),
        })
        if (!r.ok) {
          setClosureError('SAVE FAILED')
          return
        }
      }
      setClosureModal(null)
      await load()
    } finally {
      setClosureBusy(false)
    }
  }

  // Venue whose external embeds we show (manager's own, or the admin's selection).
  const embedVenue = venues.find((v) => v.id === (venueId || (role === 'MANAGER' ? venueId : ''))) ?? (venues.length === 1 ? venues[0] : undefined)
  const refreshMins = embedVenue?.externalRefreshMinutes ?? 0
  const embedUrl = view === 'loaded' ? embedVenue?.loadedRosterUrl : view === 'events' ? embedVenue?.googleCalendarUrl : null

  // Single events (including single-room iVvy bookings) render exactly as
  // before — grouping only changes the JSX when a booking has 2+ sessions.
  function renderEventCard(ev: EventItem, key: string) {
    const manual = ev.source === 'MANUAL'
    const ivvy = ev.source === 'IVVY'
    return (
      <div
        key={key}
        className={`border p-2 space-y-1 ${ev.blockout ? 'border-dashed border-grey-mid' : 'border-grey-mid'}`}
      >
        <div className="flex items-center justify-between gap-2">
          <div
            className={`font-mono text-xs truncate ${ev.blockout ? 'text-grey-light' : ev.clash ? 'text-danger' : 'text-accent'}`}
          >
            {ev.blockout ? '⛔' : '◆'} {ev.allDay ? 'ALL DAY' : ev.time} · {ev.title}
          </div>
          {manual ? (
            <div className="flex items-center gap-2 shrink-0">
              <button onClick={() => { setEditEventId(ev.id); setOpenDay(null) }} className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors">EDIT</button>
              <button onClick={() => deleteEvent(ev.id)} className="font-mono text-2xs uppercase text-grey-light hover:text-danger transition-colors">DEL</button>
            </div>
          ) : (
            <span className={`font-mono text-2xs uppercase shrink-0 ${ev.blockout ? 'text-warning' : 'text-grey-light'}`}>
              {ivvy ? (ev.blockout ? 'IVVY · BLOCKOUT' : 'IVVY') : ev.source === 'GOOGLE' ? 'GOOGLE' : 'ICAL'}
              {ev.clash && (
                <span className="ml-1 border border-danger px-1 text-danger">CLASH</span>
              )}
            </span>
          )}
        </div>
        {(ev.areaName || ev.location) && (
          <div className="font-mono text-xs text-grey-light">
            {ev.areaName && <span style={ev.areaColour ? { color: ev.areaColour } : undefined}>{ev.areaName}</span>}
            {ev.areaName && ev.location && ev.location !== ev.areaName ? ' · ' : ''}
            {ev.location && ev.location !== ev.areaName ? ev.location : ''}
          </div>
        )}
        {(typeof ev.pax === 'number' || ev.pdfPath || ev.pdfUrl || ev.ivvyBookingId != null) && (
          <div className="flex items-center gap-3 flex-wrap">
            {typeof ev.pax === 'number' && (
              <span className="font-mono text-2xs uppercase text-grey-light">{ev.pax} PAX</span>
            )}
            {ev.ivvyBookingId != null && (
              <button
                type="button"
                onClick={() => setBeoBookingId(ev.ivvyBookingId as number)}
                className="font-mono text-2xs uppercase text-accent hover:text-white"
              >
                📄 BEO
              </button>
            )}
            {ev.pdfPath ? (
              <button
                type="button"
                onClick={() => {
                  const downloadUrl = ev.pdfPath as string
                  setPdfTarget({
                    url: inlinePdfUrl(downloadUrl),
                    downloadUrl,
                    filename: `${ev.title}.pdf`,
                    title: ev.title,
                  })
                }}
                className="font-mono text-2xs uppercase text-accent hover:text-white"
              >
                📄 PDF
              </button>
            ) : ev.pdfUrl ? (
              // pdf-download-ok: external PDF URL
              <a
                href={ev.pdfUrl}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-2xs uppercase text-accent hover:text-white"
              >
                📄 PDF ↗
              </a>
            ) : null}
          </div>
        )}
        {ev.description && <p className="font-mono text-2xs text-grey-light whitespace-pre-line">{ev.description}</p>}
        {!manual && !ev.blockout && (
          <div className="flex items-center gap-2">
            <select value={ev.floorPlanSlug ?? ''}
              onChange={(e) => {
                const fp = floorPlans.find((f) => f.slug === e.target.value)
                linkEventToPlan(ev.id, e.target.value, fp?.name ?? '')
              }}
              className="bg-grey-dark border border-grey-mid text-white font-mono text-xs p-1 flex-1">
              <option value="">NO FLOOR PLAN</option>
              {floorPlans.map((fp) => (
                <option key={fp.slug} value={fp.slug}>{fp.name}</option>
              ))}
            </select>
            {ev.floorPlanSlug && <span className="font-mono text-xs text-success uppercase">LINKED</span>}
          </div>
        )}
      </div>
    )
  }

  // One card per iVvy booking whose sessions span 2+ rooms (#376): a single
  // BEO button and group-level clash (OR of members), with the rooms inline.
  function renderGroupedEventCard(group: EventGroup<EventItem>) {
    const primary = group.members[0]
    const clash = group.members.some((member) => member.clash)
    return (
      <div key={group.key} className="border border-grey-mid p-2 space-y-1">
        <div className="flex items-center justify-between gap-2">
          <div className={`font-mono text-xs truncate ${clash ? 'text-danger' : 'text-accent'}`}>
            ◆ {primary.allDay ? 'ALL DAY' : primary.time} · {primary.title}
          </div>
          <span className="font-mono text-2xs uppercase shrink-0 text-grey-light">
            IVVY
            {clash && (
              <span className="ml-1 border border-danger px-1 text-danger">CLASH</span>
            )}
          </span>
        </div>
        {group.bookingId != null && (
          <div className="flex items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={() => setBeoBookingId(group.bookingId as number)}
              className="font-mono text-2xs uppercase text-accent hover:text-white"
            >
              📄 BEO
            </button>
          </div>
        )}
        {primary.description && (
          <p className="font-mono text-2xs text-grey-light whitespace-pre-line">{primary.description}</p>
        )}
        <div className="space-y-1 border-t border-grey-mid pt-1">
          {group.members.map((member) => {
            const range = eventTimeRange(member)
            return (
              <div key={member.id} data-testid="event-group-session" className="space-y-0.5">
                <div className="flex items-center gap-2 flex-wrap font-mono text-2xs uppercase">
                  <span
                    className="text-white"
                    style={member.areaColour ? { color: member.areaColour } : undefined}
                  >
                    {eventRoomLabel(member)}
                  </span>
                  {range && <span className="text-grey-light">{range}</span>}
                  {typeof member.pax === 'number' && (
                    <span className="text-grey-light">{member.pax} PAX</span>
                  )}
                  {member.clash && (
                    <span className="text-danger" title="ROOM CLASH" aria-label="ROOM CLASH">⚠</span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <select value={member.floorPlanSlug ?? ''}
                    onChange={(e) => {
                      const fp = floorPlans.find((f) => f.slug === e.target.value)
                      linkEventToPlan(member.id, e.target.value, fp?.name ?? '')
                    }}
                    className="bg-grey-dark border border-grey-mid text-white font-mono text-xs p-1 flex-1">
                    <option value="">NO FLOOR PLAN</option>
                    {floorPlans.map((fp) => (
                      <option key={fp.slug} value={fp.slug}>{fp.name}</option>
                    ))}
                  </select>
                  {member.floorPlanSlug && <span className="font-mono text-xs text-success uppercase">LINKED</span>}
                </div>
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  return (
    <div className="p-6 space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">CALENDAR</h1>
        <div className="flex items-center gap-2 flex-wrap">
          {!venueId && (
            <span className="font-mono text-2xs uppercase border border-warning px-2 py-1 text-warning">
              ALL VENUES — READ ONLY
            </span>
          )}
          <button onClick={prevMonth} className="font-mono text-xs uppercase border border-grey-mid px-3 py-2 text-white hover:border-white transition-colors">← PREV</button>
          <span className="font-mono text-sm uppercase text-white w-28 text-center">{MONTHS[month - 1]} {year}</span>
          <button onClick={nextMonth} className="font-mono text-xs uppercase border border-grey-mid px-3 py-2 text-white hover:border-white transition-colors">NEXT →</button>
        </div>
      </div>

      {/* View tabs */}
      <div className="flex gap-2 flex-wrap">
        {([['planner', 'PLANNER'], ['loaded', 'LOADED ROSTER'], ['events', 'EVENTS']] as [CalView, string][]).map(([v, label]) => (
          <button
            key={v}
            onClick={() => setView(v)}
            className={`font-mono text-xs uppercase px-3 py-2 border transition-colors ${view === v ? 'bg-white text-black border-white' : 'border-grey-mid text-grey-light hover:border-white hover:text-white'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {view !== 'planner' ? (
        <div className="space-y-2">
          {!embedVenue ? (
            <p className="font-mono text-xs text-grey-light">SELECT A VENUE TO VIEW ITS EXTERNAL {view === 'loaded' ? 'ROSTER' : 'CALENDAR'}.</p>
          ) : !embedUrl ? (
            <p className="font-mono text-xs text-grey-light">
              NO {view === 'loaded' ? 'LOADED ROSTER' : 'GOOGLE CALENDAR'} LINK SET — ADD ONE IN SETTINGS → INTEGRATIONS.
            </p>
          ) : (
            <>
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="font-mono text-xs text-grey-light uppercase">
                  LIVE FROM {view === 'loaded' ? 'LOADED' : 'GOOGLE CALENDAR'}{refreshMins ? ` · AUTO-REFRESH ${refreshMins}MIN` : ''}
                </span>
                <div className="flex gap-3">
                  <button onClick={() => setRefreshTick((n) => n + 1)} className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">REFRESH</button>
                  <a href={embedUrl} target="_blank" rel="noopener noreferrer" className="font-mono text-xs uppercase text-grey-light hover:text-white transition-colors">OPEN ↗</a>
                </div>
              </div>
              <iframe key={`${view}-${refreshTick}`} src={embedUrl} className="w-full h-[75vh] border border-grey-mid bg-white" />
              <p className="font-mono text-xs text-grey-light">IF THIS PANEL IS BLANK, THE SOURCE MAY BLOCK EMBEDDING — USE OPEN ↗ INSTEAD.</p>
            </>
          )}
        </div>
      ) : (
      <>
      {/* Import status + manual sync */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <span className="font-mono text-xs text-grey-light uppercase">
          {lastSyncedAt ? `IMPORTED EVENTS LAST SYNCED ${new Date(lastSyncedAt).toLocaleString('en-NZ')}` : 'IMPORTED EVENTS — NOT YET SYNCED'}
        </span>
        <div className="flex items-center gap-2">
          {canViewSupplierDeliveries && (
            <button
              type="button"
              onClick={toggleSupplierDeliveries}
              disabled={!venueId}
              aria-pressed={supplierOverlayOn}
              title={!venueId ? 'SELECT A VENUE TO VIEW SUPPLIER DELIVERIES' : undefined}
              className={`font-mono text-xs uppercase border px-3 py-1.5 transition-colors disabled:opacity-40 ${
                supplierOverlayOn
                  ? 'bg-white text-black border-white'
                  : 'border-grey-mid text-white hover:border-white'
              }`}
            >
              SUPPLIER DELIVERIES
            </button>
          )}
          {canNotify && venueId && (
            <button
              onClick={() => { setEditNotification(null); setNotificationOpen(true) }}
              className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-white hover:border-white transition-colors"
            >
              + NEW NOTIFICATION
            </button>
          )}
          {canCreateEvent && (
            <button
              onClick={() => setCreateEventOpen(true)}
              className="font-mono text-xs uppercase border border-white bg-white text-black px-3 py-1.5 hover:opacity-80 transition-colors"
            >
              + NEW EVENT
            </button>
          )}
          <button
            onClick={() => syncNow(false)}
            disabled={!venueId || syncing}
            title={!venueId ? 'SELECT A VENUE IN THE LEFT PANEL' : undefined}
            className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-white hover:border-white transition-colors disabled:opacity-40"
          >
            {syncing ? 'SYNCING_' : 'SYNC NOW'}
          </button>
        </div>
      </div>

      {/* Pending approvals now live on the availability page */}
      {pendingCount > 0 && (
        <Link
          href="/admin/team?tab=availability"
          className="block bg-grey-dark border border-grey-mid p-3 font-mono text-xs uppercase tracking-wider text-warning hover:border-warning transition-colors"
        >
          {pendingCount} AVAILABILITY / TIME-OFF DAY{pendingCount === 1 ? '' : 'S'} AWAITING CONFIRMATION → REVIEW IN TEAM → AVAILABILITY
        </Link>
      )}

      {/* Weather + deck strip for the selected day (#234). Hidden entirely when
          the venue has no coordinates or WEATHER is off. */}
      {view === 'planner' && (
        <div className="space-y-1">
          <WeatherStrip weather={weather} day={weatherDayKey} />
          {weather && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              CLICK A DAY TO SEE ITS FORECAST · WIND IS THE DIRECTION IT COMES FROM
            </p>
          )}
        </div>
      )}

      {/* Live floor */}
      {view === 'planner' && liveFloor.length > 0 && (
        <div className="bg-grey-dark border border-grey-mid">
          <div className="p-3 border-b border-grey-mid font-mono text-xs uppercase tracking-wider text-success flex items-center gap-2">
            <span className="inline-block w-2 h-2 bg-success animate-pulse" />
            LIVE FLOOR ({liveFloor.length} CLOCKED IN)
          </div>
          <div className="divide-y divide-grey-mid">
            {liveFloor.map((s) => (
              <div key={s.id} className="p-3 flex items-center justify-between gap-3">
                <div>
                  <span className="font-mono text-xs text-white">{s.staffName}</span>
                  {s.departmentName && <span className="font-mono text-xs text-grey-light ml-2">[{s.departmentName}]</span>}
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <span className="font-mono text-xs text-grey-light">{s.clockIn}</span>
                  {!s.geoValid && <span className="font-mono text-xs text-danger">OFFSITE</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {loading ? (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      ) : (
        <div className="border border-grey-mid">
          <div className="grid grid-cols-7">
            {DOW.map((d) => (
              <div key={d} className="p-2 border-b border-grey-mid font-mono text-xs uppercase text-grey-light text-center">{d}</div>
            ))}
            {cells.map((day, i) => {
              if (day === null) return <div key={i} className="min-h-24 border-b border-r border-grey-mid bg-black/20" />
              const k = keyOf(year, month, day)
              const data = days[k]
              const dayClosure = data?.closedDay ?? null
              const dayEventGroups = groupedEventsByDay[k] ?? []
              return (
                <div
                  key={i}
                  role="button"
                  tabIndex={0}
                  onClick={() => { setOpenDay(k); setWeatherDay(k); setError(''); setNewStaffId('') }}
                  onKeyDown={(e) => {
                    if (e.target !== e.currentTarget) return
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      setOpenDay(k); setWeatherDay(k); setError(''); setNewStaffId('')
                    }
                  }}
                  className={`min-h-24 border-b border-r border-grey-mid p-1.5 text-left align-top hover:bg-grey-dark transition-colors flex flex-col gap-0.5 cursor-pointer ${dayClosure ? 'bg-danger/10' : ''}`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs text-white">{day}</span>
                    <span className="flex items-center gap-1">
                      <WeatherDayIcon summary={weather?.days.find((d) => d.day.date === k)} />
                      {data?.dutiesRequired && <span className="w-1.5 h-1.5 bg-accent" title="Duties due" />}
                    </span>
                  </div>
                  {dayClosure && (
                    <div
                      data-testid="calendar-closed-day"
                      title={describeClosedDay(dayClosure)}
                      className="font-mono text-2xs uppercase text-danger truncate leading-tight"
                    >
                      CLOSED{dayClosure.label ? ` · ${dayClosure.label}` : ''}
                    </div>
                  )}
                  {data?.shifts.slice(0, 3).map((s) => (
                    <div key={s.id} className="font-mono text-xs text-success truncate leading-tight">
                      {s.startTime} {s.staffName.split(' ')[0]}
                    </div>
                  ))}
                  {data && data.shifts.length > 3 && (
                    <div className="font-mono text-xs text-grey-light">+{data.shifts.length - 3}</div>
                  )}
                  {data?.timeOff.map((t) => (
                    <div key={t.id} className={`font-mono text-xs truncate leading-tight ${t.status === 'APPROVED' ? 'text-danger' : 'text-warning'}`}>
                      OFF {t.staffName.split(' ')[0]}{t.status === 'PENDING' ? '?' : ''}
                    </div>
                  ))}
                  {dayEventGroups.slice(0, 2).map((group) => {
                    if (group.members.length === 1) {
                      const ev = group.members[0]
                      return (
                        <div key={ev.id} className={`font-mono text-xs truncate leading-tight ${ev.clash ? 'text-danger' : 'text-accent'}`}>
                          {ev.clash ? '⚠' : '◆'} {ev.time ? `${ev.time} ` : ''}{ev.title}
                        </div>
                      )
                    }
                    const primary = group.members[0]
                    const clash = group.members.some((member) => member.clash)
                    const roomTimes = group.members
                      .map((member) => {
                        const label = member.allDay ? 'ALL DAY' : member.time ?? ''
                        return `${eventRoomLabel(member)}${label ? ` ${label}` : ''}`
                      })
                      .join(' · ')
                    return (
                      <div key={group.key} className="min-w-0 leading-tight">
                        <div className={`font-mono text-xs truncate ${clash ? 'text-danger' : 'text-accent'}`}>
                          {clash ? '⚠' : '◆'} {primary.time ? `${primary.time} ` : ''}{primary.title}
                        </div>
                        <div className={`font-mono text-2xs truncate ${clash ? 'text-danger' : 'text-grey-light'}`}>
                          {roomTimes}
                        </div>
                      </div>
                    )
                  })}
                  {dayEventGroups.length > 2 && (
                    <div className="font-mono text-xs text-accent">+{dayEventGroups.length - 2} EVENT{dayEventGroups.length - 2 > 1 ? 'S' : ''}</div>
                  )}
                  {data?.staffEvents.slice(0, 2).map((ev) => (
                    <div key={ev.id} className="font-mono text-xs text-warning truncate leading-tight">
                      ▲ {ev.time ? `${ev.time} ` : ''}{ev.title}
                    </div>
                  ))}
                  {data && data.staffEvents.length > 2 && (
                    <div className="font-mono text-xs text-warning">+{data.staffEvents.length - 2} STAFF EVENT{data.staffEvents.length - 2 > 1 ? 'S' : ''}</div>
                  )}
                  {showNotifications && data?.notifications.slice(0, 1).map((n) => (
                    <div key={`${n.id}-${k}`} className={`font-mono text-xs truncate leading-tight ${notificationToneClass(n.kind)}`}>
                      ▬ {n.time ? `${n.time} ` : ''}{n.title}{n.repeats ? ' ↻' : ''}
                    </div>
                  ))}
                  {showNotifications && data && data.notifications.length > 1 && (
                    <div className="font-mono text-xs text-grey-light">+{data.notifications.length - 1} NOTIFICATION{data.notifications.length - 1 > 1 ? 'S' : ''}</div>
                  )}
                  {canViewMeetings && data?.meetings?.slice(0, 1).map((m) => (
                    <div key={m.id} className="font-mono text-xs text-accent truncate leading-tight">
                      ◊ {m.time ? `${m.time} ` : ''}{m.title}
                    </div>
                  ))}
                  {canViewMeetings && data && (data.meetings?.length ?? 0) > 1 && (
                    <div className="font-mono text-xs text-grey-light">+{(data.meetings?.length ?? 0) - 1} MEETING{(data.meetings?.length ?? 0) - 1 > 1 ? 'S' : ''}</div>
                  )}
                  {canViewLicences && data?.licenceExpiries?.slice(0, 1).map((lic) => (
                    <div
                      key={`${lic.kind ?? 'STAFF'}-${lic.id}`}
                      className="font-mono text-xs text-danger truncate leading-tight"
                    >
                      ⚠ LIC · {lic.kind === 'VENUE' ? lic.typeName : (lic.staffName ?? '').split(' ')[0]}
                    </div>
                  ))}
                  {canViewLicences && data && (data.licenceExpiries?.length ?? 0) > 1 && (
                    <div className="font-mono text-xs text-danger">+{(data.licenceExpiries?.length ?? 0) - 1} LICENCE EXPIR{(data.licenceExpiries?.length ?? 0) - 1 === 1 ? 'Y' : 'IES'}</div>
                  )}
                  {canViewLicences && data?.managerChanges?.slice(0, 1).map((mc) => (
                    <div
                      key={`${mc.phase}-${mc.id}`}
                      className={`font-mono text-xs truncate leading-tight ${
                        mc.phase === 'DEADLINE' ? 'text-danger' : 'text-accent'
                      }`}
                    >
                      {mc.phase === 'DEADLINE' ? '⚠ DUTY MGR DUE' : '◆ DUTY MGR'}
                      {' · '}
                      {(mc.staffName ?? '').trim().split(/\s+/)[0]}
                    </div>
                  ))}
                  {canViewLicences && data && (data.managerChanges?.length ?? 0) > 1 && (
                    <div className="font-mono text-xs text-grey-light">
                      {`+${(data.managerChanges?.length ?? 0) - 1} DUTY MGR CHANGE${
                        (data.managerChanges?.length ?? 0) - 1 === 1 ? '' : 'S'
                      }`}
                    </div>
                  )}
                  {supplierOverlayOn &&
                    (supplierDeliveries?.deliveriesByDay[k] ?? []).map((delivery, index) => (
                      <button
                        key={`${delivery.supplierId}-${delivery.status}-${delivery.exceptionId ?? delivery.movedFrom ?? 'regular'}-${index}`}
                        type="button"
                        data-testid="supplier-delivery-chip"
                        title={delivery.note ?? undefined}
                        onClick={(e) => {
                          e.stopPropagation()
                          openDeliveryChip(delivery, k)
                        }}
                        className={`font-mono text-xs truncate leading-tight text-left hover:underline ${deliveryChipTone(delivery.status)}`}
                      >
                        {describeDelivery(delivery)}
                      </button>
                    ))}
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div className="flex items-center gap-4 font-mono text-xs text-grey-light">
        <span><span className="text-success">▮</span> SHIFT</span>
        <span><span className="text-danger">▮</span> OFF (APPROVED)</span>
        <span><span className="text-warning">▮</span> OFF (PENDING)</span>
        <span><span className="text-accent">▮</span> DUTIES DUE</span>
        <span><span className="text-danger">▮</span> CLOSED</span>
        <span><span className="text-accent">◆</span> IMPORTED EVENT</span>
        <span><span className="text-warning">▲</span> STAFF EVENT</span>
        {canViewMeetings && <span><span className="text-accent">◊</span> MEETING</span>}
        {canViewLicences && <span><span className="text-danger">⚠</span> LICENCE EXPIRY</span>}
        {canViewLicences && <span><span className="text-accent">◆</span> DUTY MANAGER CHANGE</span>}
        {canViewLicences && <span><span className="text-danger">⚠</span> DUTY MANAGER DUE</span>}
        <button
          type="button"
          onClick={() => setShowNotifications((v) => !v)}
          className={`uppercase transition-colors ${showNotifications ? 'text-grey-light hover:text-white' : 'text-grey-light line-through hover:text-white'}`}
        >
          <span className={showNotifications ? 'text-danger' : 'text-grey-light'}>▬</span> NOTIFICATION
        </button>
        {canViewSupplierDeliveries && (
          <span><span className="text-success">▮</span> SUPPLIER DELIVERY</span>
        )}
      </div>
      </>
      )}

      {/* Day modal */}
      <Modal isOpen={!!openDay} onClose={() => setOpenDay(null)} title={openDay ? new Date(openDay).toLocaleDateString('en-NZ', { weekday: 'long', day: '2-digit', month: 'long' }) : ''} size="md">
        {openDay && (
          <div className="space-y-4">
            <div>
              <div className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">CLOSED DAY</div>
              {openDayClosure ? (
                <div className="border border-danger/60 bg-danger/10 p-2 space-y-1">
                  <div className="font-mono text-xs uppercase text-danger">
                    {openDayClosure.label ? `CLOSED — ${openDayClosure.label}` : 'CLOSED'}
                  </div>
                  <div className="font-mono text-2xs uppercase text-grey-light">
                    {describeDeselectedAreas(openDayClosure.areas) || 'AFFECTS ALL AREAS'}
                  </div>
                  {canEditClosures && (
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() => openClosureModal('EDIT')}
                        className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors"
                      >
                        EDIT
                      </button>
                      <button
                        type="button"
                        onClick={() => openClosureModal('REOPEN')}
                        className="font-mono text-2xs uppercase text-danger hover:text-white transition-colors"
                      >
                        REOPEN
                      </button>
                    </div>
                  )}
                </div>
              ) : canEditClosures && venueId ? (
                <button
                  type="button"
                  onClick={() => openClosureModal('CLOSE')}
                  className="font-mono text-xs uppercase border border-danger text-danger px-2 py-1 hover:bg-danger hover:text-black transition-colors"
                >
                  MARK DAY CLOSED
                </button>
              ) : (
                <p className="font-mono text-xs text-grey-light">OPEN.</p>
              )}
            </div>
            <div>
              <div className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">SHIFTS</div>
              {!openDayData || openDayData.shifts.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NO SHIFTS.</p>
              ) : (
                <div className="space-y-1">
                  {openDayData.shifts.map((s) => (
                    <div key={s.id} className="flex items-center justify-between border border-grey-mid p-2">
                      <div className="min-w-0">
                        <div className="font-mono text-xs text-white">{s.staffName} · {s.startTime}–{s.endTime}{s.departmentName ? ` · ${s.departmentName}` : ''}</div>
                        <div className="font-mono text-xs text-grey-light">BREAKS: {formatBreaks(s.startTime, s.endTime)}</div>
                      </div>
                      <button onClick={() => deleteShift(s.id)} className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors">DEL</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light">NOTIFICATIONS</div>
                {canNotify && venueId && (
                  <button
                    onClick={() => { setEditNotification(null); setNotificationOpen(true) }}
                    className="font-mono text-2xs uppercase text-accent hover:text-white transition-colors"
                  >
                    + NEW NOTIFICATION
                  </button>
                )}
              </div>
              {!openDayData || openDayData.notifications.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NO NOTIFICATIONS.</p>
              ) : (
                <div className="space-y-1">
                  {openDayData.notifications.map((n) => (
                    <div key={`${n.id}-${openDay}`} className="border border-grey-mid p-2 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <div className={`font-mono text-xs truncate ${notificationToneClass(n.kind)}`}>
                          ▬ {n.allDay ? 'ALL DAY' : n.time} · {n.title}
                          {n.repeats && <span className="text-grey-light"> ↻ REPEATS</span>}
                        </div>
                        {canNotify && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button onClick={() => { setEditNotification(n); setNotificationOpen(true); setOpenDay(null) }} className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors">EDIT</button>
                            <button onClick={() => deleteNotification(n.id)} className="font-mono text-2xs uppercase text-grey-light hover:text-danger transition-colors">DEL</button>
                          </div>
                        )}
                      </div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        {calendarNotificationKind(n.kind).label}
                        {n.location ? ` · ${n.location}` : ''}
                        {` · ${n.visibility}`}
                        {n.requiresAck ? ' · GOT IT REQUIRED' : ''}
                        {n.recurrenceRule ? ` · ${describeRecurrenceLabel(n)}` : ''}
                      </div>
                      {n.body && <p className="font-mono text-2xs text-grey-light whitespace-pre-line">{n.body}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {openDayData?.meetings?.length ? (
              <div>
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">MEETINGS</div>
                <div className="space-y-1">
                  {openDayData.meetings.map((m) => (
                    <Link
                      key={`${m.id}-${openDay}`}
                      href={`/admin/team?tab=meetings&meeting=${m.id}`}
                      className="block border border-grey-mid p-2 hover:border-white transition-colors"
                    >
                      <div className="font-mono text-xs text-accent truncate">
                        ◊ {m.allDay ? 'ALL DAY' : m.time} · {m.title}
                      </div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        {m.status}
                        {m.location ? ` · ${m.location}` : ''}
                        {' · OPEN IN TEAM → MEETINGS'}
                      </div>
                    </Link>
                  ))}
                </div>
              </div>
            ) : null}

            {canViewLicences && openDayData?.licenceExpiries?.length ? (
              <div>
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">
                  LICENCES EXPIRING
                </div>
                <div className="space-y-1">
                  {openDayData.licenceExpiries.map((lic) => {
                    const isVenue = lic.kind === 'VENUE'
                    return (
                      <Link
                        key={`${lic.kind ?? 'STAFF'}-${lic.id}-${openDay}`}
                        href={
                          isVenue
                            ? `/admin/team?tab=licences&venueLicence=${lic.id}`
                            : `/admin/team?tab=licences&licence=${lic.id}`
                        }
                        className="block border border-grey-mid p-2 hover:border-white transition-colors"
                      >
                        <div className="font-mono text-xs text-danger truncate">
                          ⚠ {isVenue ? `VENUE · ${lic.typeName}` : `${lic.staffName ?? ''} · ${lic.typeName}`}
                        </div>
                        <div className="font-mono text-2xs uppercase text-grey-light">
                          EXPIRES {formatDateDMY(lic.expiresOn)} · OPEN THE LICENCE REGISTER
                        </div>
                      </Link>
                    )
                  })}
                </div>
              </div>
            ) : null}

            {canViewLicences && openDayData?.managerChanges?.length ? (
              <div>
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">
                  DUTY MANAGER CHANGES
                </div>
                <div className="space-y-1">
                  {openDayData.managerChanges.map((mc) => {
                    const isDeadline = mc.phase === 'DEADLINE'
                    const when = isDeadline
                      ? `${mc.deadlineStatus === 'OVERDUE' ? 'OVERDUE — ' : ''}DUE ${
                          mc.deadline ? formatDateDMY(mc.deadline) : '—'
                        }`
                      : mc.effectiveTo
                        ? `EFFECTIVE ${formatDateDMY(mc.effectiveFrom)} → ${formatDateDMY(mc.effectiveTo)}`
                        : `EFFECTIVE ${formatDateDMY(mc.effectiveFrom)}`
                    return (
                      <Link
                        key={`${mc.id}-${mc.phase}-${openDay}`}
                        href={`/admin/team?tab=licences&change=${mc.id}`}
                        className="block border border-grey-mid p-2 hover:border-white transition-colors"
                      >
                        <div
                          className={`font-mono text-xs truncate ${
                            isDeadline ? 'text-danger' : 'text-accent'
                          }`}
                        >
                          {isDeadline ? '⚠ DUTY MGR DUE' : '◆ DUTY MGR'} · {mc.staffName}
                        </div>
                        <div className="font-mono text-2xs uppercase text-grey-light">
                          {managerChangeKindLabel(mc.kind)} · {when} · OPEN THE LICENCE REGISTER
                        </div>
                      </Link>
                    )
                  })}
                </div>
              </div>
            ) : null}

            <div>
              <div className="flex items-center justify-between mb-2">
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light">EVENTS</div>
                {canCreateEvent && (
                  <button
                    onClick={() => setCreateEventOpen(true)}
                    className="font-mono text-2xs uppercase text-accent hover:text-white transition-colors"
                  >
                    + NEW EVENT
                  </button>
                )}
              </div>
              {!openDayData || openDayData.events.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NO EVENTS.</p>
              ) : (
                <div className="space-y-1">
                  {(groupedEventsByDay[openDay] ?? []).map((group) =>
                    group.members.length === 1
                      ? renderEventCard(group.members[0], group.members[0].id)
                      : renderGroupedEventCard(group),
                  )}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-2">
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light">STAFF EVENTS</div>
                <Link href="/admin/notices?tab=staff" className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors">
                  MANAGE →
                </Link>
              </div>
              {!openDayData || openDayData.staffEvents.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NO STAFF EVENTS.</p>
              ) : (
                <div className="space-y-1">
                  {openDayData.staffEvents.map((ev) => (
                    <div key={ev.id} className="border border-grey-mid p-2">
                      <div className="font-mono text-xs text-warning truncate">
                        ▲ {ev.allDay ? 'ALL DAY' : ev.time} · {ev.title}
                      </div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        {ev.location?.trim() || 'LOCATION TBC'} · {ev.attendanceRequired ? 'ATTENDANCE REQUIRED' : 'OPTIONAL'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {openDayData && openDayData.timeOff.length > 0 && (
              <div>
                <div className="font-mono text-xs uppercase tracking-wider text-grey-light mb-2">TIME OFF</div>
                <div className="space-y-1">
                  {openDayData.timeOff.map((t) => (
                    <div key={t.id} className="font-mono text-xs">
                      <span className="text-white">{t.staffName}</span>{' '}
                      <Badge variant={t.status === 'APPROVED' ? 'danger' : 'warning'}>{t.status}</Badge>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {supplierOverlayOn && openDay && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <div className="font-mono text-xs uppercase tracking-wider text-grey-light">
                    SUPPLIER DELIVERIES
                  </div>
                  {supplierDeliveries?.canEdit && (
                    <button
                      type="button"
                      onClick={() => setSupplierDeliveryModal({ date: openDay })}
                      className="font-mono text-2xs uppercase text-accent hover:text-white transition-colors"
                    >
                      + SPECIAL DELIVERY
                    </button>
                  )}
                </div>
                {supplierDeliveryError && (
                  <p className="font-mono text-xs text-danger">{supplierDeliveryError}</p>
                )}
                {!supplierDeliveries ? (
                  <p className="font-mono text-xs text-grey-light">LOADING SUPPLIER DELIVERIES...</p>
                ) : (supplierDeliveries.deliveriesByDay[openDay] ?? []).length === 0 ? (
                  <p className="font-mono text-xs text-grey-light">NO SUPPLIER DELIVERIES.</p>
                ) : (
                  <div className="space-y-1">
                    {(supplierDeliveries.deliveriesByDay[openDay] ?? []).map((delivery, index) => {
                      const exception = delivery.exceptionId
                        ? supplierDeliveries.exceptions.find(
                            (row) => row.id === delivery.exceptionId,
                          ) ?? null
                        : null
                      return (
                        <div
                          key={`${delivery.supplierId}-${delivery.status}-${delivery.exceptionId ?? delivery.movedFrom ?? 'regular'}-${index}`}
                          className="border border-grey-mid p-2 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div
                              className={`font-mono text-xs truncate ${
                                delivery.status === 'NO_DELIVERY'
                                  ? 'text-danger line-through'
                                  : 'text-white'
                              }`}
                            >
                              {describeDelivery(delivery)}
                              {delivery.replacementDate ? ` → ${delivery.replacementDate}` : ''}
                              {delivery.movedFrom ? ` (FROM ${delivery.movedFrom})` : ''}
                            </div>
                            {supplierDeliveries.canEdit && (
                              <div className="flex items-center gap-2 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSupplierDeliveryModal(
                                      exception
                                        ? {
                                            supplierId: delivery.supplierId,
                                            date: exception.date,
                                            exception,
                                          }
                                        : {
                                            supplierId: delivery.supplierId,
                                            date: openDay,
                                            quick: !delivery.exceptionId,
                                          },
                                    )
                                  }
                                  className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors"
                                >
                                  EDIT
                                </button>
                                {delivery.exceptionId && (
                                  <button
                                    type="button"
                                    onClick={() => void removeDeliveryException(delivery.exceptionId as string)}
                                    className="font-mono text-2xs uppercase text-grey-light hover:text-danger transition-colors"
                                  >
                                    REMOVE
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                          {(delivery.note || delivery.source) && (
                            <div className="font-mono text-2xs uppercase text-grey-light">
                              {[delivery.source, delivery.note].filter(Boolean).join(' · ')}
                            </div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )}

            <div className="border-t border-grey-mid pt-3 space-y-2">
              <div className="font-mono text-xs uppercase tracking-wider text-grey-light">ADD SHIFT</div>
              <Select value={newStaffId} onChange={(e) => setNewStaffId(e.target.value)} options={[{ value: '', label: 'SELECT STAFF' }, ...staffOptions]} />
              <div className="grid grid-cols-2 gap-2">
                <Input label="Start" type="time" value={newStart} onChange={(e) => setNewStart(e.target.value)} />
                <Input label="End" type="time" value={newEnd} onChange={(e) => setNewEnd(e.target.value)} />
              </div>
              {error && <p className="font-mono text-xs text-danger">{error}</p>}
              <Button size="sm" onClick={addShift} loading={busy} disabled={!newStaffId}>ADD SHIFT</Button>
            </div>
          </div>
        )}
      </Modal>

      {(createEventOpen || editEventId) && (
        <CalendarEventFormModal
          venueId={venueId}
          eventId={editEventId}
          defaultDate={openDay ?? undefined}
          onClose={() => { setCreateEventOpen(false); setEditEventId(null) }}
          onSaved={() => { setCreateEventOpen(false); setEditEventId(null); load() }}
        />
      )}

      {notificationOpen && venueId && (
        <CalendarNotificationFormModal
          venueId={venueId}
          role={role}
          notification={editNotification}
          defaultDate={openDay ?? undefined}
          onClose={() => { setNotificationOpen(false); setEditNotification(null) }}
          onSaved={() => { setNotificationOpen(false); setEditNotification(null); load() }}
        />
      )}

      {pdfTarget && <PdfViewerModal target={pdfTarget} onClose={() => setPdfTarget(null)} />}
      {beoBookingId != null && (
        <IvvyBeoPanel
          role={role}
          venueId={venueId}
          bookingId={beoBookingId}
          onClose={() => setBeoBookingId(null)}
        />
      )}

      {closureModal && venueId && (
        <ClosedDayModal
          key={`${closureModal.mode}-${closureModal.date}`}
          isOpen
          mode={closureModal.mode}
          venueId={venueId}
          date={closureModal.date}
          initialLabel={days[closureModal.date]?.closedDay?.label ?? null}
          initialAreas={days[closureModal.date]?.closedDay?.areas ?? null}
          busy={closureBusy}
          error={closureError}
          onClose={() => { setClosureModal(null); setClosureError('') }}
          onConfirm={handleClosureConfirm}
        />
      )}

      {supplierDeliveryModal && venueId && (
        <SupplierDeliveryExceptionModal
          venueId={venueId}
          suppliers={supplierDeliveries?.suppliers ?? []}
          supplierId={supplierDeliveryModal.supplierId}
          date={supplierDeliveryModal.date}
          exception={supplierDeliveryModal.exception ?? null}
          quick={supplierDeliveryModal.quick}
          onClose={() => setSupplierDeliveryModal(null)}
          onSaved={() => {
            setSupplierDeliveryModal(null)
            void loadSupplierDeliveries()
          }}
        />
      )}
    </div>
  )
}
