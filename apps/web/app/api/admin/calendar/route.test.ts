import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccessAtVenue, meetingAccess } = vi.hoisted(() => ({
  prisma: {
    shift: { findMany: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
    calendarEvent: {
      findMany: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    staffEvent: { findMany: vi.fn() },
    calendarNotification: { findMany: vi.fn() },
    managerMeeting: { findMany: vi.fn() },
    roomClash: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    staffLicence: { findMany: vi.fn() },
    venueLicence: { findMany: vi.fn() },
    dutyManagerChange: { findMany: vi.fn() },
    publicHoliday: { findMany: vi.fn() },
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
    venueClosedDay: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  meetingAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccessAtVenue }))
vi.mock('@/lib/meetings-access.server', () => ({ meetingAccessFor: meetingAccess }))

import { GET } from './route'

const req = () =>
  ({ url: 'http://localhost/api/admin/calendar?year=2026&month=11', nextUrl: new URL('http://localhost/api/admin/calendar?year=2026&month=11') }) as never

const reqFor = (query: string) =>
  ({
    url: `http://localhost/api/admin/calendar?${query}`,
    nextUrl: new URL(`http://localhost/api/admin/calendar?${query}`),
  }) as never

function session(role: 'ADMIN' | 'MANAGER') {
  return {
    user: {
      id: 'u1',
      role,
      venueId: 'v1',
      systemAccess: role === 'ADMIN',
    },
  }
}

function notificationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cal-1',
    venueId: 'v1',
    noticeId: 'notice-1',
    kind: 'ACCESS_CLOSURE',
    startsAt: new Date('2026-11-12T09:00:00Z'),
    endsAt: new Date('2026-11-12T17:00:00Z'),
    allDay: false,
    location: 'ACCESS ROAD',
    visibility: 'EVERYONE',
    recurrenceRule: null,
    notice: {
      id: 'notice-1',
      title: 'ROAD CLOSURE',
      body: 'USE THE SIDE ENTRANCE',
      priority: 'IMPORTANT',
      pinned: false,
      requiresAck: true,
      audiences: [{ kind: 'DEPARTMENT', targetId: 'bar' }],
      recipients: [],
    },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(session('MANAGER'))
  guardAccess.mockResolvedValue(null)
  canAccessAtVenue.mockResolvedValue(false)
  prisma.shift.findMany.mockResolvedValue([])
  prisma.staffAvailability.findMany.mockResolvedValue([])
  prisma.task.findMany.mockResolvedValue([])
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.staffEvent.findMany.mockResolvedValue([])
  prisma.calendarNotification.findMany.mockResolvedValue([notificationRow()])
  prisma.managerMeeting.findMany.mockResolvedValue([])
  prisma.roomClash.findMany.mockResolvedValue([])
  prisma.staff.findMany.mockResolvedValue([])
  prisma.staffLicence.findMany.mockResolvedValue([])
  prisma.venueLicence.findMany.mockResolvedValue([])
  prisma.dutyManagerChange.findMany.mockResolvedValue([])
  prisma.publicHoliday.findMany.mockResolvedValue([])
  prisma.venue.findUnique.mockResolvedValue({ lastExternalSyncAt: null })
  prisma.venue.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venueClosedDay.findMany.mockResolvedValue([])
  meetingAccess.mockResolvedValue({
    can: () => true,
    canView: false,
    canManage: false,
    canCreateTask: false,
  })
})

describe('GET /api/admin/calendar — notifications', () => {
  it('merges a notification into its day and filters ADMIN rows for a manager', async () => {
    prisma.calendarNotification.findMany.mockResolvedValue([
      notificationRow(),
      notificationRow({
        id: 'cal-admin',
        noticeId: 'notice-2',
        visibility: 'ADMIN',
        startsAt: new Date('2026-11-13T09:00:00Z'),
        endsAt: new Date('2026-11-13T10:00:00Z'),
        notice: { ...notificationRow().notice, id: 'notice-2', title: 'ADMIN NOTE' },
      }),
    ])

    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].notifications).toHaveLength(1)
    expect(body.days['2026-11-12'].notifications[0]).toMatchObject({
      id: 'cal-1',
      noticeId: 'notice-1',
      kind: 'ACCESS_CLOSURE',
      title: 'ROAD CLOSURE',
      time: '09:00',
      visibility: 'EVERYONE',
      requiresAck: true,
      recipientIds: [],
    })
    expect(body.days['2026-11-13'].notifications).toHaveLength(0)
  })

  it('shows ADMIN-only rows to an admin', async () => {
    getServerSession.mockResolvedValue(session('ADMIN'))
    prisma.calendarNotification.findMany.mockResolvedValue([
      notificationRow({ id: 'cal-admin', visibility: 'ADMIN' }),
    ])
    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].notifications).toHaveLength(1)
    expect(body.days['2026-11-12'].notifications[0].visibility).toBe('ADMIN')
  })

  it('expands a recurring notification across the month', async () => {
    prisma.calendarNotification.findMany.mockResolvedValue([
      notificationRow({
        id: 'cal-weekly',
        startsAt: new Date('2026-11-02T09:00:00Z'),
        endsAt: new Date('2026-11-02T17:00:00Z'),
        recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
      }),
    ])
    const body = await (await GET(req())).json()
    for (const day of ['02', '09', '16', '23', '30']) {
      expect(body.days[`2026-11-${day}`].notifications).toHaveLength(1)
      expect(body.days[`2026-11-${day}`].notifications[0].repeats).toBe(true)
    }
  })

  it('covers each day of a multi-day block', async () => {
    prisma.calendarNotification.findMany.mockResolvedValue([
      notificationRow({
        id: 'cal-block',
        startsAt: new Date('2026-11-12T00:00:00Z'),
        endsAt: new Date('2026-11-14T23:59:00Z'),
        allDay: true,
      }),
    ])
    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].notifications).toHaveLength(1)
    expect(body.days['2026-11-13'].notifications).toHaveLength(1)
    expect(body.days['2026-11-14'].notifications).toHaveLength(1)
  })
})

