import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SwiftPosBulkLinkModal } from '@/components/admin/SwiftPosBulkLinkModal'
import { pushToast } from '@/components/ui/Toast'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

const product = (
  inventoryCode: string,
  description: string,
  category: string,
  linked: { id: string; name: string }[] = [],
): ProductLinkRow => ({
  inventoryCode,
  description,
  category,
  printGroupName: 'BAR',
  masterGroupName: 'BEVERAGE',
  active: true,
  discontinued: false,
  price: 12,
  linked,
})

const ROWS: ProductLinkRow[] = [
  product('HEINEKEN', 'Heineken', 'BEER'),
  product('SALAD', 'Side salad', 'FOOD'),
  product('LINKED', 'Already linked', 'BEER', [{ id: 'm9', name: 'LINKED ITEM' }]),
]

const MENU: MenuItemRef[] = [
  { id: 'm1', name: 'HEINEKEN', swiftPosId: null },
  { id: 'm2', name: 'SIDE SALAD', swiftPosId: null },
  { id: 'm3', name: 'SIDE SALAD', swiftPosId: null },
  { id: 'm9', name: 'LINKED ITEM', swiftPosId: 'LINKED' },
]

function mockFetch(body: unknown, status = 200) {
  return vi.fn(() =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) }),
  ) as unknown as typeof fetch
}

function renderModal(onApplied = vi.fn()) {
  const onClose = vi.fn()
  render(
    <SwiftPosBulkLinkModal
      isOpen
      onClose={onClose}
      venueId="v1"
      rows={ROWS}
      menuItems={MENU}
      onApplied={onApplied}
    />,
  )
  return { onClose, onApplied }
}

describe('SwiftPosBulkLinkModal', () => {
  beforeEach(() => {
    vi.mocked(pushToast).mockClear()
    globalThis.fetch = mockFetch({ ok: true })
  })

  it('lists only unlinked products and filters by search', () => {
    renderModal()
    expect(screen.getByLabelText('LOCAL PRODUCT FOR HEINEKEN')).toBeTruthy()
    expect(screen.getByLabelText('LOCAL PRODUCT FOR SALAD')).toBeTruthy()
    expect(screen.queryByLabelText('LOCAL PRODUCT FOR LINKED')).toBeNull()

    fireEvent.change(screen.getByLabelText('SEARCH UNLINKED SWIFTPOS PRODUCTS'), {
      target: { value: 'salad' },
    })
    expect(screen.getByLabelText('LOCAL PRODUCT FOR SALAD')).toBeTruthy()
    expect(screen.queryByLabelText('LOCAL PRODUCT FOR HEINEKEN')).toBeNull()
  })

  it('SUGGEST MATCHES fills unambiguous rows and leaves ambiguous rows blank', () => {
    renderModal()
    fireEvent.click(screen.getByRole('button', { name: 'SUGGEST MATCHES' }))

    const heineken = screen.getByLabelText('LOCAL PRODUCT FOR HEINEKEN') as HTMLInputElement
    const salad = screen.getByLabelText('LOCAL PRODUCT FOR SALAD') as HTMLInputElement
    expect(heineken.value).toBe('HEINEKEN')
    expect(salad.value).toBe('')
    expect(screen.getByText(/AMBIGUOUS — PICK MANUALLY/)).toBeTruthy()
    expect(screen.getByText(/SUGGESTED · CODE AS NAME/)).toBeTruthy()
    expect(screen.getByText('1 READY · 0 REPLACE · 0 CONFLICT')).toBeTruthy()
  })

  it('shows a conflict and disables APPLY when the same local item is picked twice', () => {
    renderModal()
    fireEvent.focus(screen.getByLabelText('LOCAL PRODUCT FOR HEINEKEN'))
    fireEvent.click(screen.getByRole('option', { name: 'HEINEKEN' }))
    fireEvent.focus(screen.getByLabelText('LOCAL PRODUCT FOR SALAD'))
    fireEvent.click(screen.getByRole('option', { name: 'HEINEKEN' }))

    expect(screen.getByText('0 READY · 0 REPLACE · 2 CONFLICT')).toBeTruthy()
    expect(screen.getAllByText('LOCAL PRODUCT APPEARS MORE THAN ONCE').length).toBeGreaterThan(0)
    const apply = screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement
    expect(apply.disabled).toBe(true)
  })

  it('marks a replacement explicitly when the chosen item already has another code', () => {
    renderModal()
    fireEvent.focus(screen.getByLabelText('LOCAL PRODUCT FOR HEINEKEN'))
    fireEvent.click(screen.getByRole('option', { name: /LINKED ITEM/ }))

    expect(screen.getByText('0 READY · 1 REPLACE · 0 CONFLICT')).toBeTruthy()
    expect(screen.getByText(/REPLACE — REPLACES CURRENT CODE LINKED/)).toBeTruthy()
    const apply = screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement
    expect(apply.disabled).toBe(false)
  })

  it('posts the selected pairs to the bulk endpoint and reloads on success', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ ok: true, applied: 1, replaced: 0, noop: 0, skipped: 0 }),
      }),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onApplied = vi.fn()
    renderModal(onApplied)

    fireEvent.focus(screen.getByLabelText('LOCAL PRODUCT FOR HEINEKEN'))
    fireEvent.click(screen.getByRole('option', { name: 'HEINEKEN' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/admin/swiftpos/menu-links/bulk')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      venueId: 'v1',
      pairs: [{ menuItemId: 'm1', inventoryCode: 'HEINEKEN' }],
    })
    await waitFor(() =>
      expect(pushToast).toHaveBeenCalledWith('BULK LINK APPLIED — 1 LINKED', 'success'),
    )
    expect(onApplied).toHaveBeenCalled()
  })

  it('surfaces a 409 conflict without calling onApplied', async () => {
    globalThis.fetch = mockFetch(
      {
        error: 'CODE CONFLICT',
        conflicts: [
          {
            index: 0,
            menuItemId: 'm1',
            inventoryCode: 'HEINEKEN',
            issue: 'CODE_TAKEN',
            holder: { id: 'm9', name: 'OTHER HEINEKEN' },
            message: 'OTHER HEINEKEN IS ALREADY LINKED TO SWIFTPOS CODE HEINEKEN',
          },
        ],
      },
      409,
    )
    const onApplied = vi.fn()
    renderModal(onApplied)

    fireEvent.focus(screen.getByLabelText('LOCAL PRODUCT FOR HEINEKEN'))
    fireEvent.click(screen.getByRole('option', { name: 'HEINEKEN' }))
    fireEvent.click(screen.getByRole('button', { name: 'APPLY' }))

    await waitFor(() => expect(screen.getByText('CODE CONFLICT')).toBeTruthy())
    expect(screen.getAllByText(/OTHER HEINEKEN/).length).toBeGreaterThan(0)
    expect(onApplied).not.toHaveBeenCalled()
    const apply = screen.getByRole('button', { name: 'APPLY' }) as HTMLButtonElement
    expect(apply.disabled).toBe(true)
  })
})
