import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { GiftCardPosSyncPanel } from './GiftCardPosSyncPanel'
import type { GiftCardPosSyncStatus } from '@/lib/gift-card-pos-activity'

const fetchMock = vi.fn()

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

function status(overrides: Partial<GiftCardPosSyncStatus> = {}): GiftCardPosSyncStatus {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    state: 'READY',
    stateMessage: null,
    connected: true,
    config: {
      enabled: true,
      hasPurchase: true,
      hasRedemption: true,
      ready: true,
      syncStartDate: null,
      purchaseProducts: 1,
      purchaseMasterGroups: 0,
      redemptionMedia: 1,
      mappedMedia: 1,
    },
    persistence: {
      purchaseCursor: '100',
      redemptionCursor: '200',
      cursorUpdatedAt: '2026-12-22T00:00:00.000Z',
      lastAttemptAt: '2026-12-22T00:00:00.000Z',
      lastSuccessAt: '2026-12-22T00:00:00.000Z',
      lastStatus: 'COMPLETE',
      lastError: null,
      running: false,
      runningSince: null,
      runningTrigger: null,
    },
    lastRun: {
      id: 'run-1',
      venueId: 'v1',
      trigger: 'MANUAL',
      status: 'COMPLETE',
      fetchedRows: 3,
      eventsTotal: 2,
      applied: 1,
      skipped: 1,
      conflicts: 0,
      unmapped: 1,
      pages: 1,
      calls: 2,
      windowFrom: null,
      windowTo: null,
      purchaseCursorBefore: null,
      purchaseCursorAfter: '100',
      redemptionCursorBefore: null,
      redemptionCursorAfter: '200',
      error: null,
      triggeredById: 'staff-1',
      triggeredByName: 'BEA',
      summary: null,
      durationMs: 1200,
      startedAt: '2026-12-22T00:00:00.000Z',
      finishedAt: '2026-12-22T00:00:01.200Z',
    },
    recentRuns: [],
    recentEvents: [],
    unmapped: [
      {
        mediaType: '32',
        mediaDescription: 'Mystery Tender',
        events: 1,
        amount: 30,
        sampleTransactions: ['100'],
      },
    ],
    drift: [
      {
        cardId: 'card-1',
        number: '20260001',
        memberNumber: 200,
        localBalance: 20,
        posBalance: 25,
        delta: -5,
        negativeBalance: false,
      },
    ],
    warnings: ['CARD #20260001 BALANCE DIFFERS FROM SWIFT POS'],
    ...overrides,
  }
}

