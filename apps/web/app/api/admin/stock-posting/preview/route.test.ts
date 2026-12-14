import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'

const { prisma, getServerSession, guardAccess, resolveScopedVenueId, orderPreview, stocktakePreview, posPreview } =
  vi.hoisted(() => ({
    prisma: { venue: { findUnique: vi.fn() } },
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    orderPreview: vi.fn(),
    stocktakePreview: vi.fn(),
    posPreview: vi.fn(),
  }))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/stock-posting.server', () => ({
  previewOrderPosting: orderPreview,
  previewStocktakePosting: stocktakePreview,
  previewSwiftPosSalesPosting: posPreview,
}))

import * as route from './route'
import { GET } from './route'

const PREVIEW = {
  source: 'ORDER',
  venueId: 'v1',
  postingKey: 'stock:v1:ORDER:DAY:2026-12-15',
  readOnly: true,
  context: { date: '2026-12-15' },
  totals: { lines: 0, items: 0, negative: 0 },
  lines: [],
  warnings: [],
}

function request(query: string) {
  return new NextRequest(`http://localhost/api/admin/stock-posting/preview${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  prisma.venue.findUnique.mockResolvedValue({ id: 'v1', timezone: 'Pacific/Auckland' })
  orderPreview.mockResolvedValue({ ok: true, preview: PREVIEW })
  stocktakePreview.mockResolvedValue({ ok: true, preview: { ...PREVIEW, source: 'STOCKTAKE' } })
  posPreview.mockResolvedValue({ ok: true, preview: { ...PREVIEW, source: 'SWIFTPOS_SALES' } })
})

describe('GET /api/admin/stock-posting/preview', () => {
  it('is session-gated', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await GET(request('?source=ORDER&date=2026-12-15'))
    expect(res.status).toBe(401)
  })

  it('is permission-gated on the inventory view grant', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(request('?source=ORDER&date=2026-12-15'))
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.view')
  })

  it('refuses a venue the session cannot access', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    const res = await GET(request('?source=ORDER&date=2026-12-15'))
    expect(res.status).toBe(403)
  })

  it('404s when the venue row is gone', async () => {
    prisma.venue.findUnique.mockResolvedValue(null)
    const res = await GET(request('?source=ORDER&date=2026-12-15'))
    expect(res.status).toBe(404)
  })

  it('rejects an unknown source', async () => {
    const res = await GET(request('?source=NOPE'))
    expect(res.status).toBe(400)
  })

  it('rejects a malformed order date', async () => {
    const res = await GET(request('?source=ORDER&date=15-12-2026'))
    expect(res.status).toBe(400)
    expect(orderPreview).not.toHaveBeenCalled()
  })

  it('rejects an impossible order date', async () => {
    const res = await GET(request('?source=ORDER&date=2026-13-40'))
    expect(res.status).toBe(400)
    expect(orderPreview).not.toHaveBeenCalled()
  })

  it('previews an order day and marks the response no-store', async () => {
    const res = await GET(request('?source=ORDER&date=2026-12-15'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
    expect(orderPreview).toHaveBeenCalledWith({ venueId: 'v1', date: '2026-12-15' })
    expect(await res.json()).toEqual(PREVIEW)
  })

  it('defaults the date to the venue-local today', async () => {
    const res = await GET(request('?source=ORDER'))
    expect(res.status).toBe(200)
    const expected = formatDateKey(getTodayDate('Pacific/Auckland'))
    expect(orderPreview).toHaveBeenCalledWith({ venueId: 'v1', date: expected })
  })

  it('rejects a backwards SwiftPOS range', async () => {
    const res = await GET(request('?source=SWIFTPOS_SALES&from=2026-12-10&to=2026-12-01'))
    expect(res.status).toBe(400)
    expect(posPreview).not.toHaveBeenCalled()
  })

  it('previews a SwiftPOS range, defaulting `to` to `from`', async () => {
    const res = await GET(request('?source=SWIFTPOS_SALES&from=2026-12-01'))
    expect(res.status).toBe(200)
    expect(posPreview).toHaveBeenCalledWith({ venueId: 'v1', from: '2026-12-01', to: '2026-12-01' })
  })

  it('requires a recordId for a stocktake preview', async () => {
    const res = await GET(request('?source=STOCKTAKE'))
    expect(res.status).toBe(400)
    expect(stocktakePreview).not.toHaveBeenCalled()
  })

  it('previews a completed stocktake', async () => {
    const res = await GET(request('?source=STOCKTAKE&recordId=s1'))
    expect(res.status).toBe(200)
    expect(stocktakePreview).toHaveBeenCalledWith({ venueId: 'v1', recordId: 's1' })
  })

  it('passes a domain failure (e.g. an unfinished count) straight through', async () => {
    stocktakePreview.mockResolvedValue({
      ok: false,
      status: 409,
      body: { error: 'FINISH THE COUNT BEFORE PREVIEWING THE POSTING' },
    })
    const res = await GET(request('?source=STOCKTAKE&recordId=s1'))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ error: 'FINISH THE COUNT BEFORE PREVIEWING THE POSTING' })
  })

  it('answers 422 for a source with no preview (receipt / waste / manual / reversal)', async () => {
    for (const source of ['RECEIPT', 'WASTE', 'MANUAL', 'REVERSAL']) {
      const res = await GET(request(`?source=${source}`))
      expect(res.status).toBe(422)
    }
  })

  it('exposes no write method — the preview can never post stock', () => {
    expect(route).not.toHaveProperty('POST')
    expect(route).not.toHaveProperty('PUT')
    expect(route).not.toHaveProperty('PATCH')
    expect(route).not.toHaveProperty('DELETE')
  })
})
