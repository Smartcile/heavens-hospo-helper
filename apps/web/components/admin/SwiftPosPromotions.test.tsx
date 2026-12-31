import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SwiftPosPromotions } from './SwiftPosPromotions'

const fetchMock = vi.fn()

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

const COUNTS = {
  PROMOTION: 1,
  HAPPY_HOUR: 0,
  DISCOUNT: 1,
  MIX_MATCH: 1,
  COMBO: 0,
  PRICE_LEVEL: 1,
}

const DEFINITIONS = [
  {
    id: 'row-25',
    section: 'PROMOTION',
    externalId: '25',
    name: 'Cocktail Happy Hour',
    kind: '1',
    active: true,
    startsOn: '1970-01-01T00:00:00',
    endsOn: '2050-12-31T00:00:00',
    daysOfWeek: 127,
    startTime: '15:00:00',
    endTime: '23:59:59',
    locations: '1',
    priceLevels: null,
    familyId: null,
    detail: { items: [{ inventoryCode: 'APEROL', promotionPrice: 14 }] },
    lastSyncedAt: '2026-12-30T00:00:00.000Z',
    lifecycle: 'ACTIVE',
  },
  {
    id: 'row-11',
    section: 'DISCOUNT',
    externalId: '11',
    name: '10% Discount',
    kind: '0',
    active: true,
    startsOn: '2026-01-01T00:00:00',
    endsOn: '2026-12-31T00:00:00',
    daysOfWeek: 127,
    startTime: '09:00:00',
    endTime: '17:00:00',
    locations: '1,2',
    priceLevels: '1',
    familyId: null,
    detail: { discountAmount: 10, autoApply: true },
    lastSyncedAt: '2026-12-30T00:00:00.000Z',
    lifecycle: 'ENDED',
  },
  {
    id: 'row-2',
    section: 'MIX_MATCH',
    externalId: '2',
    name: 'Kids Eat Free Promo',
    kind: '3',
    active: null,
    startsOn: null,
    endsOn: null,
    daysOfWeek: null,
    startTime: null,
    endTime: null,
    locations: '1',
    priceLevels: '1',
    familyId: '47',
    detail: {
      values: [],
      strings: [],
      familyProducts: [{ familyId: '47', productCode: 'KIDS-PIZZA' }],
    },
    lastSyncedAt: '2026-12-30T00:00:00.000Z',
    lifecycle: 'UPCOMING',
  },
  {
    id: 'row-pl1',
    section: 'PRICE_LEVEL',
    externalId: '1',
    name: 'Eatery',
    kind: null,
    active: null,
    startsOn: null,
    endsOn: null,
    daysOfWeek: null,
    startTime: null,
    endTime: null,
    locations: null,
    priceLevels: null,
    familyId: null,
    detail: { description: 'Normal/Eatery', displayName: 'Eatery' },
    lastSyncedAt: '2026-12-30T00:00:00.000Z',
    lifecycle: 'ACTIVE',
  },
]

function stateBody(overrides: Record<string, unknown> = {}) {
  return {
    venueId: 'v1',
    venueName: 'VENUE V1',
    canEdit: true,
    connected: true,
    sourceError: null,
    counts: COUNTS,
    definitions: DEFINITIONS,
    syncState: {
      lastAttemptAt: '2026-12-30T00:00:00.000Z',
      lastSuccessAt: '2026-12-30T00:00:00.000Z',
      lastStatus: 'OK',
      lastError: null,
      lastTrigger: 'MANUAL',
      definitionCount: 4,
      sectionCounts: COUNTS,
      running: false,
    },
    ...overrides,
  }
}

