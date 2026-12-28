import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import QRCode from 'qrcode'

const { prisma, getServerSession, guardAccess } = vi.hoisted(() => ({
  prisma: {
    venue: { findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/gift-cards', () => ({ issuePremade: vi.fn() }))

import { GET } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const MANAGER = {
  user: { id: 'm1', name: 'Manager User', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
}

const VENUE_ROW = {
  id: 'v1',
  name: 'Harbour',
  googleReviewUrl: 'https://g.page/r/harbour',
  reviewRequestCooldownDays: 30,
}

function getReq(qs = '', cookie?: string) {
  return new NextRequest(
    `http://localhost/api/admin/feedback/review-request-qr${qs ? `?${qs}` : ''}`,
    { headers: cookie ? { cookie } : undefined },
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.venue.findFirst.mockResolvedValue(VENUE_ROW)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('GET /api/admin/feedback/review-request-qr', () => {
  it('requires a session and the feedback.requests.view grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq('venueId=v1'))).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq('venueId=v1'))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'feedback.requests.view',
    )
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
  })

  it('refuses aggregate reads and inaccessible venues for an ADMIN', async () => {
    const all = await GET(getReq('venueId=all'))
    expect(all.status).toBe(400)
    expect((await all.json()).error).toContain('SINGLE VENUE')

    expect((await GET(getReq())).status).toBe(400)
    expect((await GET(getReq('venueId=v3'))).status).toBe(403)
    expect(prisma.venue.findFirst).not.toHaveBeenCalled()
  })

  it('locks a MANAGER to their effective venue regardless of the requested venueId', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await GET(getReq('venueId=v2'))
    expect(res.status).toBe(200)
    expect(prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v1', deletedAt: null } }),
    )
    expect((await res.json()).venueId).toBe('v1')

    vi.clearAllMocks()
    getServerSession.mockResolvedValue({
      ...MANAGER,
      user: { ...MANAGER.user, availableVenueIds: ['v1', 'v2'] },
    })
    guardAccess.mockResolvedValue(null)
    prisma.venue.findFirst.mockResolvedValue({ ...VENUE_ROW, id: 'v2', name: 'Other' })
    const active = await GET(getReq('', 'admin-active-venue=v2'))
    expect(active.status).toBe(200)
    expect(prisma.venue.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v2', deletedAt: null } }),
    )
    expect((await active.json()).venueId).toBe('v2')
  })

  it('returns 404 for a missing venue and 422 when no Google review URL is set', async () => {
    prisma.venue.findFirst.mockResolvedValue(null)
    const missing = await GET(getReq('venueId=v1'))
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ error: 'VENUE NOT FOUND' })

    prisma.venue.findFirst.mockResolvedValue({ ...VENUE_ROW, googleReviewUrl: null })
    const unset = await GET(getReq('venueId=v1'))
    expect(unset.status).toBe(422)
    expect((await unset.json()).error).toContain('GOOGLE REVIEW URL')

    prisma.venue.findFirst.mockResolvedValue({ ...VENUE_ROW, googleReviewUrl: '   ' })
    expect((await GET(getReq('venueId=v1'))).status).toBe(422)
  })

  it('generates the QR server-side and returns the URL + PNG data URL', async () => {
    const toDataURL = vi.spyOn(QRCode, 'toDataURL')
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.venueId).toBe('v1')
    expect(body.url).toBe('https://g.page/r/harbour')
    expect(body.qrDataUrl).toMatch(/^data:image\/png;base64,/)
    expect(toDataURL).toHaveBeenCalledWith('https://g.page/r/harbour', {
      width: 600,
      margin: 2,
      color: { dark: '#0A0A0A', light: '#F5F5F5' },
    })
  })

  it('returns a clear 422 when the QR code cannot be generated (e.g. URL too long)', async () => {
    vi.spyOn(QRCode, 'toDataURL').mockRejectedValueOnce(
      new Error('The amount of data is too big to be stored in a QR Code'),
    )
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('COULD NOT GENERATE A QR CODE')
  })
})
