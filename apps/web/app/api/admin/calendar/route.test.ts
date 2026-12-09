import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, meetingAccess } = vi.hoisted(() => ({
  prisma: {
    shift: { findMany: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
    task: { findMany: vi.fn() },
    calendarEvent: { findMany: vi.fn() },
    staffEvent: { findMany: vi.fn() },
    calendarNotification: { findMany: vi.fn() },
    managerMeeting: { findMany: vi.fn() },
    venue: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  meetingAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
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
  prisma.shift.findMany.mockResolvedValue([])
  prisma.staffAvailability.findMany.mockResolvedValue([])
  prisma.task.findMany.mockResolvedValue([])
  prisma.calendarEvent.findMany.mockResolvedValue([])
  prisma.staffEvent.findMany.mockResolvedValue([])
  prisma.calendarNotification.findMany.mockResolvedValue([notificationRow()])
  prisma.managerMeeting.findMany.mockResolvedValue([])
  prisma.venue.findUnique.mockResolvedValue({ lastExternalSyncAt: null })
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
