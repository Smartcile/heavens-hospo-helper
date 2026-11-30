import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  venueUpdate: vi.fn(),
  venueFindUnique: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: { venue: { update: mocks.venueUpdate, findUnique: mocks.venueFindUnique } },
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