describe('GET /api/admin/calendar — meetings', () => {
  function meetingRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'meeting-1',
      venueId: 'v1',
      title: 'WEEKLY MANAGERS',
      location: 'OFFICE',
      status: 'SCHEDULED',
      allDay: false,
      startsAt: new Date('2026-11-12T09:00:00Z'),
      endsAt: new Date('2026-11-12T10:00:00Z'),
      ...overrides,
    }
  }

  it('omits the lane entirely without team.meetings.view', async () => {
    const body = await (await GET(req())).json()
    expect(prisma.managerMeeting.findMany).not.toHaveBeenCalled()
    expect(body.days['2026-11-12'].meetings).toBeUndefined()
  })

  it('adds meetings to the matched days for a viewer with the grant', async () => {
    meetingAccess.mockResolvedValue({
      can: () => true,
      canView: true,
      canManage: false,
      canCreateTask: false,
    })
    prisma.managerMeeting.findMany.mockResolvedValue([
      meetingRow(),
      meetingRow({ id: 'meeting-2', startsAt: new Date('2026-11-12T00:00:00Z'), endsAt: new Date('2026-11-13T23:59:00Z'), allDay: true }),
    ])
    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].meetings).toHaveLength(2)
    expect(body.days['2026-11-12'].meetings[0]).toMatchObject({
      id: 'meeting-1',
      title: 'WEEKLY MANAGERS',
      time: '09:00',
      location: 'OFFICE',
      status: 'SCHEDULED',
    })
    expect(body.days['2026-11-13'].meetings).toHaveLength(1)
    const where = prisma.managerMeeting.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({ venueId: 'v1', deletedAt: null, status: { not: 'CANCELLED' } })
  })
})

