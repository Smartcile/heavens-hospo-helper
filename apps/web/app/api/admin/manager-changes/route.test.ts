import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccess,
  resolveScopedVenueId,
  listManagerChanges,
  createManagerChange,
  managerChangePickerOptions,
  managerChangeTodayForVenue,
  venueHolidayKeys,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  listManagerChanges: vi.fn(),
  createManagerChange: vi.fn(),
  managerChangePickerOptions: vi.fn(),
  managerChangeTodayForVenue: vi.fn(),
  venueHolidayKeys: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/manager-changes.server', () => ({
  listManagerChanges,
  createManagerChange,
  managerChangePickerOptions,
  managerChangeTodayForVenue,
  venueHolidayKeys,
}))

import { GET, POST } from './route'

const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccess.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  listManagerChanges.mockResolvedValue([{ id: 'c1', outstanding: [] }])
  createManagerChange.mockResolvedValue({ ok: true, change: { id: 'c1' } })
  managerChangePickerOptions.mockResolvedValue({
    staffOptions: [{ id: 's1', name: 'JANE DOE' }],
    licenceOptions: [{ id: 'l1', staffId: 's1', label: 'NZ MANAGERS CERTIFICATE' }],
  })
  managerChangeTodayForVenue.mockResolvedValue('2026-12-16')
  venueHolidayKeys.mockResolvedValue(['2026-12-25'])
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
})

describe('GET /api/admin/manager-changes', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
  })

  it('requires the view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(listManagerChanges).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot scope to', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
  })

  it('returns venue-scoped changes, pickers, recipient settings and deadline context', async () => {
    prisma.venue.findUnique.mockResolvedValue({
      timezone: 'Pacific/Auckland',
      name: 'TEST VENUE',
      address: '1 Example Street',
      dlcNotificationEmail: 'dlc@example.org',
      policeNotificationEmail: null,
    })
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(managerChangeTodayForVenue).toHaveBeenCalledWith('v1')
    expect(venueHolidayKeys).toHaveBeenCalledWith('v1')
    expect(listManagerChanges).toHaveBeenCalledWith({
      venueId: 'v1',
      today: '2026-12-16',
      holidays: ['2026-12-25'],
    })
    expect(await res.json()).toEqual({
      items: [{ id: 'c1', outstanding: [] }],
      canEdit: true,
      today: '2026-12-16',
      timezone: 'Pacific/Auckland',
      staffOptions: [{ id: 's1', name: 'JANE DOE' }],
      licenceOptions: [{ id: 'l1', staffId: 's1', label: 'NZ MANAGERS CERTIFICATE' }],
      notificationEmails: { dlc: 'dlc@example.org', police: null },
      venue: { name: 'TEST VENUE', address: '1 Example Street' },
    })
  })

  it('reports canEdit=false for a view-only manager', async () => {
    canAccess.mockImplementation(async (_s: unknown, _r: unknown, key: string) =>
      key !== 'team.licences.edit',
    )
    const data = await (await GET(getReq())).json()
    expect(data.canEdit).toBe(false)
  })
})

describe('POST /api/admin/manager-changes', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ staffId: 's1' }))).status).toBe(403)
    expect(createManagerChange).not.toHaveBeenCalled()
  })

  it('rejects an empty body', async () => {
    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
  })

  it('stamps the session actor and the scoped venue', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        kind: 'NEW_CERTIFICATE_HOLDER',
        staffId: 's1',
        effectiveFrom: '2026-12-18',
        recordedById: 'spoofed',
        today: '1999-01-01',
      }),
    )
    expect(res.status).toBe(201)
    expect(createManagerChange).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        actorId: 'u1',
        today: '2026-12-16',
        holidays: ['2026-12-25'],
        input: expect.objectContaining({ kind: 'NEW_CERTIFICATE_HOLDER', staffId: 's1' }),
      }),
    )
  })

  it('passes a 422 through', async () => {
    createManagerChange.mockResolvedValue({
      ok: false,
      status: 422,
      error: 'CHOOSE AN EFFECTIVE TO DATE FOR THIS CHANGE',
    })
    const res = await POST(postReq({ staffId: 's1' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('EFFECTIVE TO')
  })
})
