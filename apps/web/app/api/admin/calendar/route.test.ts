import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, canAccessAtVenue, meetingAccess } = vi.hoisted(() => ({
  prisma: {
    shift: { findMany: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
    calendarEvent: { findMany: vi.fn() },
    staffEvent: { findMany: vi.fn() },
    calendarNotification: { findMany: vi.fn() },
    managerMeeting: { findMany: vi.fn() },
    roomClash: { findMany: vi.fn() },
    staff: { findMany: vi.fn() },
    staffLicence: { findMany: vi.fn() },
    venueLicence: { findMany: vi.fn() },
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    areaVenue: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  meetingAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, canAccessAtVenue }))
vi.mock('@/lib/meetings-access.server', () => ({ meetingAccessFor: meetingAccess }))

import { GET } from './route'

const req = () =>
  ({ url: 'http://localhost/api/admin/calendar?year=2026&month=11', nextUrl: new URL('http://localhost/api/admin/calendar?year=2026&month=11') }) as never

function session(role: 'ADMIN' | 'MANAGER') {
  return { user: { id: 'u1', role, venueId: 'v1' } }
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
  prisma.venue.findUnique.mockResolvedValue({ lastExternalSyncAt: null })
  prisma.venue.findMany.mockResolvedValue([])
  prisma.areaVenue.findMany.mockResolvedValue([])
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
    getServerSession.mockResolvedValue({ user: { id: 'a1', role: 'ADMIN', venueId: 'v1' } })
    canAccessAtVenue.mockResolvedValue(true)

    const body = await (await GET(req())).json()
    expect(body.days['2026-11-12'].licenceExpiries).toBeUndefined()
    expect(prisma.staffLicence.findMany).not.toHaveBeenCalled()
    expect(prisma.venueLicence.findMany).not.toHaveBeenCalled()
  })

  it('checks the grant against the calendar data venue, not the sidebar cookie', async () => {
    canAccessAtVenue.mockResolvedValue(true)
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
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