describe('GET /api/admin/calendar — room clash marker (#306)', () => {
  const IVVY = {
    id: 'ce1',
    venueId: 'v1',
    feedId: null,
    areaId: 'a1',
    source: 'IVVY',
    uid: 'ivvy-session-55-900',
    title: 'SMITH WEDDING',
    description: null,
    location: null,
    startsAt: new Date('2026-11-12T18:00:00Z'),
    endsAt: new Date('2026-11-12T23:00:00Z'),
    allDay: false,
    pax: 80,
    pdfUrl: null,
    pdfPath: null,
    floorPlanSlug: null,
    floorPlanName: null,
    lastSyncedAt: new Date('2026-11-01T00:00:00Z'),
    createdAt: new Date('2026-11-01T00:00:00Z'),
    updatedAt: new Date('2026-11-01T00:00:00Z'),
    deletedAt: null,
    area: { id: 'a1', name: 'RESTAURANT', colour: null },
    feed: null,
  }

  it('flags only the imported events with a live OPEN clash', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      IVVY,
      { ...IVVY, id: 'ce2', uid: 'ivvy-session-55-901', title: 'OTHER PARTY' },
    ])
    prisma.roomClash.findMany.mockResolvedValue([{ ivvyEventId: 'ce1' }])

    const body = await (await GET(req())).json()
    const events = body.days['2026-11-12'].events
    expect(events.find((event: { id: string }) => event.id === 'ce1').clash).toBe(true)
    expect(events.find((event: { id: string }) => event.id === 'ce2').clash).toBe(false)
    expect(prisma.roomClash.findMany).toHaveBeenCalledWith({
      where: {
        status: 'OPEN',
        deletedAt: null,
        ivvyEventId: { in: ['ce1', 'ce2'] },
      },
      select: { ivvyEventId: true },
    })
  })

  it('does not query clashes when the month has no imported events', async () => {
    const body = await (await GET(req())).json()
    expect(prisma.roomClash.findMany).not.toHaveBeenCalled()
    expect(body.days['2026-11-12'].events).toEqual([])
  })

  it('keeps one raw payload row per session with the shared booking id and per-session clash flags (#376)', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        ...IVVY,
        id: 'ce-ballroom',
        uid: 'ivvy-session-55-900',
        startsAt: new Date('2026-11-12T18:00:00Z'),
        endsAt: new Date('2026-11-12T23:00:00Z'),
        area: { id: 'a1', name: 'BALLROOM', colour: null },
      },
      {
        ...IVVY,
        id: 'ce-terrace',
        uid: 'ivvy-session-55-901',
        startsAt: new Date('2026-11-12T19:00:00Z'),
        endsAt: new Date('2026-11-12T22:00:00Z'),
        area: { id: 'a2', name: 'TERRACE', colour: null },
      },
      {
        ...IVVY,
        id: 'ce-blockout',
        uid: 'ivvy-blockout-9',
        title: 'BLOCKED — MAINTENANCE',
      },
    ])
    prisma.roomClash.findMany.mockResolvedValue([{ ivvyEventId: 'ce-terrace' }])

    const body = await (await GET(req())).json()
    const events = body.days['2026-11-12'].events as Array<Record<string, unknown>>
    expect(events).toHaveLength(3)
    const ballroom = events.find((event) => event.id === 'ce-ballroom')
    const terrace = events.find((event) => event.id === 'ce-terrace')
    const blockout = events.find((event) => event.id === 'ce-blockout')
    expect(ballroom).toMatchObject({
      ivvyBookingId: 55,
      clash: false,
      areaName: 'BALLROOM',
      startsAt: '2026-11-12T18:00:00.000Z',
      endsAt: '2026-11-12T23:00:00.000Z',
    })
    expect(terrace).toMatchObject({
      ivvyBookingId: 55,
      clash: true,
      areaName: 'TERRACE',
      startsAt: '2026-11-12T19:00:00.000Z',
      endsAt: '2026-11-12T22:00:00.000Z',
    })
    expect(blockout).toMatchObject({ ivvyBookingId: null, blockout: true })
  })

  it('keeps ivvyBookingId on a shared-room IVVY event while redacting the rest (#456)', async () => {
    prisma.calendarEvent.findMany.mockResolvedValue([
      {
        ...IVVY,
        id: 'ce-shared',
        venueId: 'v2',
        feedId: 'feed-src',
        uid: 'ivvy-session-77-902',
        title: 'OWNER WEDDING',
        description: 'PRIVATE NOTES',
        location: 'BACK ENTRANCE',
        pdfPath: '/uploads/beo.pdf',
        pdfUrl: 'https://example.test/beo.pdf',
        area: { id: 'a-shared', name: 'SHARED ROOM', colour: null },
      },
    ])

    const body = await (await GET(req())).json()
    const event = body.days['2026-11-12'].events[0] as Record<string, unknown>
    expect(event).toMatchObject({
      id: 'ce-shared',
      title: 'OWNER WEDDING',
      sharedRoom: true,
      ivvyBookingId: 77,
      blockout: false,
    })
    for (const key of ['description', 'location', 'pdfPath', 'pdfUrl', 'uid']) {
      expect(event).not.toHaveProperty(key)
    }
  })
})

