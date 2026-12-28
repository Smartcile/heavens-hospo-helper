import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    customer: { findFirst: vi.fn() },
    event: { findFirst: vi.fn() },
    giftCard: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    printProfile: { findFirst: vi.fn() },
    venue: { findUnique: vi.fn() },
    $transaction: vi.fn(),
  },
  renderCelebrationCardPdf: vi.fn(),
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
vi.mock('@/lib/celebration-card-pdf', () => ({
  renderCelebrationCardPdf: mocks.renderCelebrationCardPdf,
}))
vi.mock('@/lib/print-media.server', () => ({ loadPrintImage: mocks.loadPrintImage }))
vi.mock('@/lib/gift-card-issue', () => ({ issueGiftCardPdf: mocks.issueGiftCardPdf }))
vi.mock('@/lib/gift-card-history', () => ({ logGiftCardEvent: mocks.logGiftCardEvent }))

import { POST } from './route'

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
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
  blocks: [{ id: 't1', type: 'TEXT', text: 'Hello', style: 'BODY' }],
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

const CARD = {
  id: 'g1',
  venueId: 'v1',
  number: '20260009',
  amount: 50,
  redeemedAmount: 10,
  customerName: 'Voucher Buyer',
  message: 'Enjoy a treat',
  status: 'ISSUED',
  pdfPath: '/uploads/gift-cards/Gift Card - 20260009.pdf',
  history: [{ at: '2026-09-01T00:00:00Z', type: 'ISSUED', note: 'PDF GENERATED' }],
  issuedAt: new Date('2026-09-01T00:00:00Z'),
  createdAt: new Date('2026-08-20T00:00:00Z'),
  deletedAt: null,
}

function baseBody(overrides: Record<string, unknown> = {}) {
  return {
    subjectType: 'CUSTOMER',
    subjectId: 'c1',
    occasion: 'BIRTHDAY',
    recipientName: 'Sue Lane',
    date: '2026-11-14',
    message: 'Have a wonderful day!',
    ...overrides,
  }
}

function request(body: unknown, query = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/celebrations/card-pdf${query}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.customer.findFirst.mockResolvedValue({ id: 'c1', name: 'Sue Lane' })
  mocks.prisma.event.findFirst.mockResolvedValue({
    id: 'e1',
    name: 'Smith Wedding',
    contactName: 'Sue Lane',
  })
  mocks.prisma.printProfile.findFirst.mockResolvedValue(PROFILE)
  mocks.prisma.venue.findUnique.mockResolvedValue(VENUE)
  mocks.prisma.giftCard.findFirst.mockResolvedValue(CARD)
  mocks.renderCelebrationCardPdf.mockResolvedValue(Buffer.from('%PDF-1.4 CELEBRATION'))
})

