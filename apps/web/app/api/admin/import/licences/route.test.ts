import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  requireScopedVenueId,
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  requireScopedVenueId: vi.fn(),
  staffShareSourceVenueIds: vi.fn(),
  staffVenueAccessWhere: vi.fn(),
  prisma: {
    $transaction: vi.fn(),
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    licenceType: { findMany: vi.fn() },
    staffLicence: { findMany: vi.fn(), create: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, requireScopedVenueId }))
vi.mock('@/lib/staff-venues.server', () => ({ staffShareSourceVenueIds, staffVenueAccessWhere }))
vi.mock('@hospo-ops/db', () => ({ prisma }))

import { GET, POST } from './route'

const getReq = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)
const postReq = (body: unknown) =>
  ({ json: async () => body, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest)

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } }

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
  staffShareSourceVenueIds.mockResolvedValue([])
  staffVenueAccessWhere.mockReturnValue({})
  prisma.$transaction.mockImplementation(async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma))
  prisma.staff.findMany.mockResolvedValue([{ id: 's1', firstName: 'JANE', lastName: 'DOE' }])
  prisma.licenceType.findMany.mockResolvedValue([
    { id: 't1', name: 'LCQ', requiresExpiry: true, isActive: true },
  ])
  prisma.staffLicence.findMany.mockResolvedValue([])
  prisma.staffLicence.create.mockResolvedValue({ id: 'l-new' })
})

describe('GET /api/admin/import/licences', () => {
  it('requires session, view grant and a strict venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq())).status).toBe(401)
    getServerSession.mockResolvedValue(SESSION)

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(getReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.licences.view')
    guardAccess.mockResolvedValue(null)

    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const missing = await GET(getReq())
    expect(missing.status).toBe(400)
    expect((await missing.json()).code).toBe('VENUE_REQUIRED')

    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(getReq('venueId=v2'))).status).toBe(403)
  })

  it('returns active staff, active types and existing licence keys for the preview', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([
      {
        id: 'l1',
        licenceNumber: 'LCQ-123',
        expiresOn: new Date('2027-01-01T00:00:00.000Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ' },
      },
    ])
    const res = await GET(getReq('venueId=v1'))
    expect(res.status).toBe(200)
    expect(requireScopedVenueId).toHaveBeenCalledWith(SESSION, expect.anything(), 'v1')
    const body = await res.json()
    expect(body.staff).toEqual([{ id: 's1', name: 'JANE DOE' }])
    expect(body.licenceTypes).toEqual([{ id: 't1', name: 'LCQ', requiresExpiry: true, isActive: true }])
    expect(body.licences).toEqual([
      {
        id: 'l1',
        staffName: 'JANE DOE',
        licenceTypeName: 'LCQ',
        licenceNumber: 'LCQ-123',
        expiresOn: '2027-01-01',
      },
    ])
  })
})

