import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerMayManageEvents, pushEventToBookings } = vi.hoisted(
  () => ({
    prisma: { event: { findFirst: vi.fn() } },
    getWorkerSession: vi.fn(),
    workerMayManageEvents: vi.fn(),
    pushEventToBookings: vi.fn(),
  }),
)

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-event-access', () => ({ workerMayManageEvents }))
vi.mock('@/lib/event-booking', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/event-booking')>()
  return { ...actual, pushEventToBookings }
})

import { POST } from '@/app/api/worker/events/[id]/push/route'

const params = { params: { id: 'e1' } }

function request(): NextRequest {
  return new NextRequest('http://localhost/api/worker/events/e1/push', { method: 'POST' })
}

const BLOCKER = {
  source: 'BOOKING' as const,
  id: 'b2',
  roomId: 'a1',
  roomName: 'ROOM A',
  title: 'OTHER PARTY',
  startsAt: '2026-12-12 18:00',
  endsAt: '2026-12-12 20:00',
  allDay: false,
  href: '/admin/ops?tab=bookings',
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerMayManageEvents.mockResolvedValue(true)
  prisma.event.findFirst.mockResolvedValue({ id: 'e1' })
  pushEventToBookings.mockResolvedValue({
    ok: true,
    bookingId: 'b1',
    orderId: null,
    orderNumber: null,
    seatedTableIds: [],
    warnings: [],
  })
})

describe('POST /api/worker/events/[id]/push — room occupancy (#305)', () => {
  it('returns the read-only 409 contract when the push is blocked', async () => {
    pushEventToBookings.mockResolvedValue({
      ok: false,
      reason: 'ROOM_BLOCKED',
      areaName: 'ROOM A',
      blockers: [BLOCKER],
    })

    const res = await POST(request(), params)

    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'ROOM BLOCKED — ROOM A',
      code: 'ROOM_BLOCKED',
      canOverride: false,
      blockers: [BLOCKER],
    })
  })

  it('pushes a stamped event through', async () => {
    const res = await POST(request(), params)
    expect(res.status).toBe(200)
    expect((await res.json()).bookingId).toBe('b1')
  })

  it('403s when the worker cannot manage events', async () => {
    workerMayManageEvents.mockResolvedValue(false)
    const res = await POST(request(), params)
    expect(res.status).toBe(403)
    expect(pushEventToBookings).not.toHaveBeenCalled()
  })
})
