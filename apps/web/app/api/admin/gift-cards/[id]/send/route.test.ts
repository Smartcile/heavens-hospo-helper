import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    giftCard: {
      findFirst: vi.fn(),
      updateMany: vi.fn(),
    },
  },
  logGiftCardEvent: vi.fn(),
  sendMail: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))
vi.mock('@/lib/gift-card-history', () => ({ logGiftCardEvent: mocks.logGiftCardEvent }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: mocks.sendMail }) },
}))

import { POST } from './route'

const params = { params: { id: 'c1' } }
const session = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', name: 'BEA', email: 'bea@example.com', availableVenueIds: ['v1'] },
}

function req() {
  return new NextRequest('http://localhost/api/admin/gift-cards/c1/send', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      smtpHost: 'smtp.example.com',
      smtpPort: 587,
      smtpUser: 'u',
      smtpPass: 'p',
      smtpFrom: 'from@example.com',
      subject: 'Your gift card',
      body: 'Attached',
    }),
  })
}

function card(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    number: '20260001',
    amount: 50,
    status: 'ISSUED',
    pdfPath: '/tmp/card.pdf',
    customerEmail: 'buyer@example.com',
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.giftCard.updateMany.mockResolvedValue({ count: 1 })
  mocks.sendMail.mockResolvedValue(undefined)
  mocks.logGiftCardEvent.mockResolvedValue(undefined)
})

describe('POST /api/admin/gift-cards/[id]/send', () => {
  it('marks an ISSUED card SENT with a guarded conditional update', async () => {
    mocks.prisma.giftCard.findFirst
      .mockResolvedValueOnce(card({ status: 'ISSUED' }))
      .mockResolvedValueOnce(card({ status: 'SENT' }))

    const res = await POST(req(), params)
    expect(res.status).toBe(200)
    expect(mocks.prisma.giftCard.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'c1',
        venueId: 'v1',
        deletedAt: null,
        status: { in: ['DRAFT', 'ISSUED'] },
      },
      data: { status: 'SENT', sentAt: expect.any(Date) },
    })
    expect(await res.json()).toMatchObject({ id: 'c1', status: 'SENT' })
    expect(mocks.logGiftCardEvent).toHaveBeenCalledWith(
      'c1',
      'EMAIL_SENT',
      expect.stringContaining('buyer@example.com'),
    )
  })

  it('never rewrites a REDEEMED/EXPIRED card to SENT when emailing it', async () => {
    for (const status of ['REDEEMED', 'EXPIRED']) {
      mocks.prisma.giftCard.updateMany.mockClear()
      mocks.sendMail.mockClear()
      mocks.prisma.giftCard.findFirst.mockReset()
      mocks.prisma.giftCard.findFirst
        .mockResolvedValueOnce(card({ status }))
        .mockResolvedValueOnce(card({ status }))
      const res = await POST(req(), params)
      expect(res.status).toBe(200)
      expect(mocks.prisma.giftCard.updateMany).not.toHaveBeenCalled()
      expect(await res.json()).toMatchObject({ id: 'c1', status })
      expect(mocks.sendMail).toHaveBeenCalledTimes(1)
    }
  })
})
