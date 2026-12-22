import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SwiftPosGiftCardsPanel } from './SwiftPosGiftCardsPanel'

const fetchMock = vi.fn()

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response
}

const LOOKUPS = {
  state: 'OK',
  venueId: 'v1',
  venueName: 'VENUE V1',
  medias: [
    { id: '1', name: 'EFTPOS' },
    { id: '2', name: 'Gift Card Online' },
  ],
  products: [
    {
      code: 'GC-1',
      description: 'Gift Card $50',
      masterGroupKey: '12',
      masterGroupName: 'Global Group',
      active: true,
      discontinued: false,
    },
    {
      code: 'GC-2',
      description: 'Gift Card $100',
      masterGroupKey: '12',
      masterGroupName: 'Global Group',
      active: true,
      discontinued: false,
    },
  ],
  masterGroups: [{ key: '12', name: 'Global Group' }],
  memberTypes: [{ value: '4', text: 'Gift Cards', groupDescription: null }],
  truncated: false,
  error: null,
}

const SAVED_CONFIG = {
  version: 1,
  enabled: true,
  syncStartDate: '2026-12-01',
  purchaseProductCodes: ['GC-1', 'GC-OLD'],
  purchaseMasterGroups: ['12'],
  redemptionMediaIds: ['1'],
  media: [
    { mediaId: '1', mediaName: 'EFTPOS', fundingSource: 'ON_SITE', label: null },
    { mediaId: '9', mediaName: 'Old Finaliser', fundingSource: 'COMPLIMENTARY', label: null },
  ],
}

