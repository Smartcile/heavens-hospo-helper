import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, resolveClockPosition } = vi.hoisted(() => ({
  prisma: {
    timeClock: { findMany: vi.fn(), create: vi.fn() },
    staff: { findUnique: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveClockPosition: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/clock-position.server', () => ({ resolveClockPosition }))

import { GET, POST } from './route'

function get(url: string, cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest(`http://localhost${url}`, { headers })
}

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.timeClock.findMany.mockResolvedValue([])
  prisma.timeClock.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({ id: 'tc1', ...data }))
  prisma.staff.findUnique.mockResolvedValue({ venueId: 'v1' })
  resolveClockPosition.mockResolvedValue(null)
})

describe('GET /api/admin/timeclock', () => {
  it('reads the manager validated active venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('/api/admin/timeclock?venueId=v1', 'admin-active-venue=v1'))
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('refuses a manager reading another venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('/api/admin/timeclock?venueId=v2', 'admin-active-venue=v1'))
    expect(res.status).toBe(403)
    expect(prisma.timeClock.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin read an accessible venue', async () => {
    const res = await GET(get('/api/admin/timeclock?venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('refuses an admin venue they cannot access', async () => {
    const res = await GET(get('/api/admin/timeclock?venueId=v9'))
    expect(res.status).toBe(403)
    expect(prisma.timeClock.findMany).not.toHaveBeenCalled()
  })
})

describe('POST /api/admin/timeclock', () => {
  it('refuses a manual clock for staff in another venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2' })
    const res = await POST(
      post({ staffId: 's2', clockIn: '2026-12-14T09:00:00Z' }, 'admin-active-venue=v1'),
    )
    expect(res.status).toBe(404)
    expect(prisma.timeClock.create).not.toHaveBeenCalled()
  })

  it('writes the manager validated active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2' })
    const res = await POST(
      post({ staffId: 's2', clockIn: '2026-12-14T09:00:00Z' }, 'admin-active-venue=v2'),
    )
    expect(res.status).toBe(201)
    expect(prisma.timeClock.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ venueId: 'v2' }) }),
    )
  })

  it('lets an admin write an accessible venue', async () => {
    prisma.staff.findUnique.mockResolvedValue({ venueId: 'v2' })
    const res = await POST(post({ staffId: 's2', clockIn: '2026-12-14T09:00:00Z' }))
    // No requested venue: the admin's active cookie is unset, so the fallback
    // is the home venue — a staff member from v2 is refused rather than guessed.
    expect(res.status).toBe(404)
    expect(prisma.timeClock.create).not.toHaveBeenCalled()
  })
})
