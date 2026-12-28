import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  getManagerChange,
  managerChangeTodayForVenue,
  venueHolidayKeys,
  loadManagementChangeFormVenue,
  generateManagementChangeNoticePdf,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  getManagerChange: vi.fn(),
  managerChangeTodayForVenue: vi.fn(),
  venueHolidayKeys: vi.fn(),
  loadManagementChangeFormVenue: vi.fn(),
  generateManagementChangeNoticePdf: vi.fn(),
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
  getManagerChange,
  managerChangeTodayForVenue,
  venueHolidayKeys,
}))
vi.mock('@/lib/management-change-pdf.server', () => ({
  loadManagementChangeFormVenue,
  generateManagementChangeNoticePdf,
}))

import { GET } from './route'

const params = { params: { id: 'c1' } }
const getReq = (qs = '') =>
  ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

const VENUE_CONTEXT = {
  venue: {
    name: 'VENUE NAME',
    address: 'VENUE ADDRESS',
    alcoholContactPhone: '09 555 0100',
    alcoholContactFax: null,
    alcoholSignatoryName: 'JANE LICENSEE',
    alcoholSignatoryPosition: 'DIRECTOR',
  },
  licence: {
    premisesName: 'EXAMPLE EATERY',
    licenseeName: 'EXAMPLE TRUST',
    licenceNumber: '007/ON/0000/2026',
    premisesAddress: '1 Example Street',
  },
}

function changeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    staffId: 's1',
    staffName: 'JANE DOE',
    staffActive: true,
    kind: 'NEW_CERTIFICATE_HOLDER',
    effectiveFrom: '2026-12-18',
    effectiveTo: null,
    replacedStaffId: null,
    replacedStaffName: null,
    replacesName: null,
    reason: null,
    licenceId: null,
    certificateNumber: 'DM-2026/00417',
    certificateExpiry: '2027-06-05',
    notes: null,
    recordedByName: 'MAX MANAGER',
    createdAt: '2026-12-10T00:00:00.000Z',
    notifications: [],
    outstanding: [],
    deadline: '2026-12-22',
    deadlineStatus: 'DUE',
    deadlineLabel: 'DUE 22-12-2026',
    dateOfBirth: null,
    residentialAddress: null,
    ...overrides,
  }
}

const FAKE_PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34])

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  managerChangeTodayForVenue.mockResolvedValue('2026-12-16')
  venueHolidayKeys.mockResolvedValue([])
  loadManagementChangeFormVenue.mockResolvedValue(VENUE_CONTEXT)
  getManagerChange.mockResolvedValue({ ok: true, change: changeRow() })
  generateManagementChangeNoticePdf.mockResolvedValue(FAKE_PDF)
})

