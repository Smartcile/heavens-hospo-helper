import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    giftCard: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    printProfile: { findFirst: vi.fn() },
    venue: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  renderPrintSheetPdf: vi.fn(),
  loadPrintImage: vi.fn(),
  issueGiftCardPdf: vi.fn(),
  logGiftCardEvent: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/print-a5', () => ({ renderPrintSheetPdf: mocks.renderPrintSheetPdf }))
vi.mock('@/lib/print-media.server', () => ({ loadPrintImage: mocks.loadPrintImage }))
vi.mock('@/lib/gift-card-issue', () => ({ issueGiftCardPdf: mocks.issueGiftCardPdf }))
vi.mock('@/lib/gift-card-history', () => ({ logGiftCardEvent: mocks.logGiftCardEvent }))

import { GET } from './route'

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const params = { params: { id: 'c1' } }

function makeCard(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    number: '20260001',
    amount: 80,
    redeemedAmount: 25,
    customerName: 'SAM SMITH',
    customerEmail: 'sam@example.com',
    message: 'HAPPY BIRTHDAY',
    status: 'ISSUED',
    pdfPath: '/uploads/gift-cards/Gift Card - 20260001.pdf',
    notes: null,
    issuedAt: new Date('2026-09-01T00:00:00Z'),
    sentAt: null,
    expiresAt: null,
    createdAt: new Date('2026-08-20T00:00:00Z'),
    updatedAt: new Date('2026-11-25T00:00:00Z'),
    history: [{ at: '2026-09-01T00:00:00Z', type: 'ISSUED', note: 'PDF GENERATED' }],
    deletedAt: null,
    ...overrides,
  }
}

const PROFILE = {
  id: 'p1',
  venueId: 'v1',
  name: 'A5 VOUCHER',
  paper: 'A5',
  orientation: 'LANDSCAPE',
  marginMm: 8,
  stubRatio: 0.3,
  stubSide: 'LEFT',
  remainderKind: 'ADVERT',
  blocks: [{ id: 't1', type: 'TEXT', text: 'Add {{card.number}}', style: 'BODY' }],
  isDefault: true,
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

function request(query = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/gift-cards/c1/print-pdf${query}`, {
    headers: cookie ? { cookie } : undefined,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.giftCard.findFirst.mockResolvedValue(makeCard())
  mocks.prisma.printProfile.findFirst.mockResolvedValue(PROFILE)
  mocks.prisma.venue.findUnique.mockResolvedValue(VENUE)
  mocks.renderPrintSheetPdf.mockResolvedValue(Buffer.from('%PDF-1.4 A5 SHEET'))
})

describe('GET /api/admin/gift-cards/[id]/print-pdf', () => {
  it('requires a session and the view grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(request(), params)).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await GET(request(), params)
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.giftcards.view')
  })

  it('refuses ALL VENUES with 400 VENUE_REQUIRED', async () => {
    const res = await GET(request('', 'admin-active-venue=all'), params)
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
    expect(mocks.prisma.giftCard.findFirst).not.toHaveBeenCalled()
  })

  it('404s a card from another venue and filters by scoped venue', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValueOnce(null)
    const res = await GET(request('', 'admin-active-venue=v2'), params)
    expect(res.status).toBe(404)
    expect(mocks.prisma.giftCard.findFirst).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: 'v2', deletedAt: null },
    })
    expect(mocks.renderPrintSheetPdf).not.toHaveBeenCalled()
  })

  it('uses the venue default profile when profileId is omitted, and 404s when none exists', async () => {
    await GET(request('?venueId=v1'), params)
    expect(mocks.prisma.printProfile.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', isDefault: true, deletedAt: null },
    })

    mocks.prisma.printProfile.findFirst.mockResolvedValueOnce(null)
    const none = await GET(request('?venueId=v1'), params)
    expect(none.status).toBe(404)
    expect((await none.json()).error).toBe('No default print profile')
  })

  it('404s an unknown explicit profileId (and never falls back to the default)', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValueOnce(null)
    const res = await GET(request('?venueId=v1&profileId=other'), params)
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Print profile not found')
    expect(mocks.prisma.printProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'other', venueId: 'v1', deletedAt: null },
    })
  })

  it('renders from the current saved card values and never writes or mutates anything', async () => {
    const card = makeCard()
    const before = JSON.stringify(card)
    mocks.prisma.giftCard.findFirst.mockResolvedValue(card)

    const res = await GET(request('?venueId=v1&profileId=p1&inline=1'), params)

    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Content-Disposition')).toContain('inline')
    expect(res.headers.get('Content-Disposition')).toContain('Gift Card - 20260001.pdf')
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('%PDF-1.4 A5 SHEET')

    expect(mocks.prisma.printProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'p1', venueId: 'v1', deletedAt: null },
    })
    expect(mocks.renderPrintSheetPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({
          paper: 'A5',
          remainderKind: 'ADVERT',
          blocks: [expect.objectContaining({ type: 'TEXT', text: 'Add {{card.number}}' })],
        }),
        venue: VENUE,
        card: {
          number: '20260001',
          amount: 80, // face amount — not the remaining balance
          customerName: 'SAM SMITH',
          issueDate: '01-09-2026',
          message: 'HAPPY BIRTHDAY',
        },
        loadImage: mocks.loadPrintImage,
      }),
    )

    // Regression: the stored snapshot, card fields, history and status are untouched.
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.findUnique).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.issueGiftCardPdf).not.toHaveBeenCalled()
    expect(mocks.logGiftCardEvent).not.toHaveBeenCalled()
    expect(JSON.stringify(card)).toBe(before)
    expect(card.pdfPath).toBe('/uploads/gift-cards/Gift Card - 20260001.pdf')
    expect(card.history).toHaveLength(1)
    expect(card.status).toBe('ISSUED')
  })

  it('serves an attachment by default and inline only with inline=1', async () => {
    const res = await GET(request('?venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Disposition')).toContain('attachment')
  })

  it('uses the current saved amount after a top-up (never mutates)', async () => {
    const card = makeCard({ amount: 150, redeemedAmount: 0 })
    mocks.prisma.giftCard.findFirst.mockResolvedValue(card)
    await GET(request('?venueId=v1'), params)
    expect(mocks.renderPrintSheetPdf).toHaveBeenCalledWith(
      expect.objectContaining({ card: expect.objectContaining({ amount: 150 }) }),
    )
    expect(card.amount).toBe(150)
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
  })

  it('422s when the stored profile is malformed', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValueOnce({
      ...PROFILE,
      blocks: [{ type: 'VIDEO' }],
    })
    const res = await GET(request('?venueId=v1'), params)
    expect(res.status).toBe(422)
    expect(mocks.renderPrintSheetPdf).not.toHaveBeenCalled()
  })
})
