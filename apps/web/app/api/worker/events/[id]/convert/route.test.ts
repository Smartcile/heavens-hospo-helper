import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerMayManageEvents, guardRoomOccupancy, convertEnquiry } =
  vi.hoisted(() => ({
    prisma: { event: { findFirst: vi.fn() } },
    getWorkerSession: vi.fn(),
    workerMayManageEvents: vi.fn(),
    guardRoomOccupancy: vi.fn(),
    convertEnquiry: vi.fn(),
  }))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-event-access', () => ({ workerMayManageEvents }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))
vi.mock('@/lib/enquiries.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/enquiries.server')>()
  return { ...actual, convertEnquiry }
})

import { POST } from '@/app/api/worker/events/[id]/convert/route'

const params = { params: { id: 'e1' } }

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/worker/events/e1/convert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const ENQUIRY = {
  id: 'e1',
  areaId: 'a1',
  setupId: null,
  eventDate: new Date('2026-12-12T00:00:00Z'),
  startTime: '18:00',
  endTime: '22:00',
  setup: null,
}

const BLOCK = {
  error: 'ROOM BLOCKED — ROOM A',
  code: 'ROOM_BLOCKED' as const,
  canOverride: false,
  blockers: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerMayManageEvents.mockResolvedValue(true)
  prisma.event.findFirst.mockResolvedValue(ENQUIRY)
  convertEnquiry.mockResolvedValue({ id: 'e1' })
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('POST /api/worker/events/[id]/convert — room occupancy (#305)', () => {
  it('blocks ENQUIRY → CONFIRMED into an occupied room, with no override', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })

    const res = await POST(request({ status: 'CONFIRMED' }), params)

    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        dateKey: '2026-12-12',
        startTime: '18:00',
        endTime: '22:00',
        exclude: { eventIds: ['e1'] },
        role: 'MANAGER',
        allowOverride: false,
      }),
    )
    expect(convertEnquiry).not.toHaveBeenCalled()
  })

  it('does not check a TENTATIVE conversion', async () => {
    const res = await POST(request({ status: 'TENTATIVE' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(convertEnquiry).toHaveBeenCalledWith('e1', 'v1', 'TENTATIVE')
  })

  it('403s when the worker cannot manage events', async () => {
    workerMayManageEvents.mockResolvedValue(false)
    const res = await POST(request({ status: 'CONFIRMED' }), params)
    expect(res.status).toBe(403)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('404s when the event is not an enquiry in this venue', async () => {
    prisma.event.findFirst.mockResolvedValue(null)
    const res = await POST(request({ status: 'TENTATIVE' }), params)
    expect(res.status).toBe(404)
  })
})
