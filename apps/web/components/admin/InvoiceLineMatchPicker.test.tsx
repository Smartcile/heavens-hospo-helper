import { describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { InvoiceLineMatchPicker } from './InvoiceLineMatchPicker'
import type { InvoiceProductItem } from '@/lib/invoice-product-search'

const ITEMS: InvoiceProductItem[] = [
  {
    id: 'i1',
    name: 'BEER HEINEKEN',
    unit: 'EACH',
    storageType: 'AMBIENT',
    category: { id: 'c1', name: 'BEER', tab: 'BEVERAGE' },
  },
  {
    id: 'i2',
    name: 'PROSECCO PARADISE BLACK LABEL',
    unit: 'LITRE',
    storageType: 'CHILLED',
    category: { id: 'c2', name: 'WINE', tab: 'BEVERAGE' },
  },
  {
    id: 'i3',
    name: 'MYSTERY ITEM',
    unit: 'EA',
    storageType: 'FROZEN',
    category: { id: 'c3', name: 'MISC', tab: null },
  },
]

function optionLabels(select: HTMLSelectElement): string[] {
  return Array.from(select.options).map((option) => option.textContent ?? '')
}

describe('InvoiceLineMatchPicker (#717)', () => {
  it('shows invoice line context, match badge and CATEGORY > ITEM · UNIT · STORAGE options', () => {
    render(
      <InvoiceLineMatchPicker
        lineNumber={1}
        line={{ description: 'BEER HEINEKEN 24X330ML', supplierSku: '29208' }}
        items={ITEMS}
        value="i1"
        badge={{ label: 'MATCHED · SKU', tone: 'success' }}
        onChange={vi.fn()}
        onCreateProduct={vi.fn()}
      />,
    )

    expect(screen.getByText('MATCHED · SKU')).toBeDefined()
    expect(screen.getByText('SKU 29208')).toBeDefined()
    expect(screen.getByText('PACK 24 × 330 ML')).toBeDefined()
    // Selected product context is shown above the picker as well as in the option list.
    expect(
      screen.getAllByText('BEER > BEER HEINEKEN · EACH · AMBIENT').length,
    ).toBeGreaterThanOrEqual(1)

    const select = screen.getByLabelText('ITEM FOR LINE 1') as HTMLSelectElement
    expect(select.value).toBe('i1')
    const labels = optionLabels(select)
    expect(labels).toContain('UNMATCHED / NEW')
    expect(labels).toContain('BEER > BEER HEINEKEN · EACH · AMBIENT')
    expect(labels).toContain('WINE > PROSECCO PARADISE BLACK LABEL · LITRE · CHILLED')
    expect(labels).toContain('MISC > MYSTERY ITEM · EA · FROZEN')
  })

  it('filters the product list as the user searches and lets them pick an item', () => {
    const onChange = vi.fn()
    render(
      <InvoiceLineMatchPicker
        lineNumber={2}
        line={{ description: 'MYSTERY THING', supplierSku: null }}
        items={ITEMS}
        value=""
        badge={{ label: 'UNMATCHED / NEW', tone: 'warning' }}
        onChange={onChange}
        onCreateProduct={vi.fn()}
      />,
    )

    const select = screen.getByLabelText('ITEM FOR LINE 2') as HTMLSelectElement
    expect(optionLabels(select)).toContain('WINE > PROSECCO PARADISE BLACK LABEL · LITRE · CHILLED')

    fireEvent.change(screen.getByLabelText('SEARCH PRODUCTS FOR LINE 2'), {
      target: { value: 'prosecco' },
    })
    const filtered = screen.getByLabelText('ITEM FOR LINE 2') as HTMLSelectElement
    const filteredLabels = optionLabels(filtered)
    expect(filteredLabels).toContain('WINE > PROSECCO PARADISE BLACK LABEL · LITRE · CHILLED')
    expect(filteredLabels).not.toContain('BEER > BEER HEINEKEN · EACH · AMBIENT')
    expect(filteredLabels).not.toContain('MISC > MYSTERY ITEM · EA · FROZEN')

    fireEvent.change(filtered, { target: { value: 'i2' } })
    expect(onChange).toHaveBeenCalledWith('i2')
  })

  it('offers CREATE PRODUCT for every line', () => {
    const onCreateProduct = vi.fn()
    render(
      <InvoiceLineMatchPicker
        lineNumber={3}
        line={{ description: 'NEW PRODUCT', supplierSku: null }}
        items={ITEMS}
        value=""
        onChange={vi.fn()}
        onCreateProduct={onCreateProduct}
      />,
    )

    const button = screen.getByRole('button', { name: 'CREATE PRODUCT FOR LINE 3' })
    expect(button.textContent).toContain('CREATE PRODUCT')
    fireEvent.click(button)
    expect(onCreateProduct).toHaveBeenCalledTimes(1)
    // Default badge for an unlinked line with no server match.
    expect(screen.getAllByText('UNMATCHED / NEW').length).toBeGreaterThanOrEqual(1)
  })
})
