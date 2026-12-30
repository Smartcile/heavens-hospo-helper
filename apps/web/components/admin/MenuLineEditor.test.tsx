import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { MenuLineEditor } from '@/components/admin/MenuLineEditor'
import type { MenuLineDraft } from '@/lib/menu-lines'

const LINE: MenuLineDraft = {
  key: 'k1',
  id: 'l1',
  kind: 'PRODUCT',
  menuItemId: 'p1',
  groupKey: null,
  name: 'MARGARITA',
  price: 21,
  dietaryInfo: null,
  isActive: true,
  unit: null,
  sizes: [{ label: 'SINGLE', price: 19 }],
  sizesDirty: false,
  options: [
    {
      id: 'og1',
      name: 'SIDE',
      minSelect: 1,
      maxSelect: 1,
      choices: [
        { id: 'c1', name: 'FRIES', priceDelta: 0, isDefault: true },
        { id: 'c2', name: 'SALAD', priceDelta: 3, isDefault: false },
      ],
    },
  ],
  minQty: '',
  maxQty: '',
}

function renderEditor(
  cogs: { cost: number; partial: boolean } | null,
  onPatch = vi.fn(),
  onOpenOptions = vi.fn(),
) {
  render(
    <MenuLineEditor
      line={LINE}
      groupOptions={[{ value: '', label: 'NO GROUP' }]}
      cogs={cogs}
      onPatch={onPatch}
      onOpenOptions={onOpenOptions}
      onClose={() => {}}
    />,
  )
  return onPatch
}

describe('MenuLineEditor', () => {
  it('shows COGS, the ex-GST price and the margin', () => {
    renderEditor({ cost: 5, partial: false })
    // $21 incl → $18.26 ex-GST → margin (18.26 - 5) / 18.26 ≈ 73%
    expect(screen.getByText('$5.00')).toBeTruthy()
    expect(screen.getByText('$18.26')).toBeTruthy()
    expect(screen.getByText('73%')).toBeTruthy()
  })

  it('flags a partial COGS', () => {
    renderEditor({ cost: 5, partial: true })
    expect(screen.getByText('~ SOME INGREDIENTS HAVE NO COST PRICE')).toBeTruthy()
  })

  it('patches the base price when edited', () => {
    const onPatch = renderEditor(null)
    fireEvent.change(screen.getByDisplayValue('21'), { target: { value: '25' } })
    expect(onPatch).toHaveBeenCalledWith('k1', expect.objectContaining({ price: 25 }))
  })

  it('flags an existing stock line as a legacy stock line (#666 Phase 4)', () => {
    const legacy: MenuLineDraft = {
      ...LINE,
      kind: 'STOCK',
      menuItemId: undefined,
      inventoryItemId: 's1',
      name: 'COKE',
      price: null,
      unit: 'EA',
      sizes: [{ label: '330ML', price: 4 }],
      options: [],
    }
    render(
      <MenuLineEditor
        line={legacy}
        groupOptions={[{ value: '', label: 'NO GROUP' }]}
        cogs={null}
        onPatch={vi.fn()}
        onClose={() => {}}
      />,
    )
    expect(screen.getByText('LEGACY STOCK LINE')).toBeTruthy()
    expect(screen.getByText(/STOCK ITEMS CAN NO LONGER BE ADDED TO MENUS/)).toBeTruthy()
    // Existing stock line fields stay readable/editable.
    expect(screen.getByDisplayValue('330ML')).toBeTruthy()
  })

  it('renders the product option groups and opens the options editor', () => {
    const onOpenOptions = vi.fn()
    render(
      <MenuLineEditor
        line={LINE}
        groupOptions={[{ value: '', label: 'NO GROUP' }]}
        cogs={null}
        onPatch={vi.fn()}
        onOpenOptions={onOpenOptions}
        onClose={() => {}}
      />,
    )
    expect(screen.getByText(/SIDE \(CHOOSE 1\)/)).toBeTruthy()
    expect(screen.getByText('FRIES $0.00 · SALAD +$3.00')).toBeTruthy()
    fireEvent.click(screen.getByText('OPTIONS'))
    expect(onOpenOptions).toHaveBeenCalledWith(LINE)
  })
})
