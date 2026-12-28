import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  canAccessAtVenue,
  resolveScopedVenueId,
  loadFoodSafetyReport,
  prisma,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  loadFoodSafetyReport: vi.fn(),
  prisma: { venue: { findUnique: vi.fn() } },
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccessAtVenue }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/food-safety-report.server', () => ({ loadFoodSafetyReport }))

import { GET } from './route'

const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

const MODEL = {
  venueName: 'AKARANA EATERY',
  timezone: 'Pacific/Auckland',
  title: 'FOOD SAFETY INSPECTION REPORT',
  scope: 'full',
  from: '2026-12-01',
  to: '2026-12-15',
  generatedAt: '2026-12-15T00:00:00.000Z',
  includeSuppliers: true,
  recordCount: 1,
  sections: [
    {
      key: 'category_TEMPERATURES',
      title: 'TEMPERATURES',
      kind: 'records',
      rows: [
        {
          id: 'r1',
          date: '2026-12-10',
          time: '08:00',
          type: 'FRIDGE_TEMP',
          typeLabel: 'FRIDGE / CHILLER TEMPERATURE CHECK',
          title: 'FRIDGE CHECK',
          summary: 'FRIDGE 1 · 3°C',
          result: 'PASS',
          recordedBy: 'JANE',
          details: [],
          methodName: null,
          isProof: false,
          notes: null,
          failed: false,
          needsAttention: false,
        },
      ],
    },
  ],
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  canAccessAtVenue.mockResolvedValue(true)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'UTC' })
  loadFoodSafetyReport.mockResolvedValue(MODEL)
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /api/admin/food-safety/report/export', () => {
  it('requires session, records view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req('format=csv'))).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req('format=csv'))).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'compliance.records.view')
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req('format=csv&venueId=v2'))).status).toBe(403)
  })

  it('rejects missing/bad formats and unknown scopes/category/type', async () => {
    expect((await GET(req(''))).status).toBe(400)
    expect((await GET(req('format=xml'))).status).toBe(400)
    expect((await GET(req('format=csv&scope=bogus'))).status).toBe(400)
    expect((await GET(req('format=csv&scope=category'))).status).toBe(400)
    expect((await GET(req('format=csv&scope=category&category=BOGUS'))).status).toBe(400)
    expect((await GET(req('format=json&scope=type'))).status).toBe(400)
    expect((await GET(req('format=json&scope=type&type=BOGUS'))).status).toBe(400)
    expect(loadFoodSafetyReport).not.toHaveBeenCalled()
  })

  it('rejects invalid and oversized date ranges', async () => {
    expect((await GET(req('format=csv&from=2026-13-01&to=2026-12-15'))).status).toBe(400)
    expect((await GET(req('format=csv&from=2026-12-20&to=2026-12-10'))).status).toBe(400)
    expect((await GET(req('format=csv&from=2025-01-01&to=2026-12-15'))).status).toBe(400)
    expect((await GET(req('format=json&from=2024-01-01&to=2026-12-15'))).status).toBe(400)
    expect(loadFoodSafetyReport).not.toHaveBeenCalled()
  })

  it('defaults to the last 90 venue-local days and returns a UTF-8 BOM CSV download', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-15T00:00:00.000Z'))
    const expectedFrom = new Date(Date.parse('2026-12-15T00:00:00Z') - 89 * 86_400_000).toISOString().slice(0, 10)
    const res = await GET(req('format=csv&venueId=v1'))
    expect(res.status).toBe(200)
    expect(loadFoodSafetyReport).toHaveBeenCalledWith(expect.objectContaining({
      venueId: 'v1',
      scope: 'full',
      from: expectedFrom,
      to: '2026-12-15',
      category: null,
      type: null,
      includeSuppliers: true,
    }))
    expect(res.headers.get('Content-Type')).toBe('text/csv; charset=utf-8')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('Content-Disposition')).toBe(
      `attachment; filename="food-safety-report-${expectedFrom}-to-2026-12-15.csv"`,
    )
    const bytes = new Uint8Array(await res.arrayBuffer())
    expect([bytes[0], bytes[1], bytes[2]]).toEqual([0xef, 0xbb, 0xbf])
    const text = new TextDecoder().decode(bytes)
    expect(text).toContain('Date,Time,Type,Type label,Category')
    expect(text).toContain('FRIDGE 1 · 3°C')
  })

  it('returns a pretty-printed JSON download without a BOM', async () => {
    const res = await GET(req('format=json&scope=full&from=2026-12-01&to=2026-12-15'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('Content-Disposition')).toBe(
      'attachment; filename="food-safety-report-2026-12-01-to-2026-12-15.json"',
    )
    const text = await res.text()
    expect(text.charCodeAt(0)).not.toBe(0xfeff) // no BOM
    expect(text.startsWith('{')).toBe(true)
    expect(text).toContain('\n  "venueName": "AKARANA EATERY"')
    expect(JSON.parse(text)).toEqual(MODEL)

    const upper = await GET(req('format=JSON&scope=full&from=2026-12-01&to=2026-12-15'))
    expect(upper.status).toBe(200)
  })

  it('passes category/type scopes, explicit dates and names the file per scope', async () => {
    const cat = await GET(req('format=csv&scope=category&category=TEMPERATURES&from=2026-12-01&to=2026-12-15'))
    expect(cat.status).toBe(200)
    expect(loadFoodSafetyReport).toHaveBeenCalledWith(expect.objectContaining({
      scope: 'category',
      category: 'TEMPERATURES',
      type: null,
      from: '2026-12-01',
      to: '2026-12-15',
    }))
    expect(cat.headers.get('Content-Disposition')).toBe(
      'attachment; filename="food-safety-report-category-temperatures-2026-12-01-to-2026-12-15.csv"',
    )

    const type = await GET(req('format=json&scope=type&type=FRIDGE_TEMP&from=2026-12-01&to=2026-12-15'))
    expect(type.status).toBe(200)
    expect(loadFoodSafetyReport).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: 'type',
      category: null,
      type: 'FRIDGE_TEMP',
    }))
    expect(type.headers.get('Content-Disposition')).toBe(
      'attachment; filename="food-safety-report-type-fridge-temp-2026-12-01-to-2026-12-15.json"',
    )

    // No inline support: always an attachment.
    const inline = await GET(req('format=csv&scope=full&from=2026-12-01&to=2026-12-15&inline=1'))
    expect(inline.headers.get('Content-Disposition')).toBe(
      'attachment; filename="food-safety-report-2026-12-01-to-2026-12-15.csv"',
    )
  })

  it('redacts supplier data when the caller lacks ops.inventory.view at the venue', async () => {
    canAccessAtVenue.mockResolvedValue(false)
    await GET(req('format=json&scope=full&from=2026-12-01&to=2026-12-15'))
    expect(canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), 'v1', 'ops.inventory.view')
    expect(loadFoodSafetyReport).toHaveBeenCalledWith(expect.objectContaining({ includeSuppliers: false }))
    canAccessAtVenue.mockResolvedValue(true)
    await GET(req('format=csv&scope=suppliers&from=2026-12-01&to=2026-12-15'))
    expect(loadFoodSafetyReport).toHaveBeenLastCalledWith(expect.objectContaining({
      scope: 'suppliers',
      includeSuppliers: true,
    }))
  })
})
