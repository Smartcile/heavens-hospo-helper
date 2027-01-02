import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { monthDays, formatDateKey, dateKeysBetween } from '@/lib/calendar'
import { isTaskExpectedOnDate, type ClosedDayRecord } from '@/lib/closed-days'
import { loadVenueClosedDays } from '@/lib/closed-days.server'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { bookingIdFromUid, IVVY_BLOCKOUT_UID_PREFIX, IVVY_SESSION_UID_PREFIX } from '@/lib/ivvy'
import { licenceExpiryLane, type LicenceExpiryEntry } from '@/lib/licences.server'
import { venueLicenceExpiryLane } from '@/lib/venue-licences.server'
import {
  managerChangeCalendarLane,
  managerChangeTodayForVenue,
  venueHolidayKeys,
} from '@/lib/manager-changes.server'
import type { ManagerChangeCalendarEntry } from '@/lib/manager-changes'
import {
  calendarNotificationOccurrences,
  notificationVisibleToRole,
  type CalendarVisibilityValue,
} from '@/lib/calendar-notifications'
import { meetingAccessFor } from '@/lib/meetings-access.server'
import { areaScopeWhereForVenue } from '@/lib/venue-sharing.server'
import { redactSharedRoomEvent } from '@/lib/room-sharing'
import { isVenueLocked, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'

interface DayData {
  shifts: { id: string; staffId: string; staffName: string; departmentName: string | null; startTime: string; endTime: string }[]
  timeOff: { id: string; staffId: string; staffName: string; status: string }[]
  events: {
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
    /** iVvy booking behind this session (opens the BEO panel). */
    ivvyBookingId: number | null
    /** True for an iVvy room blockout — rendered `BLOCKED — <name>`. */
    blockout: boolean
    /** A live clash row references this imported iVvy event (#306). */
    clash: boolean
  }[]
  staffEvents: {
    id: string
    title: string
    time: string | null
    allDay: boolean
    location: string | null
    attendanceRequired: boolean
    startsAt: string
    endsAt: string | null
  }[]
  notifications: {
    id: string
    noticeId: string
    kind: string
    title: string
    body: string
    time: string | null
    allDay: boolean
    location: string | null
    visibility: CalendarVisibilityValue
    priority: string
    pinned: boolean
    requiresAck: boolean
    recurrenceRule: string | null
    repeats: boolean
    audiences: { kind: string; targetId: string }[]
    recipientIds: string[]
    startsAt: string
    endsAt: string | null
  }[]
  /** Present only when the viewer has team.meetings.view. */
  meetings?: {
    id: string
    title: string
    time: string | null
    allDay: boolean
    location: string | null
    status: string
    startsAt: string
    endsAt: string | null
  }[]
  /** Present only when the viewer has team.licences.view (read-only lane). */
  licenceExpiries?: LicenceExpiryEntry[]
  /** Duty manager change dates + deadlines (#438) — present only with team.licences.view. */
  managerChanges?: ManagerChangeCalendarEntry[]
  /** Live venue closure for this day (calendar-affected only; single-venue scope). */
  closedDay: ClosedDayRecord | null
  dutiesRequired: boolean
}

function utcTime(d: Date): string {
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'calendar.calendar.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const now = new Date()
  const year = Number(searchParams.get('year') ?? now.getUTCFullYear())
  const month = Number(searchParams.get('month') ?? now.getUTCMonth() + 1)
  const venueId = searchParams.get('venueId')

  const scope = resolveVenueScopeIds(session, venueId)
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'calendar.calendar.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds
  const venueFilter = venueIdFilter(scope.venueIds)
  const venueScope = isVenueLocked(session)
    ? session.user.venueId
    : venueId && scope.venueIds.length === 1
      ? scope.venueIds[0]!
      : undefined

  const { first, last, days } = monthDays(year, month)
  const areaScope = venueScope ? await areaScopeWhereForVenue(venueScope) : null

  // Meetings get their own lane, only for viewers with team.meetings.view.
  // ADMIN sees every accessible venue's meetings; a manager their active venue.
  const meetingAccess = await meetingAccessFor(session, venueScope ?? session.user.venueId)
  const canViewMeetings = meetingAccess.canView
  const meetingsPromise = canViewMeetings
    ? prisma.managerMeeting.findMany({
        where: {
          deletedAt: null,
          status: { not: 'CANCELLED' },
          startsAt: { lte: new Date(last.getTime() + 86400000) },
          venueId: venueFilter,
          OR: [{ endsAt: null, startsAt: { gte: first } }, { endsAt: { gte: first } }],
        },
        orderBy: { startsAt: 'asc' },
      })
    : Promise.resolve([])

  // Licence expiries are a read-only lane and are OMITTED entirely without
  // team.licences.view (or without a venue scope). The grant is checked against
  // the venue whose data the calendar returns (not the sidebar cookie), so a
  // restricted multi-venue manager only sees grants from the right venue. No
  // derived rows are ever written to CalendarEvent — this is a projection of
  // StaffLicence.expiresOn (kind STAFF) plus VenueLicence.expiresOn (kind
  // VENUE, recording-venue only, even when sellsAlcohol is off).
  const canViewLicences = venueScope
    ? await canAccessAtVenue(session, venueScope, 'team.licences.view')
    : false
  const licenceLanePromise = canViewLicences && venueScope
    ? Promise.all([
        licenceExpiryLane({ venueId: venueScope, first, last }),
        venueLicenceExpiryLane({ venueId: venueScope, first, last }),
      ]).then(([staffLane, venueLane]) => {
        const merged: Record<string, LicenceExpiryEntry[]> = {}
        for (const lane of [staffLane, venueLane]) {
          for (const [key, entries] of Object.entries(lane)) {
            if (!merged[key]) merged[key] = []
            merged[key].push(...entries)
          }
        }
        return merged
      })
    : Promise.resolve({} as Record<string, LicenceExpiryEntry[]>)

  // Duty manager change dates + the 2-working-day notification deadline (#438)
  // are another read-only lane behind the SAME grant and venue scope. Omitted
  // entirely without team.licences.view or a venue scope; no CalendarEvent
  // rows are written.
  const managerChangeLanePromise =
    canViewLicences && venueScope
      ? Promise.all([managerChangeTodayForVenue(venueScope), venueHolidayKeys(venueScope)]).then(
          ([today, holidays]) =>
            managerChangeCalendarLane({ venueId: venueScope, first, last, today, holidays }),
        )
      : Promise.resolve({} as Record<string, ManagerChangeCalendarEntry[]>)

  // Venue closures are only attached when a single venue scope resolves — a
  // multi-venue (ALL VENUES) view must never guess another venue's closure.
  const closuresPromise = venueScope
    ? loadVenueClosedDays(venueScope, first, last)
    : Promise.resolve([] as ClosedDayRecord[])

  const [
    shifts,
    timeOff,
    tasks,
    events,
    staffEvents,
    notifications,
    meetings,
    licenceLane,
    managerChangeLane,
    closures,
  ] = await Promise.all([
    prisma.shift.findMany({
      where: { deletedAt: null, date: { gte: first, lte: last }, venueId: venueFilter },
      include: {
        staff: { select: { firstName: true, lastName: true } },
        department: { select: { name: true } },
      },
      orderBy: { startTime: 'asc' },
    }),
    prisma.staffAvailability.findMany({
      where: {
        deletedAt: null,
        timeOff: true,
        status: { in: ['APPROVED', 'PENDING'] },
        date: { gte: first, lte: last },
        venueId: venueFilter,
      },
      include: { staff: { select: { firstName: true, lastName: true } } },
    }),
    prisma.task.findMany({
      where: { deletedAt: null, isActive: true, venueId: venueFilter },
      select: { scheduleType: true, scheduleDays: true, customCron: true, intervalMonths: true, monthlyOption: true, monthlyDay: true, createdAt: true },
    }),
    prisma.calendarEvent.findMany({
      where: {
        deletedAt: null,
        startsAt: { lte: new Date(last.getTime() + 86400000) },
        // Own events + events in a room shared into this venue, so the planner
        // matches the roster/space views (#322).
        ...(venueScope
          ? {
              OR: [
                { venueId: venueScope },
                ...(areaScope
                  ? [{ area: { deletedAt: null, ...areaScope } }]
                  : []),
              ],
            }
          : { venueId: venueFilter }),
      },
      orderBy: { startsAt: 'asc' },
      include: {
        area: { select: { id: true, name: true, colour: true } },
        feed: { select: { area: { select: { id: true, name: true, colour: true } } } },
      },
    }),
    prisma.staffEvent.findMany({
      where: {
        deletedAt: null,
        status: 'PUBLISHED',
        startsAt: { lte: new Date(last.getTime() + 86400000) },
        venueId: venueFilter,
        OR: [{ endsAt: null, startsAt: { gte: first } }, { endsAt: { gte: first } }],
      },
      orderBy: { startsAt: 'asc' },
    }),
    prisma.calendarNotification.findMany({
      where: {
        deletedAt: null,
        startsAt: { lte: new Date(last.getTime() + 86400000) },
        venueId: venueFilter,
        notice: { deletedAt: null, isActive: true },
        OR: [
          { recurrenceRule: { not: null } },
          { endsAt: null },
          { endsAt: { gte: first } },
        ],
      },
      orderBy: { startsAt: 'asc' },
      include: {
        notice: {
          select: {
            id: true,
            title: true,
            body: true,
            priority: true,
            pinned: true,
            requiresAck: true,
            audiences: { select: { kind: true, targetId: true } },
            recipients: { select: { staffId: true } },
          },
        },
      },
    }),
    meetingsPromise,
    licenceLanePromise,
    managerChangeLanePromise,
    closuresPromise,
  ])
  const calendarClosures = new Map(
    closures.filter((closure) => closure.areas.calendar).map((closure) => [closure.date, closure]),
  )
  const taskClosedKeys = new Set(
    closures.filter((closure) => closure.areas.tasks).map((closure) => closure.date),
  )
  // Build empty day map
  const dayMap: Record<string, DayData> = {}
  for (const d of days) {
    const key = formatDateKey(d)
    dayMap[key] = {
      shifts: [],
      timeOff: [],
      events: [],
      staffEvents: [],
      notifications: [],
      ...(canViewMeetings ? { meetings: [] } : {}),
      ...(canViewLicences ? { licenceExpiries: [], managerChanges: [] } : {}),
      closedDay: calendarClosures.get(key) ?? null,
      dutiesRequired: tasks.some((t) => isTaskExpectedOnDate(t, d, taskClosedKeys)),
    }
  }

  for (const [key, entries] of Object.entries(licenceLane)) {
    const day = dayMap[key]
    if (!day?.licenceExpiries) continue
    day.licenceExpiries.push(...entries)
  }

  for (const [key, entries] of Object.entries(managerChangeLane)) {
    const day = dayMap[key]
    if (!day?.managerChanges) continue
    day.managerChanges.push(...entries)
  }

  for (const s of shifts) {
    const key = formatDateKey(s.date)
    dayMap[key]?.shifts.push({
      id: s.id,
      staffId: s.staffId,
      staffName: `${s.staff.firstName} ${s.staff.lastName}`,
      departmentName: s.department?.name ?? null,
      startTime: s.startTime,
      endTime: s.endTime,
    })
  }

  for (const t of timeOff) {
    const key = formatDateKey(t.date)
    if (dayMap[key]) {
      dayMap[key].timeOff.push({
        id: t.id,
        staffId: t.staffId,
        staffName: `${t.staff.firstName} ${t.staff.lastName}`,
        status: t.status,
      })
    }
  }

  // One extra query: live clash rows for this month's imported iVvy events.
  // Resolved rows drop the marker; acknowledged-but-open rows keep it.
  const ivvyEventIds = events.filter((ev) => ev.source === 'IVVY').map((ev) => ev.id)
  const clashRows = ivvyEventIds.length
    ? await prisma.roomClash.findMany({
        where: { status: 'OPEN', deletedAt: null, ivvyEventId: { in: ivvyEventIds } },
        select: { ivvyEventId: true },
      })
    : []
  const clashEventIds = new Set(clashRows.map((row) => row.ivvyEventId))

  for (const ev of events) {
    // DTEND is exclusive for all-day events — pull the last day back by one.
    let rangeEnd = ev.endsAt ?? ev.startsAt
    if (ev.allDay && ev.endsAt) rangeEnd = new Date(ev.endsAt.getTime() - 86400000)
    if (rangeEnd.getTime() < ev.startsAt.getTime()) rangeEnd = ev.startsAt
    const area = ev.area ?? ev.feed?.area ?? null
    // #321: another venue's event in a shared room exposes occupancy only —
    // never its BEO PDF link or feed identity.
    const entry = venueScope && ev.venueId !== venueScope
      ? redactSharedRoomEvent(
          {
            id: ev.id,
            title: ev.title,
            description: ev.description,
            time: ev.allDay ? null : utcTime(ev.startsAt),
            allDay: ev.allDay,
            location: ev.location,
            source: ev.source,
            areaId: area?.id ?? null,
            areaName: area?.name ?? null,
            areaColour: area?.colour ?? null,
            pax: ev.pax,
            pdfPath: ev.pdfPath,
            pdfUrl: ev.pdfUrl,
            startsAt: ev.startsAt.toISOString(),
            endsAt: ev.endsAt ? ev.endsAt.toISOString() : null,
            ivvyBookingId:
              ev.source === 'IVVY' && ev.uid.startsWith(IVVY_SESSION_UID_PREFIX)
                ? bookingIdFromUid(ev.uid)
                : null,
            blockout: ev.source === 'IVVY' && ev.uid.startsWith(IVVY_BLOCKOUT_UID_PREFIX),
            clash: clashEventIds.has(ev.id),
          },
          false,
        )
      : {
          id: ev.id,
          title: ev.title,
          description: ev.description,
          time: ev.allDay ? null : utcTime(ev.startsAt),
          allDay: ev.allDay,
          location: ev.location,
          source: ev.source,
          areaId: area?.id ?? null,
          areaName: area?.name ?? null,
          areaColour: area?.colour ?? null,
          pax: ev.pax,
          pdfPath: ev.pdfPath,
          pdfUrl: ev.pdfUrl,
          startsAt: ev.startsAt.toISOString(),
          endsAt: ev.endsAt ? ev.endsAt.toISOString() : null,
          ivvyBookingId:
            ev.source === 'IVVY' && ev.uid.startsWith(IVVY_SESSION_UID_PREFIX)
              ? bookingIdFromUid(ev.uid)
              : null,
          blockout: ev.source === 'IVVY' && ev.uid.startsWith(IVVY_BLOCKOUT_UID_PREFIX),
          clash: clashEventIds.has(ev.id),
        }
    for (const key of dateKeysBetween(ev.startsAt, rangeEnd)) {
      if (dayMap[key]) dayMap[key].events.push(entry)
    }
  }

  for (const key of Object.keys(dayMap)) {
    const entries = staffEvents.filter((ev) => {
      const rangeEnd = ev.endsAt ?? ev.startsAt
      return dateKeysBetween(ev.startsAt, rangeEnd).includes(key)
    })
    for (const ev of entries) {
      dayMap[key].staffEvents.push({
        id: ev.id,
        title: ev.title,
        time: ev.allDay ? null : utcTime(ev.startsAt),
        allDay: ev.allDay,
        location: ev.location,
        attendanceRequired: ev.attendanceRequired,
        startsAt: ev.startsAt.toISOString(),
        endsAt: ev.endsAt ? ev.endsAt.toISOString() : null,
      })
    }
  }

  // Calendar notifications expand inside the visible month. A recurring block
  // keeps its first occurrence's duration; the same wrapper can appear on
  // several days. ADMIN-only rows never reach a non-ADMIN viewer.
  const notificationWindowEnd = new Date(last.getTime() + 86400000)
  for (const n of notifications) {
    const visibility = n.visibility as CalendarVisibilityValue
    if (!notificationVisibleToRole(visibility, session.user.systemAccess ? 'ADMIN' : 'MANAGER')) continue
    const occurrences = calendarNotificationOccurrences(
      { startsAt: n.startsAt, endsAt: n.endsAt, recurrenceRule: n.recurrenceRule },
      first,
      notificationWindowEnd,
    )
    const firstByDay = new Map<string, (typeof occurrences)[number]>()
    for (const occurrence of occurrences) {
      const end = occurrence.endsAt ?? occurrence.startsAt
      for (const key of dateKeysBetween(occurrence.startsAt, end)) {
        if (!dayMap[key]) continue
        if (!firstByDay.has(key)) firstByDay.set(key, occurrence)
      }
    }
    for (const [key, occurrence] of firstByDay) {
      dayMap[key].notifications.push({
        id: n.id,
        noticeId: n.noticeId,
        kind: n.kind,
        title: n.notice.title,
        body: n.notice.body,
        time: n.allDay ? null : utcTime(occurrence.startsAt),
        allDay: n.allDay,
        location: n.location,
        visibility,
        priority: n.notice.priority,
        pinned: n.notice.pinned,
        requiresAck: n.notice.requiresAck,
        recurrenceRule: n.recurrenceRule,
        repeats: !!n.recurrenceRule,
        audiences: n.notice.audiences,
        recipientIds: n.notice.recipients.map((r) => r.staffId),
        startsAt: occurrence.startsAt.toISOString(),
        endsAt: occurrence.endsAt ? occurrence.endsAt.toISOString() : null,
      })
    }
  }

  // Meetings: one entry per covered day. Minutes stay on the Team page — the
  // calendar only ever carries the title/time/location/status projection.
  for (const meeting of meetings) {
    const rangeEnd = meeting.endsAt ?? meeting.startsAt
    for (const key of dateKeysBetween(meeting.startsAt, rangeEnd)) {
      const day = dayMap[key]
      if (!day?.meetings) continue
      day.meetings.push({
        id: meeting.id,
        title: meeting.title,
        time: meeting.allDay ? null : utcTime(meeting.startsAt),
        allDay: meeting.allDay,
        location: meeting.location,
        status: meeting.status,
        startsAt: meeting.startsAt.toISOString(),
        endsAt: meeting.endsAt ? meeting.endsAt.toISOString() : null,
      })
    }
  }

  const pendingCount = timeOff.filter((t) => t.status === 'PENDING').length

  const lastSyncedAt = venueScope
    ? (await prisma.venue.findUnique({ where: { id: venueScope }, select: { lastExternalSyncAt: true } }))?.lastExternalSyncAt ?? null
    : null

  return NextResponse.json({ year, month, days: dayMap, pendingCount, lastSyncedAt })
}
