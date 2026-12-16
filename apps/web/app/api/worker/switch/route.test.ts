import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, getServerSession, createWorkerSession, setWorkerSessionCookie } = vi.hoisted(() => ({
  prisma: {
    staff: { findFirst: vi.fn() },
    venue: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  createWorkerSession: vi.fn(),
  setWorkerSessionCookie: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/worker-session', () => ({ createWorkerSession, setWorkerSessionCookie }))
vi.mock('@/lib/worker-session-timeout', () => ({ resolveWorkerSessionMinutes: () => 15 }))

import { POST } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 's1', role: 'MANAGER', venueId: 'v1' } })
  prisma.staff.findFirst.mockResolvedValue({
    id: 's1',
    firstName: 'BEA',
    venueId: 'v1',
    departmentId: null,
    role: 'MANAGER',
    workProfile: 'OPERATIONAL',
  })
  prisma.venue.findFirst.mockResolvedValue({ workerSessionTimeoutMinutes: 15 })
  createWorkerSession.mockResolvedValue('token')
})

describe('POST /api/worker/switch (#421)', () => {
  it('mints a worker session for an operational manager', async () => {
    const res = await POST()
    expect(res.status).toBe(200)
    expect(createWorkerSession).toHaveBeenCalled()
    expect(setWorkerSessionCookie).toHaveBeenCalledWith('token', 15)
  })

  it('returns 403 for an ADMIN_ONLY profile and mints nothing', async () => {
    prisma.staff.findFirst.mockResolvedValue({
      id: 's1',
      firstName: 'BEA',
      venueId: 'v1',
      departmentId: null,
      role: 'MANAGER',
      workProfile: 'ADMIN_ONLY',
    })
    const res = await POST()
    expect(res.status).toBe(403)
    expect(createWorkerSession).not.toHaveBeenCalled()
    expect(setWorkerSessionCookie).not.toHaveBeenCalled()
  })
})
