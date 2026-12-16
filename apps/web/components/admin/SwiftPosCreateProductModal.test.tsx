import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SwiftPosCreateProductModal } from '@/components/admin/SwiftPosCreateProductModal'
import type { SwiftPosImportContext } from '@/components/admin/SwiftPosImportModal'
import { pushToast } from '@/components/ui/Toast'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

const ROW: ProductLinkRow = {
  inventoryCode: 'BTL HEINEKEN',
  description: 'Heineken',
  category: 'BEER',
  printGroupName: 'BAR',
  masterGroupName: 'BEVERAGE',
  active: true,
  discontinued: false,
  price: 12,
  linked: [],
}

const CONTEXT: SwiftPosImportContext = {
  canCreateRecipe: true,
  canCreateStock: true,
  canCreateProduct: true,
  recipes: [{ id: 'r1', name: 'HOUSE SAUCE' }],
  inventoryItems: [],
  categories: [],
  uoms: [{ id: 'uom-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1 }],
  ingredientReferences: [],
}

const MENU_ITEMS: MenuItemRef[] = []

function mockFetch(body: unknown, status = 200) {
  return vi.fn(() =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) }),
  )
}

function renderModal(overrides?: {
  row?: ProductLinkRow
  menuItems?: MenuItemRef[]
  context?: SwiftPosImportContext
  onApplied?: () => void | Promise<void>
}) {
  const onClose = vi.fn()
  const onApplied = overrides?.onApplied ?? vi.fn()
  render(
    <SwiftPosCreateProductModal
      isOpen
      onClose={onClose}
      venueId="v1"
      row={overrides?.row ?? ROW}
      menuItems={overrides?.menuItems ?? MENU_ITEMS}
      importContext={overrides?.context ?? CONTEXT}
      onApplied={onApplied}
    />,
  )
  return { onClose, onApplied }
}

describe('SwiftPosCreateProductModal', () => {
  beforeEach(() => {
    vi.mocked(pushToast).mockClear()
    globalThis.fetch = mockFetch({ id: 'm9' }, 201) as unknown as typeof fetch
  })

  it('prefills name, price and the read-only SwiftPOS code from the row', () => {
    renderModal()
    expect(screen.getByRole('heading', { name: 'CREATE PRODUCT — BTL HEINEKEN' })).toBeTruthy()
    const code = screen.getByLabelText('SWIFT POS CODE') as HTMLInputElement
    expect(code.value).toBe('BTL HEINEKEN')
    expect(code.readOnly).toBe(true)
    expect((screen.getByLabelText('PRODUCT NAME') as HTMLInputElement).value).toBe('HEINEKEN')
    expect((screen.getByLabelText('PRICE') as HTMLInputElement).value).toBe('12')
  })

  it('disables SAVE when the pure validation fails and blocks a duplicate name', () => {
    renderModal({ menuItems: [{ id: 'm2', name: 'HEINEKEN', swiftPosId: null }] })
    expect(
      screen.getByText('A LOCAL PRODUCT WITH THIS NAME ALREADY EXISTS — LINK IT INSTEAD'),
    ).toBeTruthy()
    const save = screen.getByRole('button', { name: 'SAVE & LINK' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('PRODUCT NAME'), { target: { value: 'NEW NAME' } })
    expect(screen.queryByText(/LINK IT INSTEAD/)).toBeNull()
    expect(save.disabled).toBe(false)

    fireEvent.change(screen.getByLabelText('PRODUCT NAME'), { target: { value: '   ' } })
    expect(screen.getByText('LOCAL NAME REQUIRED')).toBeTruthy()
    expect(save.disabled).toBe(true)
  })

  it('shows a 409 conflict inline with a LINK IT INSTEAD hint and does not call onApplied', async () => {
    globalThis.fetch = mockFetch(
      { error: 'OTHER PRODUCT IS ALREADY LINKED TO SWIFTPOS CODE BTL HEINEKEN' },
      409,
    ) as unknown as typeof fetch
    const { onApplied } = renderModal()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE & LINK' }))

    await waitFor(() =>
      expect(
        screen.getByText('OTHER PRODUCT IS ALREADY LINKED TO SWIFTPOS CODE BTL HEINEKEN'),
      ).toBeTruthy(),
    )
    expect(screen.getByText(/LINK IT INSTEAD/)).toBeTruthy()
    expect(onApplied).not.toHaveBeenCalled()
    expect(pushToast).not.toHaveBeenCalled()
  })

  it('posts the product with swiftPosId, toasts, and calls onApplied', async () => {
    const fetchMock = mockFetch({ id: 'm9' }, 201)
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onApplied = vi.fn()
    renderModal({ onApplied })

    fireEvent.change(screen.getByLabelText('SHORT DESCRIPTION'), {
      target: { value: 'Crisp pilsner' },
    })
    const recipePicker = screen.getByLabelText('ATTACH RECIPE')
    fireEvent.focus(recipePicker)
    fireEvent.change(recipePicker, { target: { value: 'SAUCE' } })
    fireEvent.click(screen.getByRole('option', { name: 'HOUSE SAUCE' }))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE & LINK' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/admin/menu-items')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      venueId: 'v1',
      swiftPosId: 'BTL HEINEKEN',
      name: 'HEINEKEN',
      price: 12,
      description: null,
      shortDescription: 'Crisp pilsner',
      recipeId: 'r1',
      dietaryInfo: null,
      imageUrl: null,
      isVariable: false,
      variations: null,
    })
    expect(pushToast).toHaveBeenCalledWith('PRODUCT CREATED & LINKED TO BTL HEINEKEN', 'success')
    expect(onApplied).toHaveBeenCalled()
  })
})
