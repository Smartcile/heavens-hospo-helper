import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    timeClock: { findUnique: vi.fn(), update: vi.fn() },
    timeClockEdit: { create: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))

import { PUT, DELETE } from './route'

const params = { params: { id: 'tc1' } }

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

function existing(over: Record<string, unknown> = {}) {
  const clockIn = new Date('2026-12-14T09:00:00Z')
  return {
    id: 'tc1',
    venueId: 'v1',
    clockIn,
    clockOut: new Date('2026-12-14T17:00:00Z'),
    isActive: false,
    breaksMinutes: 30,
    note: null,
    deletedAt: null,
    ...over,
  }
}

function put(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock/tc1', {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  })
}

function del(cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock/tc1', { method: 'DELETE', headers })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.timeClock.findUnique.mockResolvedValue(existing())
  prisma.timeClock.update.mockResolvedValue(existing())
  prisma.timeClockEdit.create.mockResolvedValue({})
})

describe('PUT /api/admin/timeclock/[id]', () => {
  it('refuses a manager editing a clock at another venue (#326)', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await PUT(put({ note: 'FIX' }, 'admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.timeClock.update).not.toHaveBeenCalled()
  })

  it('lets a manager edit a clock at their active shared venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await PUT(put({ note: 'FIX' }, 'admin-active-venue=v2'), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.update).toHaveBeenCalled()
  })

  it('lets an admin edit an accessible venue clock', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await PUT(put({ note: 'FIX' }), params)
    expect(res.status).toBe(200)
  })

  it('refuses an admin venue they cannot access', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v9' }))
    const res = await PUT(put({ note: 'FIX' }), params)
    expect(res.status).toBe(403)
  })
})

describe('DELETE /api/admin/timeclock/[id]', () => {
  it('refuses a manager deleting a clock at another venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await DELETE(del('admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.timeClock.update).not.toHaveBeenCalled()
  })

  it('soft-deletes a clock at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await DELETE(del('admin-active-venue=v1'), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'tc1' }, data: expect.objectContaining({ deletedAt: expect.any(Date) }) }),
    )
  })
})
