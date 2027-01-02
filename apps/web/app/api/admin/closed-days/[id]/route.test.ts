import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, staffHasPermission, saveVenueClosure } = vi.hoisted(() => ({
  prisma: { venueClosedDay: { findFirst: vi.fn() } },
  getServerSession: vi.fn(),
  staffHasPermission: vi.fn(),
  saveVenueClosure: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ staffHasPermission }))
vi.mock('@/lib/closed-days.server', () => ({ saveVenueClosure }))

import { DELETE } from './route'

function req() {
  return new NextRequest('http://localhost/api/admin/closed-days/c1', { method: 'DELETE' })
}

let allowed: Set<string>

beforeEach(() => {
  vi.clearAllMocks()
  allowed = new Set(['calendar.calendar.edit'])
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  staffHasPermission.mockImplementation(async (_id: string, _venue: string, key: string) => allowed.has(key))
  prisma.venueClosedDay.findFirst.mockResolvedValue({
    id: 'c1',
    venueId: 'v1',
    date: new Date('2026-12-25T00:00:00.000Z'),
  })
  saveVenueClosure.mockResolvedValue(null)
})

describe('DELETE /api/admin/closed-days/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(req(), { params: { id: 'c1' } })).status).toBe(401)
  })

  it('soft-deletes (reopens) the closure for its venue', async () => {
    const res = await DELETE(req(), { params: { id: 'c1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ success: true })
    expect(saveVenueClosure).toHaveBeenCalledWith({
      venueId: 'v1',
      date: '2026-12-25',
      closed: false,
      actorId: 'u1',
    })
  })

  it('404s an unknown or already reopened closure', async () => {
    prisma.venueClosedDay.findFirst.mockResolvedValue(null)
    expect((await DELETE(req(), { params: { id: 'gone' } })).status).toBe(404)
    expect(saveVenueClosure).not.toHaveBeenCalled()
  })

  it('403s without a write grant', async () => {
    allowed = new Set(['team.roster.view'])
    expect((await DELETE(req(), { params: { id: 'c1' } })).status).toBe(403)
    expect(saveVenueClosure).not.toHaveBeenCalled()
  })

  it('403s a single-venue session whose venue does not own the closure', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v2', availableVenueIds: ['v2'] },
    })
    expect((await DELETE(req(), { params: { id: 'c1' } })).status).toBe(403)
    expect(saveVenueClosure).not.toHaveBeenCalled()
  })

  it('allows any one of the edit grants', async () => {
    allowed = new Set(['performance.budget.edit'])
    expect((await DELETE(req(), { params: { id: 'c1' } })).status).toBe(200)
  })
})
