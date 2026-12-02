import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, bcrypt, encryptSecret } = vi.hoisted(() => ({
  prisma: {
    staff: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    staffVenue: { deleteMany: vi.fn(), createMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  bcrypt: { hash: vi.fn() },
  encryptSecret: vi.fn(() => 'v1:encrypted'),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('bcryptjs', () => ({ default: bcrypt }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret }))

import { GET, POST } from './route'

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/staff', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.staff.findFirst.mockResolvedValue(null)
  prisma.staff.create.mockResolvedValue({ id: 's1', pinSet: true })
  bcrypt.hash.mockResolvedValue('hashed-pin')
})

describe('POST /api/admin/staff', () => {
  it('stores a new floor PIN as a hash plus an encrypted copy', async () => {
    const res = await POST(
      post({
        firstName: 'Jane',
        lastName: 'Smith',
        venueId: 'v1',
        role: 'STAFF',
        pin: '1234',
      }),
    )

    expect(res.status).toBe(201)
    expect(encryptSecret).toHaveBeenCalledWith('1234')
    expect(prisma.staff.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          pin: 'hashed-pin',
          pinEncrypted: 'v1:encrypted',
        }),
      }),
    )
  })
})

describe('GET /api/admin/staff', () => {
  it('reports pinSet and never returns the PIN hash', async () => {
    prisma.staff.findMany.mockResolvedValue([
      { id: 's1', firstName: 'JANE', lastName: 'SMITH', pin: 'bcrypt-hash' },
      { id: 's2', firstName: 'SAM', lastName: 'WILSON', pin: null },
    ])

    const res = await GET(new NextRequest('http://localhost/api/admin/staff'))
    const body = await res.json()

    expect(body[0]).toMatchObject({ id: 's1', pinSet: true })
    expect(body[1]).toMatchObject({ id: 's2', pinSet: false })
    expect(body[0].pin).toBeUndefined()
  })
})