describe('GET /api/admin/calendar — licence expiries (#341)', () => {
  function licenceRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'lic-1',
      staffId: 's1',
      expiresOn: new Date('2026-11-12T00:00:00Z'),
      staff: { firstName: 'JANE', lastName: 'DOE' },
      licenceType: { name: 'LCQ', deletedAt: null },
      ...overrides,
    }
  }

  it('omits the whole lane without team.licences.view', async () => {
    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].licenceExpiries).toBeUndefined()
    expect(prisma.staffLicence.findMany).not.toHaveBeenCalled()
    expect(prisma.venueLicence.findMany).not.toHaveBeenCalled()
  })

  it('adds the expiry to its day for a viewer with the grant', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.staff.findMany.mockResolvedValue([{ id: 's1' }])
    prisma.staffLicence.findMany.mockResolvedValue([licenceRow()])

    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].licenceExpiries).toEqual([
      {
        kind: 'STAFF',
        id: 'lic-1',
        staffId: 's1',
        staffName: 'JANE DOE',
        typeName: 'LCQ',
        expiresOn: '2026-11-12',
      },
    ])
    // Only live, active-staff rows inside the month window are read.
    const where = prisma.staffLicence.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      deletedAt: null,
      staff: { deletedAt: null, isActive: true },
      expiresOn: { gte: expect.any(Date), lte: expect.any(Date) },
    })
  })

  it('merges venue licence expiries as kind VENUE at the scoped venue (#431)', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.venueLicence.findMany.mockResolvedValue([
      { id: 'vl-1', licenceType: 'ON-LICENCE', expiresOn: new Date('2026-11-12T00:00:00Z') },
    ])

    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].licenceExpiries).toEqual([
      {
        kind: 'VENUE',
        id: 'vl-1',
        staffId: null,
        staffName: null,
        typeName: 'ON-LICENCE',
        expiresOn: '2026-11-12',
      },
    ])
    const where = prisma.venueLicence.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      venueId: 'v1',
      deletedAt: null,
      expiresOn: { gte: expect.any(Date), lte: expect.any(Date) },
    })
    // Turning sellsAlcohol off never hides existing venue licence expiries.
    expect(JSON.stringify(where)).not.toContain('sellsAlcohol')
  })

  it('omits both licence lanes when no venue scope is selected (ALL VENUES)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'], systemAccess: true },
    })
    canAccessAtVenue.mockResolvedValue(true)

    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].licenceExpiries).toBeUndefined()
    expect(prisma.staffLicence.findMany).not.toHaveBeenCalled()
    expect(prisma.venueLicence.findMany).not.toHaveBeenCalled()
  })

  it('checks the grant against the calendar data venue, not the sidebar cookie', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })

    await GET(req())

    // The lane is built for the manager's venue (v1), so the per-venue grant
    // must be read from v1 — never whichever venue the sidebar cookie is on.
    expect(canAccessAtVenue).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 'm1' }) }),
      'v1',
      'team.licences.view',
    )
  })
})

