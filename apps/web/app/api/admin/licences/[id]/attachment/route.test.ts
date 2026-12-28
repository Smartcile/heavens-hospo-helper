import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  saveLicenceAttachment,
  removeLicenceAttachment,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  saveLicenceAttachment: vi.fn(),
  removeLicenceAttachment: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/licences.server', () => ({ saveLicenceAttachment, removeLicenceAttachment }))

import { DELETE, POST } from './route'
import { LICENCE_PDF_MAX_BYTES } from '@/lib/licences'

const params = { params: { id: 'l1' } }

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
  saveLicenceAttachment.mockResolvedValue({ ok: true, filePath: 'licences/v1/l1/x.pdf', fileName: 'cert.pdf' })
  removeLicenceAttachment.mockResolvedValue({ ok: true })
})

describe('POST /api/admin/licences/[id]/attachment', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(reqWith(formWith(new File(['x'], 'cert.pdf', { type: 'application/pdf' }))), params)
    expect(res.status).toBe(401)
  })

  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(reqWith(formWith(new File(['x'], 'cert.pdf', { type: 'application/pdf' }))), params)
    expect(res.status).toBe(403)
    expect(saveLicenceAttachment).not.toHaveBeenCalled()
  })

  it('rejects a missing file', async () => {
    expect((await POST(reqWith(new FormData()), params)).status).toBe(400)
  })

  it('rejects a non-PDF file', async () => {
    const res = await POST(reqWith(formWith(new File(['x'], 'cert.png', { type: 'image/png' }))), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('PDF')
    expect(saveLicenceAttachment).not.toHaveBeenCalled()
  })

  it('rejects an oversized PDF', async () => {
    const file = new File(['x'], 'cert.pdf', { type: 'application/pdf' })
    Object.defineProperty(file, 'size', { value: LICENCE_PDF_MAX_BYTES + 1 })
    const res = await POST(reqWith(formWith(file)), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('TOO LARGE')
  })

  it('rejects an oversized PDF before buffering the body', async () => {
    const file = new File(['x'], 'cert.pdf', { type: 'application/pdf' })
    Object.defineProperty(file, 'size', { value: LICENCE_PDF_MAX_BYTES + 1 })
    const readBody = vi.fn(async () => new ArrayBuffer(0))
    Object.defineProperty(file, 'arrayBuffer', { value: readBody })

    const res = await POST(reqWith(formWith(file)), params)

    expect(res.status).toBe(400)
    expect(readBody).not.toHaveBeenCalled()
    expect(saveLicenceAttachment).not.toHaveBeenCalled()
  })

  it('stores the PDF at the scoped venue', async () => {
    const res = await POST(reqWith(formWith(new File(['%PDF-1.4'], 'cert.pdf', { type: 'application/pdf' }))), params)
    expect(res.status).toBe(201)
    expect(saveLicenceAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'l1',
        venueId: 'v1',
        file: expect.objectContaining({ name: 'cert.pdf', type: 'application/pdf' }),
      }),
    )
    expect(await res.json()).toEqual({ filePath: 'licences/v1/l1/x.pdf', fileName: 'cert.pdf' })
  })

  it('passes a 404 through', async () => {
    saveLicenceAttachment.mockResolvedValue({ ok: false, status: 404, error: 'LICENCE NOT FOUND' })
    expect((await POST(reqWith(formWith(new File(['x'], 'cert.pdf', { type: 'application/pdf' }))), params)).status).toBe(404)
  })
})

describe('DELETE /api/admin/licences/[id]/attachment', () => {
  it('requires the edit grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await DELETE(
      { nextUrl: { searchParams: new URLSearchParams() } } as unknown as NextRequest,
      params,
    )
    expect(res.status).toBe(403)
  })

  it('clears the reference at the scoped venue', async () => {
    const res = await DELETE(
      { nextUrl: { searchParams: new URLSearchParams('venueId=v1') } } as unknown as NextRequest,
      params,
    )
    expect(res.status).toBe(200)
    expect(removeLicenceAttachment).toHaveBeenCalledWith({ id: 'l1', venueId: 'v1' })
  })
})
