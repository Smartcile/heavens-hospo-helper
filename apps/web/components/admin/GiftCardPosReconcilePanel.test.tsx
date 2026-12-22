import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GiftCardPosReconcilePanel } from './GiftCardPosReconcilePanel'
import type {
  GiftCardPosReconcilePreview,
  GiftCardPosReconcileRow,
} from '@/lib/gift-card-pos-reconcile'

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

function row(
  cardId: string,
  number: string,
  overrides: Partial<GiftCardPosReconcileRow> = {},
): GiftCardPosReconcileRow {
  return {
    cardId,
    number,
    status: 'DRAFT',
    signal: 'AMBIGUOUS_ZERO',
    pointsBalance: 0,
    preselected: false,
    amount: 0,
    memberNumber: Number(number),
    swiftPosMemberNumber: null,
    linkedManually: false,
    ...overrides,
  }
}

function preview(overrides: Partial<GiftCardPosReconcilePreview> = {}): GiftCardPosReconcilePreview {
  const rows = overrides.rows ?? [
    row('c1', '20260100', {
      signal: 'POS_BALANCE',
      pointsBalance: 120,
      preselected: true,
      amount: 120,
    }),
    row('c2', '20260001'),
    row('c3', '20260050', { signal: 'UNKNOWN', pointsBalance: null }),
    row('c4', '20260055'),
  ]
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'OK',
    error: null,
    fetchedAt: '2026-12-22T00:00:00.000Z',
    cached: false,
    currentYear: 2026,
    year: 2026,
    allYears: false,
    cardsTruncated: false,
    summary: {
      drafts: rows.length,
      posBalance: rows.filter((r) => r.signal === 'POS_BALANCE').length,
      ambiguousZero: rows.filter((r) => r.signal === 'AMBIGUOUS_ZERO').length,
      unknown: rows.filter((r) => r.signal === 'UNKNOWN').length,
      notInPos: rows.filter((r) => r.signal === 'NOT_IN_POS').length,
      ambiguous: rows.filter((r) => r.signal === 'AMBIGUOUS').length,
      notConnected: rows.filter((r) => r.signal === 'NOT_CONNECTED').length,
    },
    rows,
    ...overrides,
  }
}

