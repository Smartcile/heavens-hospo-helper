import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  venueFindUnique: vi.fn(),
  renderPrintSheetPdf: vi.fn(),
  loadPrintImage: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({
  prisma: { venue: { findUnique: mocks.venueFindUnique } },
}))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/print-a5', () => ({ renderPrintSheetPdf: mocks.renderPrintSheetPdf }))
vi.mock('@/lib/print-media.server', () => ({ loadPrintImage: mocks.loadPrintImage }))

import { POST } from './route'

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

function request(body: unknown, query = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/print-profiles/preview${query}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

const VENUE = {
  name: 'HARBOUR BAR',
  address: '1 WHARF ST',
  brandName: 'HARBOUR',
  brandPhone: '09 555 0000',
  brandEmail: 'hello@harbour.nz',
  brandWebsite: 'harbour.nz',
  brandLogoFile: 'print-logo.png',
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.venueFindUnique.mockResolvedValue(VENUE)
  mocks.renderPrintSheetPdf.mockResolvedValue(Buffer.from('%PDF-1.4 PREVIEW'))
})

describe('POST /api/admin/print-profiles/preview', () => {
  it('requires a session and the view grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(request({ name: 'A5' }))).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(request({ name: 'A5' }))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.giftcards.view')
    expect(mocks.renderPrintSheetPdf).not.toHaveBeenCalled()
  })

  it('refuses ALL VENUES with 400 VENUE_REQUIRED', async () => {
    const res = await POST(request({ name: 'A5' }, '', 'admin-active-venue=all'))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
  })

  it.each([
    [{ name: 'A5', blocks: [{ type: 'VIDEO' }] }, 'UNKNOWN BLOCK TYPE'],
    [{ name: 'A5', blocks: [{ type: 'FIELD', key: 'missing' }] }, 'UNKNOWN FIELD KEY'],
    [{ name: 'A5', stubRatio: 0.99 }, 'STUB RATIO MUST BE BETWEEN'],
    [{ name: 'A5', blocks: [{ type: 'TEXT', text: '{{secret}}' }] }, 'UNKNOWN TOKEN'],
  ])('rejects invalid draft payload %j with 422', async (body, expected) => {
    const res = await POST(request(body, '?venueId=v1'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain(expected)
    expect(mocks.renderPrintSheetPdf).not.toHaveBeenCalled()
  })

  it('renders a draft profile with sample card data and venue branding', async () => {
    const res = await POST(
      request(
        {
          paper: 'A5',
          orientation: 'LANDSCAPE',
          marginMm: 8,
          stubRatio: 0.25,
          stubSide: 'RIGHT',
          remainderKind: 'ADVERT',
          blocks: [{ type: 'TEXT', text: 'Winter {{brand.name}}' }],
        },
        '?venueId=v1',
      ),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Content-Disposition')).toContain('inline')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('%PDF-1.4 PREVIEW')
    expect(mocks.venueFindUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: expect.objectContaining({ brandName: true, brandLogoFile: true, name: true }),
    })
    expect(mocks.renderPrintSheetPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({
          paper: 'A5',
          stubRatio: 0.25,
          stubSide: 'RIGHT',
          blocks: [expect.objectContaining({ type: 'TEXT', text: 'Winter {{brand.name}}' })],
        }),
        venue: VENUE,
        card: expect.objectContaining({ number: '20260001', amount: 100 }),
        loadImage: mocks.loadPrintImage,
      }),
    )
  })

  it('uses the active-venue cookie scope', async () => {
    await POST(request({ name: 'V2' }, '', 'admin-active-venue=v2'))
    expect(mocks.venueFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'v2' } }),
    )
  })
})
