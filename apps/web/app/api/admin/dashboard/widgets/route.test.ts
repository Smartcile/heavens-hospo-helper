import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { localDateKey } from '@/lib/weather'

const {
  prisma,
  getServerSession,
  canAccess,
  trainingStatusForVenue,
  parkingHealthForVenue,
  ftpHealthForVenue,
  worstFtpHealth,
  getVenueWeather,
} = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    booking: { findMany: vi.fn(), count: vi.fn() },
    wooOrder: { findMany: vi.fn(), aggregate: vi.fn() },
    event: { findMany: vi.fn() },
    hsAlert: { count: vi.fn() },
    timeClock: { count: vi.fn() },
    tipsPeriod: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  canAccess: vi.fn(),
  trainingStatusForVenue: vi.fn(),
  parkingHealthForVenue: vi.fn(),
  ftpHealthForVenue: vi.fn(),
  worstFtpHealth: vi.fn(),
  getVenueWeather: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ canAccess }))
vi.mock('@/lib/training-status.server', () => ({ trainingStatusForVenue }))
vi.mock('@/lib/parking-health.server', () => ({ parkingHealthForVenue }))
vi.mock('@/lib/ftp-health-state.server', () => ({ ftpHealthForVenue, worstFtpHealth }))
vi.mock('@/lib/weather.server', () => ({ getVenueWeather }))

import { GET } from './route'

const req = () => ({ nextUrl: new URL('http://localhost/api/admin/dashboard/widgets') } as NextRequest)

const FORBIDDEN = [
  'amount',
  'cash',
  'cashCounts',
  'pos',
  'posTotal',
  'pool',
  'poolTotal',
  'totalTips',
  'value',
  'shareWeight',
  'hours',
  'shares',
]

function allKeys(value: unknown, keys: string[] = []): string[] {
  if (!value || typeof value !== 'object') return keys
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, keys)
    return keys
  }
  for (const [key, child] of Object.entries(value)) {
    keys.push(key)
    allKeys(child, keys)
  }
  return keys
}

/** The day after a `YYYY-MM-DD` key (calendar arithmetic, no tz/time maths). */
function nextDayKey(key: string): string {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
  canAccess.mockResolvedValue(true)
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.booking.findMany.mockResolvedValue([])
  prisma.booking.count.mockResolvedValue(0)
  prisma.wooOrder.findMany.mockResolvedValue([])
  prisma.wooOrder.aggregate.mockResolvedValue({ _count: { _all: 0 }, _sum: { totalAmount: null } })
  prisma.event.findMany.mockResolvedValue([])
  prisma.hsAlert.count.mockResolvedValue(0)
  prisma.timeClock.count.mockResolvedValue(0)
  trainingStatusForVenue.mockResolvedValue(null)
  parkingHealthForVenue.mockResolvedValue({ message: 'NOT CONFIGURED' })
  ftpHealthForVenue.mockResolvedValue([])
  worstFtpHealth.mockReturnValue(null)
  getVenueWeather.mockResolvedValue({ configured: false })
  prisma.tipsPeriod.findFirst.mockResolvedValue({
    label: 'FEBRUARY 2026',
    fromDate: new Date('2026-02-01T00:00:00.000Z'),
    toDate: new Date('2026-02-28T00:00:00.000Z'),
    shares: [{ status: 'PLANNED' }, { status: 'APPROVED' }, { status: 'ISSUED' }],
  })
})

describe('GET /api/admin/dashboard/widgets weather projection', () => {
  it('returns today + tomorrow verdicts when the venue has weather configured', async () => {
    const timezone = 'Pacific/Auckland'
    const todayKey = localDateKey(Date.now(), timezone)
    const tomorrowKey = nextDayKey(todayKey)
    getVenueWeather.mockResolvedValue({
      configured: true,
      stale: false,
      venue: { timezone },
      days: [
        {
          day: { date: todayKey, conditionLabel: 'CLOUDY', tempMaxC: 21, windSpeedMaxKph: 38, windDirection: 'SW' },
          verdict: 'BAD',
        },
        {
          day: { date: tomorrowKey, conditionLabel: 'CLEAR', tempMaxC: 24, windSpeedMaxKph: 12, windDirection: 'NE' },
          verdict: 'GOOD',
        },
      ],
    })
    const res = await GET(req())
    const body = await res.json()
    expect(body.weather).toMatchObject({
      stale: false,
      today: { date: todayKey, verdict: 'BAD' },
      tomorrow: { date: tomorrowKey, verdict: 'GOOD' },
    })
  })

  it('omits weather when nothing is configured or the fetch fails', async () => {
    getVenueWeather.mockRejectedValueOnce(new Error('offline'))
    const body = await (await GET(req())).json()
    expect(body.weather).toBeNull()
  })
})

describe('GET /api/admin/dashboard/widgets tips projection', () => {
  it('returns status counts + percent only — never a monetary key', async () => {
    const res = await GET(req())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.tips).toEqual({
      label: 'FEBRUARY 2026',
      total: 3,
      planned: 1,
      approved: 1,
      issued: 1,
      fullyIssued: 0,
      percent: 33,
      stage: 'ISSUED',
    })
    const keys = allKeys(body.tips)
    for (const forbidden of FORBIDDEN) expect(keys).not.toContain(forbidden)
  })

  it('is permission-gated', async () => {
    canAccess.mockResolvedValue(false)
    const res = await GET(req())
    expect((await res.json()).tips).toBeNull()
    expect(prisma.tipsPeriod.findFirst).not.toHaveBeenCalled()
  })
})
