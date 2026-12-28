import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, supplierCertificateFileForDownload, readFile } =
  vi.hoisted(() => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    supplierCertificateFileForDownload: vi.fn(),
    readFile: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/supplier-certificates.server', () => ({ supplierCertificateFileForDownload }))
vi.mock('node:fs/promises', () => ({ readFile }))

import { GET } from './route'

const params = { params: { id: 'c1' } }
const req = (qs = '') => ({ nextUrl: { searchParams: new URLSearchParams(qs) } } as unknown as NextRequest)

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  supplierCertificateFileForDownload.mockResolvedValue({
    ok: true,
    absolutePath: '/app/uploads/supplier-certificates/v1/c1/cert.pdf',
    fileName: 'cert.pdf',
    contentType: 'application/pdf',
  })
  readFile.mockResolvedValue(Buffer.from('%PDF-1.4'))
})

describe('GET /api/admin/supplier-certificates/[id]/file', () => {
  it('requires session, view grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(req(), params)).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(req(), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(req(), params)).status).toBe(403)
  })

  it('404s a certificate outside the scoped venue', async () => {
    supplierCertificateFileForDownload.mockResolvedValue({ ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' })
    expect((await GET(req('venueId=v1'), params)).status).toBe(404)
  })

  it('streams a private, uncached PDF as a download by default', async () => {
    const res = await GET(req('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(supplierCertificateFileForDownload).toHaveBeenCalledWith({ id: 'c1', venueId: 'v1' })
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
    expect(res.headers.get('Content-Disposition')).toBe('attachment; filename="cert.pdf"')
  })

  it('serves images with their stored content type inline when inline=1', async () => {
    supplierCertificateFileForDownload.mockResolvedValue({
      ok: true,
      absolutePath: '/app/uploads/supplier-certificates/v1/c1/cert.png',
      fileName: 'cert.png',
      contentType: 'image/png',
    })
    const res = await GET(req('venueId=v1&inline=1'), params)
    expect(res.headers.get('Content-Type')).toBe('image/png')
    expect(res.headers.get('Content-Disposition')).toBe('inline; filename="cert.png"')
    expect(res.headers.get('Cache-Control')).toBe('private, no-store')
  })

  it('404s when the file is missing on disk or no file is stored', async () => {
    readFile.mockRejectedValue(new Error('ENOENT'))
    expect((await GET(req('venueId=v1'), params)).status).toBe(404)
    readFile.mockResolvedValue(Buffer.from('x'))
    supplierCertificateFileForDownload.mockResolvedValue({ ok: false, status: 404, error: 'NO CERTIFICATE STORED' })
    expect((await GET(req('venueId=v1'), params)).status).toBe(404)
  })
})
