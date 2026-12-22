import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GiftCardPosMissingPanel } from './GiftCardPosMissingPanel'
import type {
  GiftCardPosMissingPreview,
  GiftCardPosMissingRow,
} from '@/lib/gift-card-pos-missing'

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

function row(
  memberNumber: number,
  overrides: Partial<GiftCardPosMissingRow> = {},
): GiftCardPosMissingRow {
  return {
    memberNumber,
    number: String(memberNumber),
    membershipType: 4,
    membershipTypeDescription: 'GIFT CARDS',
    membershipStatus: 1,
    pointsBalance: 10,
    signal: 'POS_BALANCE',
    amount: 10,
    creatable: true,
    collision: null,
    ...overrides,
  }
}

function preview(overrides: Partial<GiftCardPosMissingPreview> = {}): GiftCardPosMissingPreview {
  const rows = overrides.rows ?? [
    row(1001, { pointsBalance: 25, amount: 25 }),
    row(1002, { pointsBalance: null, signal: 'UNKNOWN', amount: 0 }),
    row(1003, {
      pointsBalance: 5,
      amount: 5,
      creatable: false,
      collision: { cardId: 'old', number: '1003', status: 'ISSUED', deleted: true },
    }),
  ]
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'OK',
    error: null,
    fetchedAt: '2026-12-22T00:00:00.000Z',
    cached: false,
    summary: {
      missing: rows.length,
      creatable: rows.filter((r) => r.creatable).length,
      collisions: rows.filter((r) => r.collision).length,
      posBalance: rows.filter((r) => r.signal === 'POS_BALANCE').length,
      zeroBalance: rows.filter((r) => r.signal === 'ZERO_BALANCE').length,
      unknownBalance: rows.filter((r) => r.signal === 'UNKNOWN').length,
    },
    rows,
    ...overrides,
  }
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockImplementation(() => jsonResponse(preview()))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GiftCardPosMissingPanel (#568 Phase 4)', () => {
  it('renders the read-only preview without preselecting, flags collisions and disables them', async () => {
    render(<GiftCardPosMissingPanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS MISSING CARDS')).toBeInTheDocument()
    expect(await screen.findByText('1001')).toBeInTheDocument()
    expect(screen.getByText('1002')).toBeInTheDocument()
    expect(screen.getByText('1003')).toBeInTheDocument()
    expect(screen.getByText('MISSING: 3')).toBeInTheDocument()
    expect(screen.getByText('CREATABLE: 2')).toBeInTheDocument()
    expect(screen.getByText('COLLISIONS: 1')).toBeInTheDocument()
    expect(screen.getByText('WITH BALANCE: 2')).toBeInTheDocument()
    expect(screen.getByText('NO BALANCE DATA: 1')).toBeInTheDocument()
    expect(screen.getByText('COLLISION: DELETED ISSUED')).toBeInTheDocument()
    expect(screen.getByText('POINTS: NOT PROVIDED')).toBeInTheDocument()
    expect(screen.getByText('AMOUNT $25.00')).toBeInTheDocument()

    const cb1 = screen.getByLabelText('SELECT 1001') as HTMLInputElement
    const cb2 = screen.getByLabelText('SELECT 1002') as HTMLInputElement
    const cb3 = screen.getByLabelText('SELECT 1003') as HTMLInputElement
    expect(cb1.checked).toBe(false)
    expect(cb2.checked).toBe(false)
    expect(cb3.disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'CREATE SELECTED (0)' })).toBeDisabled()

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit?]
    expect(url).toBe('/api/admin/gift-cards/missing-pos?venueId=v1')
    expect(init?.method ?? 'GET').toBe('GET')
  })

  it('selects all creatable rows, confirms in a modal and POSTs only after confirm', async () => {
    const onCreated = vi.fn()
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') {
        const body = JSON.parse(String(init?.body ?? '{}'))
        return jsonResponse({
          success: true,
          created: body.memberNumbers.length,
          createdCards: [],
          skipped: [{ memberNumber: 1002, number: '1002', reason: 'NUMBER ALREADY EXISTS IN HHH' }],
        })
      }
      return jsonResponse(preview())
    })

    render(<GiftCardPosMissingPanel venueId="v1" onCreated={onCreated} />)
    await screen.findByText('1001')

    fireEvent.click(screen.getByText('SELECT ALL CREATABLE'))
    expect((screen.getByLabelText('SELECT 1001') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('SELECT 1002') as HTMLInputElement).checked).toBe(true)
    expect((screen.getByLabelText('SELECT 1003') as HTMLInputElement).checked).toBe(false)
    expect(screen.getByRole('button', { name: 'CREATE SELECTED (2)' })).toBeEnabled()

    fireEvent.click(screen.getByRole('button', { name: 'CREATE SELECTED (2)' }))
    expect(await screen.findByText('CREATE MISSING SWIFT POS CARDS')).toBeInTheDocument()
    expect(screen.getByText('CREATE 2 GIFT CARDS AS ISSUED?')).toBeInTheDocument()
    expect(screen.getByText(/TOTAL AMOUNT \$25\.00/)).toBeInTheDocument()
    // Nothing sent until the explicit confirm.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM CREATE (2)' }))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
      expect(post).toBeTruthy()
      expect(String(post![0])).toBe('/api/admin/gift-cards/missing-pos?venueId=v1')
      expect(JSON.parse(String(post![1].body))).toEqual({ memberNumbers: [1001, 1002] })
    })
    expect(
      await screen.findByText(/CREATED 2 GIFT CARDS — SKIPPED 1: #1002 \(NUMBER ALREADY EXISTS IN HHH\)/),
    ).toBeInTheDocument()
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === 'GET').length).toBeGreaterThanOrEqual(2)
  })

  it('can cancel the confirmation modal without POSTing', async () => {
    render(<GiftCardPosMissingPanel venueId="v1" />)
    await screen.findByText('1001')

    fireEvent.click(screen.getByLabelText('SELECT 1001'))
    fireEvent.click(screen.getByRole('button', { name: 'CREATE SELECTED (1)' }))
    await screen.findByText('CREATE MISSING SWIFT POS CARDS')
    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))

    expect(screen.queryByText('CREATE MISSING SWIFT POS CARDS')).toBeNull()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  })

  it('refreshes with refresh=1 and shows an honest disconnected state', async () => {
    fetchMock.mockImplementation((url: string) =>
      jsonResponse(
        preview(
          url.includes('refresh=1')
            ? {}
            : {
                state: 'NOT_CONNECTED',
                error: 'SWIFT POS NOT CONNECTED',
                fetchedAt: null,
                rows: [],
                summary: {
                  missing: 0,
                  creatable: 0,
                  collisions: 0,
                  posBalance: 0,
                  zeroBalance: 0,
                  unknownBalance: 0,
                },
              },
        ),
      ),
    )
    render(<GiftCardPosMissingPanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS: NOT CONNECTED')).toBeInTheDocument()
    expect(screen.getByText('SWIFT POS NOT CONNECTED')).toBeInTheDocument()
    expect(screen.getByText('NO MISSING CARDS AVAILABLE UNTIL SWIFT POS IS CONNECTED.')).toBeInTheDocument()

    await act(async () => {
      fireEvent.click(screen.getByText('↻ REFRESH'))
    })
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url]) => String(url).includes('refresh=1')),
      ).toBe(true),
    )
  })

  it('shows a server error from the create request in the modal', async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return jsonResponse({ error: 'COULD NOT CREATE GIFT CARDS' }, 500)
      }
      return jsonResponse(preview())
    })
    render(<GiftCardPosMissingPanel venueId="v1" />)
    await screen.findByText('1001')

    fireEvent.click(screen.getByLabelText('SELECT 1001'))
    fireEvent.click(screen.getByRole('button', { name: 'CREATE SELECTED (1)' }))
    fireEvent.click(await screen.findByRole('button', { name: 'CONFIRM CREATE (1)' }))
    expect(await screen.findByText('COULD NOT CREATE GIFT CARDS')).toBeInTheDocument()
  })
})