describe('POST /api/admin/celebrations/card-pdf', () => {
  it('requires a session and the gift-card view grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await POST(request(baseBody()))).status).toBe(401)

    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(request(baseBody()))
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.giftcards.view')
    expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
  })

  it('requires the matching subject view grant (customer or event)', async () => {
    mocks.guardAccess
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const customerRes = await POST(request(baseBody()))
    expect(customerRes.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.anything(),
      'customers.customers.view',
    )
    expect(mocks.prisma.customer.findFirst).not.toHaveBeenCalled()

    mocks.guardAccess.mockReset()
    mocks.guardAccess
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const eventRes = await POST(request(baseBody({ subjectType: 'EVENT', subjectId: 'e1' })))
    expect(eventRes.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenNthCalledWith(2, expect.anything(), expect.anything(), 'events.events.view')
    expect(mocks.prisma.event.findFirst).not.toHaveBeenCalled()
  })

  it('refuses ALL VENUES with 400 VENUE_REQUIRED', async () => {
    const res = await POST(request(baseBody(), '', 'admin-active-venue=all'))
    expect(res.status).toBe(400)
    expect((await res.json()).code).toBe('VENUE_REQUIRED')
    expect(mocks.prisma.customer.findFirst).not.toHaveBeenCalled()
  })

  it.each([
    [{ ...baseBody(), occasion: 'GRADUATION' }, 'OCCASION MUST BE ONE OF'],
    [{ ...baseBody(), occasion: 'OTHER' }, 'CUSTOM OCCASION IS REQUIRED'],
    [{ ...baseBody(), date: '2026-02-30' }, 'DATE MUST BE A REAL DATE'],
    [{ ...baseBody(), message: '' }, 'MESSAGE IS REQUIRED'],
    [{ ...baseBody(), subjectType: 'BOOKING' }, 'SUBJECT TYPE MUST BE CUSTOMER OR EVENT'],
  ])('rejects invalid payload %# with 422', async (body, expected) => {
    const res = await POST(request(body, '?venueId=v1'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain(expected)
    expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
  })

  it('404s a customer from another venue (venue-scoped lookup)', async () => {
    mocks.prisma.customer.findFirst.mockResolvedValueOnce(null)
    const res = await POST(request(baseBody(), '', 'admin-active-venue=v2'))
    expect(res.status).toBe(404)
    expect(mocks.prisma.customer.findFirst).toHaveBeenCalledWith({
      where: { id: 'c1', venueId: 'v2', deletedAt: null },
      select: { id: true, name: true },
    })
    expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
  })

  it('renders a customer card with venue branding, default profile and the current recipient', async () => {
    const res = await POST(request(baseBody(), '?venueId=v1&inline=1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Type')).toBe('application/pdf')
    expect(res.headers.get('Content-Disposition')).toContain('inline')
    expect(res.headers.get('Content-Disposition')).toContain(
      'Celebration Card - Sue Lane - BIRTHDAY.pdf',
    )
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('%PDF-1.4 CELEBRATION')

    expect(mocks.prisma.printProfile.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', isDefault: true, deletedAt: null },
    })
    expect(mocks.prisma.venue.findUnique).toHaveBeenCalledWith({
      where: { id: 'v1' },
      select: expect.objectContaining({ brandName: true, brandLogoFile: true, name: true }),
    })
    expect(mocks.renderCelebrationCardPdf).toHaveBeenCalledWith({
      profile: expect.objectContaining({
        paper: 'A5',
        orientation: 'LANDSCAPE',
        stubRatio: 0.3,
        stubSide: 'LEFT',
      }),
      venue: VENUE,
      celebration: {
        occasion: 'BIRTHDAY',
        customOccasion: '',
        recipientName: 'Sue Lane',
        date: '2026-11-14',
        message: 'Have a wonderful day!',
        eventName: '',
      },
      voucher: null,
      loadImage: mocks.loadPrintImage,
    })
    expect(mocks.prisma.giftCard.findFirst).not.toHaveBeenCalled()
  })

  it('serves an attachment by default', async () => {
    const res = await POST(request(baseBody(), '?venueId=v1'))
    expect(res.status).toBe(200)
    expect(res.headers.get('Content-Disposition')).toContain('attachment')
  })

  it('supports an event subject and falls back to the event contact name + event token', async () => {
    const res = await POST(
      request(
        baseBody({
          subjectType: 'EVENT',
          subjectId: 'e1',
          occasion: 'WEDDING',
          recipientName: '',
        }),
        '?venueId=v1',
      ),
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.event.findFirst).toHaveBeenCalledWith({
      where: { id: 'e1', venueId: 'v1', deletedAt: null },
      select: { id: true, name: true, contactName: true },
    })
    expect(mocks.renderCelebrationCardPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        celebration: expect.objectContaining({
          occasion: 'WEDDING',
          recipientName: 'Sue Lane',
          eventName: 'Smith Wedding',
        }),
      }),
    )
  })

  it('404s an event from another venue', async () => {
    mocks.prisma.event.findFirst.mockResolvedValueOnce(null)
    const res = await POST(
      request(baseBody({ subjectType: 'EVENT', subjectId: 'e1' }), '?venueId=v1'),
    )
    expect(res.status).toBe(404)
    expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
  })

  it('404s an unknown explicit profileId and never falls back to the default', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValueOnce(null)
    const res = await POST(request(baseBody({ profileId: 'other' }), '?venueId=v1'))
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Print profile not found')
    expect(mocks.prisma.printProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'other', venueId: 'v1', deletedAt: null },
    })
    expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
  })

  it('422s when the stored profile is malformed', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValueOnce({
      ...PROFILE,
      blocks: [{ type: 'VIDEO' }],
    })
    const res = await POST(request(baseBody({ profileId: 'p1' }), '?venueId=v1'))
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain('Print profile is invalid')
    expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
  })

  it('falls back to the built-in A5 default when the venue has no saved profile', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValueOnce(null)
    const res = await POST(request(baseBody(), '?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.renderCelebrationCardPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({
          paper: 'A5',
          orientation: 'LANDSCAPE',
          stubRatio: 0.3,
          stubSide: 'LEFT',
        }),
      }),
    )
  })

  it('omitted/empty profileId still resolves the venue saved default', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValue({
      ...PROFILE,
      paper: 'A4',
      stubSide: 'RIGHT',
      stubRatio: 0.25,
    })
    const omitted = await POST(request(baseBody(), '?venueId=v1'))
    expect(omitted.status).toBe(200)
    expect(mocks.renderCelebrationCardPdf).toHaveBeenLastCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({ paper: 'A4', stubSide: 'RIGHT', stubRatio: 0.25 }),
      }),
    )

    const empty = await POST(request(baseBody({ profileId: '' }), '?venueId=v1'))
    expect(empty.status).toBe(200)
    expect(mocks.prisma.printProfile.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', isDefault: true, deletedAt: null },
    })
    expect(mocks.renderCelebrationCardPdf).toHaveBeenLastCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({ paper: 'A4', stubSide: 'RIGHT', stubRatio: 0.25 }),
      }),
    )
  })

  it('explicit profileId=builtin renders the built-in A5 default even when a saved default exists', async () => {
    // A saved venue default exists with different geometry; it must NOT be used.
    mocks.prisma.printProfile.findFirst.mockResolvedValue({
      ...PROFILE,
      paper: 'A4',
      orientation: 'PORTRAIT',
      stubSide: 'RIGHT',
      stubRatio: 0.25,
      remainderKind: 'MESSAGE',
    })
    const res = await POST(request(baseBody({ profileId: 'builtin' }), '?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.prisma.printProfile.findFirst).not.toHaveBeenCalled()
    expect(mocks.renderCelebrationCardPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({
          name: 'A5 VOUCHER',
          paper: 'A5',
          orientation: 'LANDSCAPE',
          marginMm: 8,
          stubRatio: 0.3,
          stubSide: 'LEFT',
        }),
      }),
    )
  })

  it('validates an existing voucher (venue scope + ISSUED/SENT) and never mutates or issues anything', async () => {
    const card = { ...CARD }
    const before = JSON.stringify(card)
    mocks.prisma.giftCard.findFirst.mockResolvedValue(card)

    const res = await POST(request(baseBody({ voucherId: 'g1' }), '?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.findFirst).toHaveBeenCalledWith({
      where: { id: 'g1', venueId: 'v1', deletedAt: null },
    })
    expect(mocks.renderCelebrationCardPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        voucher: {
          number: '20260009',
          amount: 50, // face amount, not the remaining balance
          customerName: 'Voucher Buyer',
          issueDate: '01-09-2026',
          message: 'Enjoy a treat',
        },
      }),
    )

    // Regression: rendering never writes, mutates or issues a voucher.
    expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.create).not.toHaveBeenCalled()
    expect(mocks.prisma.giftCard.findUnique).not.toHaveBeenCalled()
    expect(mocks.prisma.$transaction).not.toHaveBeenCalled()
    expect(mocks.issueGiftCardPdf).not.toHaveBeenCalled()
    expect(mocks.logGiftCardEvent).not.toHaveBeenCalled()
    expect(JSON.stringify(card)).toBe(before)
    expect(card.status).toBe('ISSUED')
    expect(card.pdfPath).toBe('/uploads/gift-cards/Gift Card - 20260009.pdf')
    expect(card.history).toHaveLength(1)
  })

  it('accepts a SENT voucher', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValueOnce({ ...CARD, status: 'SENT' })
    const res = await POST(request(baseBody({ voucherId: 'g1' }), '?venueId=v1'))
    expect(res.status).toBe(200)
    expect(mocks.renderCelebrationCardPdf).toHaveBeenCalledWith(
      expect.objectContaining({ voucher: expect.objectContaining({ number: '20260009' }) }),
    )
  })

  it('404s a voucher from another venue', async () => {
    mocks.prisma.giftCard.findFirst.mockResolvedValueOnce(null)
    const res = await POST(request(baseBody({ voucherId: 'g1' }), '?venueId=v1'))
    expect(res.status).toBe(404)
    expect((await res.json()).error).toBe('Voucher not found')
    expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
  })

  it.each(['DRAFT', 'REDEEMED', 'VOIDED', 'EXPIRED'])(
    '409s a %s voucher and never issues or changes it',
    async (status) => {
      mocks.prisma.giftCard.findFirst.mockResolvedValueOnce({ ...CARD, status })
      const res = await POST(request(baseBody({ voucherId: 'g1' }), '?venueId=v1'))
      expect(res.status).toBe(409)
      expect((await res.json()).error).toContain('ONLY ISSUED / SENT VOUCHERS CAN BE ATTACHED')
      expect(mocks.renderCelebrationCardPdf).not.toHaveBeenCalled()
      expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
      expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
      expect(mocks.prisma.giftCard.create).not.toHaveBeenCalled()
      expect(mocks.issueGiftCardPdf).not.toHaveBeenCalled()
    },
  )
})