function checkbox(number: string): HTMLInputElement {
  return screen.getByLabelText(`SELECT ${number}`) as HTMLInputElement
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  fetchMock.mockImplementation(() => jsonResponse(preview()))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GiftCardPosReconcilePanel', () => {
  it('renders the preview, preselects only pointsBalance > 0 and loads via GET', async () => {
    render(<GiftCardPosReconcilePanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS RECONCILE')).toBeInTheDocument()
    expect(await screen.findByText('20260001')).toBeInTheDocument()
    expect(screen.getByText('20260100')).toBeInTheDocument()
    expect(screen.getByText('20260050')).toBeInTheDocument()
    expect(screen.getByText('20260055')).toBeInTheDocument()

    expect(screen.getByText('SCOPE: 2026 SERIES')).toBeInTheDocument()
    expect(screen.getByText('DRAFTS: 4')).toBeInTheDocument()
    expect(screen.getByText('POS BALANCE: 1')).toBeInTheDocument()
    expect(screen.getByText('ZERO BALANCE: 2')).toBeInTheDocument()
    expect(screen.getByText('UNKNOWN: 1')).toBeInTheDocument()
    expect(screen.getByText('POINTS: $120.00')).toBeInTheDocument()
    expect(screen.getByText('AMOUNT $120.00')).toBeInTheDocument()
    expect(screen.getByText('POINTS: NOT PROVIDED')).toBeInTheDocument()
    expect(screen.getAllByText('ZERO BALANCE — CONFIRM').length).toBe(2)
    expect(screen.getByText('NO BALANCE DATA')).toBeInTheDocument()

    expect(checkbox('20260100').checked).toBe(true)
    expect(checkbox('20260001').checked).toBe(false)
    expect(checkbox('20260050').checked).toBe(false)
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (1)' })).toBeInTheDocument()

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit?]
    expect(url).toBe('/api/admin/gift-cards/reconcile-pos?venueId=v1')
    expect(String(init?.method ?? 'GET').toUpperCase()).toBe('GET')
  })

  it('supports manual row selection and a number-range quick select', async () => {
    render(<GiftCardPosReconcilePanel venueId="v1" />)
    await screen.findByText('20260001')

    fireEvent.click(checkbox('20260055'))
    expect(checkbox('20260055').checked).toBe(true)
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (2)' })).toBeInTheDocument()

    // Range 20260001-20260055 selects c2/c4 (c1=20260100 is outside, c3=20260050
    // inside — so expect c2, c3 and c4 added to the preselected c1).
    fireEvent.change(screen.getByLabelText('CARD NUMBER RANGE'), {
      target: { value: '20260001-20260055' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SELECT RANGE' }))
    expect(checkbox('20260001').checked).toBe(true)
    expect(checkbox('20260050').checked).toBe(true)
    expect(checkbox('20260055').checked).toBe(true)
    expect(checkbox('20260100').checked).toBe(true)
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (4)' })).toBeInTheDocument()

    // Toggling a row off is respected.
    fireEvent.click(checkbox('20260100'))
    expect(checkbox('20260100').checked).toBe(false)
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (3)' })).toBeInTheDocument()
  })

  it('shows range parse errors and selects nothing for an invalid range', async () => {
    render(<GiftCardPosReconcilePanel venueId="v1" />)
    await screen.findByText('20260001')

    fireEvent.change(screen.getByLabelText('CARD NUMBER RANGE'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: 'SELECT RANGE' }))
    expect(
      screen.getByText('INVALID CARD NUMBER "nope" — USE 8-DIGIT NUMBERS LIKE 20260001'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (1)' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('CARD NUMBER RANGE'), {
      target: { value: '20260001-20260002' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SELECT RANGE' }))
    // 20260001 matches; c1 stays preselected.
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (2)' })).toBeInTheDocument()
  })

  it('does not POST until confirmed, then posts selected ids, shows the result and refreshes', async () => {
    const onReconciled = vi.fn()
    let previewLoads = 0
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reconcile-pos') && String(init?.method ?? 'GET').toUpperCase() === 'POST') {
        return jsonResponse({ success: true, reconciled: 1, reconciledIds: ['c1'], skipped: [] })
      }
      previewLoads += 1
      return jsonResponse(
        previewLoads === 1
          ? preview()
          : preview({ rows: [row('c9', '20260012')], summary: { ...preview().summary, drafts: 1, posBalance: 0, ambiguousZero: 1, unknown: 0 } }),
      )
    })

    render(<GiftCardPosReconcilePanel venueId="v1" onReconciled={onReconciled} />)
    await screen.findByText('20260001')

    vi.mocked(window.confirm).mockReturnValueOnce(false)
    fireEvent.click(screen.getByRole('button', { name: 'APPLY SELECTED (1)' }))
    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(
      fetchMock.mock.calls.some(
        ([, init]) => String((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase() === 'POST',
      ),
    ).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: 'APPLY SELECTED (1)' }))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([, init]) => String((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase() === 'POST',
        ),
      ).toBe(true)
    })
    const confirmText = vi.mocked(window.confirm).mock.calls[1][0] as string
    expect(confirmText).toContain('MARK 1 DRAFT CARD AS USED IN SWIFT POS?')
    expect(confirmText).toContain('NOTHING IS WRITTEN TO SWIFT POS')

    const postCall = fetchMock.mock.calls.find(
      ([, init]) => String((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase() === 'POST',
    ) as [string, RequestInit]
    expect(postCall[0]).toBe('/api/admin/gift-cards/reconcile-pos?venueId=v1')
    expect(JSON.parse(String(postCall[1].body))).toEqual({ cardIds: ['c1'] })

    expect(
      await screen.findByText('RECONCILED 1 CARD — MARKED USED IN SWIFT POS'),
    ).toBeInTheDocument()
    await waitFor(() => expect(onReconciled).toHaveBeenCalledTimes(1))
    expect(previewLoads).toBe(2)
    expect(await screen.findByText('20260012')).toBeInTheDocument()
    expect(screen.queryByText('20260100')).toBeNull()
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (0)' })).toBeDisabled()
  })

  it('shows skipped cards in the apply notice and POSTs the ranged selection', async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reconcile-pos') && String(init?.method ?? 'GET').toUpperCase() === 'POST') {
        return jsonResponse({
          success: true,
          reconciled: 2,
          reconciledIds: ['c1', 'c2'],
          skipped: [{ id: 'x', number: '20260002', status: 'ISSUED' }],
        })
      }
      return jsonResponse(preview())
    })

    render(<GiftCardPosReconcilePanel venueId="v1" />)
    await screen.findByText('20260001')

    fireEvent.change(screen.getByLabelText('CARD NUMBER RANGE'), { target: { value: '20260001' } })
    fireEvent.click(screen.getByRole('button', { name: 'SELECT RANGE' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY SELECTED (2)' }))

    expect(
      await screen.findByText('RECONCILED 2 CARDS — SKIPPED 1: #20260002 (ISSUED)'),
    ).toBeInTheDocument()
    const postCall = fetchMock.mock.calls.find(
      ([, init]) => String((init as RequestInit | undefined)?.method ?? 'GET').toUpperCase() === 'POST',
    ) as [string, RequestInit]
    expect(JSON.parse(String(postCall[1].body))).toEqual({ cardIds: ['c1', 'c2'] })
  })

  it('shows apply errors inline and keeps the selection', async () => {
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reconcile-pos') && String(init?.method ?? 'GET').toUpperCase() === 'POST') {
        return jsonResponse({ error: 'COULD NOT RECONCILE GIFT CARDS' }, 500)
      }
      return jsonResponse(preview())
    })

    render(<GiftCardPosReconcilePanel venueId="v1" />)
    await screen.findByText('20260001')

    fireEvent.click(screen.getByRole('button', { name: 'APPLY SELECTED (1)' }))
    expect(await screen.findByText('COULD NOT RECONCILE GIFT CARDS')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (1)' })).toBeInTheDocument()
  })

  it('toggles ALL YEARS and refreshes with refresh=1', async () => {
    fetchMock
      .mockImplementationOnce(() => jsonResponse(preview()))
      .mockImplementationOnce(() =>
        jsonResponse(
          preview({
            allYears: true,
            year: null,
            rows: [
              row('c1', '20260100', {
                signal: 'POS_BALANCE',
                pointsBalance: 120,
                preselected: true,
                amount: 120,
              }),
              row('c8', '20270001', {
                signal: 'POS_BALANCE',
                pointsBalance: 10,
                preselected: true,
                amount: 10,
              }),
            ],
          }),
        ),
      )
      .mockImplementationOnce(() => jsonResponse(preview({ cached: false })))

    render(<GiftCardPosReconcilePanel venueId="v1" />)
    await screen.findByText('20260001')

    fireEvent.click(screen.getByRole('button', { name: 'ALL YEARS' }))
    expect(await screen.findByText('20270001')).toBeInTheDocument()
    expect(screen.getByText('SCOPE: ALL YEARS')).toBeInTheDocument()
    const allYearsCall = fetchMock.mock.calls[1] as [string, RequestInit?]
    expect(allYearsCall[0]).toBe('/api/admin/gift-cards/reconcile-pos?venueId=v1&allYears=1')

    fireEvent.click(screen.getByRole('button', { name: '↻ REFRESH' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3))
    const refreshCall = fetchMock.mock.calls[2] as [string, RequestInit?]
    expect(refreshCall[0]).toBe(
      '/api/admin/gift-cards/reconcile-pos?venueId=v1&allYears=1&refresh=1',
    )
  })

  it('shows the NOT CONNECTED state and still allows manual selection + apply', async () => {
    const notConnectedRows = [
      row('c2', '20260001', { signal: 'NOT_CONNECTED', pointsBalance: null, memberNumber: null }),
      row('c3', '20260002', { signal: 'NOT_CONNECTED', pointsBalance: null, memberNumber: null }),
    ]
    fetchMock.mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/reconcile-pos') && String(init?.method ?? 'GET').toUpperCase() === 'POST') {
        return jsonResponse({ success: true, reconciled: 1, reconciledIds: ['c2'], skipped: [] })
      }
      return jsonResponse(
        preview({
          state: 'NOT_CONNECTED',
          error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
          fetchedAt: null,
          rows: notConnectedRows,
        }),
      )
    })

    render(<GiftCardPosReconcilePanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS: NOT CONNECTED')).toBeInTheDocument()
    expect(
      screen.getByText('SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE'),
    ).toBeInTheDocument()
    expect(screen.getByText(/MANUAL SELECTION STILL WORKS/)).toBeInTheDocument()
    expect(checkbox('20260001').checked).toBe(false)
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (0)' })).toBeDisabled()

    fireEvent.click(checkbox('20260001'))
    expect(screen.getByRole('button', { name: 'APPLY SELECTED (1)' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: 'APPLY SELECTED (1)' }))
    expect(
      await screen.findByText('RECONCILED 1 CARD — MARKED USED IN SWIFT POS'),
    ).toBeInTheDocument()
  })

  it('shows API errors and unexpected responses without stale preview rows', async () => {
    fetchMock.mockImplementationOnce(() => jsonResponse({ error: 'COULD NOT LOAD SWIFT POS RECONCILE' }, 500))
    const { rerender } = render(<GiftCardPosReconcilePanel venueId="v1" />)
    expect(await screen.findByText('COULD NOT LOAD SWIFT POS RECONCILE')).toBeInTheDocument()
    expect(screen.queryByText('20260001')).toBeNull()

    fetchMock.mockImplementationOnce(() => jsonResponse({ nope: true }))
    rerender(<GiftCardPosReconcilePanel venueId="v2" />)
    expect(
      await screen.findByText('RECONCILE PREVIEW RETURNED AN UNEXPECTED RESPONSE'),
    ).toBeInTheDocument()
    expect(fetchMock.mock.calls[1][0]).toBe('/api/admin/gift-cards/reconcile-pos?venueId=v2')
  })

  it('clears the previous venue preview while the new venue loads', async () => {
    const pending = deferred<Response>()
    fetchMock
      .mockImplementationOnce(() => jsonResponse(preview({ venueId: 'v1' })))
      .mockImplementationOnce(() => pending.promise)

    const { rerender } = render(<GiftCardPosReconcilePanel venueId="v1" />)
    expect(await screen.findByText('20260001')).toBeInTheDocument()

    rerender(<GiftCardPosReconcilePanel venueId="v2" />)
    expect(screen.queryByText('20260001')).toBeNull()
    expect(screen.getByText('LOADING')).toBeInTheDocument()
    expect(fetchMock.mock.calls[1][0]).toBe('/api/admin/gift-cards/reconcile-pos?venueId=v2')

    await act(async () => {
      pending.resolve(
        response(
          preview({
            venueId: 'v2',
            rows: [row('c9', '20269999', { signal: 'POS_BALANCE', pointsBalance: 5, preselected: true, amount: 5 })],
          }),
        ),
      )
    })
    expect(await screen.findByText('20269999')).toBeInTheDocument()
    expect(screen.queryByText('20260001')).toBeNull()
  })
})
