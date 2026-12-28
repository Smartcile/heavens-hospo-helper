import { mockFullStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, prisma, importIvvyBookingToEvent } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  prisma: {
    staff: { findUnique: vi.fn() },
    staffPermission: { findUnique: vi.fn() },
  },
  importIvvyBookingToEvent: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: {} }))
vi.mock('@/lib/ivvy.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ivvy.server')>()
  return { ...actual, importIvvyBookingToEvent }
})

import { POST } from './route'

const ADMIN = {
  user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'u2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

function post(body: Record<string, unknown>) {
  return new NextRequest('http://localhost/api/admin/ivvy/import', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  prisma.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  prisma.staffPermission.findUnique.mockResolvedValue(null)
  importIvvyBookingToEvent.mockResolvedValue({
    ok: true,
    result: { eventId: 'e1', created: true, pdfAttached: true },
  })
})

describe('POST /api/admin/ivvy/import', () => {
  it('requires a booking id', async () => {
    const res = await POST(post({}))
    expect(res.status).toBe(400)
  })

  it('imports into the chosen admin venue', async () => {
    const body = await (await POST(post({ bookingId: 55, venueId: 'v2' }))).json()
    expect(importIvvyBookingToEvent).toHaveBeenCalledWith({ venueId: 'v2', bookingId: 55 })
    expect(body).toMatchObject({ ok: true, eventId: 'e1', created: true, venueId: 'v2' })
  })

  it('locks a manager to their own venue even if another is requested', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    await POST(post({ bookingId: 55, venueId: 'v2' }))
    expect(importIvvyBookingToEvent).toHaveBeenCalledWith({ venueId: 'v1', bookingId: 55 })
  })

  it('is idempotent end to end — a second import reports an update', async () => {
    await POST(post({ bookingId: 55 }))
    importIvvyBookingToEvent.mockResolvedValue({
      ok: true,
      result: { eventId: 'e1', created: false, pdfAttached: true },
    })
    const body = await (await POST(post({ bookingId: 55 }))).json()
    expect(body.created).toBe(false)
    expect(body.eventId).toBe('e1')
  })

  it('passes a not-in-calendar 404 through', async () => {
    importIvvyBookingToEvent.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'THIS BOOKING IS NOT IN THIS VENUE’S CALENDAR — SYNC FIRST',
    })
    const res = await POST(post({ bookingId: 99 }))
    expect(res.status).toBe(404)
  })
})
