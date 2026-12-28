import { mockFullStaffAccess, mockStaffWithAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma, ivvyVenueContext } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    ivvyIntegration: { upsert: vi.fn() },
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
  },
  ivvyVenueContext: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/ivvy.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ivvy.server')>()
  return { ...actual, ivvyVenueContext }
})

import { GET, PUT } from './route'

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const INTEGRATION = {
  id: 'i1',
  venueId: 'v1',
  host: 'api.ap-southeast-2.ivvy.com',
  ivvyVenueId: 10,
  apiKey: 'LONGAPIKEY123',
  apiSecret: 'TOPSECRET',
  isActive: true,
  syncPastDays: 30,
  syncFutureDays: 365,
  includeStatuses: [1, 2, 3, 5],
  lastSyncAt: null,
  lastError: null,
  deletedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
}

function context(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    context: {
      venueId: 'v1',
      venueName: 'VENUE ONE',
      timezone: 'Pacific/Auckland',
      sourceVenueId: 'v1',
      sourceVenueName: 'VENUE ONE',
      shared: false,
      integration: INTEGRATION,
      ...overrides,
    },
  }
}

function get(query = '', cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost/api/admin/ivvy${query}`, { headers })
}

function put(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/ivvy', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  ivvyVenueContext.mockResolvedValue(context())
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffPermission.findUnique.mockResolvedValue(null)
  prisma.ivvyIntegration.upsert.mockImplementation(async ({ create }: { create: Record<string, unknown> }) => ({
    ...INTEGRATION,
    ...create,
  }))
})

describe('GET /api/admin/ivvy', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
  })

  it('never returns the secret and masks the key', async () => {
    const res = await GET(get())
    const text = await res.text()
    expect(text).not.toContain('TOPSECRET')
    const body = JSON.parse(text)
    expect(body.config.hasSecret).toBe(true)
    expect(body.config.apiSecret).toBeUndefined()
    expect(body.config.apiKey).not.toBe('LONGAPIKEY123')
  })

  it('locks a manager to their own venue even with ?venueId=', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await GET(get('?venueId=v2'))
    expect(ivvyVenueContext).toHaveBeenCalledWith('v1')
  })

  it('lets an admin read another accessible venue', async () => {
    await GET(get('?venueId=v2'))
    expect(ivvyVenueContext).toHaveBeenCalledWith('v2')
  })

  it('reports a shared consumer read-only', async () => {
    ivvyVenueContext.mockResolvedValue(
      context({
        venueId: 'v2',
        sourceVenueId: 'v1',
        sourceVenueName: 'VENUE ONE',
        shared: true,
      }),
    )
    const body = await (await GET(get('?venueId=v2'))).json()
    expect(body.shared).toBe(true)
    expect(body.canEdit).toBe(false)
    expect(body.sourceVenue).toEqual({ id: 'v1', name: 'VENUE ONE' })
  })
})

describe('PUT /api/admin/ivvy', () => {
  it('requires settings.integrations.manage', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue(mockStaffWithAccess([]))
    expect((await PUT(put({ host: 'api.ap-southeast-2.ivvy.com' }))).status).toBe(403)
  })

  it('rejects a non-ivvy host', async () => {
    const res = await PUT(put({ host: 'https://evil.example.com' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('IVVY API HOST')
  })

  it('refuses to enable without credentials', async () => {
    ivvyVenueContext.mockResolvedValue(context({ integration: null }))
    const res = await PUT(
      put({ host: 'api.ap-southeast-2.ivvy.com', ivvyVenueId: 10, isActive: true }),
    )
    expect(res.status).toBe(422)
  })

  it('refuses to edit a shared consumer connection', async () => {
    ivvyVenueContext.mockResolvedValue(context({ shared: true, integration: null }))
    const res = await PUT(put({ host: 'api.ap-southeast-2.ivvy.com' }))
    expect(res.status).toBe(409)
  })

  it('saves the connection and returns the masked view', async () => {
    const res = await PUT(
      put({
        host: 'https://api.eu-west-2.ivvy.com/',
        ivvyVenueId: 10,
        apiKey: 'LONGAPIKEY123',
        apiSecret: 'TOPSECRET',
        isActive: true,
        syncPastDays: 10,
        syncFutureDays: 90,
        includeStatuses: [2, 3, 4],
      }),
    )
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).not.toContain('TOPSECRET')
    const body = JSON.parse(text)
    expect(body.config).toMatchObject({
      host: 'api.eu-west-2.ivvy.com',
      isActive: true,
      syncPastDays: 10,
      includeStatuses: [2, 3],
    })
    const data = prisma.ivvyIntegration.upsert.mock.calls[0][0].update
    expect(data).toMatchObject({
      host: 'api.eu-west-2.ivvy.com',
      apiKey: 'LONGAPIKEY123',
      apiSecret: 'TOPSECRET',
      includeStatuses: [2, 3],
    })
  })

  it('keeps the stored secret when the field is left blank', async () => {
    await PUT(
      put({ host: 'api.ap-southeast-2.ivvy.com', ivvyVenueId: 10, apiKey: '', apiSecret: '' }),
    )
    const data = prisma.ivvyIntegration.upsert.mock.calls[0][0].update
    expect(data.apiKey).toBe('LONGAPIKEY123')
    expect(data.apiSecret).toBe('TOPSECRET')
  })
})