describe('GET /api/admin/manager-changes/[id]/notice.pdf', () => {
  it('requires a session, the view grant and a scoped venue', async () => {
    getServerSession.mockResolvedValueOnce(null)
    expect((await GET(getReq(), params)).status).toBe(401)
    expect(getManagerChange).not.toHaveBeenCalled()

    guardAccess.mockResolvedValueOnce(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    expect((await GET(getReq(), params)).status).toBe(403)
    expect(getManagerChange).not.toHaveBeenCalled()

    resolveScopedVenueId.mockReturnValueOnce({ error: 'Forbidden' })
    expect((await GET(getReq('venueId=v2'), params)).status).toBe(403)
    expect(resolveScopedVenueId).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'v2',
    )
    expect(getManagerChange).not.toHaveBeenCalled()
  })

  it('404s an unknown or cross-venue change and reads the detail including sensitive fields', async () => {
    getManagerChange.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'MANAGER CHANGE NOT FOUND',
    })
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(404)
    expect(resolveScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v1')
    expect(getManagerChange).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'c1',
        venueId: 'v1',
        includeSensitive: true,
      }),
    )
    expect(generateManagementChangeNoticePdf).not.toHaveBeenCalled()
  })

  it('returns 422 with the missing field list and writes no PDF', async () => {
    loadManagementChangeFormVenue.mockResolvedValue({
      venue: { ...VENUE_CONTEXT.venue, alcoholContactPhone: null },
      licence: VENUE_CONTEXT.licence,
    })
    getManagerChange.mockResolvedValue({
      ok: true,
      change: changeRow({ certificateExpiry: null }),
    })
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.error).toBe('MISSING FORM FIELDS')
    expect(body.missing).toEqual(['CONTACT PHONE', 'CERTIFICATE EXPIRY'])
    expect(generateManagementChangeNoticePdf).not.toHaveBeenCalled()
  })

  it('requires DOB, residential address, replacement and reason for temporary/acting', async () => {
    getManagerChange.mockResolvedValue({
      ok: true,
      change: changeRow({
        kind: 'TEMPORARY_MANAGER',
        effectiveTo: '2026-12-31',
        certificateNumber: null,
        certificateExpiry: null,
        dateOfBirth: null,
        residentialAddress: null,
        replacesName: null,
        replacedStaffName: null,
        reason: null,
      }),
    })
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body).toEqual({
      error: 'MISSING FORM FIELDS',
      missing: [
        'DATE OF BIRTH',
        'RESIDENTIAL ADDRESS',
        'REPLACING MANAGER',
        'REASON',
        'CERTIFICATE NUMBER',
      ],
    })
    expect(generateManagementChangeNoticePdf).not.toHaveBeenCalled()
  })

  it('returns an attachment PDF by default and inline with ?inline=1 with private no-store headers', async () => {
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="notice-of-management-change-jane-doe-2026-12-18.pdf"',
    )
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(FAKE_PDF)

    const inline = await GET(getReq('venueId=v1&inline=1'), params)
    expect(inline.status).toBe(200)
    expect(inline.headers.get('Content-Disposition')).toBe(
      'inline; filename="notice-of-management-change-jane-doe-2026-12-18.pdf"',
    )
  })

  it('passes sensitive fields server-side only when they are required for the section', async () => {
    getManagerChange.mockResolvedValue({
      ok: true,
      change: changeRow({
        kind: 'ACTING_MANAGER',
        effectiveTo: '2026-12-31',
        replacesName: 'BEN SMITH',
        reason: 'Annual leave',
        dateOfBirth: '1990-01-02',
        residentialAddress: '42 SECRET ROAD',
      }),
    })
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(getManagerChange).toHaveBeenCalledWith(
      expect.objectContaining({ includeSensitive: true }),
    )
    expect(generateManagementChangeNoticePdf).toHaveBeenCalledWith(
      expect.objectContaining({
        change: expect.objectContaining({
          kind: 'ACTING_MANAGER',
          dateOfBirth: '1990-01-02',
          residentialAddress: '42 SECRET ROAD',
          replacedName: 'BEN SMITH',
          reason: 'Annual leave',
        }),
      }),
    )
    const disposition = res.headers.get('Content-Disposition') ?? ''
    expect(disposition).not.toContain('1990')
    expect(disposition).not.toContain('SECRET')
    expect(JSON.stringify([...res.headers.entries()])).not.toContain('42 SECRET ROAD')
  })

  it('never returns sensitive values in the 422 missing-fields response', async () => {
    getManagerChange.mockResolvedValue({
      ok: true,
      change: changeRow({
        kind: 'NEW_CERTIFICATE_HOLDER',
        certificateNumber: null,
        certificateExpiry: null,
        dateOfBirth: '1990-01-02',
        residentialAddress: '42 SECRET ROAD',
      }),
    })
    const res = await GET(getReq('venueId=v1'), params)
    expect(res.status).toBe(422)
    const body = await res.json()
    expect(body.missing).toEqual(['CERTIFICATE NUMBER', 'CERTIFICATE EXPIRY'])
    expect(JSON.stringify(body)).not.toContain('1990-01-02')
    expect(JSON.stringify(body)).not.toContain('42 SECRET ROAD')
  })
})
