import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  savePrintMediaUpload: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/print-media.server', () => ({ savePrintMediaUpload: mocks.savePrintMediaUpload }))

import { POST } from './route'

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function makeRequest(file?: { name: string; type: string; bytes?: number[] }, query = '', cookie?: string) {
  const form = new FormData()
  if (file) {
    const bytes = file.bytes ?? [137, 80, 78, 71]
    const ab = new ArrayBuffer(bytes.length)
    new Uint8Array(ab).set(bytes)
    const blob = new Blob([ab], { type: file.type })
    form.append('file', blob, file.name)
  }
  return new NextRequest(`http://localhost/api/admin/print-media${query}`, {
    method: 'POST',
    headers: cookie ? { cookie } : undefined,
    body: form,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.savePrintMediaUpload.mockResolvedValue({
    ok: true,
    file: 'print-logo.png',
    url: '/api/upload/print-logo.png',
  })
})

describe('POST /api/admin/print-media', () => {
  it('requires a session and the issue grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(makeRequest({ name: 'logo.png', type: 'image/png' }))).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(makeRequest({ name: 'logo.png', type: 'image/png' }))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.giftcards.issue')
    expect(mocks.savePrintMediaUpload).not.toHaveBeenCalled()
  })

  it('refuses ALL VENUES with 400 VENUE_REQUIRED', async () => {
    const res = await POST(makeRequest({ name: 'logo.png', type: 'image/png' }, '', 'admin-active-venue=all'))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
  })

  it('rejects a missing file, SVG mime and >10MB uploads before saving', async () => {
    expect((await POST(makeRequest(undefined))).status).toBe(400)

    const svg = await POST(makeRequest({ name: 'logo.svg', type: 'image/svg+xml' }))
    expect(svg.status).toBe(422)
    expect((await svg.json()).error).toContain('ONLY PNG, JPEG OR WEBP')

    const bytes = new Array(10 * 1024 * 1024 + 1).fill(0)
    const big = await POST(makeRequest({ name: 'big.png', type: 'image/png', bytes }))
    expect(big.status).toBe(413)
    expect(mocks.savePrintMediaUpload).not.toHaveBeenCalled()
  })

  it('saves a raster upload and returns its filename + url', async () => {
    const res = await POST(makeRequest({ name: 'logo.png', type: 'image/png' }, '?venueId=v1'))
    expect(res.status).toBe(201)
    expect(await res.json()).toEqual({
      file: 'print-logo.png',
      url: '/api/upload/print-logo.png',
    })
    expect(mocks.savePrintMediaUpload).toHaveBeenCalledTimes(1)
  })

  it('passes helper errors through with their status', async () => {
    mocks.savePrintMediaUpload.mockResolvedValueOnce({ ok: false, status: 422, error: 'IMAGE COULD NOT BE READ' })
    const res = await POST(makeRequest({ name: 'fake.png', type: 'image/png' }))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toBe('IMAGE COULD NOT BE READ')
  })
})
