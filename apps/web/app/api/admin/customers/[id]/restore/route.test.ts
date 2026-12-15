import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    customer: { findFirst: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { POST } from './route'

const params = { params: { id: 'c1' } }
const HIDDEN = {
  id: 'c1',
  venueId: 'v1',
  name: 'ADA LOVELACE',
  email: 'ada@example.com',
  phone: '+64 21 555 1234',
  emailKey: null,
  phoneKey: null,
  notes: null,
  createdAt: new Date('2026-01-01T00:00:00Z'),
  updatedAt: new Date('2026-01-01T00:00:00Z'),
  deletedAt: new Date('2026-02-01T00:00:00Z'),
}

function request() {
  return new NextRequest('http://localhost/api/admin/customers/c1/restore', { method: 'POST' })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN' },
  })
  guardAccess.mockResolvedValue(null)
  prisma.customer.findFirst.mockResolvedValueOnce(HIDDEN).mockResolvedValueOnce(null)
  prisma.customer.update.mockResolvedValue({ ...HIDDEN, deletedAt: null, emailKey: 'ada@example.com' })
})

describe('POST /api/admin/customers/[id]/restore', () => {
  it('restores the customer and re-derives the match keys', async () => {
    const res = await POST(request(), params)
    expect(res.status).toBe(200)
    expect(prisma.customer.update).toHaveBeenCalledWith({
      where: { id: 'c1' },
      data: { deletedAt: null, emailKey: 'ada@example.com', phoneKey: '0215551234' },
      select: expect.anything(),
    })
  })

  it('409s when the email is taken by another customer', async () => {
    prisma.customer.findFirst.mockReset()
    prisma.customer.findFirst
      .mockResolvedValueOnce(HIDDEN) // target
      .mockResolvedValueOnce({ id: 'other' }) // conflict
    const res = await POST(request(), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'EMAIL ALREADY IN USE' })
    expect(prisma.customer.update).not.toHaveBeenCalled()
  })

  it('404s an unknown customer', async () => {
    prisma.customer.findFirst.mockReset()
    prisma.customer.findFirst.mockResolvedValue(null)
    const res = await POST(request(), params)
    expect(res.status).toBe(404)
  })

  it('409s a live customer (not hidden)', async () => {
    prisma.customer.findFirst.mockReset()
    prisma.customer.findFirst.mockResolvedValue({ ...HIDDEN, deletedAt: null })
    const res = await POST(request(), params)
    expect(res.status).toBe(409)
  })
})
