import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockStaffWithAccess } from '@/test-helpers/access'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))

const { prisma, getWorkerSession } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn() },
    shift: { findMany: vi.fn() },
    staffPosition: { findMany: vi.fn() },
    openShift: { count: vi.fn() },
    staffEvent: { findMany: vi.fn() },
    calendarNotification: { findMany: vi.fn() },
    managerMeeting: { findMany: vi.fn() },
    venueClosedDay: { findMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/utils')>()
  return { ...actual, getTodayDate: () => new Date('2026-11-10T00:00:00.000Z') }
})

import { GET } from './route'

function notificationRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cal-1',
    venueId: 'v1',
    noticeId: 'notice-1',
    kind: 'ACCESS_CLOSURE',
    startsAt: new Date('2026-11-16T09:00:00Z'),
    endsAt: new Date('2026-11-16T17:00:00Z'),
    allDay: false,
    location: 'ACCESS ROAD',
    visibility: 'EVERYONE',
    recurrenceRule: null,
    notice: {
      id: 'notice-1',
      title: 'ROAD CLOSURE',
      requiresAck: true,
      acks: [],
    },
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({
    staffId: 's1',
    venueId: 'v1',
    firstName: 'AMY',
    role: 'STAFF',
    departmentId: 'bar',
  })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.venueClosedDay.findMany.mockResolvedValue([])
  prisma.staff.findUnique.mockResolvedValue({
    departmentId: 'bar',
    sections: [{ sectionId: 'front' }],
    positions: [{ positionId: 'barista' }],
    ...mockStaffWithAccess([]),
  })
  prisma.shift.findMany.mockResolvedValue([])
  prisma.staffPosition.findMany.mockResolvedValue([{ positionId: 'barista' }])
  prisma.openShift.count.mockResolvedValue(0)
  prisma.staffEvent.findMany.mockResolvedValue([])
  prisma.calendarNotification.findMany.mockResolvedValue([notificationRow()])
  prisma.managerMeeting.findMany.mockResolvedValue([])
})

describe('GET /api/worker/calendar — notifications', () => {
  it('requires a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET()).status).toBe(401)
  })

  it('filters by visibility: a floor STAFF member never requests ADMIN or MANAGERS rows', async () => {
    await GET()
    const where = prisma.calendarNotification.findMany.mock.calls[0][0].where
    expect(where.visibility).toEqual({ in: ['EVERYONE'] })
    expect(where.venueId).toBe('v1')
    expect(where.notice).toMatchObject({
      deletedAt: null,
      isActive: true,
      OR: expect.any(Array),
    })
    // The shared notice predicate keeps the staff ctx: department + section + role.
    expect(JSON.stringify(where.notice.OR)).toContain('front')
    expect(JSON.stringify(where.notice.OR)).toContain('barista')
  })

  it('includes MANAGERS rows for an Access Role holder and ADMIN rows for settings.system.manage', async () => {
    prisma.staff.findUnique.mockResolvedValue({
      departmentId: 'bar',
      sections: [{ sectionId: 'front' }],
      positions: [{ positionId: 'barista' }],
      ...mockStaffWithAccess(['team.roster.view']),
    })
    await GET()
    expect(prisma.calendarNotification.findMany.mock.calls[0][0].where.visibility).toEqual({
      in: ['EVERYONE', 'MANAGERS'],
    })

    prisma.staff.findUnique.mockResolvedValue({
      departmentId: 'bar',
      sections: [{ sectionId: 'front' }],
      positions: [{ positionId: 'barista' }],
      ...mockStaffWithAccess(['settings.system.manage']),
    })
    await GET()
    expect(prisma.calendarNotification.findMany.mock.calls[1][0].where.visibility).toEqual({
      in: ['EVERYONE', 'MANAGERS', 'ADMIN'],
    })
  })

  it('expands recurrence over the next 60 days and flags an unacked GOT IT', async () => {
    prisma.calendarNotification.findMany.mockResolvedValue([
      notificationRow({
        startsAt: new Date('2026-11-02T09:00:00Z'),
        endsAt: new Date('2026-11-02T17:00:00Z'),
        recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
      }),
    ])

    const body = await (await GET()).json()
    expect(body.notifications.length).toBeGreaterThan(0)
    expect(body.notifications[0]).toMatchObject({
      noticeId: 'notice-1',
      title: 'ROAD CLOSURE',
      needsAck: true,
      repeats: true,
    })
    expect(body.notifications.every((n: { startsAt: string }) => n.startsAt >= '2026-11-10')).toBe(true)
    expect(body.notifications[0].startsAt.startsWith('2026-11-16')).toBe(true)
  })

  it('clears NEEDS GOT IT once the person has acknowledged it', async () => {
    prisma.calendarNotification.findMany.mockResolvedValue([
      notificationRow({ notice: { id: 'notice-1', title: 'ROAD CLOSURE', requiresAck: true, acks: [{ id: 'ack-1' }] } }),
    ])
    const body = await (await GET()).json()
    expect(body.notifications[0].needsAck).toBe(false)
  })

  it('lists meetings the person attends, read-only', async () => {
    prisma.managerMeeting.findMany.mockResolvedValue([
      {
        id: 'meeting-1',
        title: 'WEEKLY MANAGERS',
        location: 'OFFICE',
        startsAt: new Date('2026-11-12T09:00:00Z'),
        endsAt: new Date('2026-11-12T10:00:00Z'),
        allDay: false,
        status: 'SCHEDULED',
      },
    ])
    const body = await (await GET()).json()
    expect(body.meetings).toEqual([
      {
        id: 'meeting-1',
        title: 'WEEKLY MANAGERS',
        location: 'OFFICE',
        startsAt: '2026-11-12T09:00:00.000Z',
        endsAt: '2026-11-12T10:00:00.000Z',
        allDay: false,
        status: 'SCHEDULED',
      },
    ])
    const where = prisma.managerMeeting.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      venueId: 'v1',
      deletedAt: null,
      attendees: { some: { staffId: 's1', deletedAt: null } },
    })
    // The calendar projection never carries minutes/metrics.
    expect(prisma.managerMeeting.findMany.mock.calls[0][0].select.minutes).toBeUndefined()
  })

  it('returns calendar-affected closed days for the upcoming window (#706)', async () => {
    prisma.shift.findMany.mockResolvedValue([])
    prisma.venueClosedDay.findMany.mockResolvedValue([
      {
        id: 'c1',
        venueId: 'v1',
        date: new Date('2026-12-25T00:00:00.000Z'),
        label: 'CHRISTMAS',
        affectsTasks: true,
        affectsCalendar: true,
        affectsRoster: false,
        affectsBudget: true,
      },
      {
        id: 'c2',
        venueId: 'v1',
        date: new Date('2026-12-26T00:00:00.000Z'),
        label: 'NOT ON CALENDAR',
        affectsTasks: true,
        affectsCalendar: false,
        affectsRoster: true,
        affectsBudget: true,
      },
    ])
    const body = await (await GET()).json()
    expect(body.closedDays).toEqual([
      {
        id: 'c1',
        venueId: 'v1',
        date: '2026-12-25',
        label: 'CHRISTMAS',
        areas: { tasks: true, calendar: true, roster: false, budget: true },
      },
    ])
    const where = prisma.venueClosedDay.findMany.mock.calls[0][0].where
    expect(where).toMatchObject({
      venueId: 'v1',
      deletedAt: null,
      date: {
        gte: new Date('2026-11-10T00:00:00.000Z'),
        lte: new Date('2027-01-09T00:00:00.000Z'),
      },
    })
  })
})
