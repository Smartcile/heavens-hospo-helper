import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StockPostingPreviewDrawer } from './StockPostingPreviewDrawer'
import type { StockPreview } from '@/lib/stock-ledger'

const PREVIEW: StockPreview = {
  source: 'ORDER',
  venueId: 'v1',
  postingKey: 'stock:v1:ORDER:DAY:2026-12-15',
  readOnly: true,
  context: { date: '2026-12-15', orders: 1, ordersScanned: 2 },
  totals: { lines: 1, items: 1, negative: 0 },
  lines: [
    {
      inventoryItemId: 'i1',
      name: 'FLOUR',
      unit: 'G',
      requiredQty: 300,
      movementQty: -300,
      onHandQty: 1000,
      balanceSource: 'LEDGER',
      balanceAfter: 700,
    },
  ],
  warnings: [
    {
      kind: 'SHARED_PRODUCT',
      message: 'WINE IS A SHARED PRODUCT — SELLING IT WOULD DEDUCT THE OWNER VENUE STOCK (SKIPPED)',
    },
  ],
}

const fetchMock = vi.fn()

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => PREVIEW,
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('StockPostingPreviewDrawer', () => {
  it('renders nothing when the viewer lacks the inventory view grant', () => {
    render(
      <StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView={false} />,
    )
    expect(screen.queryByTestId('stock-preview-drawer')).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('renders nothing while closed', () => {
    render(
      <StockPostingPreviewDrawer isOpen={false} onClose={vi.fn()} venueId="v1" canView />,
    )
    expect(screen.queryByTestId('stock-preview-drawer')).toBeNull()
  })

  it('says clearly that no stock has been changed', async () => {
    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />)
    const banner = await screen.findByTestId('preview-only-banner')
    expect(banner.textContent).toMatch(/PREVIEW ONLY — NO STOCK HAS BEEN CHANGED/)
    expect(banner.textContent).toMatch(/NEVER DECREMENTED/)
  })

  it('shows the proposed posting key, lines, balances and warnings', async () => {
    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />)

    expect(await screen.findByText('stock:v1:ORDER:DAY:2026-12-15')).toBeTruthy()
    expect(screen.getByText('FLOUR')).toBeTruthy()
    expect(screen.getByText('LEDGER')).toBeTruthy()
    expect(screen.getByText('-300 G')).toBeTruthy()
    expect(screen.getByText('1 KG')).toBeTruthy()
    expect(screen.getByText('700 G')).toBeTruthy()
    expect(screen.getByText('SHARED_PRODUCT')).toBeTruthy()
    expect(screen.getByText('1/2 ORDERS')).toBeTruthy()
  })

  it('offers no POST / APPLY / CONFIRM action — the preview cannot write', async () => {
    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />)
    await screen.findByText('FLOUR')

    const forbidden = screen
      .getAllByRole('button')
      .map((button) => button.textContent?.trim().toUpperCase() ?? '')
      .filter((text) => /^(POST|APPLY|CONFIRM|SAVE)\b/.test(text))
    expect(forbidden).toEqual([])
  })

  it('shows the server error instead of a fake empty preview', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' }),
    })
    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />)
    expect(await screen.findByText(/SWIFTPOS NOT CONNECTED/)).toBeTruthy()
  })

  it('requests the SwiftPOS range when that tab is selected', async () => {
    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />)
    await screen.findByText('FLOUR')

    fireEvent.click(screen.getByText('SWIFTPOS SALES'))

    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((call) => String(call[0]))
      expect(urls.some((url) => url.includes('source=SWIFTPOS_SALES'))).toBe(true)
    })
  })

  it('calls the preview endpoint scoped to the venue', async () => {
    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />)
    await screen.findByText('FLOUR')

    const url = String(fetchMock.mock.calls[0][0])
    expect(url).toContain('/api/admin/stock-posting/preview?')
    expect(url).toContain('source=ORDER')
    expect(url).toContain('venueId=v1')
    expect(url).toMatch(/date=\d{4}-\d{2}-\d{2}/)
  })

  it('loads the completed stocktake picker and previews the chosen record', async () => {
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.startsWith('/api/admin/stocktake')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { id: 's1', date: '2026-12-14T00:00:00.000Z', status: 'COMPLETED', _count: { lineItems: 12 } },
            { id: 's2', date: '2026-12-13T00:00:00.000Z', status: 'IN_PROGRESS', _count: { lineItems: 3 } },
          ],
        }
      }
      if (url.includes('source=STOCKTAKE')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...PREVIEW,
            source: 'STOCKTAKE' as const,
            postingKey: 'stock:v1:STOCKTAKE:s1',
            context: { recordId: 's1' },
            lines: [],
            warnings: [],
          }),
        }
      }
      return { ok: true, status: 200, json: async () => PREVIEW }
    })

    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />)
    await screen.findByText('FLOUR')

    fireEvent.click(screen.getByText('STOCKTAKE'))

    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]).startsWith('/api/admin/stocktake'))).toBe(
        true,
      )
    })

    const select = screen.getByRole('combobox') as HTMLSelectElement
    await waitFor(() => expect(select.value).toBe('s1'))
    // Only COMPLETED counts are offered (a count in progress cannot be posted).
    expect(Array.from(select.options).some((o) => o.textContent?.includes('IN_PROGRESS'))).toBe(false)
    expect(select.options[1].textContent).toContain('2026-12-14')

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          (call) => String(call[0]).includes('source=STOCKTAKE') && String(call[0]).includes('recordId=s1'),
        ),
      ).toBe(true)
    })
    expect(await screen.findByText('stock:v1:STOCKTAKE:s1')).toBeTruthy()
  })

  it('reloads the stocktake list when the venue changes while the drawer is open', async () => {
    fetchMock.mockImplementation(async (input: unknown) => {
      const url = String(input)
      if (url.startsWith('/api/admin/stocktake')) {
        return { ok: true, status: 200, json: async () => [] }
      }
      return { ok: true, status: 200, json: async () => PREVIEW }
    })

    const { rerender } = render(
      <StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v1" canView />,
    )
    await screen.findByText('FLOUR')
    fireEvent.click(screen.getByText('STOCKTAKE'))
    await waitFor(() => {
      expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('venueId=v1'))).toBe(true)
    })

    rerender(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId="v2" canView />)

    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          (call) =>
            String(call[0]).startsWith('/api/admin/stocktake') &&
            String(call[0]).includes('venueId=v2'),
        ),
      ).toBe(true)
    })
  })

  it('never lists stocktakes without a venue (ALL VENUES)', async () => {
    render(<StockPostingPreviewDrawer isOpen onClose={vi.fn()} venueId={null} canView />)
    await screen.findByText('FLOUR')

    fireEvent.click(screen.getByText('STOCKTAKE'))

    expect(await screen.findByText('SELECT A VENUE IN THE LEFT PANEL')).toBeTruthy()
    expect(fetchMock.mock.calls.some((call) => String(call[0]).startsWith('/api/admin/stocktake'))).toBe(
      false,
    )
  })
})
