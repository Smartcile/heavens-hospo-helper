import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, bcrypt, createWorkerSession, staffShareSourceVenueIds, staffVenueAccessWhere } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
  },
  bcrypt: { compare: vi.fn() },
  createWorkerSession: vi.fn(),
  staffShareSourceVenueIds: vi.fn(async () => []),
  staffVenueAccessWhere: vi.fn(() => ({ OR: [{ venueId: { in: ['v1'] } }] })),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/worker-session', () => ({
  createWorkerSession,
  workerSessionCookieOptions: () => ({ httpOnly: true }),
}))
vi.mock('@/lib/worker-session-timeout', () => ({ resolveWorkerSessionMinutes: () => 15 }))
vi.mock('@/lib/staff-venues.server', () => ({ staffShareSourceVenueIds, staffVenueAccessWhere }))

import { POST } from './route'

function req(body: unknown) {
  return new NextRequest('http://localhost/api/worker/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const OPERATIONAL = { id: 's1', firstName: 'OPS', departmentId: null, role: 'STAFF', pin: 'hash-op', workProfile: 'OPERATIONAL' }
const ADMIN_ONLY = { id: 's2', firstName: 'ADMIN', departmentId: null, role: 'MANAGER', pin: 'hash-adm', workProfile: 'ADMIN_ONLY' }

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findUnique.mockResolvedValue({ isActive: true, isDemo: false, workerSessionTimeoutMinutes: 15 })
  staffShareSourceVenueIds.mockResolvedValue([])
  staffVenueAccessWhere.mockReturnValue({ OR: [{ venueId: { in: ['v1'] } }] })
  bcrypt.compare.mockImplementation(async (pin: string, hash: string) =>
    (pin === '1111' && hash === 'hash-op') || (pin === '2222' && hash === 'hash-adm'),
  )
  prisma.staff.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    const everyone = [OPERATIONAL, ADMIN_ONLY]
    return everyone.filter((s) => !where.workProfile || s.workProfile === where.workProfile)
  })
  createWorkerSession.mockResolvedValue('token')
})

describe('POST /api/worker/login (#421/#631)', () => {
  it('allows a not-rostered ADMIN_ONLY profile with a PIN to log in (profile decides access)', async () => {
    const res = await POST(req({ venueId: 'v1', pin: '2222' }))
    expect(res.status).toBe(200)
    const call = prisma.staff.findMany.mock.calls[0][0] as { where: Record<string, unknown> }
    expect(call.where.workProfile).toBeUndefined()
    expect(createWorkerSession).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 's2', venueId: 'v1' }),
      15,
    )
  })

  it('still logs in an operational staff member', async () => {
    const res = await POST(req({ venueId: 'v1', pin: '1111' }))
    expect(res.status).toBe(200)
    expect(createWorkerSession).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 's1', venueId: 'v1' }),
      15,
    )
  })
})
