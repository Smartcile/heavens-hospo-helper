import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  venueUpdate: vi.fn(),
  venueFindUnique: vi.fn(),
  weatherCacheUpdateMany: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: {
    venue: { update: mocks.venueUpdate, findUnique: mocks.venueFindUnique },
    weatherCache: { updateMany: mocks.weatherCacheUpdateMany },
  },
  Prisma: { DbNull: 'DbNull' },
}))

import { PUT } from './route'

function request(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/venues/venue-1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const params = { params: { id: 'venue-1' } }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue({
    user: { role: 'ADMIN', venueId: 'venue-1', availableVenueIds: [] },
  })
  mocks.venueUpdate.mockResolvedValue({ id: 'venue-1', workerSessionTimeoutMinutes: 15 })
  // Default: the stored URL already matches the normalised form used in the
  // "saves a normalised URL" case, so saving it is not a target change.
  mocks.venueFindUnique.mockResolvedValue({ swiftPosBaseUrl: 'http://10.88.0.2:5080' })
  mocks.weatherCacheUpdateMany.mockResolvedValue({ count: 1 })
})

describe('PUT /api/admin/venues/[id] — worker session timeout', () => {
  it('returns 400 for a non-numeric timeout instead of coercing it', async () => {
    const res = await PUT(request({ workerSessionTimeoutMinutes: 'abc' }), params)
    expect(res.status).toBe(400)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('clamps a negative value to the 5-minute minimum', async () => {
    const res = await PUT(request({ workerSessionTimeoutMinutes: -10 }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenCalledWith({
      where: { id: 'venue-1' },
      data: { workerSessionTimeoutMinutes: 5 },
    })
  })

  it('maps blank and 0 to null (server fallback)', async () => {
    await PUT(request({ workerSessionTimeoutMinutes: 0 }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { workerSessionTimeoutMinutes: null },
    })

    await PUT(request({ workerSessionTimeoutMinutes: '' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { workerSessionTimeoutMinutes: null },
    })
  })
})

describe('PUT /api/admin/venues/[id] — availability comment deletion', () => {
  it('saves the staff comment-delete toggle', async () => {
    const res = await PUT(request({ staffCanDeleteAvailabilityComments: true }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { staffCanDeleteAvailabilityComments: true },
    })
  })

  it('coerces anything other than true to false', async () => {
    await PUT(request({ staffCanDeleteAvailabilityComments: 'yes' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { staffCanDeleteAvailabilityComments: false },
    })
  })
})

describe('PUT /api/admin/venues/[id] — calendar import switch', () => {
  it('persists the switch for an admin', async () => {
    const res = await PUT(request({ calendarImportEnabled: false }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { calendarImportEnabled: false },
    })
  })

  it('coerces anything other than true to false', async () => {
    await PUT(request({ calendarImportEnabled: 'yes' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { calendarImportEnabled: false },
    })
  })

  it("lets the venue's own manager save it", async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-1', availableVenueIds: [] },
    })
    const res = await PUT(request({ calendarImportEnabled: true }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { calendarImportEnabled: true },
    })
  })

  it('is 403 for a manager of another venue and writes nothing', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { role: 'MANAGER', venueId: 'venue-2', availableVenueIds: ['venue-2'] },
    })
    const res = await PUT(request({ calendarImportEnabled: false }), params)
    expect(res.status).toBe(403)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — weather location', () => {
  it('refuses to enable weather without coordinates', async () => {
    const res = await PUT(request({ weatherEnabled: true }), params)
    expect(res.status).toBe(422)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('rejects invalid latitude/longitude', async () => {
    expect((await PUT(request({ latitude: 120, longitude: 174.7 }), params)).status).toBe(422)
    expect((await PUT(request({ latitude: -36.8, longitude: 200 }), params)).status).toBe(422)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('saves coordinates, an UPPERCASE label and the weather toggle', async () => {
    const res = await PUT(
      request({
        latitude: -36.8276,
        longitude: 174.7953,
        locationLabel: ' devonport · auckland ',
        weatherEnabled: true,
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: {
        latitude: -36.8276,
        longitude: 174.7953,
        locationLabel: 'DEVONPORT · AUCKLAND',
        weatherEnabled: true,
        weatherLastFetchedAt: null,
      },
    })
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalled()
  })

  it('invalidates the cached forecast when coordinates move', async () => {
    mocks.venueFindUnique.mockResolvedValue({ latitude: -36.8, longitude: 174.7, timezone: 'Pacific/Auckland' })
    await PUT(request({ latitude: -36.9, longitude: 174.8 }), params)
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalledWith({
      where: { venueId: 'venue-1', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
  })

  it('invalidates the cached forecast when the timezone changes', async () => {
    mocks.venueFindUnique.mockResolvedValue({ latitude: -36.8, longitude: 174.7, timezone: 'Pacific/Auckland' })
    const res = await PUT(request({ timezone: 'Australia/Sydney' }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { timezone: 'Australia/Sydney', weatherLastFetchedAt: null },
    })
    expect(mocks.weatherCacheUpdateMany).toHaveBeenCalled()
  })

  it('keeps the cache when coordinates and timezone are unchanged', async () => {
    mocks.venueFindUnique.mockResolvedValue({ latitude: -36.8, longitude: 174.7, timezone: 'Pacific/Auckland' })
    await PUT(request({ latitude: -36.8, longitude: 174.7 }), params)
    expect(mocks.weatherCacheUpdateMany).not.toHaveBeenCalled()
  })
})

describe('PUT /api/admin/venues/[id] — SwiftDOSnet URL validation', () => {
  it('saves a normalised http/https URL (trailing slash stripped)', async () => {
    const res = await PUT(request({ swiftPosBaseUrl: ' http://10.88.0.2:5080/ ' }), params)
    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { swiftPosBaseUrl: 'http://10.88.0.2:5080' },
    })
  })

  it('clears the URL and the cached connection check when blank', async () => {
    await PUT(request({ swiftPosBaseUrl: '   ' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: {
        swiftPosBaseUrl: null,
        swiftPosLastCheckAt: null,
        swiftPosLastCheckOk: null,
        swiftPosLastCheck: 'DbNull',
      },
    })
  })

  it('clears the cached connection check when the target URL changes', async () => {
    mocks.venueFindUnique.mockResolvedValue({ swiftPosBaseUrl: 'http://old:5080' })

    const res = await PUT(request({ swiftPosBaseUrl: 'http://new:5080' }), params)

    expect(res.status).toBe(200)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: {
        swiftPosBaseUrl: 'http://new:5080',
        swiftPosLastCheckAt: null,
        swiftPosLastCheckOk: null,
        swiftPosLastCheck: 'DbNull',
      },
    })
  })

  it('keeps the cached connection check when the URL is unchanged', async () => {
    await PUT(request({ swiftPosBaseUrl: 'http://10.88.0.2:5080/' }), params)
    expect(mocks.venueUpdate).toHaveBeenLastCalledWith({
      where: { id: 'venue-1' },
      data: { swiftPosBaseUrl: 'http://10.88.0.2:5080' },
    })
  })

  it('rejects SQL Server schemes with 422 and writes nothing', async () => {
    const res = await PUT(request({ swiftPosBaseUrl: 'sqlserver://sa:pass@sql:1433' }), params)
    expect(res.status).toBe(422)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })

  it('rejects ports 1433/1434 with 422 and writes nothing', async () => {
    const res = await PUT(request({ swiftPosBaseUrl: 'http://sql:1433' }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toMatch(/1433\/1434/)
    expect(mocks.venueUpdate).not.toHaveBeenCalled()
  })
})
