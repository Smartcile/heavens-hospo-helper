import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, generatePayPeriod } = vi.hoisted(() => ({
  prisma: {
    payPeriod: { findUnique: vi.fn(), update: vi.fn() },
    payrollEntry: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  generatePayPeriod: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/payroll', () => ({ generatePayPeriod }))

import { GET, PUT, POST } from './route'

const params = { params: { id: 'pp1' } }
const req = () => new NextRequest('http://localhost/api/admin/payroll/periods/pp1')

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

const period = {
  id: 'pp1',
  venueId: 'v1',
  status: 'CLOSED',
  deletedAt: null,
  startDate: new Date('2026-12-14T00:00:00Z'),
  endDate: new Date('2026-12-20T00:00:00Z'),
  alternativeDays: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.payPeriod.findUnique.mockResolvedValue(period)
  prisma.payPeriod.update.mockResolvedValue({ ...period, paidAt: new Date() })
  prisma.payrollEntry.findMany.mockResolvedValue([])
  generatePayPeriod.mockResolvedValue(3)
})

describe('GET /api/admin/payroll/periods/[id]', () => {
  it('refuses a manager reading another venue period (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await GET(req(), params)
    expect(res.status).toBe(403)
    expect(prisma.payrollEntry.findMany).not.toHaveBeenCalled()
  })

  it('lets an admin read an accessible venue period', async () => {
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await GET(req(), params)
    expect(res.status).toBe(200)
  })
})

describe('PUT /api/admin/payroll/periods/[id]', () => {
  it('refuses a manager closing another venue period', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await PUT(req(), params)
    expect(res.status).toBe(403)
    expect(generatePayPeriod).not.toHaveBeenCalled()
  })

  it('closes a period at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await PUT(req(), params)
    expect(res.status).toBe(200)
    expect(generatePayPeriod).toHaveBeenCalledWith('pp1', 'v1', expect.any(Date), expect.any(Date), 'm1')
  })
})

describe('POST /api/admin/payroll/periods/[id]', () => {
  it('refuses a manager marking another venue period paid', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.payPeriod.findUnique.mockResolvedValue({ ...period, venueId: 'v2' })
    const res = await POST(req(), params)
    expect(res.status).toBe(403)
    expect(prisma.payPeriod.update).not.toHaveBeenCalled()
  })

  it('marks a closed period at the manager active venue paid', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(req(), params)
    expect(res.status).toBe(200)
    expect(prisma.payPeriod.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'pp1' } }),
    )
  })
})
