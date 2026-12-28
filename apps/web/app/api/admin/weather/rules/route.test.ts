import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, canAccess, prisma, loadWeatherRules } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    canAccess: vi.fn(),
    loadWeatherRules: vi.fn(),
    prisma: {
      area: { findMany: vi.fn() },
      areaVenue: { findMany: vi.fn() },
      venue: { findMany: vi.fn() },
      weatherRule: { findMany: vi.fn(), update: vi.fn(), create: vi.fn(), updateMany: vi.fn() },
      $transaction: vi.fn(),
    },
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
// Deliberately NOT mocked: the route must pass the body's venueId through the
// real resolver, so these tests prove ADMIN venue scoping instead of erasing it.
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/weather.server', () => ({ loadWeatherRules }))

import { GET, PUT } from './route'

function req(body?: unknown, url = 'http://localhost/api/admin/weather/rules') {
  return new NextRequest(url, {
    method: body === undefined ? 'GET' : 'PUT',
    body: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  prisma.area.findMany.mockResolvedValue([{ id: 'a1', name: 'DECK' }])
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.venue.findMany.mockResolvedValue([])
  prisma.weatherRule.findMany.mockResolvedValue([])
  prisma.weatherRule.update.mockResolvedValue({})
  prisma.weatherRule.create.mockResolvedValue({ id: 'r2' })
  prisma.weatherRule.updateMany.mockResolvedValue({ count: 0 })
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => unknown) => fn(prisma))
  loadWeatherRules.mockResolvedValue([])
})

describe('GET /api/admin/weather/rules', () => {
  it('requires a session + the read grant', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(req())).status).toBe(401)
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req())).status).toBe(403)
  })

  it('returns the rules, room picker and canEdit flag for the scoped venue', async () => {
    loadWeatherRules.mockResolvedValue([])
    const res = await GET(req())
    expect(res.status).toBe(200)
    expect(loadWeatherRules).toHaveBeenCalledWith('v1')
    expect(prisma.area.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
          ]),
        }),
      }),
    )
    expect(await res.json()).toMatchObject({ venueId: 'v1', canEdit: true })
  })
})

describe('PUT /api/admin/weather/rules', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await PUT(req({ rules: [] }))
    expect(res.status).toBe(403)
    expect(prisma.weatherRule.create).not.toHaveBeenCalled()
  })

  it('rejects a direction rule with no directions and writes nothing', async () => {
    const res = await PUT(
      req({
        rules: [{ name: 'DECK', metric: 'WIND_DIRECTION', verdict: 'BAD', directions: [] }],
      }),
    )
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.problems.join(' ')).toContain('SELECT AT LEAST ONE WIND DIRECTION')
    expect(prisma.weatherRule.create).not.toHaveBeenCalled()
  })

  it('rejects min > max', async () => {
    const res = await PUT(
      req({
        rules: [
          { name: 'WINDY', metric: 'WIND_SPEED', verdict: 'BAD', directions: [], minSpeedKph: 40, maxSpeedKph: 20 },
        ],
      }),
    )
    expect(res.status).toBe(422)
    expect((await res.json()).problems.join(' ')).toContain('MINIMUM MUST NOT EXCEED MAXIMUM')
  })

  it('rejects an Area that is not visible to this venue', async () => {
    const res = await PUT(
      req({
        rules: [
          { name: 'DECK', metric: 'WIND_DIRECTION', verdict: 'BAD', directions: ['SW'], areaId: 'other' },
        ],
      }),
    )
    expect(res.status).toBe(422)
    expect((await res.json()).problems.join(' ')).toContain('AREA NOT IN THIS VENUE')
  })

  it('creates new rules, updates kept ids and soft-deletes the rest', async () => {
    prisma.weatherRule.findMany.mockResolvedValueOnce([{ id: 'r1' }])
    const res = await PUT(
      req({
        rules: [
          {
            id: 'r1',
            name: 'deck bad sw',
            metric: 'WIND_DIRECTION',
            verdict: 'BAD',
            directions: ['sw'],
            minSpeedKph: 30,
            isActive: true,
          },
          { name: 'rain', metric: 'PRECIPITATION', verdict: 'GOOD', directions: [], minSpeedKph: 1, maxSpeedKph: 3 },
        ],
      }),
    )
    expect(res.status).toBe(200)
    expect(prisma.weatherRule.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'r1' },
        data: expect.objectContaining({ name: 'DECK BAD SW', directions: ['SW'], minSpeedKph: 30 }),
      }),
    )
    expect(prisma.weatherRule.create).toHaveBeenCalledTimes(1)
    expect(prisma.weatherRule.create.mock.calls[0][0].data).toMatchObject({
      venueId: 'v1',
      name: 'RAIN',
      metric: 'PRECIPITATION',
      verdict: 'GOOD',
    })
    expect(prisma.weatherRule.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1', id: { notIn: ['r1', 'r2'] } }),
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    )
  })

  it('writes the venue B the ADMIN is editing, not the login-time home venue', async () => {
    const res = await PUT(
      req({
        venueId: 'v2',
        rules: [
          { name: 'DECK B', metric: 'WIND_DIRECTION', verdict: 'BAD', directions: ['SW'] },
        ],
      }),
    )
    expect(res.status).toBe(200)
    expect(prisma.weatherRule.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
    expect(prisma.weatherRule.create.mock.calls[0][0].data.venueId).toBe('v2')
    expect(prisma.weatherRule.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
    expect(loadWeatherRules).toHaveBeenCalledWith('v2')
  })

  it('refuses an ADMIN venue outside availableVenueIds', async () => {
    const res = await PUT(
      req({
        venueId: 'v3',
        rules: [{ name: 'DECK', metric: 'WIND_DIRECTION', verdict: 'BAD', directions: ['SW'] }],
      }),
    )
    expect(res.status).toBe(403)
    expect(prisma.weatherRule.create).not.toHaveBeenCalled()
  })

  it('keeps a MANAGER on their effective venue regardless of the body', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    await PUT(
      req({
        venueId: 'v2',
        rules: [{ name: 'DECK', metric: 'WIND_DIRECTION', verdict: 'BAD', directions: ['SW'] }],
      }),
    )
    expect(prisma.weatherRule.create.mock.calls[0][0].data.venueId).toBe('v1')
  })

  it('soft-deletes every existing rule when the set is cleared', async () => {
    const res = await PUT(req({ rules: [] }))
    expect(res.status).toBe(200)
    expect(prisma.weatherRule.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1' }),
        data: expect.objectContaining({ deletedAt: expect.any(Date) }),
      }),
    )
  })

  it('rejects a body with no rules array', async () => {
    expect((await PUT(req({}))).status).toBe(400)
  })
})