describe('POST /api/admin/import/licences', () => {
  it('requires the edit grant and validates the payload', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(postReq({ rows: [] }))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'team.licences.edit')
    guardAccess.mockResolvedValue(null)

    expect((await POST({ json: async () => null } as unknown as NextRequest)).status).toBe(400)
    expect((await POST(postReq({ venueId: 'v1', rows: [] }))).status).toBe(400)
    const tooMany = Array.from({ length: 401 }, () => ({ values: {} }))
    const over = await POST(postReq({ venueId: 'v1', rows: tooMany }))
    expect(over.status).toBe(400)
    expect((await over.json()).error).toContain('MAX 400')
  })

  it('venue-locks a MANAGER and refuses ADMIN on ALL VENUES', async () => {
    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(postReq({ rows: [{ values: {} }] }))).status).toBe(403)

    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const res = await POST(postReq({ rows: [{ values: {} }] }))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('creates rows and stamps the verifier, skipping unknown/duplicate/non-CREATE rows', async () => {
    const res = await POST(
      postReq({
        venueId: 'v1',
        rows: [
          {
            action: 'CREATE',
            values: {
              staffName: 'Jane Doe',
              licenceTypeName: 'LCQ',
              licenceNumber: ' abc-1 ',
              issuedOn: '2026-01-01',
              expiresOn: '2027-01-01',
              notes: 'Renewed',
            },
          },
          { action: 'CREATE', values: { staffName: 'NOBODY', licenceTypeName: 'LCQ', expiresOn: '2027-01-01' } },
          { action: 'CREATE', values: { staffName: 'Jane Doe', licenceTypeName: 'NOPE', expiresOn: '2027-01-01' } },
          { action: 'CREATE', values: { staffName: 'Jane Doe', licenceTypeName: 'LCQ' } },
          {
            action: 'CREATE',
            values: {
              staffName: 'Jane Doe',
              licenceTypeName: 'LCQ',
              licenceNumber: 'abc-1',
              issuedOn: '2026-01-01',
              expiresOn: '2027-01-01',
            },
          },
          {
            action: 'UPDATE',
            values: { staffName: 'Jane Doe', licenceTypeName: 'LCQ', expiresOn: '2027-01-01' },
          },
          { action: 'SKIP', values: {} },
        ],
      }),
    )

    expect(res.status).toBe(201)
    const summary = await res.json()
    expect(summary.created).toBe(1)
    expect(summary.skipped).toBe(6)
    expect(summary.updated).toBe(0)
    expect(prisma.staffLicence.create).toHaveBeenCalledTimes(1)
    expect(prisma.staffLicence.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        staffId: 's1',
        licenceTypeId: 't1',
        licenceNumber: 'abc-1',
        issuedOn: new Date('2026-01-01T00:00:00.000Z'),
        expiresOn: new Date('2027-01-01T00:00:00.000Z'),
        notes: 'Renewed',
        verifiedById: 'u1',
        verifiedAt: expect.any(Date),
      },
    })
    expect(summary.warnings.some((w: string) => w.includes('STAFF "NOBODY" NOT FOUND'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('LICENCE TYPE "NOPE" NOT FOUND'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('REQUIRES AN EXPIRY DATE'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('ALREADY EXISTS'))).toBe(true)
    expect(summary.warnings.some((w: string) => w.includes('IMPORTS ONLY CREATE'))).toBe(true)
  })

  it('skips rows that duplicate an existing licence and treats ambiguous staff as not found', async () => {
    prisma.staff.findMany.mockResolvedValue([
      { id: 's1', firstName: 'JANE', lastName: 'DOE' },
      { id: 's2', firstName: 'Jane', lastName: 'Doe' },
    ])
    prisma.staffLicence.findMany.mockResolvedValue([
      {
        licenceNumber: 'LCQ-1',
        expiresOn: new Date('2027-01-01T00:00:00.000Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ' },
      },
    ])
    const res = await POST(
      postReq({
        venueId: 'v1',
        rows: [
          {
            action: 'CREATE',
            values: {
              staffName: 'Jane Doe',
              licenceTypeName: 'LCQ',
              licenceNumber: 'LCQ-1',
              expiresOn: '2027-01-01',
            },
          },
        ],
      }),
    )
    expect(res.status).toBe(201)
    const summary = await res.json()
    expect(summary.created).toBe(0)
    expect(prisma.staffLicence.create).not.toHaveBeenCalled()
    expect(summary.warnings.join(' ')).toContain('AMBIGUOUS')
  })

  it('skips a duplicate existing licence when staff/type resolve uniquely', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([
      {
        licenceNumber: 'LCQ-1',
        expiresOn: new Date('2027-01-01T00:00:00.000Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ' },
      },
    ])
    const res = await POST(
      postReq({
        venueId: 'v1',
        rows: [
          {
            action: 'CREATE',
            values: {
              staffName: 'Jane Doe',
              licenceTypeName: 'LCQ',
              licenceNumber: 'LCQ-1',
              expiresOn: '2027-01-01',
            },
          },
        ],
      }),
    )
    const summary = await res.json()
    expect(summary.created).toBe(0)
    expect(summary.skipped).toBe(1)
    expect(summary.warnings.join(' ')).toContain('ALREADY EXISTS')
    expect(prisma.staffLicence.create).not.toHaveBeenCalled()
  })

  it('returns 500 and rolls back when the transaction fails', async () => {
    prisma.$transaction.mockRejectedValueOnce(new Error('db down'))
    const res = await POST(
      postReq({
        venueId: 'v1',
        rows: [{ action: 'CREATE', values: { staffName: 'Jane Doe', licenceTypeName: 'LCQ', expiresOn: '2027-01-01' } }],
      }),
    )
    expect(res.status).toBe(500)
    expect((await res.json()).error).toContain('IMPORT FAILED')
  })
})
