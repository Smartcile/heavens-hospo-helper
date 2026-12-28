import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, acknowledgeRoomClash } = vi.hoisted(() => ({
  prisma: { roomClash: { findFirst: vi.fn() } },
  getServerSession: vi.fn(),
  acknowledgeRoomClash: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/room-clashes.server', () => ({ acknowledgeRoomClash }))
vi.mock('@/lib/permissions', () => ({ staffHasPermission: vi.fn(async () => true) }))

import { POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

const params = { params: { id: 'c1' } }

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/room-clashes/c1', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue({
    user: {
      id: 'u1',
      role: 'MANAGER',
      venueId: 'v1',
      availableVenueIds: ['v1'],
      name: 'MANAGER ONE',
    },
  })
  prisma.roomClash.findFirst.mockResolvedValue({ venueId: 'v1' })
  acknowledgeRoomClash.mockResolvedValue({
    ok: true,
    action: 'ACK',
    resolvedPast: false,
    clash: { id: 'c1', status: 'OPEN' },
  })
})

describe('POST /api/admin/room-clashes/[id]', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(request({ action: 'ACK' }), params)
    expect(res.status).toBe(401)
  })

  it('404s a missing clash and 403s another venue for a manager', async () => {
    prisma.roomClash.findFirst.mockResolvedValueOnce(null)
    expect((await POST(request({ action: 'ACK' }), params)).status).toBe(404)

    prisma.roomClash.findFirst.mockResolvedValueOnce({ venueId: 'v2' })
    expect((await POST(request({ action: 'ACK' }), params)).status).toBe(403)
  })

  it('rejects an unknown action', async () => {
    const res = await POST(request({ action: 'FIX' }), params)
    expect(res.status).toBe(400)
    expect(acknowledgeRoomClash).not.toHaveBeenCalled()
  })

  it('passes the actor and venue to ACK', async () => {
    const res = await POST(request({ action: 'ack' }), params)
    expect(res.status).toBe(200)
    expect(acknowledgeRoomClash).toHaveBeenCalledWith('v1', 'c1', 'ACK', {
      id: 'u1',
      name: 'MANAGER ONE',
    })
  })

  it('409s an already-resolved clash', async () => {
    acknowledgeRoomClash.mockResolvedValue({ ok: false, reason: 'RESOLVED' })
    const res = await POST(request({ action: 'ACK' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'CLASH ALREADY RESOLVED' })
  })

  it('lets an admin ACK a clash for an accessible venue', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v0', availableVenueIds: ['v0', 'v1'] },
    })
    const res = await POST(request({ action: 'UNACK' }), params)
    expect(res.status).toBe(200)
    expect(acknowledgeRoomClash).toHaveBeenCalledWith('v1', 'c1', 'UNACK', {
      id: 'u1',
      name: null,
    })
  })
})
