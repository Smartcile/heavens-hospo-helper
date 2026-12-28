import { mockFullStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma, ivvyVenueContext, testIvvyConnection } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
  },
  ivvyVenueContext: vi.fn(),
  testIvvyConnection: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/ivvy.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ivvy.server')>()
  return { ...actual, ivvyVenueContext, testIvvyConnection }
})

import { POST } from './route'

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

function post(body: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/admin/ivvy/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  ivvyVenueContext.mockResolvedValue({
    ok: true,
    context: { venueId: 'v1', sourceVenueId: 'v1', shared: false },
  })
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffPermission.findUnique.mockResolvedValue(null)
})

describe('POST /api/admin/ivvy/test', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(post())).status).toBe(401)
  })

  it('returns the connected venue name', async () => {
    testIvvyConnection.mockResolvedValue({
      venueId: 10,
      venueName: 'The Grand',
      venues: [{ id: 10, name: 'The Grand' }],
    })
    const body = await (await POST(post())).json()
    expect(body).toMatchObject({ ok: true, venueId: 10, venueName: 'The Grand' })
    expect(body.venues).toHaveLength(1)
  })

  it('reports a missing connection', async () => {
    ivvyVenueContext.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'IVVY IS NOT CONNECTED FOR THIS VENUE',
    })
    const res = await POST(post())
    expect(res.status).toBe(404)
    expect(testIvvyConnection).not.toHaveBeenCalled()
  })

  it('returns JSON (not an opaque platform 502) when the handler itself throws', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    getServerSession.mockRejectedValue(new Error('SESSION LOOKUP BLEW UP'))
    const res = await POST(post())
    expect(res.status).toBe(502)
    expect(res.headers.get('content-type')).toContain('application/json')
    const body = await res.json()
    expect(body.error).toContain('SESSION LOOKUP BLEW UP')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })

  it('keeps the status of a disabled / unconfigured connection', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Duck-typed on purpose: this is not an IvvyApiError instance.
    testIvvyConnection.mockRejectedValue({
      status: 409,
      code: null,
      message: 'THE IVVY CONNECTION IS TURNED OFF',
    })
    const res = await POST(post())
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ error: 'THE IVVY CONNECTION IS TURNED OFF' })
    log.mockRestore()
  })

  it('keeps the status of a missing credential', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    testIvvyConnection.mockRejectedValue({
      status: 422,
      code: null,
      message: 'IVVY API KEY AND SECRET ARE REQUIRED',
    })
    const res = await POST(post())
    expect(res.status).toBe(422)
    expect(await res.json()).toMatchObject({ error: 'IVVY API KEY AND SECRET ARE REQUIRED' })
    log.mockRestore()
  })

  it('returns a JSON 502 with the iVvy specificCode for an upstream error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    testIvvyConnection.mockRejectedValue({
      status: 401,
      code: '23002',
      message: 'iVvy getVenueList failed (401/23002): Signature does not match',
    })
    const res = await POST(post())
    expect(res.status).toBe(502)
    const body = await res.json()
    expect(body.code).toBe('23002')
    expect(body.error).toContain('401/23002')
    expect(log).toHaveBeenCalled()
    log.mockRestore()
  })
})
