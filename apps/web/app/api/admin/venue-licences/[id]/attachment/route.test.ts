import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  getServerSession,
  guardAccess,
  resolveScopedVenueId,
  saveVenueLicenceAttachment,
  removeVenueLicenceAttachment,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  saveVenueLicenceAttachment: vi.fn(),
  removeVenueLicenceAttachment: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/venue-licences.server', () => ({
  saveVenueLicenceAttachment,
  removeVenueLicenceAttachment,
}))

import { DELETE, POST } from './route'
import { LICENCE_PDF_MAX_BYTES } from '@/lib/venue-licences'

const params = { params: { id: 'vl1' } }

function reqWith(form: FormData): NextRequest {
  return {
    formData: async () => form,
    nextUrl: { searchParams: new URLSearchParams() },
  } as unknown as NextRequest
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
  saveVenueLicenceAttachment.mockResolvedValue({
    ok: true,
    filePath: 'venue-licences/v1/vl1/x.pdf',
    fileName: 'licence.pdf',
  })
  removeVenueLicenceAttachment.mockResolvedValue({ ok: true })
})

describe('POST /api/admin/venue-licences/[id]/attachment', () => {
  it('requires a session and the edit grant', async () => {
    getServerSession.mockResolvedValue(null)
    expect(
      (
        await POST(
          reqWith(formWith(new File(['x'], 'licence.pdf', { type: 'application/pdf' }))),
          params,
        )
      ).status,
    ).toBe(401)
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })

    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect(
      (
        await POST(
          reqWith(formWith(new File(['x'], 'licence.pdf', { type: 'application/pdf' }))),
          params,
        )
      ).status,
    ).toBe(403)
    expect(saveVenueLicenceAttachment).not.toHaveBeenCalled()
  })

  it('rejects a missing file', async () => {
    expect((await POST(reqWith(new FormData()), params)).status).toBe(400)
  })

  it('rejects a non-PDF file', async () => {
    const res = await POST(
      reqWith(formWith(new File(['x'], 'licence.png', { type: 'image/png' }))),
      params,
    )
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('PDF')
    expect(saveVenueLicenceAttachment).not.toHaveBeenCalled()
  })

  it('rejects an oversized PDF before buffering the body', async () => {
    const file = new File(['x'], 'licence.pdf', { type: 'application/pdf' })
    Object.defineProperty(file, 'size', { value: LICENCE_PDF_MAX_BYTES + 1 })
    const readBody = vi.fn(async () => new ArrayBuffer(0))
    Object.defineProperty(file, 'arrayBuffer', { value: readBody })

    const res = await POST(reqWith(formWith(file)), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toContain('TOO LARGE')
    expect(readBody).not.toHaveBeenCalled()
    expect(saveVenueLicenceAttachment).not.toHaveBeenCalled()
  })

  it('stores the PDF at the scoped venue', async () => {
    const res = await POST(
      reqWith(formWith(new File(['%PDF-1.4'], 'licence.pdf', { type: 'application/pdf' }))),
      params,
    )
    expect(res.status).toBe(201)
    expect(saveVenueLicenceAttachment).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'vl1',
        venueId: 'v1',
        file: expect.objectContaining({ name: 'licence.pdf', type: 'application/pdf' }),
      }),
    )
    expect(await res.json()).toEqual({
      filePath: 'venue-licences/v1/vl1/x.pdf',
      fileName: 'licence.pdf',
    })
  })

  it('passes a 404 (cross-venue) through', async () => {
    saveVenueLicenceAttachment.mockResolvedValue({
      ok: false,
      status: 404,
      error: 'VENUE LICENCE NOT FOUND',
    })
    expect(
      (
        await POST(
          reqWith(formWith(new File(['x'], 'licence.pdf', { type: 'application/pdf' }))),
          params,
        )
      ).status,
    ).toBe(404)
  })
})

describe('DELETE /api/admin/venue-licences/[id]/attachment', () => {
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
    expect(removeVenueLicenceAttachment).toHaveBeenCalledWith({ id: 'vl1', venueId: 'v1' })
  })
})
