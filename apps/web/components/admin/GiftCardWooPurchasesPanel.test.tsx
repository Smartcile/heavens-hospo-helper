import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GiftCardWooPurchasesPanel } from './GiftCardWooPurchasesPanel'

const fetchMock = vi.fn()

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function basePurchase(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    wooOrderId: '501',
    orderNumber: '501',
    status: 'PENDING',
    paid: true,
    paidAt: '2026-12-23T00:00:00.000Z',
    customerName: 'LIAM HEAVEN',
    customerEmail: 'liam@example.com',
    message: 'Happy birthday',
    amount: 100,
    refundedTotal: 0,
    currency: 'NZD',
    warning: null,
    giftCardId: null,
    issuedAt: null,
    cancelledAt: null,
    voidedAt: null,
    createdAt: '2026-12-23T00:00:00.000Z',
    updatedAt: '2026-12-23T00:00:00.000Z',
    card: null,
    wooCreditState: null,
    ...overrides,
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GiftCardWooPurchasesPanel (#609)', () => {
  it('lists a PAID pending purchase and issues it via POST', async () => {
    const onChanged = vi.fn()
    let issued = false
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(url).includes('/purchases/p1/issue')) {
        issued = true
        return Promise.resolve(response({ card: { id: 'c1', number: '20260009' } }))
      }
      if (String(url).includes('/api/admin/gift-cards/purchases?')) {
        return Promise.resolve(
          response({
            venueId: 'v1',
            canIssue: true,
            canVoid: true,
            purchases: issued
              ? [
                  basePurchase({
                    status: 'ISSUED',
                    giftCardId: 'c1',
                    card: { id: 'c1', number: '20260009', status: 'ISSUED', amount: 100, redeemedAmount: 0 },
                    wooCreditState: {
                      creditState: 'AWAITING_SWIFT_POS_CREDIT',
                      awaitingSwiftPosCredit: true,
                      swiftPosConfirmed: false,
                      blocked: true,
                      expectedAmount: 100,
                      swiftPosBalance: null,
                      drift: false,
                      label: 'AWAITING SWIFT POS CREDIT',
                      badge: 'AWAITING SWIFT POS CREDIT',
                      detail: 'EXPECTED $100.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS',
                      warning: null,
                    },
                  }),
                ]
              : [basePurchase()],
          }),
        )
      }
      return Promise.resolve(response({}))
    })

    render(<GiftCardWooPurchasesPanel venueId="v1" onChanged={onChanged} />)

    expect(await screen.findByText(/WOO ORDER #501/)).toBeInTheDocument()
    expect(screen.getByText('PAID — READY TO ISSUE')).toBeInTheDocument()
    expect(screen.getByText('EXPECTED $100.00')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/gift-cards/purchases?venueId=v1')

    fireEvent.click(screen.getByRole('button', { name: 'ISSUE' }))
    await waitFor(() => expect(screen.getByText('CARD #20260009 ISSUED — AWAITING SWIFT POS CREDIT')).toBeInTheDocument())
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(String(post![0])).toBe('/api/admin/gift-cards/purchases/p1/issue?venueId=v1')
    expect(await screen.findByText('AWAITING SWIFT POS CREDIT')).toBeInTheDocument()
    expect(screen.getByText(/EXPECTED \$100\.00 — AWAITING SWIFT POS CREDIT/)).toBeInTheDocument()
    expect(onChanged).toHaveBeenCalled()
  })

  it('shows an unpaid purchase with ISSUE disabled and hides VOID without the grant', async () => {
    fetchMock.mockResolvedValue(
      response({
        venueId: 'v1',
        canIssue: false,
        canVoid: false,
        purchases: [basePurchase({ id: 'p2', orderNumber: '777', paid: false, paidAt: null })],
      }),
    )
    render(<GiftCardWooPurchasesPanel venueId="v1" />)
    expect(await screen.findByText('UNPAID')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'ISSUE' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'ISSUE' }))
    expect(fetchMock).not.toHaveBeenCalledWith(
      expect.stringContaining('/issue'),
      expect.anything(),
    )
  })

  it('voids an issued purchase after confirm', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && String(url).includes('/purchases/p1/void')) {
        return Promise.resolve(response({ purchase: { status: 'VOIDED' } }))
      }
      return Promise.resolve(
        response({
          venueId: 'v1',
          canIssue: true,
          canVoid: true,
          purchases: [
            basePurchase({
              status: 'ISSUED',
              giftCardId: 'c1',
              card: { id: 'c1', number: '20260009', status: 'ISSUED', amount: 100, redeemedAmount: 0 },
              wooCreditState: {
                creditState: 'SWIFT_POS_CONFIRMED',
                awaitingSwiftPosCredit: false,
                swiftPosConfirmed: true,
                blocked: true,
                expectedAmount: 100,
                swiftPosBalance: 100,
                drift: false,
                label: 'SWIFT POS CONFIRMED',
                badge: 'SWIFT POS CONFIRMED',
                detail: 'SWIFT POS CONFIRMED $100.00',
                warning: null,
              },
            }),
          ],
        }),
      )
    })

    render(<GiftCardWooPurchasesPanel venueId="v1" />)
    expect(await screen.findByText('SWIFT POS CONFIRMED')).toBeInTheDocument()
    expect(screen.getByText('SWIFT POS CONFIRMED $100.00')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'VOID' }))
    await waitFor(() => expect(screen.getByText('CARD VOIDED')).toBeInTheDocument())
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(String(post![0])).toBe('/api/admin/gift-cards/purchases/p1/void?venueId=v1')
  })

  it('shows cancelled/voided rows, drift detail and warning flags', async () => {
    fetchMock.mockResolvedValue(
      response({
        venueId: 'v1',
        canIssue: true,
        canVoid: true,
        purchases: [
          basePurchase({
            id: 'p3',
            orderNumber: '900',
            status: 'CANCELLED',
            paid: false,
            cancelledAt: '2026-12-23T01:00:00.000Z',
          }),
          basePurchase({
            id: 'p4',
            orderNumber: '901',
            status: 'ISSUED',
            refundedTotal: 40,
            warning: 'PARTIAL REFUND $40.00 — REVIEW BEFORE ISSUING OR VOIDING',
            card: { id: 'c2', number: '20260010', status: 'ISSUED', amount: 120, redeemedAmount: 0 },
            wooCreditState: {
              creditState: 'SWIFT_POS_CONFIRMED',
              awaitingSwiftPosCredit: false,
              swiftPosConfirmed: true,
              blocked: true,
              expectedAmount: 100,
              swiftPosBalance: 120,
              drift: true,
              label: 'SWIFT POS $120.00 (RECONCILED)',
              badge: 'SWIFT POS CONFIRMED',
              detail: 'EXPECTED $100.00 → SWIFT POS $120.00 (RECONCILED)',
              warning: null,
            },
          }),
        ],
      }),
    )
    render(<GiftCardWooPurchasesPanel venueId="v1" />)
    expect(await screen.findByText('CANCELLED')).toBeInTheDocument()
    expect(screen.getByText(/PARTIAL REFUND \$40\.00/)).toBeInTheDocument()
    expect(screen.getByText('EXPECTED $100.00 → SWIFT POS $120.00 (RECONCILED)')).toBeInTheDocument()
    expect(screen.getByText('REFUNDED $40.00')).toBeInTheDocument()
  })

  it('shows the server error when loading fails', async () => {
    fetchMock.mockResolvedValue(response({ error: 'Forbidden' }, 403))
    render(<GiftCardWooPurchasesPanel venueId="v1" />)
    expect(await screen.findByText('Forbidden')).toBeInTheDocument()
  })
})
