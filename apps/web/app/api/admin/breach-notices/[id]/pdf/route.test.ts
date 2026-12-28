import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, prisma, build, pdfRow, filename } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  prisma: { breachNotice: { findFirst: vi.fn() } },
  build: vi.fn(),
  pdfRow: vi.fn((row: unknown) => row),
  filename: vi.fn(() => 'BREACH NOTICE - ABC123 - 2026-11-01.pdf'),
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
vi.mock('@/lib/breach-notice-pdf', () => ({ breachNoticePdfFilename: filename }))
vi.mock('@/lib/breach-notice-pdf.server', () => ({ breachNoticePdfRow: pdfRow, buildBreachNoticePdfBuffer: build }))

import { GET } from './route'

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.breachNotice.findFirst.mockResolvedValue({
    id: 'n1',
    numberplate: 'ABC123',
    breachDate: new Date('2026-11-01T00:00:00Z'),
    venue: { name: 'DEMO' },
    submittedBy: { firstName: 'Alex', lastName: 'Smith' },
    reviewedBy: null,
  })
  build.mockResolvedValue(new ArrayBuffer(8))
})

describe('GET /api/admin/breach-notices/[id]/pdf', () => {
  it('serves an attachment by default', async () => {
    const res = await GET(
      new NextRequest('http://localhost/api/admin/breach-notices/n1/pdf?venueId=v1'),
      { params: { id: 'n1' } },
    )
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Content-Disposition')).toContain('attachment;')
  })

  it('serves inline for the in-app viewer', async () => {
    const res = await GET(
      new NextRequest('http://localhost/api/admin/breach-notices/n1/pdf?inline=1&venueId=v1'),
      { params: { id: 'n1' } },
    )
    expect(res.headers.get('Content-Disposition')).toContain('inline;')
    expect(build).toHaveBeenCalled()
  })
})