const PREVIEW = {
  state: 'OK',
  venueId: 'v1',
  venueName: 'VENUE V1',
  generatedAt: '2026-12-22T00:00:00.000Z',
  windowFrom: '2026-09-22T11:00:00.000Z',
  windowTo: '2026-12-22T00:00:00.000Z',
  fetch: {
    fetchedRows: 2,
    eventsTotal: 1,
    duplicates: 1,
    applied: 1,
    skipped: 0,
    conflicts: 0,
    unmapped: 1,
    pages: 1,
    calls: 2,
    pageCapReached: false,
  },
  unmapped: [],
  drift: [],
  warnings: [],
  sample: [
    {
      externalKey: 'purchase:100:1',
      kind: 'PURCHASE',
      status: 'APPLIED',
      reason: null,
      occurredAt: '2026-12-21T00:00:00.000Z',
      transactionNumber: '100',
      receiptNumber: '5100',
      cardNumber: '200',
      amount: 50,
      productCode: 'GIFTCARD',
      mediaType: null,
      fundingSource: null,
      fundingLabel: null,
      wooOrderId: null,
      warning: null,
    },
  ],
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('GiftCardPosSyncPanel', () => {
  it('renders last-sync status, counts, unmapped finalisers and drift from the GET', async () => {
    fetchMock.mockImplementation(async () => response(status()))
    render(<GiftCardPosSyncPanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS GIFT-CARD ACTIVITY')).toBeTruthy()
    expect(await screen.findByText('APPLIED: 1')).toBeTruthy()
    expect(screen.getByText('SKIPPED: 1')).toBeTruthy()
    expect(screen.getByText('CONFLICT: 0')).toBeTruthy()
    expect(screen.getByText('UNMAPPED: 1')).toBeTruthy()
    expect(screen.getByText('MEDIA 32 — Mystery Tender')).toBeTruthy()
    expect(screen.getByText('1 EVENT — $30.00')).toBeTruthy()
    expect(screen.getByText('CARD #20260001')).toBeTruthy()
    expect(screen.getByText(/LOCAL \$20\.00 \/ SWIFT POS \$25\.00/)).toBeTruthy()
    expect(screen.getByText('CARD #20260001 BALANCE DIFFERS FROM SWIFT POS')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'PREVIEW' })).not.toBeDisabled()
    expect(screen.getByRole('button', { name: 'SYNC NOW' })).not.toBeDisabled()

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit?]
    expect(url).toBe('/api/admin/gift-cards/pos-sync?venueId=v1')
    expect(String(init?.method ?? 'GET').toUpperCase()).toBe('GET')
  })

  it('shows honest disabled states and disables both actions', async () => {
    fetchMock.mockImplementation(async () =>
      response(
        status({
          state: 'DISABLED',
          stateMessage:
            'SWIFT POS GIFT-CARD ACTIVITY SYNC IS DISABLED — ENABLE IT IN SETTINGS → SWIFT POS → GIFT CARDS',
          config: { ...status().config, enabled: false, ready: false },
        }),
      ),
    )
    render(<GiftCardPosSyncPanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS GIFT-CARD ACTIVITY: DISABLED')).toBeTruthy()
    expect(screen.getByText(/ENABLE IT IN SETTINGS/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'PREVIEW' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'SYNC NOW' })).toBeDisabled()
  })

  it('runs a read-only preview via POST mode PREVIEW and shows its counts', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return response({ success: true, mode: 'PREVIEW', preview: PREVIEW })
      }
      return response(status())
    })
    render(<GiftCardPosSyncPanel venueId="v1" />)
    await screen.findByText('APPLIED: 1')

    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))

    expect(await screen.findByText('PREVIEW — READ ONLY, NOTHING WRITTEN')).toBeTruthy()
    expect(screen.getByText('TO APPLY: 1')).toBeTruthy()
    expect(screen.getByText('EVENTS: 1')).toBeTruthy()
    expect(screen.getByText('DUPLICATES: 1')).toBeTruthy()
    expect(screen.getByText(/PURCHASE #200 \$50\.00/)).toBeTruthy()
    const post = fetchMock.mock.calls.find(([, init]) => (init?.method ?? 'GET') === 'POST')
    expect(post).toBeTruthy()
    expect(post?.[0]).toBe('/api/admin/gift-cards/pos-sync')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ mode: 'PREVIEW', venueId: 'v1' })
    expect(window.confirm).not.toHaveBeenCalled()
  })

  it('confirms SYNC NOW, applies via POST mode APPLY, reports counts and refreshes', async () => {
    let getCount = 0
    const onSynced = vi.fn()
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return response({
          success: true,
          mode: 'APPLY',
          run: {
            ...status().lastRun!,
            status: 'COMPLETE',
            applied: 2,
            skipped: 0,
            conflicts: 0,
            unmapped: 0,
          },
        })
      }
      getCount += 1
      return response(
        status({
          lastRun: {
            ...status().lastRun!,
            applied: getCount > 1 ? 2 : 1,
          },
        }),
      )
    })
    render(<GiftCardPosSyncPanel venueId="v1" onSynced={onSynced} />)
    await screen.findByText('APPLIED: 1')

    fireEvent.click(screen.getByRole('button', { name: 'SYNC NOW' }))

    await waitFor(() => expect(onSynced).toHaveBeenCalledTimes(1))
    expect(window.confirm).toHaveBeenCalledTimes(1)
    expect(await screen.findByText('SYNC COMPLETE — APPLIED 2, SKIPPED 0, CONFLICT 0, UNMAPPED 0')).toBeTruthy()
    const post = fetchMock.mock.calls.find(([, init]) => (init?.method ?? 'GET') === 'POST')
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ mode: 'APPLY', venueId: 'v1' })
    // Status reloaded after apply.
    expect(getCount).toBe(2)
  })

  it('does not apply when the confirmation is cancelled', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(false)
    fetchMock.mockImplementation(async () => response(status()))
    render(<GiftCardPosSyncPanel venueId="v1" />)
    await screen.findByText('APPLIED: 1')

    fireEvent.click(screen.getByRole('button', { name: 'SYNC NOW' }))

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls.every(([, init]) => (init?.method ?? 'GET') !== 'POST')).toBe(true)
  })

  it('shows the friendly SwiftDOSnet build message when the endpoint returns 404', async () => {
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      if ((init?.method ?? 'GET') === 'POST') {
        return response(
          {
            error:
              'SWIFT POS GIFT-CARD ACTIVITY IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — BUILD main+abc1234 — UPDATE SWIFTDOSNET',
            state: 'NOT_AVAILABLE',
            build: 'main+abc1234',
          },
          404,
        )
      }
      return response(status())
    })
    render(<GiftCardPosSyncPanel venueId="v1" />)
    await screen.findByText('APPLIED: 1')

    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))

    expect(
      await screen.findByText(/NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — BUILD main\+abc1234/),
    ).toBeTruthy()
  })
})
