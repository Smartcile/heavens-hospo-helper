import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  venueFromApiKey: vi.fn(),
  prisma: {
    giftCardWooPurchase: { findFirst: vi.fn() },
    wooOrder: { findFirst: vi.fn() },
    giftCard: { findMany: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
  },
  giftCardPdfBuffer: vi.fn(async () => Buffer.from('%PDF-1.4 fake')),
  mergedGiftCardPdf: vi.fn(async () => Buffer.from('%PDF-1.4 merged')),
  issueGiftCardPdf: vi.fn(async () => '/tmp/generated.pdf'),
}))

vi.mock('@/lib/public-api', () => ({ venueFromApiKey: mocks.venueFromApiKey }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/gift-card-issue', () => ({
  giftCardPdfBuffer: mocks.giftCardPdfBuffer,
  mergedGiftCardPdf: mocks.mergedGiftCardPdf,
  issueGiftCardPdf: mocks.issueGiftCardPdf,
}))
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>()
  return { ...actual, existsSync: vi.fn(() => true) }
})

import { GET } from './route'

const req = new NextRequest('http://localhost/api/public/orders/501/gift-card-pdf')
const params = { params: { wooOrderId: '501' } }

const card = {
  id: 'c1',
  venueId: 'v1',
  number: '20260003',
  amount: 100,
  redeemedAmount: 0,
  status: 'ISSUED',
  customerName: 'LIAM',
  customerEmail: 'liam@example.com',
  message: 'Enjoy',
  issuedAt: new Date('2026-12-23T00:00:00.000Z'),
  pdfPath: '/tmp/gift-card.pdf',
  createdAt: new Date('2026-12-23T00:00:00.000Z'),
  history: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.venueFromApiKey.mockResolvedValue({ id: 'v1', name: 'Venue', timezone: 'Pacific/Auckland' })
  mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue(null)
  mocks.prisma.wooOrder.findFirst.mockResolvedValue(null)
  mocks.prisma.giftCard.findMany.mockResolvedValue([])
  mocks.prisma.giftCard.update.mockResolvedValue(card)
  mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })
})

describe('GET /api/public/orders/[wooOrderId]/gift-card-pdf', () => {
  it('requires the venue API key', async () => {
    mocks.venueFromApiKey.mockResolvedValue(null)
    const res = await GET(req, params)
    expect(res.status).toBe(401)
  })

  it('returns 404 while the purchase is pending (no card issued yet)', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({
      id: 'p1',
      status: 'PENDING',
      giftCardId: null,
    })
    const res = await GET(req, params)
    expect(res.status).toBe(404)
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.wooOrder.findFirst).not.toHaveBeenCalled()
  })

  it('returns 404 when the purchase was cancelled or voided', async () => {
    for (const status of ['CANCELLED', 'VOIDED']) {
      mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({
        id: 'p1',
        status,
        giftCardId: 'c1',
      })
      const res = await GET(req, params)
      expect(res.status).toBe(404)
    }
    expect(mocks.prisma.giftCard.findMany).not.toHaveBeenCalled()
  })

  it('resolves an ISSUED purchase to its linked card, marks SENT and returns the PDF', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({
      id: 'p1',
      status: 'ISSUED',
      giftCardId: 'c1',
    })
    mocks.prisma.giftCard.findMany.mockResolvedValue([card])
    const res = await GET(req, params)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(mocks.prisma.giftCardWooPurchase.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', wooOrderId: '501', deletedAt: null },
      select: { id: true, status: true, giftCardId: true },
    })
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'c1', venueId: 'v1', status: { not: 'VOIDED' } }),
      }),
    )
    expect(mocks.prisma.giftCard.updateMany).toHaveBeenCalledWith({
      where: {
        id: { in: ['c1'] },
        venueId: 'v1',
        status: { in: ['DRAFT', 'ISSUED'] },
        deletedAt: null,
      },
      data: { status: 'SENT', sentAt: expect.any(Date) },
    })
    expect(mocks.giftCardPdfBuffer).toHaveBeenCalledTimes(1)
    expect(Buffer.from(await res.arrayBuffer()).toString()).toContain('%PDF')
  })

  it.each(['SENT', 'REDEEMED', 'EXPIRED'])(
    'never rewrites a %s card to SENT or repairs its status (persists pdfPath only)',
    async (status) => {
      mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({
        id: 'p1',
        status: 'ISSUED',
        giftCardId: 'c1',
      })
      mocks.prisma.giftCard.findMany.mockResolvedValue([
        { ...card, status, pdfPath: null },
      ])
      const res = await GET(req, params)
      expect(res.status).toBe(200)
      // Lazy PDF generation may write the file, but must not set ISSUED.
      expect(
        mocks.prisma.giftCard.updateMany.mock.calls.some(
          ([call]) => call?.data?.status === 'ISSUED',
        ),
      ).toBe(false)
      // The generated path is persisted without changing the status.
      expect(
        mocks.prisma.giftCard.updateMany.mock.calls.some(
          ([call]) =>
            call?.data?.pdfPath === '/tmp/generated.pdf' &&
            call?.data?.status === undefined &&
            call?.where?.status === status,
        ),
      ).toBe(true)
      // The SENT transition is guarded to DRAFT/ISSUED only.
      const sent = mocks.prisma.giftCard.updateMany.mock.calls.find(
        ([call]) => call?.data?.status === 'SENT',
      )
      expect(sent?.[0].where).toMatchObject({ status: { in: ['DRAFT', 'ISSUED'] } })
      expect(mocks.prisma.giftCard.update).not.toHaveBeenCalled()
    },
  )

  it('excludes a voided linked card (404)', async () => {
    mocks.prisma.giftCardWooPurchase.findFirst.mockResolvedValue({
      id: 'p1',
      status: 'ISSUED',
      giftCardId: 'c1',
    })
    mocks.prisma.giftCard.findMany.mockResolvedValue([])
    const res = await GET(req, params)
    expect(res.status).toBe(404)
  })

  it('falls back to the legacy WooOrder link when no purchase exists', async () => {
    mocks.prisma.wooOrder.findFirst.mockResolvedValue({ id: 'woo-local-1' })
    mocks.prisma.giftCard.findMany.mockResolvedValue([{ ...card, id: 'c-legacy' }])
    const res = await GET(req, params)
    expect(res.status).toBe(200)
    expect(mocks.prisma.wooOrder.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v1', wooOrderId: '501', deletedAt: null },
      select: { id: true },
    })
    expect(mocks.prisma.giftCard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ wooOrderId: 'woo-local-1' }),
      }),
    )
  })

  it('returns 404 when neither a purchase nor a legacy order exists', async () => {
    const res = await GET(req, params)
    expect(res.status).toBe(404)
  })
})
