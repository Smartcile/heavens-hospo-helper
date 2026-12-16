import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { SwiftPosCreateRecipeModal } from '@/components/admin/SwiftPosCreateRecipeModal'
import type { SwiftPosImportContext } from '@/components/admin/SwiftPosImportModal'
import { pushToast } from '@/components/ui/Toast'
import type { MenuItemRef, ProductLinkRow } from '@/lib/swiftpos-products'

vi.mock('@/components/ui/Toast', () => ({ pushToast: vi.fn() }))

const ROW: ProductLinkRow = {
  inventoryCode: 'TAP ASAHI',
  description: 'Asahi',
  category: 'BEER',
  printGroupName: 'BAR',
  masterGroupName: 'BEVERAGE',
  active: true,
  discontinued: false,
  price: 11,
  linked: [],
}

const CONTEXT: SwiftPosImportContext = {
  canCreateRecipe: true,
  canCreateStock: true,
  canCreateProduct: true,
  recipes: [
    { id: 'rec-child', name: 'STOCK SYRUP', yieldUnit: { kind: 'VOLUME' } },
  ],
  inventoryItems: [
    {
      id: 'inv-flour',
      name: 'FLOUR',
      unit: 'EA',
      densityGramsPerMl: null,
      weightPerUnitGrams: null,
      allergyInfo: 'GLUTEN',
    },
  ],
  categories: [],
  uoms: [
    { id: 'uom-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' },
    { id: 'uom-lit', name: 'LITRE', baseUnit: 'mL', conversionRatio: 1000, kind: 'VOLUME' },
  ],
  ingredientReferences: [
    { id: 'pantry-1', name: 'SUGAR', densityGramsPerMl: 0.8, weightPerUnitGrams: null, notes: null },
  ],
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
    <SwiftPosCreateRecipeModal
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

describe('SwiftPosCreateRecipeModal', () => {
  beforeEach(() => {
    vi.mocked(pushToast).mockClear()
    globalThis.fetch = mockFetch({ ok: true, recipeId: 'r1', menuItemId: 'm1' }) as unknown as typeof fetch
  })

  it('prefills the row name, price, yield 1 and the default EACH yield unit', () => {
    renderModal()
    expect(screen.getByRole('heading', { name: 'CREATE RECIPE — TAP ASAHI' })).toBeTruthy()
    expect((screen.getByLabelText('SWIFT POS CODE') as HTMLInputElement).value).toBe('TAP ASAHI')
    expect((screen.getByLabelText('RECIPE NAME') as HTMLInputElement).value).toBe('ASAHI')
    expect((screen.getByLabelText('PRICE') as HTMLInputElement).value).toBe('11')
    expect((screen.getByLabelText('YIELD QTY') as HTMLInputElement).value).toBe('1')
    expect((screen.getByLabelText('YIELD UNIT') as HTMLInputElement).value).toBe('EACH')
  })

  it('validates name and yield qty and disables SAVE', () => {
    renderModal()
    const save = screen.getByRole('button', { name: 'SAVE & LINK' }) as HTMLButtonElement
    expect(save.disabled).toBe(false)

    fireEvent.change(screen.getByLabelText('RECIPE NAME'), { target: { value: '  ' } })
    expect(screen.getByText('LOCAL NAME REQUIRED')).toBeTruthy()
    expect(save.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('RECIPE NAME'), { target: { value: 'ASAHI' } })
    fireEvent.change(screen.getByLabelText('YIELD QTY'), { target: { value: '0' } })
    expect(screen.getByText('YIELD QTY MUST BE GREATER THAN 0')).toBeTruthy()
    expect(save.disabled).toBe(true)
  })

  it('adds an ingredient line and posts the recipe + menu item payload', async () => {
    const fetchMock = mockFetch({ ok: true, recipeId: 'r1', menuItemId: 'm1' })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const onApplied = vi.fn()
    renderModal({ onApplied })

    const picker = screen.getByLabelText('INGREDIENT TO ADD')
    fireEvent.focus(picker)
    fireEvent.change(picker, { target: { value: 'FLOUR' } })
    fireEvent.click(screen.getByRole('option', { name: 'FLOUR' }))
    await waitFor(() =>
      expect((screen.getByLabelText('INGREDIENT UNIT') as HTMLInputElement).value).toBe(
        'EACH',
      ),
    )
    fireEvent.click(screen.getByRole('button', { name: 'ADD INGREDIENT LINE' }))
    expect(screen.getByText('FLOUR')).toBeTruthy()
    expect(screen.getByText(/×1 EACH/)).toBeTruthy()

    fireEvent.change(screen.getByLabelText('PREP TIME'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('INSTRUCTIONS'), { target: { value: 'Pour cold' } })
    fireEvent.change(screen.getByLabelText('SHORT DESCRIPTION'), {
      target: { value: 'Cold beer' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE & LINK' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/admin/swiftpos/menu-links/create-recipe')
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      venueId: 'v1',
      swiftPosId: 'TAP ASAHI',
      name: 'ASAHI',
      price: 11,
      yieldQty: 1,
      yieldUnitId: 'uom-each',
      prepTime: 5,
      instructions: 'Pour cold',
      shortDescription: 'Cold beer',
      lineItems: [
        {
          qty: 1,
          uomId: 'uom-each',
          inventoryItemId: 'inv-flour',
          childRecipeId: null,
          ingredientReferenceId: null,
        },
      ],
    })
    expect(pushToast).toHaveBeenCalledWith('RECIPE CREATED & LINKED TO TAP ASAHI', 'success')
    expect(onApplied).toHaveBeenCalled()
  })

  it('filters grouped ingredient targets and picks a Pantry Bible reference', () => {
    renderModal()
    const picker = screen.getByLabelText('INGREDIENT TO ADD')
    fireEvent.focus(picker)
    expect(screen.getByRole('group', { name: 'STOCK' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'RECIPE' })).toBeTruthy()
    expect(screen.getByRole('group', { name: 'PANTRY' })).toBeTruthy()

    fireEvent.change(picker, { target: { value: 'SUGAR' } })
    expect(screen.getByRole('option', { name: 'SUGAR' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'FLOUR' })).toBeNull()
    expect(screen.getByRole('group', { name: 'PANTRY' })).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'STOCK' })).toBeNull()

    fireEvent.click(screen.getByRole('option', { name: 'SUGAR' }))
    expect((picker as HTMLInputElement).value).toBe('SUGAR')
    expect((screen.getByLabelText('INGREDIENT UNIT') as HTMLInputElement).value).toBe('')
  })

  it('shows a 409 conflict inline with a LINK IT INSTEAD hint and does not call onApplied', async () => {
    globalThis.fetch = mockFetch(
      { error: 'A RECIPE WITH THIS NAME ALREADY EXISTS' },
      409,
    ) as unknown as typeof fetch
    const { onApplied } = renderModal()

    fireEvent.click(screen.getByRole('button', { name: 'SAVE & LINK' }))

    await waitFor(() =>
      expect(screen.getByText('A RECIPE WITH THIS NAME ALREADY EXISTS')).toBeTruthy(),
    )
    expect(screen.getByText(/LINK IT INSTEAD/)).toBeTruthy()
    expect(onApplied).not.toHaveBeenCalled()
    expect(pushToast).not.toHaveBeenCalled()
  })
})
