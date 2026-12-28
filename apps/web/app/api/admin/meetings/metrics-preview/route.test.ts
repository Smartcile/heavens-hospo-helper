import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  access: vi.fn(),
  capture: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/meetings-access.server', () => ({ meetingAccessFor: mocks.access }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/meeting-metrics.server', () => ({
  captureMeetingMetrics: mocks.capture,
  defaultMeetingMetricsPeriod: (date: Date) => {
    const to = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
    return { from: new Date(to.getTime() - 6 * 86_400_000), to }
  },
}))

import { GET } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[] = [homeVenueId]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function request(url: string, cookies?: Record<string, string>): NextRequest {
  return {
    url: `http://localhost${url}`,
    nextUrl: new URL(`http://localhost${url}`),
    cookies: {
      get: (name: string) => (cookies?.[name] ? { value: cookies[name] } : undefined),
    },
  } as unknown as NextRequest
}

const SNAPSHOT = {
  capturedAt: '2026-12-09T01:00:00.000Z',
  period: { from: '2026-12-02', to: '2026-12-08' },
  groups: [
    {
      key: 'ROSTER',
      label: 'ROSTER / LABOUR',
      capturedAt: '2026-12-09T01:00:00.000Z',
      status: 'OK',
      values: [{ key: 'hours', label: 'PAID HOURS', value: 40, unit: 'hours' }],
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1'))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.access.mockResolvedValue({ can: () => true, canView: true, canManage: true, canCreateTask: true })
  mocks.prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  mocks.capture.mockResolvedValue(SNAPSHOT)
})

describe('GET /api/admin/meetings/metrics-preview', () => {
  it('requires the view grant and venue access', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(request('/api/admin/meetings/metrics-preview'))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1'))
    mocks.guardAccess.mockResolvedValue({ status: 403 })
    expect((await GET(request('/api/admin/meetings/metrics-preview'))).status).toBe(403)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'v1', ['v1', 'v2']))
    mocks.guardAccess.mockResolvedValue(null)
    expect(
      (await GET(request('/api/admin/meetings/metrics-preview?venueId=v9'))).status,
    ).toBe(403)
  })

  it('reads the requested period and filters the snapshot', async () => {
    const res = await GET(
      request('/api/admin/meetings/metrics-preview?venueId=v1&from=2026-12-02&to=2026-12-08'),
    )
    expect(res.status).toBe(200)
    const data = await res.json()
    expect(data.preview.groups).toHaveLength(1)
    expect(mocks.capture).toHaveBeenCalledWith(
      expect.objectContaining({
        from: new Date('2026-12-02T00:00:00Z'),
        to: new Date('2026-12-08T00:00:00Z'),
      }),
    )
  })

  it('rejects a start after the end and falls back on malformed dates', async () => {
    expect(
      (
        await GET(
          request('/api/admin/meetings/metrics-preview?venueId=v1&from=2026-12-09&to=2026-12-01'),
        )
      ).status,
    ).toBe(400)

    await GET(request('/api/admin/meetings/metrics-preview?venueId=v1&from=nope&to=nope'))
    expect(mocks.capture).toHaveBeenCalled()
    const period = mocks.capture.mock.calls[0][0]
    expect(period.from instanceof Date).toBe(true)
    expect(period.to instanceof Date).toBe(true)
  })

  it('rejects a data window longer than 366 days', async () => {
    const res = await GET(
      request('/api/admin/meetings/metrics-preview?venueId=v1&from=2024-01-01&to=2026-12-09'),
    )
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'THE DATA WINDOW IS TOO LONG' })
    expect(mocks.capture).not.toHaveBeenCalled()
  })

  it('uses the active venue when no venue is named', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'v1', ['v1', 'v2']))
    await GET(
      request('/api/admin/meetings/metrics-preview', { 'admin-active-venue': 'v2' }),
    )
    expect(mocks.capture.mock.calls[0][0].venueId).toBe('v2')
  })
})
