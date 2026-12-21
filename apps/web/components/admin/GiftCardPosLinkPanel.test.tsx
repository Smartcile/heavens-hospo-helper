import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GiftCardPosLinkPanel } from './GiftCardPosLinkPanel'
import type { GiftCardPosLinkReport } from '@/lib/swiftpos-members'

const fetchMock = vi.fn()

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function jsonResponse(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(response(body, status))
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const LINKED_CARD: GiftCardPosLinkReport['cards'][number] = {
  cardId: 'gc-1',
  number: '20260001',
  status: 'ISSUED',
  amount: 50,
  redeemedAmount: 0,
  expiresAt: null,
  linkState: 'LINKED',
  member: {
    memberNumber: 20260001,
    membershipType: 3,
    membershipTypeDescription: 'GIFT CARD',
    membershipGroup: 1,
    membershipGroupDescription: 'GIFT CARDS',
    membershipStatus: 1,
    accountBalance: 125.5,
    accountTotalSales: 0,
    accountLastSale: null,
    pointsBalance: 47.5,
  },
  category: {
    type: { code: 3, description: 'GIFT CARD', label: 'TYPE 3 — GIFT CARD' },
    group: { code: 1, description: 'GIFT CARDS', label: 'GROUP 1 — GIFT CARDS' },
  },
  categoryMismatch: false,
  statusMismatch: false,
  membershipNumberMismatch: false,
  ambiguous: false,
}

const UNMATCHED_CARD: GiftCardPosLinkReport['cards'][number] = {
  cardId: 'gc-2',
  number: '20260002',
  status: 'DRAFT',
  amount: 0,
  redeemedAmount: 0,
  expiresAt: null,
  linkState: 'NOT_IN_SWIFT_POS',
  member: null,
  category: null,
  categoryMismatch: false,
  statusMismatch: false,
  membershipNumberMismatch: false,
  ambiguous: false,
}

function report(overrides: Partial<GiftCardPosLinkReport> = {}): GiftCardPosLinkReport {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'OK',
    error: null,
    fetchedAt: '2026-12-21T00:00:00.000Z',
    cached: false,
    summary: {
      cards: 2,
      matched: 1,
      unmatched: 1,
      notConnected: 0,
      draft: 1,
      voided: 0,
      expired: 0,
      categoryMismatch: 0,
      statusMismatch: 0,
      ambiguous: 0,
      posMembers: 1,
      posMembersMatched: 1,
      posMembersUnmatched: 0,
      balanceProvided: true,
      pointsProvided: true,
      balanceFieldPresent: false,
      pointsFieldPresent: false,
    },
    cards: [LINKED_CARD, UNMATCHED_CARD],
    ...overrides,
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(() => jsonResponse(report()))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('GiftCardPosLinkPanel', () => {
  it('renders LINKED / NOT IN SWIFT POS badges, category/group, both balances and summary counts', async () => {
    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('20260001')).toBeInTheDocument()
    expect(screen.getByText('SWIFT POS LINK (READ-ONLY)')).toBeInTheDocument()
    expect(screen.getByText('LINKED')).toBeInTheDocument()
    expect(screen.getByText('NOT IN SWIFT POS')).toBeInTheDocument()
    expect(screen.getByText('20260002')).toBeInTheDocument()
    expect(screen.getByText('DRAFT')).toBeInTheDocument()
    expect(screen.getByText('CATEGORY: TYPE 3 — GIFT CARD')).toBeInTheDocument()
    expect(screen.getByText('GROUP: GROUP 1 — GIFT CARDS')).toBeInTheDocument()
    // Distinct points/account fixture values so swapped labels are caught.
    expect(screen.getByText('POINTS BALANCE: $47.50')).toBeInTheDocument()
    expect(screen.getByText('ACCOUNT BALANCE: $125.50')).toBeInTheDocument()
    expect(screen.queryByText(/CARDS TRUNCATED/)).toBeNull()

    expect(screen.getByText('MATCHED: 1')).toBeInTheDocument()
    expect(screen.getByText('UNMATCHED: 1')).toBeInTheDocument()
    expect(screen.getByText('NOT CONNECTED: 0')).toBeInTheDocument()
    expect(screen.getByText('POS MEMBERS: 1')).toBeInTheDocument()
    expect(screen.getByText('POS MATCHED: 1')).toBeInTheDocument()
    expect(screen.getByText('POS UNMATCHED: 0')).toBeInTheDocument()

    // Read-only: only the refresh button exists and the request is a GET.
    expect(screen.getAllByRole('button')).toHaveLength(1)
    expect(screen.getByRole('button', { name: /REFRESH/ })).toBeInTheDocument()
    expect(screen.queryAllByRole('textbox')).toHaveLength(0)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit?]
    expect(url).toBe('/api/admin/customer-memberships/gift-cards/pos-link?venueId=v1')
    expect(String(init?.method ?? 'GET').toUpperCase()).toBe('GET')
  })

  it('renders the empty state when the venue has no gift cards', async () => {
    fetchMock.mockImplementation(() =>
      jsonResponse(
        report({
          cards: [],
          summary: {
            cards: 0,
            matched: 0,
            unmatched: 0,
            notConnected: 0,
            draft: 0,
            voided: 0,
            expired: 0,
            categoryMismatch: 0,
            statusMismatch: 0,
            ambiguous: 0,
            posMembers: 0,
            posMembersMatched: 0,
            posMembersUnmatched: 0,
            balanceProvided: false,
            pointsProvided: false,
            balanceFieldPresent: false,
            pointsFieldPresent: false,
          },
        }),
      ),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(
      await screen.findByText('NO GIFT CARDS TO LINK — CREATE OR ISSUE A GIFT CARD FIRST.'),
    ).toBeInTheDocument()
    expect(screen.getByText('MATCHED: 0')).toBeInTheDocument()
    expect(screen.getByText('UNMATCHED: 0')).toBeInTheDocument()
    // No POS members were returned, so no misleading "fields pending" notes.
    expect(screen.queryByText(/SWIFTDOSNET MEMBER FIELDS/)).toBeNull()
  })

  it('shows NOT PROVIDED for both balances and both notes while the fields are absent', async () => {
    const linkedNoBalances: GiftCardPosLinkReport['cards'][number] = {
      ...LINKED_CARD,
      member: { ...LINKED_CARD.member!, accountBalance: null, pointsBalance: null },
    }
    fetchMock.mockImplementation(() =>
      jsonResponse(
        report({
          cards: [linkedNoBalances],
          summary: {
            ...report().summary,
            cards: 1,
            unmatched: 0,
            balanceProvided: false,
            pointsProvided: false,
          },
        }),
      ),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('POINTS BALANCE: NOT PROVIDED')).toBeInTheDocument()
    expect(screen.getByText('ACCOUNT BALANCE: NOT PROVIDED')).toBeInTheDocument()
    expect(
      screen.getByText('ACCOUNT BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#85) PENDING'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('POINTS BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#91) PENDING'),
    ).toBeInTheDocument()
  })

  it('uses a returned-null note when the fields are present but every value is null', async () => {
    const linkedNullBalances: GiftCardPosLinkReport['cards'][number] = {
      ...LINKED_CARD,
      member: { ...LINKED_CARD.member!, accountBalance: null, pointsBalance: null },
    }
    fetchMock.mockImplementation(() =>
      jsonResponse(
        report({
          cards: [linkedNullBalances],
          summary: {
            ...report().summary,
            cards: 1,
            unmatched: 0,
            balanceProvided: false,
            pointsProvided: false,
            balanceFieldPresent: true,
            pointsFieldPresent: true,
          },
        }),
      ),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('POINTS BALANCE: NOT PROVIDED')).toBeInTheDocument()
    expect(screen.getByText('ACCOUNT BALANCE: NOT PROVIDED')).toBeInTheDocument()
    expect(
      screen.getByText('ACCOUNT BALANCE: NOT PROVIDED — SWIFTDOSNET RETURNED NULL (#85)'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('POINTS BALANCE: NOT PROVIDED — SWIFTDOSNET RETURNED NULL (#91)'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('ACCOUNT BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#85) PENDING'),
    ).toBeNull()
    expect(
      screen.queryByText('POINTS BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#91) PENDING'),
    ).toBeNull()
  })

  it('formats negative balances as -$x.xx with distinct points and account values', async () => {
    const linkedNegative: GiftCardPosLinkReport['cards'][number] = {
      ...LINKED_CARD,
      member: { ...LINKED_CARD.member!, accountBalance: -3, pointsBalance: -12.5 },
    }
    fetchMock.mockImplementation(() =>
      jsonResponse(
        report({
          cards: [linkedNegative],
          summary: {
            ...report().summary,
            cards: 1,
            unmatched: 0,
            balanceProvided: true,
            pointsProvided: true,
            balanceFieldPresent: true,
            pointsFieldPresent: true,
          },
        }),
      ),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('POINTS BALANCE: -$12.50')).toBeInTheDocument()
    expect(screen.getByText('ACCOUNT BALANCE: -$3.00')).toBeInTheDocument()
    expect(screen.queryByText('POINTS BALANCE: $-12.50')).toBeNull()
    expect(screen.queryByText('ACCOUNT BALANCE: $-3.00')).toBeNull()
  })

  it('shows a truncation note when the report cards were capped', async () => {
    fetchMock.mockImplementation(() => jsonResponse(report({ cardsTruncated: true })))

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(
      await screen.findByText(
        'CARDS TRUNCATED — ONLY THE 2,000 HIGHEST-NUMBERED CARDS WERE CHECKED',
      ),
    ).toBeInTheDocument()
  })

  it('shows ACCOUNT BALANCE $0.00 and only the #91 note when points are absent', async () => {
    const linkedNoPoints: GiftCardPosLinkReport['cards'][number] = {
      ...LINKED_CARD,
      member: { ...LINKED_CARD.member!, accountBalance: 0, pointsBalance: null },
    }
    fetchMock.mockImplementation(() =>
      jsonResponse(
        report({
          cards: [linkedNoPoints],
          summary: {
            ...report().summary,
            cards: 1,
            unmatched: 0,
            balanceProvided: true,
            pointsProvided: false,
          },
        }),
      ),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('ACCOUNT BALANCE: $0.00')).toBeInTheDocument()
    expect(screen.getByText('POINTS BALANCE: NOT PROVIDED')).toBeInTheDocument()
    expect(
      screen.getByText('POINTS BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#91) PENDING'),
    ).toBeInTheDocument()
    expect(
      screen.queryByText('ACCOUNT BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#85) PENDING'),
    ).toBeNull()
  })

  it('treats zero points as provided, renders $0.00 and hides the #91 note', async () => {
    const linkedZeroPoints: GiftCardPosLinkReport['cards'][number] = {
      ...LINKED_CARD,
      member: { ...LINKED_CARD.member!, accountBalance: 0, pointsBalance: 0 },
    }
    fetchMock.mockImplementation(() =>
      jsonResponse(
        report({
          cards: [linkedZeroPoints],
          summary: {
            ...report().summary,
            cards: 1,
            unmatched: 0,
            balanceProvided: true,
            pointsProvided: true,
          },
        }),
      ),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('POINTS BALANCE: $0.00')).toBeInTheDocument()
    expect(screen.getByText('ACCOUNT BALANCE: $0.00')).toBeInTheDocument()
    expect(
      screen.queryByText('POINTS BALANCE: NOT PROVIDED — SWIFTDOSNET MEMBER FIELDS (#91) PENDING'),
    ).toBeNull()
  })

  it('shows the NOT CONNECTED state banner and per-card NOT CONNECTED badge', async () => {
    const notConnectedCard: GiftCardPosLinkReport['cards'][number] = {
      ...UNMATCHED_CARD,
      linkState: 'NOT_CONNECTED',
    }
    fetchMock.mockImplementation(() =>
      jsonResponse(
        report({
          state: 'NOT_CONNECTED',
          error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
          fetchedAt: null,
          cached: false,
          cards: [notConnectedCard],
          summary: {
            ...report().summary,
            cards: 1,
            matched: 0,
            unmatched: 0,
            notConnected: 1,
            balanceProvided: false,
            pointsProvided: false,
          },
        }),
      ),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS: NOT CONNECTED')).toBeInTheDocument()
    expect(
      screen.getByText('SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE'),
    ).toBeInTheDocument()
    expect(screen.getByText('NOT CONNECTED')).toBeInTheDocument()
    expect(screen.getByText('NOT CONNECTED: 1')).toBeInTheDocument()
    expect(screen.getByText('CHECKED: NO POS CHECK PERFORMED')).toBeInTheDocument()
  })

  it('shows an API error state without report data or loading text', async () => {
    fetchMock.mockImplementation(() =>
      jsonResponse({ error: 'COULD NOT LOAD SWIFT POS LINK' }, 500),
    )

    render(<GiftCardPosLinkPanel venueId="v1" />)

    expect(await screen.findByText('COULD NOT LOAD SWIFT POS LINK')).toBeInTheDocument()
    expect(screen.queryByText('20260001')).toBeNull()
    expect(screen.queryByText('LOADING')).toBeNull()
  })

  it('clears the previous venue report while the new venue loads and never shows it beside a new error', async () => {
    const pending = deferred<Response>()
    fetchMock
      .mockImplementationOnce(() => jsonResponse(report({ venueId: 'v1' })))
      .mockImplementationOnce(() => pending.promise)
      .mockImplementationOnce(() =>
        jsonResponse({ error: 'SWIFT POS LINK CHECK FAILED (500)' }, 500),
      )

    const { rerender } = render(<GiftCardPosLinkPanel venueId="v1" />)
    expect(await screen.findByText('20260001')).toBeInTheDocument()

    rerender(<GiftCardPosLinkPanel venueId="v2" />)
    expect(screen.queryByText('20260001')).toBeNull()
    expect(screen.getByText('LOADING')).toBeInTheDocument()
    expect(fetchMock.mock.calls[1][0]).toBe(
      '/api/admin/customer-memberships/gift-cards/pos-link?venueId=v2',
    )

    pending.resolve(
      response(
        report({
          venueId: 'v2',
          cards: [{ ...LINKED_CARD, cardId: 'gc-v2', number: '20269999' }],
          summary: { ...report().summary, cards: 1, unmatched: 0 },
        }),
      ),
    )
    expect(await screen.findByText('20269999')).toBeInTheDocument()
    expect(screen.queryByText('20260001')).toBeNull()

    rerender(<GiftCardPosLinkPanel venueId="v3" />)
    expect(screen.queryByText('20269999')).toBeNull()
    expect(
      await screen.findByText('SWIFT POS LINK CHECK FAILED (500)'),
    ).toBeInTheDocument()
    expect(screen.queryByText('20269999')).toBeNull()
    expect(screen.queryByText('20260001')).toBeNull()
  })

  it('ignores a late response from the previous venue', async () => {
    const v1Pending = deferred<Response>()
    const v2Pending = deferred<Response>()
    fetchMock
      .mockImplementationOnce(() => v1Pending.promise)
      .mockImplementationOnce(() => v2Pending.promise)

    const { rerender } = render(<GiftCardPosLinkPanel venueId="v1" />)
    expect(screen.getByText('LOADING')).toBeInTheDocument()
    rerender(<GiftCardPosLinkPanel venueId="v2" />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    await act(async () => {
      v2Pending.resolve(
        response(
          report({
            venueId: 'v2',
            venueName: 'VENUE V2',
            cards: [{ ...LINKED_CARD, cardId: 'gc-v2', number: '20269999' }],
            summary: { ...report().summary, cards: 1, unmatched: 0 },
          }),
        ),
      )
    })
    expect(await screen.findByText('20269999')).toBeInTheDocument()

    await act(async () => {
      v1Pending.resolve(
        response(
          report({
            venueId: 'v1',
            venueName: 'VENUE V1',
            cards: [LINKED_CARD],
          }),
        ),
      )
    })

    expect(screen.getByText('20269999')).toBeInTheDocument()
    expect(screen.queryByText('20260001')).toBeNull()
    expect(screen.queryByText('SWIFT POS LINK CHECK RETURNED AN UNEXPECTED RESPONSE')).toBeNull()
  })

  it('refreshes with ?refresh=1 and never sends a write request', async () => {
    fetchMock
      .mockImplementationOnce(() => jsonResponse(report()))
      .mockImplementationOnce(() =>
        jsonResponse(
          report({
            state: 'NOT_CONNECTED',
            error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
            cached: false,
          }),
        ),
      )

    render(<GiftCardPosLinkPanel venueId="v1" />)
    await screen.findByText('LINKED')

    fireEvent.click(screen.getByRole('button', { name: /REFRESH/ }))

    expect(await screen.findByText('SWIFT POS: NOT CONNECTED')).toBeInTheDocument()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    const [url, init] = fetchMock.mock.calls[1] as [string, RequestInit?]
    expect(url).toBe(
      '/api/admin/customer-memberships/gift-cards/pos-link?venueId=v1&refresh=1',
    )
    expect(String(init?.method ?? 'GET').toUpperCase()).toBe('GET')
    for (const call of fetchMock.mock.calls as Array<[string, RequestInit?]>) {
      expect(['POST', 'PUT', 'PATCH', 'DELETE']).not.toContain(
        String(call[1]?.method ?? 'GET').toUpperCase(),
      )
    }
  })
})
