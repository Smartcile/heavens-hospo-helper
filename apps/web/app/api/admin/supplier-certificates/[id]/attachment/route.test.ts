import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  saveSupplierCertificateAttachment,
  removeSupplierCertificateAttachment,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  saveSupplierCertificateAttachment: vi.fn(),
  removeSupplierCertificateAttachment: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/supplier-certificates.server', () => ({
  saveSupplierCertificateAttachment,
  removeSupplierCertificateAttachment,
}))

import { DELETE, POST } from './route'
import { CERTIFICATE_FILE_MAX_BYTES } from '@/lib/supplier-certificates'

const params = { params: { id: 'c1' } }

function reqWith(form: FormData): NextRequest {
  return { formData: async () => form, nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest
}

function formWith(file: File): FormData {
  const form = new FormData()
  form.append('file', file)
  return form
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  saveSupplierCertificateAttachment.mockResolvedValue({
    ok: true,
    filePath: 'supplier-certificates/v1/c1/x.pdf',
    fileName: 'cert.pdf',
  })
  removeSupplierCertificateAttachment.mockResolvedValue({ ok: true })
})

describe('POST /api/admin/supplier-certificates/[id]/attachment', () => {
  it('requires session, edit grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(reqWith(formWith(new File(['x'], 'cert.pdf', { type: 'application/pdf' }))), params)).status).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await POST(reqWith(formWith(new File(['x'], 'cert.pdf', { type: 'application/pdf' }))), params)).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')
    guardAccess.mockResolvedValue(null)
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await POST(reqWith(formWith(new File(['x'], 'cert.pdf', { type: 'application/pdf' }))), params)).status).toBe(403)
  })

  it('rejects a missing file and disallowed file types', async () => {
    expect((await POST(reqWith(new FormData()), params)).status).toBe(400)
    const res = await POST(reqWith(formWith(new File(['x'], 'cert.txt', { type: 'text/plain' }))), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('PDF, JPG, PNG OR WEBP')
    expect(saveSupplierCertificateAttachment).not.toHaveBeenCalled()
  })

  it('rejects an oversized file before buffering the body', async () => {
    const file = new File(['x'], 'cert.pdf', { type: 'application/pdf' })
    Object.defineProperty(file, 'size', { value: CERTIFICATE_FILE_MAX_BYTES + 1 })
    const readBody = vi.fn(async () => new ArrayBuffer(0))
    Object.defineProperty(file, 'arrayBuffer', { value: readBody })
    const res = await POST(reqWith(formWith(file)), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('TOO LARGE')
    expect(readBody).not.toHaveBeenCalled()
    expect(saveSupplierCertificateAttachment).not.toHaveBeenCalled()
  })

  it('stores a PDF or image at the scoped venue', async () => {
    const pdfRes = await POST(reqWith(formWith(new File(['%PDF-1.4'], 'cert.pdf', { type: 'application/pdf' }))), params)
    expect(pdfRes.status).toBe(201)
    expect(saveSupplierCertificateAttachment).toHaveBeenCalledWith(expect.objectContaining({
      id: 'c1',
      venueId: 'v1',
      file: expect.objectContaining({ name: 'cert.pdf', type: 'application/pdf' }),
    }))
    expect(await pdfRes.json()).toEqual({ fileName: 'cert.pdf' })
    const pngRes = await POST(reqWith(formWith(new File(['x'], 'cert.png', { type: 'image/png' }))), params)
    expect(pngRes.status).toBe(201)
  })

  it('passes through a 404 (wrong venue / missing certificate)', async () => {
    saveSupplierCertificateAttachment.mockResolvedValue({ ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' })
    expect((await POST(reqWith(formWith(new File(['x'], 'cert.pdf', { type: 'application/pdf' }))), params)).status).toBe(404)
  })
})

describe('DELETE /api/admin/supplier-certificates/[id]/attachment', () => {
  it('requires the edit grant and clears the reference at the scoped venue', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE({ nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest, params)).status).toBe(403)
    guardAccess.mockResolvedValue(null)
    const res = await DELETE({ nextUrl: { searchParams: new URLSearchParams('venueId=v1') } } as unknown as NextRequest, params)
    expect(res.status).toBe(200)
    expect(removeSupplierCertificateAttachment).toHaveBeenCalledWith({ id: 'c1', venueId: 'v1' })
    removeSupplierCertificateAttachment.mockResolvedValue({ ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' })
    expect((await DELETE({ nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest, params)).status).toBe(404)
  })
})
