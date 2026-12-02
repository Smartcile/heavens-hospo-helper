import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, dismissPendingSectionWorkForGrant, bcrypt } = vi.hoisted(() => ({
  prisma: {
    staff: { findFirst: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    staffVenue: { deleteMany: vi.fn(), createMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  dismissPendingSectionWorkForGrant: vi.fn(),
  bcrypt: { hash: vi.fn() },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/section-work.server', () => ({ dismissPendingSectionWorkForGrant }))
vi.mock('@/lib/secret-encryption.server', () => ({
  encryptSecret: vi.fn(() => 'v1:encrypted'),
}))

import { GET, PUT } from '@/app/api/admin/staff/[id]/route'

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/staff/s1', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const params = { params: { id: 's1' } }

beforeEach(() => {
  vi.clearAllMocks()
  guardAccess.mockResolvedValue(null)
  getServerSession.mockResolvedValue({
    user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  prisma.staff.update.mockResolvedValue({ id: 's1' })
  bcrypt.hash.mockResolvedValue('hashed-pin')
  dismissPendingSectionWorkForGrant.mockResolvedValue(1)
})

describe('PUT /api/admin/staff/[id]', () => {
  it('dismisses a matching PENDING section review when a manager grants it manually', async () => {
    const res = await PUT(request({ firstName: 'JANE', lastName: 'SMITH', sectionIds: ['sec1'] }), params)
    expect(res.status).toBe(200)
    expect(dismissPendingSectionWorkForGrant).toHaveBeenCalledWith('s1', ['sec1'], 'm1')
  })

  it('does not touch reviews when the sections field is absent', async () => {
    await PUT(request({ firstName: 'JANE' }), params)
    expect(dismissPendingSectionWorkForGrant).not.toHaveBeenCalled()
  })

  it('rejects a negative weekly hour target', async () => {
    const res = await PUT(request({ minHoursPerWeek: -1 }), params)
    expect(res.status).toBe(400)
    expect(prisma.staff.update).not.toHaveBeenCalled()
  })

  it('stores finite hour targets rounded to two decimals', async () => {
    const res = await PUT(request({ targetHoursPerWeek: '38.456' }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ targetHoursPerWeek: 38.46 }),
    }))
  })

  it('stores the floor PIN as a hash plus an encrypted copy for the reveal', async () => {
    const res = await PUT(request({ pin: '1234' }), params)
    expect(res.status).toBe(200)
    expect(prisma.staff.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pin: 'hashed-pin',
          pinEncrypted: 'v1:encrypted',
        }),
      }),
    )
  })
})

describe('GET /api/admin/staff/[id]', () => {
  it('reports whether a PIN is set without returning the hash', async () => {
    prisma.staff.findUnique.mockResolvedValue({
      id: 's1',
      firstName: 'JANE',
      lastName: 'SMITH',
      pin: 'bcrypt-hash',
      sections: [],
      sectionWorkReviews: [],
      positions: [],
      staffVenues: [],
    })

    const res = await GET(new NextRequest('http://localhost/api/admin/staff/s1'), params)
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.pinSet).toBe(true)
    expect(body.pin).toBeUndefined()
  })
})
