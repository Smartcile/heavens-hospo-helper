import { mockFullStaffAccess, mockNoStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma, syncIvvyVenue } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
  },
  syncIvvyVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/ivvy.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ivvy.server')>()
  return { ...actual, syncIvvyVenue }
})

import { POST } from './route'

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function post(body: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/admin/ivvy/sync', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffPermission.findUnique.mockResolvedValue(null)
  syncIvvyVenue.mockResolvedValue({
    ok: true,
    venueId: 'v1',
    imported: 2,
    removed: 0,
    sessions: 2,
    blockouts: 0,
    bookings: 1,
    errors: [],
    roomsMapped: true,
    unmappedSpaces: [],
    beosDownloaded: 0,
    beosSkipped: 0,
  })
})

describe('POST /api/admin/ivvy/sync', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(post())).status).toBe(401)
  })

  it('locks a manager to their own venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await POST(post({ venueId: 'v2' }))
    expect(syncIvvyVenue).toHaveBeenCalledWith('v1')
  })

  it('lets an admin choose an accessible venue', async () => {
    await POST(post({ venueId: 'v2' }))
    expect(syncIvvyVenue).toHaveBeenCalledWith('v2')
  })

  it('refuses an inaccessible admin venue', async () => {
    getServerSession.mockResolvedValue({ ...ADMIN, user: { ...ADMIN.user, availableVenueIds: ['v1', 'v2'] } })
    const res = await POST(post({ venueId: 'v9' }))
    expect(res.status).toBe(403)
    expect(syncIvvyVenue).not.toHaveBeenCalled()
  })

  it('denies a restricted manager without the events edit grant', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue(mockNoStaffAccess())
    const res = await POST(post())
    expect(res.status).toBe(403)
    expect(syncIvvyVenue).not.toHaveBeenCalled()
  })

  it('returns the sync result', async () => {
    const body = await (await POST(post())).json()
    expect(body).toMatchObject({ ok: true, imported: 2, roomsMapped: true })
  })
})