describe('GET /api/admin/calendar — duty manager changes (#438)', () => {
  // Frozen at Sun 15-11-2026 12:00 UTC = Mon 16-11-2026 01:00 NZDT, so the
  // venue-local "today" is 2026-11-16 for deadline statuses.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  function changeRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'mc-1',
      venueId: 'v1',
      staffId: 's1',
      kind: 'NEW_CERTIFICATE_HOLDER',
      effectiveFrom: new Date('2026-11-13T00:00:00.000Z'),
      effectiveTo: null,
      replacedStaffId: null,
      replacesName: null,
      reason: null,
      licenceId: null,
      certificateNumber: 'DM-1',
      certificateExpiry: new Date('2027-06-05T00:00:00.000Z'),
      dateOfBirth: new Date('1990-01-01T00:00:00.000Z'),
      residentialAddress: '42 SECRET ROAD',
      notes: null,
      recordedById: 'u1',
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
      updatedAt: new Date('2026-11-01T00:00:00.000Z'),
      deletedAt: null,
      staff: { firstName: 'JANE', lastName: 'DOE', isActive: true, deletedAt: null },
      replacedStaff: null,
      recordedBy: { firstName: 'MAX', lastName: 'MANAGER' },
      notifications: [],
      ...overrides,
    }
  }

  function notifiedRow(recipient: 'DLC' | 'POLICE') {
    return {
      id: `n-${recipient}`,
      recipient,
      notifiedAt: new Date('2026-11-14T00:00:00.000Z'),
      notifiedById: 'u1',
      method: 'EMAIL',
      reference: null,
      note: null,
      notifiedBy: null,
    }
  }

  it('omits the lane entirely without team.licences.view', async () => {
    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].managerChanges).toBeUndefined()
    expect(prisma.dutyManagerChange.findMany).not.toHaveBeenCalled()
    expect(prisma.publicHoliday.findMany).not.toHaveBeenCalled()
  })

  it('omits the lane when no venue scope is selected (ALL VENUES)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    canAccessAtVenue.mockResolvedValue(true)
    prisma.dutyManagerChange.findMany.mockResolvedValue([changeRow()])

    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].managerChanges).toBeUndefined()
    expect(prisma.dutyManagerChange.findMany).not.toHaveBeenCalled()
    expect(prisma.publicHoliday.findMany).not.toHaveBeenCalled()
  })

  it('adds the effective date and the 2-working-day deadline entries for a viewer with the grant', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.dutyManagerChange.findMany.mockResolvedValue([changeRow()])

    const body = await (await GET(req())).json()
    // Effective Fri 13-11; Sat/Sun skipped → deadline Tue 17-11.
    expect(body.days['2026-11-13'].managerChanges).toEqual([
      {
        id: 'mc-1',
        staffName: 'JANE DOE',
        kind: 'NEW_CERTIFICATE_HOLDER',
        phase: 'EFFECTIVE',
        effectiveFrom: '2026-11-13',
        effectiveTo: null,
        deadline: '2026-11-17',
        deadlineStatus: 'DUE',
        outstanding: ['DLC', 'POLICE'],
      },
    ])
    expect(body.days['2026-11-17'].managerChanges).toEqual([
      expect.objectContaining({
        id: 'mc-1',
        phase: 'DEADLINE',
        deadline: '2026-11-17',
        deadlineStatus: 'DUE',
        outstanding: ['DLC', 'POLICE'],
      }),
    ])
    // No deadline marker on the weekend or the Monday before the deadline.
    expect(body.days['2026-11-14'].managerChanges).toEqual([])
    expect(body.days['2026-11-15'].managerChanges).toEqual([])
    expect(body.days['2026-11-16'].managerChanges).toEqual([])
    // No sensitive field ever reaches the calendar payload.
    const payload = JSON.stringify(body.days['2026-11-13'].managerChanges)
    expect(payload).not.toContain('SECRET ROAD')
    expect(payload).not.toContain('1990-01-01')
    expect(payload).not.toContain('dateOfBirth')
    expect(payload).not.toContain('residentialAddress')
    expect(prisma.dutyManagerChange.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
    expect(prisma.publicHoliday.findMany).toHaveBeenCalled()
  })

  it('skips a public holiday when computing the deadline day', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.publicHoliday.findMany.mockResolvedValue([
      { date: new Date('2026-11-16T00:00:00.000Z') },
    ])
    prisma.dutyManagerChange.findMany.mockResolvedValue([changeRow()])

    const body = await (await GET(req())).json()
    // Mon 16-11 holiday → deadline Wed 18-11.
    expect(body.days['2026-11-16'].managerChanges).toEqual([])
    expect(body.days['2026-11-17'].managerChanges).toEqual([])
    expect(body.days['2026-11-18'].managerChanges).toEqual([
      expect.objectContaining({ id: 'mc-1', phase: 'DEADLINE', deadline: '2026-11-18' }),
    ])
  })

  it('hides the deadline entry once the notifications are MET', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      changeRow({ notifications: [notifiedRow('DLC'), notifiedRow('POLICE')] }),
    ])

    const body = await (await GET(req())).json()
    const entries = Object.values(body.days).flatMap(
      (day) => (day as { managerChanges?: Array<{ id: string; phase: string }> }).managerChanges ?? [],
    )
    const mine = entries.filter((entry) => entry.id === 'mc-1')
    expect(mine).toHaveLength(1)
    expect(mine[0]).toMatchObject({
      phase: 'EFFECTIVE',
      deadlineStatus: 'MET',
      outstanding: [],
    })
    expect(body.days['2026-11-17'].managerChanges).toEqual([])
  })

  it('clips a temporary/acting span to the month and keeps single-day changes to one day', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      changeRow({
        id: 'mc-temp',
        kind: 'TEMPORARY_MANAGER',
        effectiveFrom: new Date('2026-10-30T00:00:00.000Z'),
        effectiveTo: new Date('2026-11-02T00:00:00.000Z'),
        replacesName: 'BEN SMITH',
        reason: 'Cover',
      }),
      changeRow({
        id: 'mc-term',
        kind: 'TERMINATION',
        effectiveFrom: new Date('2026-11-20T00:00:00.000Z'),
      }),
    ])

    const body = await (await GET(req())).json()
    const effectiveDays = (id: string) =>
      Object.entries(body.days)
        .filter(([, day]) => {
          const entries = (day as { managerChanges?: Array<{ id: string; phase: string }> }).managerChanges ?? []
          return entries.some((entry) => entry.id === id && entry.phase === 'EFFECTIVE')
        })
        .map(([key]) => key)
    expect(effectiveDays('mc-temp')).toEqual(['2026-11-01', '2026-11-02'])
    expect(effectiveDays('mc-term')).toEqual(['2026-11-20'])
  })

  it('scopes the lane to the ADMIN venue param and locks a MANAGER to their own venue', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.dutyManagerChange.findMany.mockResolvedValue([changeRow()])

    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    await GET(reqFor('year=2026&month=11&venueId=v2'))
    expect(prisma.dutyManagerChange.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v2', deletedAt: null } }),
    )
    expect(canAccessAtVenue).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 'a1' }) }),
      'v2',
      'team.licences.view',
    )

    prisma.dutyManagerChange.findMany.mockClear()
    canAccessAtVenue.mockClear()
    getServerSession.mockResolvedValue(session('MANAGER'))
    await GET(reqFor('year=2026&month=11&venueId=v2'))
    expect(prisma.dutyManagerChange.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null } }),
    )
    expect(canAccessAtVenue).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 'u1' }) }),
      'v1',
      'team.licences.view',
    )
  })

  it('never writes CalendarEvent rows for the lane', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    prisma.dutyManagerChange.findMany.mockResolvedValue([changeRow()])

    const body = await (await GET(req())).json()
    expect(body.days['2026-11-13'].managerChanges).toHaveLength(1)
    expect(prisma.calendarEvent.create).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.update).not.toHaveBeenCalled()
    expect(prisma.calendarEvent.updateMany).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/calendar — venue closed days (#706)', () => {
  function closureRow(overrides: Record<string, unknown> = {}) {
    return {
      id: 'c1',
      venueId: 'v1',
      date: new Date('2026-11-12T00:00:00.000Z'),
      label: 'STOCKTAKE',
      affectsTasks: true,
      affectsCalendar: true,
      affectsRoster: true,
      affectsBudget: true,
      ...overrides,
    }
  }

  it('attaches closedDay per day and makes dutiesRequired false on a task-closed day', async () => {
    prisma.task.findMany.mockResolvedValue([
      {
        scheduleType: 'DAILY',
        scheduleDays: [],
        customCron: null,
        intervalMonths: 1,
        monthlyOption: null,
        monthlyDay: null,
        createdAt: new Date('2026-01-01T00:00:00Z'),
      },
    ])
    prisma.venueClosedDay.findMany.mockResolvedValue([
      closureRow(),
      closureRow({
        id: 'c2',
        date: new Date('2026-11-13T00:00:00.000Z'),
        affectsCalendar: false,
      }),
    ])
    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].closedDay).toEqual({
      id: 'c1',
      venueId: 'v1',
      date: '2026-11-12',
      label: 'STOCKTAKE',
      areas: { tasks: true, calendar: true, roster: true, budget: true },
    })
    expect(body.days['2026-11-12'].dutiesRequired).toBe(false)
    // Calendar deselected → not shown as closed, but tasks are still not required.
    expect(body.days['2026-11-13'].closedDay).toBeNull()
    expect(body.days['2026-11-13'].dutiesRequired).toBe(false)
    expect(body.days['2026-11-14'].closedDay).toBeNull()
    expect(body.days['2026-11-14'].dutiesRequired).toBe(true)
  })

  it('omits closures when no single venue resolves (ALL VENUES)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'], systemAccess: true },
    })
    const body = await (await GET(req())).json()
    expect(prisma.venueClosedDay.findMany).not.toHaveBeenCalled()
    expect(body.days['2026-11-12'].closedDay).toBeNull()
  })
})
