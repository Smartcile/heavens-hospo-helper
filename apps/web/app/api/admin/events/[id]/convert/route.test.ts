import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, guardRoomOccupancy, convertEnquiry, findSetupForVenue } = vi.hoisted(
  () => ({
    prisma: { event: { findFirst: vi.fn() } },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    guardRoomOccupancy: vi.fn(),
    convertEnquiry: vi.fn(),
    findSetupForVenue: vi.fn(),
  }),
)

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/room-occupancy.server', () => ({ guardRoomOccupancy }))
vi.mock('@/lib/floorplan-scope.server', () => ({ findSetupForVenue }))
vi.mock('@/lib/enquiries.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/enquiries.server')>()
  return { ...actual, convertEnquiry }
})
vi.mock('@/lib/events.server', () => ({ logEventEvent: vi.fn() }))

import { POST } from '@/app/api/admin/events/[id]/convert/route'

const params = { params: { id: 'e1' } }

function request(body: unknown): NextRequest {
  return new NextRequest('http://localhost/api/admin/events/e1/convert', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

const ENQUIRY = {
  id: 'e1',
  venueId: 'v1',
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
  canOverride: true,
  blockers: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'], name: 'ADMIN ONE' },
  })
  guardAccess.mockResolvedValue(null)
  prisma.event.findFirst.mockResolvedValue(ENQUIRY)
  convertEnquiry.mockResolvedValue({ id: 'e1' })
  findSetupForVenue.mockResolvedValue(null)
  guardRoomOccupancy.mockResolvedValue({ ok: true, stamps: null, areaName: 'ROOM A' })
})

describe('POST /api/admin/events/[id]/convert — room occupancy (#305)', () => {
  it('blocks ENQUIRY → CONFIRMED into an occupied room', async () => {
    guardRoomOccupancy.mockResolvedValue({ ok: false, status: 409, body: BLOCK })
    const res = await POST(request({ status: 'CONFIRMED' }), params)
    expect(res.status).toBe(409)
    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({
        areaId: 'a1',
        exclude: { eventIds: ['e1'] },
      }),
    )
    expect(convertEnquiry).not.toHaveBeenCalled()
  })

  it('does not check a TENTATIVE conversion', async () => {
    const res = await POST(request({ status: 'TENTATIVE' }), params)
    expect(res.status).toBe(200)
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
  })

  it('passes a valid ADMIN override to the conversion', async () => {
    const stamps = {
      occupancyOverrideAt: new Date('2026-12-01T09:00:00Z'),
      occupancyOverrideById: 'u1',
      occupancyOverrideByName: 'ADMIN ONE',
      occupancyOverrideReason: 'APPROVED BY THE OWNER',
      occupancyOverrideBlockers: [],
    }
    guardRoomOccupancy.mockResolvedValue({ ok: true, stamps, areaName: 'ROOM A' })
    const res = await POST(
      request({ status: 'CONFIRMED', occupancyOverrideReason: 'APPROVED BY THE OWNER' }),
      params,
    )
    expect(res.status).toBe(200)
    expect(convertEnquiry).toHaveBeenCalledWith('e1', 'v1', 'CONFIRMED', stamps)
  })

  it('404s when the event is not an enquiry', async () => {
    prisma.event.findFirst.mockResolvedValue(null)
    const res = await POST(request({ status: 'TENTATIVE' }), params)
    expect(res.status).toBe(404)
  })
})

describe('POST /api/admin/events/[id]/convert — layout scope (#318)', () => {
  it('ignores a foreign layout’s room when the enquiry has no explicit room', async () => {
    prisma.event.findFirst.mockResolvedValue({ ...ENQUIRY, areaId: null, setupId: 'foreign-layout' })
    findSetupForVenue.mockResolvedValue(null)

    const res = await POST(request({ status: 'CONFIRMED' }), params)

    expect(res.status).toBe(200)
    expect(findSetupForVenue).toHaveBeenCalledWith('foreign-layout', 'v1')
    // No room resolves, so no occupancy check runs against a foreign room.
    expect(guardRoomOccupancy).not.toHaveBeenCalled()
    expect(convertEnquiry).toHaveBeenCalledWith('e1', 'v1', 'CONFIRMED', undefined)
  })

  it('uses a shared room layout’s room for the occupancy check', async () => {
    prisma.event.findFirst.mockResolvedValue({ ...ENQUIRY, areaId: null, setupId: 's-shared' })
    findSetupForVenue.mockResolvedValue({
      id: 's-shared',
      name: 'SHARED',
      areaId: 'a-shared',
      floorPlanId: 'p-source',
      floorPlan: { slug: 'shared', name: 'SHARED' },
    })

    await POST(request({ status: 'CONFIRMED' }), params)

    expect(guardRoomOccupancy).toHaveBeenCalledWith(
      expect.objectContaining({ areaId: 'a-shared', actingVenueId: 'v1' }),
    )
  })
})
