import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  notifyManagerChange,
  managerChangeTodayForVenue,
  venueHolidayKeys,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  notifyManagerChange: vi.fn(),
  managerChangeTodayForVenue: vi.fn(),
  venueHolidayKeys: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/manager-changes.server', () => ({
  notifyManagerChange,
  managerChangeTodayForVenue,
  venueHolidayKeys,
}))

import { POST } from './route'

const params = { params: { id: 'c1' } }
const bodyReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  notifyManagerChange.mockResolvedValue({ ok: true, change: { id: 'c1', outstanding: [] } })
  managerChangeTodayForVenue.mockResolvedValue('2026-12-16')
  venueHolidayKeys.mockResolvedValue(['2026-12-25'])
})

describe('POST /api/admin/manager-changes/[id]/notify', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(bodyReq({ recipient: 'DLC' }), params)).status).toBe(401)
  })

  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(bodyReq({ recipient: 'DLC' }), params)).status).toBe(403)
    expect(notifyManagerChange).not.toHaveBeenCalled()
  })

  it('rejects an empty body and a forbidden venue', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest, params)).status).toBe(400)

    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(bodyReq({ venueId: 'v2', recipient: 'DLC' }), params)).status).toBe(403)
    expect(notifyManagerChange).not.toHaveBeenCalled()
  })

  it('stamps the session actor and passes the recipient + details', async () => {
    const res = await POST(
      bodyReq({
        venueId: 'v1',
        recipient: 'BOTH',
        method: 'EMAIL',
        reference: 'REF-1',
        note: 'sent',
        notifiedById: 'spoofed',
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(notifyManagerChange).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        venueId: 'v1',
        recipient: 'BOTH',
        actorId: 'u1',
        method: 'EMAIL',
        reference: 'REF-1',
        note: 'sent',
        today: '2026-12-16',
        holidays: ['2026-12-25'],
      }),
    )
  })

  it('passes a 422 through for an invalid recipient', async () => {
    notifyManagerChange.mockResolvedValue({
      ok: false,
      status: 422,
      error: 'CHOOSE DLC, POLICE OR BOTH',
    })
    const res = await POST(bodyReq({ recipient: 'COUNCIL' }), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('DLC')
  })
})
