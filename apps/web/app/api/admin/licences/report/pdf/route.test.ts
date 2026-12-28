import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  licenceTodayForVenue,
  listLicences,
  listVenueLicences,
  generateLicenceReportPdf,
  licenceReportPdfToBuffer,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  licenceTodayForVenue: vi.fn(),
  listLicences: vi.fn(),
  listVenueLicences: vi.fn(),
  generateLicenceReportPdf: vi.fn(),
  licenceReportPdfToBuffer: vi.fn(),
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findFirst: vi.fn() },
    licenceType: { findFirst: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/licences.server', () => ({ licenceTodayForVenue, listLicences }))
vi.mock('@/lib/venue-licences.server', () => ({ listVenueLicences }))
vi.mock('@/lib/licence-report-pdf', () => ({
  generateLicenceReportPdf,
  licenceReportPdfToBuffer,
}))

import { GET } from './route'

const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

const ITEM = {
  id: 'l1',
  venueId: 'v1',
  staffId: 's1',
  staffName: 'JANE DOE',
  staffActive: true,
  licenceTypeId: 't1',
  typeName: 'LCQ',
  typeCategory: 'ALCOHOL' as const,
  requiresExpiry: true,
  reminderDays: 30,
  licenceNumber: 'LCQ-1',
  issuedOn: '2025-01-01',
  expiresOn: '2026-12-01',
  daysLeft: -13,
  status: 'EXPIRED' as const,
  filePath: null,
  fileName: null,
  notes: null,
  verifiedByName: null,
  verifiedAt: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  writable: true,
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  licenceTodayForVenue.mockResolvedValue('2026-12-14')
  prisma.venue.findUnique.mockResolvedValue({ name: 'TEST VENUE' })
  prisma.staff.findFirst.mockResolvedValue(null)
  prisma.licenceType.findFirst.mockResolvedValue(null)
  listLicences.mockResolvedValue({
    items: [ITEM],
    summary: { total: 1, expired: 1, expiresToday: 0, expiring: 0, valid: 0, noExpiry: 0, needsAttention: 1 },
  })
  listVenueLicences.mockResolvedValue({
    items: [],
    summary: { total: 0, expired: 0, expiresToday: 0, expiring: 0, valid: 0, noExpiry: 0, needsAttention: 0 },
  })
  generateLicenceReportPdf.mockReturnValue({ getNumberOfPages: () => 1 })
  licenceReportPdfToBuffer.mockReturnValue(new Uint8Array([37, 80, 68, 70]).buffer)
})

describe('GET /api/admin/licences/report/pdf', () => {
  it('requires session, view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req())).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.licences.view')
    guardAccess.mockResolvedValue(null)

    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req('venueId=v2'))).status).toBe(403)
  })

  it('passes the register filters to listLicences and returns a private PDF download', async () => {
    const res = await GET(req('venueId=v1&staffId=s1&licenceTypeId=t1&status=EXPIRED'))
    expect(res.status).toBe(200)
    expect(listLicences).toHaveBeenCalledWith({
      venueId: 'v1',
      today: '2026-12-14',
      filters: { staffId: 's1', licenceTypeId: 't1', status: 'EXPIRED' },
    })
    expect(generateLicenceReportPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        venueName: 'TEST VENUE',
        today: '2026-12-14',
        filtersLabel: 'STATUS EXPIRED',
        total: 1,
      }),
    )
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="licence-register-expired-2026-12-14.pdf"',
    )
  })

  it('resolves person and type filter names for the report filters line', async () => {
    prisma.staff.findFirst.mockResolvedValue({ firstName: 'JANE', lastName: 'DOE' })
    prisma.licenceType.findFirst.mockResolvedValue({ name: 'LCQ' })
    await GET(req('staffId=s1&licenceTypeId=t1'))
    const model = generateLicenceReportPdf.mock.calls[0][0]
    expect(model.filtersLabel).toContain('PERSON JANE DOE')
    expect(model.filtersLabel).toContain('TYPE LCQ')
  })

  it('supports inline=1 for the in-app viewer', async () => {
    const res = await GET(req('venueId=v1&inline=1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Disposition')).toBe(
      'inline; filename="licence-register-2026-12-14.pdf"',
    )
  })

  it('includes the venue licence block and filters it by venueLicenceType (#431)', async () => {
    listVenueLicences.mockResolvedValue({
      items: [
        {
          ...ITEM,
          id: 'vl-on',
          venueId: 'v1',
          licenceType: 'ON-LICENCE',
          licenceNumber: 'ON-1',
          licenseeName: 'TEST VENUE LTD',
          premisesName: 'TEST VENUE',
          premisesAddress: null,
          verifiedByName: null,
          verifiedAt: null,
        },
        {
          ...ITEM,
          id: 'vl-off',
          venueId: 'v1',
          licenceType: 'OFF-LICENCE',
          licenceNumber: 'OFF-1',
          licenseeName: 'TEST VENUE LTD',
          premisesName: 'BOTTLE SHOP',
          premisesAddress: null,
          verifiedByName: null,
          verifiedAt: null,
        },
      ],
      summary: { total: 2, expired: 2, expiresToday: 0, expiring: 0, valid: 0, noExpiry: 0, needsAttention: 2 },
    })

    const res = await GET(req('venueId=v1&venueLicenceType=ON-LICENCE'))
    expect(res.status).toBe(200)
    expect(listVenueLicences).toHaveBeenCalledWith({ venueId: 'v1', today: '2026-12-14' })
    const model = generateLicenceReportPdf.mock.calls[0][0]
    expect(model.filtersLabel).toBe('VENUE LICENCE ON-LICENCE')
    expect(model.venueLicences).toHaveLength(1)
    expect(model.venueLicences[0]).toMatchObject({
      licenceType: 'ON-LICENCE',
      licenceNumber: 'ON-1',
      licenseeName: 'TEST VENUE LTD',
      premisesName: 'TEST VENUE',
    })
    expect(model.venueLicenceSummary.find((entry: { licenceType: string }) => entry.licenceType === 'ON-LICENCE')).toMatchObject({ total: 1 })
  })

  it('includes all venue licences when no venueLicenceType filter is set', async () => {
    listVenueLicences.mockResolvedValue({
      items: [
        {
          ...ITEM,
          id: 'vl-on',
          venueId: 'v1',
          licenceType: 'ON-LICENCE',
          licenceNumber: 'ON-1',
          licenseeName: null,
          premisesName: null,
          premisesAddress: null,
        },
        {
          ...ITEM,
          id: 'vl-off',
          venueId: 'v1',
          licenceType: 'OFF-LICENCE',
          licenceNumber: 'OFF-1',
          licenseeName: null,
          premisesName: null,
          premisesAddress: null,
        },
      ],
      summary: { total: 2, expired: 2, expiresToday: 0, expiring: 0, valid: 0, noExpiry: 0, needsAttention: 2 },
    })
    await GET(req('venueId=v1'))
    const model = generateLicenceReportPdf.mock.calls[0][0]
    expect(model.venueLicences).toHaveLength(2)
  })

  it('ignores an unknown venueLicenceType value instead of inventing a filter', async () => {
    await GET(req('venueId=v1&venueLicenceType=NOT-A-TYPE'))
    const model = generateLicenceReportPdf.mock.calls[0][0]
    expect(model.filtersLabel).not.toContain('VENUE LICENCE')
    expect(listVenueLicences).toHaveBeenCalled()
  })
})
