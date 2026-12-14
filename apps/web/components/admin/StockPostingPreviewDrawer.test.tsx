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
})
