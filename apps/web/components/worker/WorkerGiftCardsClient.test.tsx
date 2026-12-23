import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(() => ({ promise: Promise.reject(new Error('no pdf')) })),
}))

const mocks = vi.hoisted(() => ({ useWorkerImmersive: vi.fn() }))
vi.mock('@/components/worker/useWorkerImmersive', () => ({
  useWorkerImmersive: mocks.useWorkerImmersive,
}))

import { WorkerGiftCardsClient } from '@/components/worker/WorkerGiftCardsClient'

beforeEach(() => {
  mocks.useWorkerImmersive.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const moduleState = {
  allowed: true,
  canManage: false,
  draft: { id: 'draft-1', number: '20260001' },
  nextNumber: null,
  poolFull: false,
}

const searchCard = {
  id: 'card-3',
  number: '20260003',
  amount: 50,
  redeemedAmount: 0,
  status: 'ISSUED',
  customerName: 'LIAM HEAVEN',
  customerEmail: 'buyer@example.com',
  message: 'Enjoy!',
  issuedAt: '2026-11-01T00:00:00.000Z',
  expiresAt: null,
  redeemedAt: null,
  createdAt: '2026-11-01T00:00:00.000Z',
}

describe('WorkerGiftCardsClient', () => {
  it('opens the issued card PDF inside the app instead of window.open', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/worker/giftcards') && (init?.method ?? 'GET') === 'POST') {
        return { ok: true, json: async () => ({ cardId: 'card-1', number: '20260001', amount: 50 }) } as Response
      }
      return {
        ok: true,
        json: async () => ({
          allowed: true,
          draft: { id: 'draft-1', number: '20260001' },
          nextNumber: null,
          poolFull: false,
        }),
      } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<WorkerGiftCardsClient />)

    await screen.findByText('GIFT CARDS')
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '50' } })
    fireEvent.click(screen.getByText('ISSUE GIFT CARD'))

    await screen.findByText('GIFT CARD ISSUED')
    fireEvent.click(screen.getByText('VIEW / PRINT PDF'))

    expect(await screen.findByTestId('pdf-document-view')).toBeTruthy()
    expect(screen.getByTitle('GIFT CARD 20260001')).toBeTruthy()
    expect(screen.getByTestId('pdf-back')).toBeTruthy()
    expect(screen.queryByTestId('pdf-open')).toBeNull()
    expect(screen.queryByTestId('pdf-download')).toBeNull()
    expect(open).not.toHaveBeenCalled()
    expect(mocks.useWorkerImmersive).toHaveBeenCalledWith(true)
  })

  it('searches, opens a card and redeems a partial amount', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'

      if (method === 'GET' && url.pathname === '/api/worker/giftcards' && url.searchParams.get('search')) {
        return { ok: true, json: async () => ({ cards: [searchCard], canManage: false }) } as Response
      }
      if (method === 'GET' && url.pathname === '/api/worker/giftcards/card-3') {
        return {
          ok: true,
          json: async () => ({
            card: {
              ...searchCard,
              history: [{ at: '2026-11-01T00:00:00.000Z', type: 'ISSUED', note: 'PDF GENERATED' }],
            },
            balance: 50,
          }),
        } as Response
      }
      if (method === 'POST' && url.pathname === '/api/worker/giftcards/card-3/redeem') {
        return {
          ok: true,
          json: async () => ({
            card: {
              ...searchCard,
              redeemedAmount: 20,
              history: [
                { at: '2026-11-01T00:00:00.000Z', type: 'ISSUED', note: 'PDF GENERATED' },
                { at: '2026-11-11T00:00:00.000Z', type: 'REDEEMED', note: 'REDEEMED $20.00 — $30.00 REMAINING' },
              ],
            },
            balance: 30,
          }),
        } as Response
      }
      return { ok: true, json: async () => moduleState } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<WorkerGiftCardsClient />)
    await screen.findByText('GIFT CARDS')

    fireEvent.change(screen.getByPlaceholderText('SEARCH NUMBER, NAME OR EMAIL'), {
      target: { value: '2026' },
    })

    const result = await screen.findByText('20260003', {}, { timeout: 2000 })
    fireEvent.click(result)

    await screen.findByText('REMAINING BALANCE')
    expect(screen.getByText('$50.00')).toBeTruthy()

    fireEvent.change(screen.getByPlaceholderText('REDEEM AMOUNT'), { target: { value: '20' } })
    fireEvent.click(screen.getByRole('button', { name: 'REDEEM' }))

    expect((await screen.findAllByText('REDEEMED $20.00 — $30.00 REMAINING')).length).toBeGreaterThan(0)
    const redeemCall = fetchMock.mock.calls.find((call) => {
      const url = new URL(String(call[0]), 'http://localhost')
      return url.pathname === '/api/worker/giftcards/card-3/redeem'
    })
    expect(JSON.parse(String((redeemCall?.[1] as RequestInit).body))).toEqual({ amount: 20 })
  })

  it('lets staff choose a specific blank card instead of taking the next number', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'

      if (method === 'GET' && url.pathname === '/api/worker/giftcards' && url.searchParams.get('status') === 'DRAFT') {
        return {
          ok: true,
          json: async () => ({
            cards: [{ ...searchCard, id: 'draft-2', number: '20260002', status: 'DRAFT', amount: 0 }],
            canManage: false,
          }),
        } as Response
      }
      if (method === 'POST' && url.pathname === '/api/worker/giftcards') {
        return {
          ok: true,
          json: async () => ({ cardId: 'draft-2', number: '20260002', amount: 25 }),
        } as Response
      }
      return { ok: true, json: async () => moduleState } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<WorkerGiftCardsClient />)
    await screen.findByText('GIFT CARDS')

    fireEvent.click(screen.getByRole('button', { name: 'CHOOSE A BLANK CARD' }))
    const picked = await screen.findByText('20260002')
    fireEvent.click(picked)

    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '25' } })
    fireEvent.click(screen.getByRole('button', { name: 'ISSUE GIFT CARD' }))

    await screen.findByText('GIFT CARD ISSUED')
    const issueCall = fetchMock.mock.calls.find((call) => {
      const url = new URL(String(call[0]), 'http://localhost')
      return url.pathname === '/api/worker/giftcards' && (call[1] as RequestInit)?.method === 'POST'
    })
    await waitFor(() => {
      expect(JSON.parse(String((issueCall?.[1] as RequestInit).body))).toMatchObject({
        cardId: 'draft-2',
        amount: 25,
      })
    })
  })

  it('shows a SwiftPOS-reconciled card as read-only (no redeem or reset)', async () => {
    const reconciledCard = {
      ...searchCard,
      id: 'card-9',
      number: '20260009',
      swiftPosReconciledAt: '2026-12-22T00:00:00.000Z',
      swiftPosReconciledSource: 'MANUAL',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url.pathname === '/api/worker/giftcards' && url.searchParams.get('search')) {
        return { ok: true, json: async () => ({ cards: [reconciledCard], canManage: true }) } as Response
      }
      if (method === 'GET' && url.pathname === '/api/worker/giftcards/card-9') {
        return {
          ok: true,
          json: async () => ({
            card: {
              ...reconciledCard,
              history: [
                { at: '2026-12-22T00:00:00.000Z', type: 'POS_RECONCILED', note: 'USED IN SWIFT POS' },
              ],
            },
            balance: 50,
          }),
        } as Response
      }
      return { ok: true, json: async () => moduleState } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<WorkerGiftCardsClient />)
    await screen.findByText('GIFT CARDS')

    fireEvent.change(screen.getByPlaceholderText('SEARCH NUMBER, NAME OR EMAIL'), {
      target: { value: '2026' },
    })
    const result = await screen.findByText('20260009', {}, { timeout: 2000 })
    // The result row itself carries the used-in-POS badge.
    expect(screen.getAllByText('USED IN SWIFT POS').length).toBeGreaterThanOrEqual(1)
    fireEvent.click(result)

    expect(await screen.findByText('READ-ONLY IN HHH — REDEEM IN SWIFT POS.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'REDEEM' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'FULL BALANCE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'RESET TO DRAFT (REUSE NUMBER)' })).toBeNull()
  })

  it('shows a Woo-linked card as AWAITING SWIFT POS CREDIT and hides redeem/reset', async () => {
    const wooState = {
      linked: true,
      purchaseId: 'p1',
      purchaseStatus: 'ISSUED',
      blocked: true,
      creditState: 'AWAITING_SWIFT_POS_CREDIT',
      awaitingSwiftPosCredit: true,
      swiftPosConfirmed: false,
      expectedAmount: 50,
      swiftPosBalance: null,
      drift: false,
      label: 'AWAITING SWIFT POS CREDIT',
      badge: 'AWAITING SWIFT POS CREDIT',
      detail: 'EXPECTED $50.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS',
      orderNumber: '501',
      orderRef: 'ORDER #501',
      warning: null,
    }
    const wooCard = {
      ...searchCard,
      id: 'card-10',
      number: '20260010',
      wooCreditState: wooState,
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'http://localhost')
      const method = init?.method ?? 'GET'
      if (method === 'GET' && url.pathname === '/api/worker/giftcards' && url.searchParams.get('search')) {
        return { ok: true, json: async () => ({ cards: [wooCard], canManage: true }) } as Response
      }
      if (method === 'GET' && url.pathname === '/api/worker/giftcards/card-10') {
        return {
          ok: true,
          json: async () => ({
            card: { ...wooCard, history: [] },
            balance: 50,
          }),
        } as Response
      }
      return { ok: true, json: async () => moduleState } as Response
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<WorkerGiftCardsClient />)
    await screen.findByText('GIFT CARDS')

    fireEvent.change(screen.getByPlaceholderText('SEARCH NUMBER, NAME OR EMAIL'), {
      target: { value: '2026' },
    })
    const result = await screen.findByText('20260010', {}, { timeout: 2000 })
    expect(screen.getAllByText('AWAITING SWIFT POS CREDIT').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('EXPECTED $50.00')).toBeTruthy()
    fireEvent.click(result)

    expect(await screen.findByText('EXPECTED FACE VALUE')).toBeTruthy()
    expect(
      screen.getAllByText('EXPECTED $50.00 — AWAITING SWIFT POS CREDIT — LOAD/REDEEM IN SWIFT POS').length,
    ).toBeGreaterThanOrEqual(1)
    expect(screen.queryByRole('button', { name: 'REDEEM' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'FULL BALANCE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'RESET TO DRAFT (REUSE NUMBER)' })).toBeNull()
  })
})
