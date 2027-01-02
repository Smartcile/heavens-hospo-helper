'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { formatBreaks } from '@/lib/breaks'
import { staffEventRangeLabel } from '@/lib/staff-events'
import { calendarNotificationKind } from '@/lib/calendar-notifications'
import { WeatherStrip, useWeatherForecast } from '@/components/admin/WeatherStrip'
import type { ClosedDayRecord } from '@/lib/closed-days'

interface Shift {
  id: string
  date: string
  startTime: string
  endTime: string
  departmentName: string | null
  note: string | null
}

interface StaffEvent {
  id: string
  title: string
  location: string | null
  startsAt: string
  endsAt: string | null
  allDay: boolean
  attendanceRequired: boolean
  response: string
  canRespond: boolean
  icsUrl: string
}

interface CalendarNotification {
  id: string
  noticeId: string
  kind: string
  title: string
  location: string | null
  allDay: boolean
  visibility: string
  recurrenceRule: string | null
  repeats: boolean
  requiresAck: boolean
  needsAck: boolean
  startsAt: string
  endsAt: string | null
}

interface WorkerMeeting {
  id: string
  title: string
  location: string | null
  startsAt: string
  endsAt: string | null
  allDay: boolean
  status: string
}

function fmt(date: string) {
  return new Date(date).toLocaleDateString('en-NZ', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' })
}

function eventTime(e: StaffEvent): string {
  if (e.allDay) return 'ALL DAY'
  const start = e.startsAt.slice(11, 16)
  const end = e.endsAt?.slice(11, 16)
  return end ? `${start}–${end}` : start
}

/** A multi-day event names both days; a single-day event keeps its old line. */
function eventWhen(e: StaffEvent): string {
  const range = staffEventRangeLabel(e.startsAt, e.endsAt, e.allDay)
  if (range) return e.allDay ? `${range} · ALL DAY` : range
  return `${fmt(e.startsAt)} · ${eventTime(e)}`
}

/** A calendar notification occurrence: multi-day names both days, else date + time. */
function notificationWhen(n: CalendarNotification): string {
  const range = staffEventRangeLabel(n.startsAt, n.endsAt, n.allDay)
  if (range) return n.allDay ? `${range} · ALL DAY` : range
  if (n.allDay) return `${fmt(n.startsAt)} · ALL DAY`
  return `${fmt(n.startsAt)} · ${n.startsAt.slice(11, 16)}${n.endsAt ? `–${n.endsAt.slice(11, 16)}` : ''}`
}

const RESPONSE_LABEL: Record<string, string> = {
  PENDING: 'NO REPLY YET',
  ACCEPTED: 'ACCEPTED',
  DECLINED: 'DECLINED',
  MAYBE: 'MAYBE',
}

export function WorkerCalendarClient() {
  const router = useRouter()
  const [shifts, setShifts] = useState<Shift[]>([])
  const [staffEvents, setStaffEvents] = useState<StaffEvent[]>([])
  const [notifications, setNotifications] = useState<CalendarNotification[]>([])
  const [meetings, setMeetings] = useState<WorkerMeeting[]>([])
  const [closedDays, setClosedDays] = useState<ClosedDayRecord[]>([])
  const [loading, setLoading] = useState(true)
  // Read-only weather strip — hidden entirely when the venue has no weather
  // location configured. A failed fetch renders nothing.
  const { weather } = useWeatherForecast('/api/worker/weather', { days: 7 })

  async function load() {
    const r = await fetch('/api/worker/calendar')
    if (r.status === 401) { router.push('/w/login'); return }
    const data = await r.json()
    setShifts(data.shifts ?? [])
    setStaffEvents(data.staffEvents ?? [])
    setNotifications(data.notifications ?? [])
    setMeetings(data.meetings ?? [])
    setClosedDays(Array.isArray(data.closedDays) ? data.closedDays : [])
    setLoading(false)
  }

  useEffect(() => { load() }, [])

  if (loading) {
    return <div className="min-h-screen bg-black flex items-center justify-center"><p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p></div>
  }

  return (
    <div className="min-h-screen bg-black">
      <div className="px-4 pt-6 pb-4 border-b border-grey-mid flex items-start justify-between">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">MY SCHEDULE</h1>
      </div>

      {weather && weather.days.length > 0 && (
        <div className="px-4 pt-4">
          <WeatherStrip
            weather={weather}
            day={
              weather.days.find((d) => d.day.date === weather.today)?.day.date ??
              weather.days[0].day.date
            }
            label="TODAY"
          />
        </div>
      )}

      {/* Upcoming shifts */}
      <div className="px-4 py-4 space-y-2">
        <div className="font-mono text-xs uppercase tracking-wider text-grey-light">UPCOMING SHIFTS</div>
        {closedDays.length > 0 && (
          <div className="space-y-1" data-testid="worker-closed-days">
            {closedDays.map((closure) => (
              <div key={closure.id ?? closure.date} className="bg-grey-dark border border-danger/60 p-2 flex items-center justify-between gap-2">
                <div className="font-mono text-xs uppercase text-danger">CLOSED · {fmt(closure.date)}</div>
                {closure.label && (
                  <div className="font-mono text-2xs uppercase text-grey-light truncate">{closure.label}</div>
                )}
              </div>
            ))}
          </div>
        )}
        {shifts.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO UPCOMING SHIFTS ROSTERED.</p>
        ) : (
          shifts.map((s) => {
            const shiftKey = new Date(s.date).toISOString().slice(0, 10)
            const closed = closedDays.some((closure) => closure.date === shiftKey)
            return (
              <div key={s.id} className="bg-grey-dark border border-grey-mid p-3 flex items-center justify-between status-bar-success">
                <div>
                  <div className="font-mono text-sm text-white uppercase">
                    {fmt(s.date)}
                    {closed && <span className="ml-2 font-mono text-2xs uppercase text-danger">CLOSED</span>}
                  </div>
                  {s.departmentName && <div className="font-mono text-xs text-grey-light">{s.departmentName}</div>}
                  <div className="font-mono text-xs text-grey-light">BREAKS: {formatBreaks(s.startTime, s.endTime)}</div>
                </div>
                <div className="font-mono text-sm text-success">{s.startTime}–{s.endTime}</div>
              </div>
            )
          })
        )}
      </div>

      <div className="px-4 py-4 border-t border-grey-mid space-y-2">
        <div className="font-mono text-xs uppercase tracking-wider text-grey-light">STAFF EVENTS</div>
        {staffEvents.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO STAFF EVENTS COMING UP.</p>
        ) : (
          staffEvents.map((e) => (
            <div key={e.id} className="bg-grey-dark border border-grey-mid p-3 space-y-1 status-bar-warning">
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono text-sm text-white uppercase">{e.title}</div>
                <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
                  e.response === 'ACCEPTED' ? 'text-success border-success/50' : e.response === 'DECLINED' ? 'text-danger border-danger/50' : 'text-warning border-warning/50'
                }`}>
                  {RESPONSE_LABEL[e.response] ?? 'NO REPLY YET'}
                </span>
              </div>
              <div className="font-mono text-xs text-grey-light uppercase">{eventWhen(e)}</div>
              <div className="font-mono text-xs text-grey-light uppercase">{e.location?.trim() || 'LOCATION TO BE CONFIRMED'}</div>
              <div className="font-mono text-2xs uppercase text-grey-light">{e.attendanceRequired ? 'ATTENDANCE REQUIRED' : 'OPTIONAL'}</div>
              <div className="flex items-center gap-3 pt-1">
                <Link href={`/w/staff-events/${e.id}`} className="font-mono text-xs uppercase text-accent hover:text-white transition-colors">DETAILS →</Link>
                {e.response === 'ACCEPTED' && (
                  <a href={e.icsUrl} className="font-mono text-xs uppercase text-success hover:text-white transition-colors">ADD TO CALENDAR</a>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="px-4 py-4 border-t border-grey-mid space-y-2">
        <div className="font-mono text-xs uppercase tracking-wider text-grey-light">MEETINGS</div>
        {meetings.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NO MEETINGS TO ATTEND.</p>
        ) : (
          meetings.map((meeting) => (
            <div key={meeting.id} className="bg-grey-dark border border-grey-mid p-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <div className="font-mono text-sm text-white uppercase">{meeting.title}</div>
                <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
                  {meeting.status}
                </span>
              </div>
              <div className="font-mono text-xs text-grey-light uppercase">
                {staffEventRangeLabel(meeting.startsAt, meeting.endsAt, meeting.allDay) ??
                  `${fmt(meeting.startsAt)} · ${meeting.allDay ? 'ALL DAY' : meeting.startsAt.slice(11, 16)}`}
              </div>
              {meeting.location?.trim() && (
                <div className="font-mono text-xs text-grey-light uppercase">{meeting.location}</div>
              )}
            </div>
          ))
        )}
      </div>

      <div className="px-4 py-4 border-t border-grey-mid space-y-2">
        <div className="font-mono text-xs uppercase tracking-wider text-grey-light">ON THE CALENDAR</div>
        {notifications.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">NOTHING ON THE CALENDAR.</p>
        ) : (
          notifications.map((n) => {
            const kind = calendarNotificationKind(n.kind)
            return (
              <div key={`${n.id}-${n.startsAt}`} className="bg-grey-dark border border-grey-mid p-3 space-y-1 status-bar-warning">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-mono text-sm text-white uppercase">{n.title}</div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {n.repeats && (
                      <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">↻ REPEATS</span>
                    )}
                    <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
                      kind.tone === 'danger' ? 'text-danger border-danger/50' : kind.tone === 'success' ? 'text-success border-success/50' : 'text-grey-light border-grey-mid'
                    }`}>
                      {kind.label}
                    </span>
                  </div>
                </div>
                <div className="font-mono text-xs text-grey-light uppercase">{notificationWhen(n)}</div>
                {n.location?.trim() && (
                  <div className="font-mono text-xs text-grey-light uppercase">{n.location}</div>
                )}
                {n.needsAck && (
                  <Link href="/w/notices" className="inline-block font-mono text-2xs uppercase text-warning border border-warning/50 px-1.5 py-0.5 hover:text-white transition-colors">
                    NEEDS GOT IT →
                  </Link>
                )}
              </div>
            )
          })
        )}
      </div>

      <div className="px-4 py-4 border-t border-grey-mid space-y-2">
        <Link href="/w/availability" className="block bg-grey-dark border border-grey-mid p-3 hover:border-white transition-colors">
          <div className="font-mono text-xs uppercase text-white">TIME OFF</div>
          <div className="font-mono text-2xs uppercase text-grey-light mt-1">
            TICK “TIME OFF REQUEST” ON MY AVAILABILITY FOR THE WHOLE DAY, OR SET THE HOURS YOU CAN STILL WORK →
          </div>
        </Link>
        <Link href="/w/shifts" className="block bg-grey-dark border border-grey-mid p-3 hover:border-white transition-colors">
          <div className="font-mono text-xs uppercase text-white">AVAILABLE SHIFTS</div>
          <div className="font-mono text-2xs uppercase text-grey-light mt-1">
            PICK UP EVENT SHIFTS FOR YOUR ROLES →
          </div>
        </Link>
      </div>
    </div>
  )
}