function mockApis(overrides: { state?: unknown; stateStatus?: number; post?: unknown; postStatus?: number } = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'POST' && url === '/api/admin/swiftpos/promotions') {
      return Promise.resolve(
        response(
          overrides.post ?? {
            ok: true,
            state: 'OK',
            counts: { create: 1, update: 0, unchanged: 3, deactivate: 0, total: 4 },
          },
          overrides.postStatus ?? 200,
        ),
      )
    }
    if (url.startsWith('/api/admin/swiftpos/promotions')) {
      return Promise.resolve(
        response(overrides.state ?? stateBody(), overrides.stateStatus ?? 200),
      )
    }
    return Promise.resolve(response({}))
  })
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('SwiftPosPromotions (#671)', () => {
  it('is read-only under ALL VENUES and makes no requests', () => {
    mockApis()
    render(<SwiftPosPromotions venueId="" />)

    expect(screen.getByText('SWIFT POS PROMOTIONS & DISCOUNTS')).toBeInTheDocument()
    expect(screen.getByText(/ALL VENUES IS READ-ONLY/)).toBeInTheDocument()
    expect(screen.queryByText('REFRESH')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('loads local definitions, shows section tabs/counts and the lifecycle chip', async () => {
    mockApis()
    render(<SwiftPosPromotions venueId="v1" />)

    await waitFor(() => expect(screen.getByText(/Cocktail Happy Hour/)).toBeInTheDocument())
    expect(fetchMock).toHaveBeenCalledWith('/api/admin/swiftpos/promotions?venueId=v1')
    expect(screen.getByRole('button', { name: 'PROMOTIONS (1)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'MIX & MATCH (1)' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'PRICE LEVELS (1)' })).toBeInTheDocument()
    expect(screen.getByText(/TYPE 1 · 1 ITEM/)).toBeInTheDocument()
    expect(screen.getByText('APEROL')).toBeInTheDocument()
    expect(screen.getByText(/1970-01-01 → 2050-12-31/)).toBeInTheDocument()
    expect(screen.getByText('ACTIVE')).toBeInTheDocument()
    expect(screen.getByText(/LAST SYNC:/)).toBeInTheDocument()
    expect(screen.getByText('2026-12-30 00:00')).toBeInTheDocument()
  })

  it('switches sections and renders mix-and-match definitions with UPCOMING/ENDED chips', async () => {
    mockApis()
    render(<SwiftPosPromotions venueId="v1" />)
    await waitFor(() => expect(screen.getByText(/Cocktail Happy Hour/)).toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: 'MIX & MATCH (1)' }))
    expect(screen.getByText(/Kids Eat Free Promo/)).toBeInTheDocument()
    expect(screen.getByText('KIDS-PIZZA')).toBeInTheDocument()
    expect(screen.getByText(/TYPE 3 · FAMILY 47 · 1 PRODUCT/)).toBeInTheDocument()
    expect(screen.getByText('UPCOMING')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'DISCOUNTS (1)' }))
    expect(screen.getByText(/10% Discount/)).toBeInTheDocument()
    expect(screen.getByText('ENDED')).toBeInTheDocument()
  })

  it('refreshes via POST and reloads the local state', async () => {
    mockApis()
    render(<SwiftPosPromotions venueId="v1" />)
    await waitFor(() => expect(screen.getByText(/Cocktail Happy Hour/)).toBeInTheDocument())

    fireEvent.click(screen.getByText('REFRESH'))

    await waitFor(() =>
      expect(screen.getByText(/SYNCED — 1 NEW · 0 UPDATED · 3 UNCHANGED · 0 ENDED/)).toBeInTheDocument(),
    )
    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')
    expect(post).toBeTruthy()
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({ venueId: 'v1' })
    // GET called twice: on mount + after sync.
    expect(
      fetchMock.mock.calls.filter(([url, init]) => String(url).startsWith('/api/admin/swiftpos/promotions') && (init?.method ?? 'GET') === 'GET'),
    ).toHaveLength(2)
  })

  it('shows the honest NOT_AVAILABLE copy when an older SwiftDOSnet build returns 404', async () => {
    mockApis({
      post: {
        ok: false,
        state: 'NOT_AVAILABLE',
        error: 'SWIFTPOS PROMOTIONS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD — UPDATE SWIFTDOSNET (CONTRACT §5.13)',
      },
    })
    render(<SwiftPosPromotions venueId="v1" />)
    await waitFor(() => expect(screen.getByText(/Cocktail Happy Hour/)).toBeInTheDocument())

    fireEvent.click(screen.getByText('REFRESH'))

    await waitFor(() =>
      expect(
        screen.getByText(/SWIFTPOS PROMOTIONS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD/),
      ).toBeInTheDocument(),
    )
  })

  it('disables REFRESH when read-only or not connected and explains why', async () => {
    mockApis({ state: stateBody({ canEdit: false }) })
    const { unmount } = render(<SwiftPosPromotions venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(/YOU DO NOT HAVE PERMISSION TO SYNC/)).toBeInTheDocument(),
    )
    expect(screen.getByText('REFRESH').closest('button')).toBeDisabled()
    unmount()

    fetchMock.mockReset()
    mockApis({
      state: stateBody({
        connected: false,
        sourceError: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
      }),
    })
    render(<SwiftPosPromotions venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(/SWIFTPOS NOT CONNECTED/)).toBeInTheDocument(),
    )
    expect(screen.getByText('REFRESH').closest('button')).toBeDisabled()
  })

  it('shows never-synced empty copy and surfaces the persisted last error', async () => {
    mockApis({
      state: stateBody({
        definitions: [],
        counts: { PROMOTION: 0, HAPPY_HOUR: 0, DISCOUNT: 0, MIX_MATCH: 0, COMBO: 0, PRICE_LEVEL: 0 },
        syncState: {
          lastAttemptAt: '2026-12-30T00:00:00.000Z',
          lastSuccessAt: null,
          lastStatus: 'NOT_AVAILABLE',
          lastError: 'SWIFTPOS PROMOTIONS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD',
          lastTrigger: 'MANUAL',
          definitionCount: 0,
          sectionCounts: null,
          running: false,
        },
      }),
    })
    render(<SwiftPosPromotions venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText(/NO PROMOTIONS SYNCED YET/)).toBeInTheDocument(),
    )
    expect(screen.getByText(/NEVER SYNCED/)).toBeInTheDocument()
    expect(screen.getByText(/LAST SYNC ERROR \(NOT_AVAILABLE\)/)).toBeInTheDocument()
  })

  it('shows NO ACCESS on a 403 GET', async () => {
    mockApis({ state: { error: 'Forbidden' }, stateStatus: 403 })
    render(<SwiftPosPromotions venueId="v1" />)
    await waitFor(() =>
      expect(screen.getByText('NO ACCESS TO SWIFT POS PROMOTIONS.')).toBeInTheDocument(),
    )
  })
})