function mockApis(overrides: {
  venues?: unknown
  lookups?: unknown
  lookupsStatus?: number
  putResponse?: unknown
  putStatus?: number
} = {}) {
  fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/venues') && method === 'PUT') {
      const body = JSON.parse(String(init?.body ?? '{}'))
      return Promise.resolve(
        response(
          overrides.putResponse ?? {
            id: 'v1',
            swiftPosGiftCardConfig: body.swiftPosGiftCardConfig,
          },
          overrides.putStatus ?? 200,
        ),
      )
    }
    if (url.startsWith('/api/admin/venues')) {
      return Promise.resolve(
        response(
          overrides.venues ?? [
            { id: 'v1', name: 'VENUE V1', swiftPosGiftCardConfig: SAVED_CONFIG },
          ],
        ),
      )
    }
    if (url.startsWith('/api/admin/swiftpos/gift-cards/lookups')) {
      return Promise.resolve(response(overrides.lookups ?? LOOKUPS, overrides.lookupsStatus ?? 200))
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

describe('SwiftPosGiftCardsPanel (#568 Phase 2)', () => {
  it('shows a read-only notice and makes no requests under ALL VENUES', async () => {
    mockApis()
    render(<SwiftPosGiftCardsPanel venueId="" />)

    expect(screen.getByText('SWIFT POS GIFT CARD MAPPING')).toBeInTheDocument()
    expect(screen.getByText(/ALL VENUES IS READ-ONLY/)).toBeInTheDocument()
    expect(screen.queryByText('SAVE MAPPING')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('loads the saved mapping and lookups, merging saved-but-missing options', async () => {
    mockApis()
    render(<SwiftPosGiftCardsPanel venueId="v1" />)

    expect(await screen.findByText('SWIFT POS GIFT CARD MAPPING')).toBeInTheDocument()
    expect(
      await screen.findByText(/GC-OLD — SAVED \(NOT IN SWIFTPOS LIST\)/),
    ).toBeInTheDocument()
    expect(screen.getByText('MAPPING: ENABLED')).toBeInTheDocument()
    expect(screen.getByText('PURCHASE PRODUCTS: 2')).toBeInTheDocument()
    expect(screen.getByText('PURCHASE MASTER GROUPS: 1')).toBeInTheDocument()
    expect(screen.getByText('REDEMPTION FINALISERS: 1')).toBeInTheDocument()
    expect(screen.getByText('MAPPED FINALISERS: 2')).toBeInTheDocument()
    expect(screen.getByText('UNMAPPED LIVE FINALISERS: 1')).toBeInTheDocument()
    expect(screen.getByText('SAVED NOT IN SWIFT POS: 2')).toBeInTheDocument()
    expect(screen.getByText(/UNMAPPED LIVE FINALISERS: 2/)).toBeInTheDocument()
    expect(
      (screen.getByLabelText('FUNDING SOURCE 1') as HTMLSelectElement).value,
    ).toBe('ON_SITE')
    expect(
      (screen.getByLabelText('REDEMPTION FINALISER 1') as HTMLInputElement).checked,
    ).toBe(true)
    expect(
      (screen.getByLabelText('REDEMPTION FINALISER 2') as HTMLInputElement).checked,
    ).toBe(false)
    expect(screen.getByText('2 — Gift Card Online')).toBeInTheDocument()
    expect(screen.getByText(/9 — Old Finaliser — SAVED \(NOT IN SWIFTPOS LIST\)/)).toBeInTheDocument()
  })

  it('edits product, master group, redemption and funding mapping and saves via venue PUT', async () => {
    mockApis()
    render(<SwiftPosGiftCardsPanel venueId="v1" />)
    await screen.findByText('MAPPING: ENABLED')

    fireEvent.click(screen.getByLabelText('PURCHASE PRODUCT GC-2'))
    fireEvent.click(screen.getByLabelText('PURCHASE MASTER GROUP 12')) // uncheck
    fireEvent.click(screen.getByLabelText('REDEMPTION FINALISER 2'))
    fireEvent.change(screen.getByLabelText('FUNDING SOURCE 2'), {
      target: { value: 'OTHER' },
    })
    fireEvent.change(screen.getByLabelText('FUNDING LABEL 2'), {
      target: { value: 'Board Room Charge' },
    })
    fireEvent.click(screen.getByText('SAVE MAPPING'))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/venues/v1' && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1].body))
      expect(body.swiftPosGiftCardConfig).toMatchObject({
        enabled: true,
        syncStartDate: '2026-12-01',
        purchaseProductCodes: ['GC-1', 'GC-2', 'GC-OLD'],
        purchaseMasterGroups: [],
        redemptionMediaIds: ['1', '2'],
      })
      const media = body.swiftPosGiftCardConfig.media as Array<Record<string, unknown>>
      expect(media).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            mediaId: '2',
            mediaName: 'Gift Card Online',
            fundingSource: 'OTHER',
            label: 'Board Room Charge',
          }),
        ]),
      )
    })
    expect(await screen.findByText('GIFT CARD MAPPING SAVED')).toBeInTheDocument()
  })

  it('keeps saved entries editable on a PARTIAL lookups outage and lets them be removed', async () => {
    mockApis({
      lookups: {
        state: 'PARTIAL',
        medias: [],
        products: [],
        masterGroups: [],
        memberTypes: [],
        mediasError: 'NOT AVAILABLE ON THIS SWIFTDOSNET BUILD',
        productsError: 'COULD NOT READ SWIFT POS',
        truncated: false,
        error: 'SOME SWIFT POS LOOKUPS ARE UNAVAILABLE',
      },
    })
    render(<SwiftPosGiftCardsPanel venueId="v1" />)

    expect(
      await screen.findByText('SWIFT POS: PARTIAL LOOKUPS — SOME OPTIONS UNAVAILABLE'),
    ).toBeInTheDocument()
    expect(screen.getByText(/FINALISERS: NOT AVAILABLE ON THIS SWIFTDOSNET BUILD/)).toBeInTheDocument()
    expect(await screen.findByText(/9 — Old Finaliser — SAVED \(NOT IN SWIFTPOS LIST\)/)).toBeInTheDocument()
    expect(screen.getByText(/SAVED NOT IN SWIFT POS: 6/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('FUNDING SOURCE 1'), { target: { value: '' } })
    fireEvent.click(screen.getByLabelText('PURCHASE PRODUCT GC-OLD'))
    fireEvent.click(screen.getByText('SAVE MAPPING'))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/venues/v1' && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1].body))
      expect(body.swiftPosGiftCardConfig.media.map((m: { mediaId: string }) => m.mediaId)).toEqual([
        '9',
      ])
      expect(body.swiftPosGiftCardConfig.purchaseProductCodes).toEqual(['GC-1'])
    })
  })

  it('imports finaliser names from SwiftPOS with refresh=1 and updates saved names', async () => {
    let refreshed = false
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/venues') && method === 'PUT') {
        return Promise.resolve(response({ id: 'v1', swiftPosGiftCardConfig: { ...SAVED_CONFIG, media: [] } }))
      }
      if (url.startsWith('/api/admin/venues')) {
        return Promise.resolve(
          response([
            {
              id: 'v1',
              swiftPosGiftCardConfig: {
                ...SAVED_CONFIG,
                media: [
                  { mediaId: '5', mediaName: null, fundingSource: 'ON_SITE', label: null },
                ],
              },
            },
          ]),
        )
      }
      if (url.startsWith('/api/admin/swiftpos/gift-cards/lookups')) {
        if (url.includes('refresh=1')) refreshed = true
        return Promise.resolve(
          response(
            refreshed
              ? {
                  ...LOOKUPS,
                  medias: [{ id: '5', name: 'EFTPOS TERMINAL' }],
                }
              : { ...LOOKUPS, medias: [] },
          ),
        )
      }
      return Promise.resolve(response({}))
    })
    render(<SwiftPosGiftCardsPanel venueId="v1" />)
    await screen.findByText('MAPPING: ENABLED')

    fireEvent.click(screen.getByText('IMPORT FINALISER NAMES'))
    expect(
      await screen.findByText('IMPORTED 1 FINALISER NAMES FROM SWIFT POS'),
    ).toBeInTheDocument()
    expect(refreshed).toBe(true)

    fireEvent.click(screen.getByText('SAVE MAPPING'))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/venues/v1' && init?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String(put![1].body))
      expect(body.swiftPosGiftCardConfig.media[0]).toMatchObject({
        mediaId: '5',
        mediaName: 'EFTPOS TERMINAL',
      })
    })
  })

  it('shows a server validation error from the venue PUT', async () => {
    mockApis({
      putStatus: 422,
      putResponse: { error: 'MEDIA 2 NEEDS A READABLE LABEL FOR OTHER' },
    })
    render(<SwiftPosGiftCardsPanel venueId="v1" />)
    await screen.findByText('MAPPING: ENABLED')

    fireEvent.click(screen.getByText('SAVE MAPPING'))
    expect(
      await screen.findByText('MEDIA 2 NEEDS A READABLE LABEL FOR OTHER'),
    ).toBeInTheDocument()
  })
})
