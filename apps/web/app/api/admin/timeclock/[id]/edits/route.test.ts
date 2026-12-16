import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    timeClock: { findUnique: vi.fn() },
    timeClockEdit: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { GET } from './route'

const params = { params: { id: 'tc1' } }

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function get(cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock/tc1/edits', { headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.timeClock.findUnique.mockResolvedValue({ id: 'tc1', venueId: 'v1', deletedAt: null })
  prisma.timeClockEdit.findMany.mockResolvedValue([])
})

describe('GET /api/admin/timeclock/[id]/edits', () => {
  it('refuses a manager reading edits at another venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.timeClock.findUnique.mockResolvedValue({ id: 'tc1', venueId: 'v2', deletedAt: null })
    const res = await GET(get('admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.timeClockEdit.findMany).not.toHaveBeenCalled()
  })

  it('returns edits for the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(get('admin-active-venue=v1'), params)
    expect(res.status).toBe(200)
  })

  it('lets an admin read an accessible venue', async () => {
    prisma.timeClock.findUnique.mockResolvedValue({ id: 'tc1', venueId: 'v2', deletedAt: null })
    const res = await GET(get(), params)
    expect(res.status).toBe(200)
  })
})
