import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession } = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn() },
    taskCompletion: { findMany: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    venueClosedDay: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/utils')>()
  return { ...actual, getTodayDate: () => new Date('2026-12-25T00:00:00.000Z') }
})

import { GET } from './route'

const DAILY_TASK = {
  id: 't1',
  title: 'CLEAN KITCHEN',
  scheduleType: 'DAILY',
  scheduleDays: [],
  customCron: null,
  intervalMonths: 1,
  monthlyOption: null,
  monthlyDay: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  isOneOff: false,
  dueDate: null,
  rolloverEnabled: false,
}

function venue(id: string, name: string) {
  return {
    id,
    name,
    timezone: 'UTC',
    departments: [
      { id: `${id}-dept`, name: 'KITCHEN', colour: '#fff', tasks: [{ ...DAILY_TASK, id: `${id}-task` }] },
    ],
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  prisma.venue.findMany.mockResolvedValue([venue('v1', 'ALPHA'), venue('v2', 'BETA')])
  prisma.taskCompletion.findMany.mockResolvedValue([
    {
      id: 'tc1',
      taskId: 'v2-task',
      scheduledDate: new Date('2026-12-25T00:00:00.000Z'),
      completedAt: new Date('2026-12-25T09:00:00.000Z'),
      outcome: 'DONE',
      staff: { firstName: 'AMY', lastName: 'SMITH' },
      task: { title: 'CLEAN KITCHEN', department: null },
    },
  ])
  prisma.inventoryItem.findMany.mockResolvedValue([])
  prisma.venueClosedDay.findMany.mockResolvedValue([
    {
      id: 'c1',
      venueId: 'v1',
      date: new Date('2026-12-25T00:00:00.000Z'),
      label: 'CHRISTMAS',
      affectsTasks: true,
      affectsCalendar: true,
      affectsRoster: true,
      affectsBudget: true,
    },
  ])
})

describe('GET /api/admin/dashboard — venue closed days (#706)', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(new NextRequest('http://localhost/api/admin/dashboard'))).status).toBe(401)
  })

  it('exposes closedDay/closedToday and reports 0 outstanding on a task-closed day for that venue only', async () => {
    const res = await GET(new NextRequest('http://localhost/api/admin/dashboard'))
    const body = await res.json()
    expect(res.status).toBe(200)

    const v1 = body.venueStats.find((v: { venueId: string }) => v.venueId === 'v1')
    const v2 = body.venueStats.find((v: { venueId: string }) => v.venueId === 'v2')

    expect(v1.closedToday).toBe(true)
    expect(v1.closedDay).toMatchObject({ id: 'c1', date: '2026-12-25', label: 'CHRISTMAS' })
    expect(v1.totalTasks).toBe(0)
    expect(v1.completedTasks).toBe(0)
    expect(v1.departmentStats[0].totalTasks).toBe(0)

    expect(v2.closedToday).toBe(false)
    expect(v2.closedDay).toBeNull()
    expect(v2.totalTasks).toBe(1)
    expect(v2.completedTasks).toBe(1)
    expect(v2.departmentStats[0].totalTasks).toBe(1)

    expect(body.totalTasksToday).toBe(1)
    expect(body.completedTasksToday).toBe(1)
    expect(body.overdueCount).toBe(0)
  })

  it('leaves a calendar/roster-only closure from closing tasks', async () => {
    prisma.venueClosedDay.findMany.mockResolvedValue([
      {
        id: 'c2',
        venueId: 'v1',
        date: new Date('2026-12-25T00:00:00.000Z'),
        label: 'OPERATIONAL',
        affectsTasks: false,
        affectsCalendar: true,
        affectsRoster: false,
        affectsBudget: true,
      },
    ])
    const body = await (await GET(new NextRequest('http://localhost/api/admin/dashboard'))).json()
    const v1 = body.venueStats.find((v: { venueId: string }) => v.venueId === 'v1')
    expect(v1.closedToday).toBe(true)
    expect(v1.closedDay.areas.tasks).toBe(false)
    expect(v1.totalTasks).toBe(1)
  })
})
