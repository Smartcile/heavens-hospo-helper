import { describe, expect, it } from 'vitest'
import {
  describeInvoiceLineMatch,
  formatProductOption,
  PRODUCT_SEARCH_MIN_SCORE,
  searchInvoiceProducts,
  type InvoiceProductItem,
} from './invoice-product-search'

const ITEMS: InvoiceProductItem[] = [
  { id: 'i1', name: 'FLOUR', unit: 'GRAM', storageType: 'AMBIENT', category: { name: 'DRY GOODS' } },
  { id: 'i2', name: 'SUGAR', unit: 'EA', storageType: 'AMBIENT', category: { name: 'DRY GOODS' } },
  {
    id: 'i3',
    name: 'BEER HEINEKEN',
    unit: 'EACH',
    storageType: 'AMBIENT',
    category: { name: 'BEER' },
  },
  {
    id: 'i4',
    name: 'PROSECCO PARADISE BLACK LABEL',
    unit: 'LITRE',
    storageType: 'CHILLED',
    category: { name: 'WINE' },
  },
  { id: 'i5', name: 'CHICKEN BREAST', unit: 'KILOGRAM', storageType: 'CHILLED' },
]

describe('formatProductOption', () => {
  it('formats CATEGORY > ITEM · UNIT · STORAGE', () => {
    expect(formatProductOption(ITEMS[0])).toBe('DRY GOODS > FLOUR · GRAM · AMBIENT')
    expect(formatProductOption(ITEMS[4])).toBe('CHICKEN BREAST · KILOGRAM · CHILLED')
  })

  it('omits missing parts', () => {
    expect(formatProductOption({ name: 'MYSTERY' })).toBe('MYSTERY')
    expect(formatProductOption({ name: 'MYSTERY', unit: 'EA' })).toBe('MYSTERY · EA')
    expect(formatProductOption({ name: 'MYSTERY', category: { name: 'OTHER' } })).toBe(
      'OTHER > MYSTERY',
    )
  })
})

describe('searchInvoiceProducts', () => {
  it('returns every item sorted by name for an empty query', () => {
    expect(searchInvoiceProducts('', ITEMS).map((item) => item.id)).toEqual([
      'i3',
      'i5',
      'i1',
      'i4',
      'i2',
    ])
    expect(searchInvoiceProducts('   ', ITEMS)).toHaveLength(5)
  })

  it('ranks exact, prefix and substring name hits first', () => {
    expect(searchInvoiceProducts('flour', ITEMS).map((i) => i.id)).toEqual(['i1'])
    expect(searchInvoiceProducts('beer heineken', ITEMS)[0].id).toBe('i3')
    expect(searchInvoiceProducts('heineken', ITEMS)[0].id).toBe('i3')
    expect(searchInvoiceProducts('PROSECCO', ITEMS)[0].id).toBe('i4')
  })

  it('matches prefix tokens and close fuzzy names', () => {
    expect(searchInvoiceProducts('beer hein', ITEMS)[0].id).toBe('i3')
    expect(searchInvoiceProducts('FLOUR', [{ id: 'x', name: 'FLOUR 00' }])[0].id).toBe('x')
    expect(searchInvoiceProducts('SUGAR', [{ id: 'y', name: 'SUGAR' }])[0].id).toBe('y')
  })

  it('drops weak matches and handles empty inventory', () => {
    expect(searchInvoiceProducts('WIDGET', ITEMS)).toEqual([])
    expect(searchInvoiceProducts('FLOUR', [])).toEqual([])
    expect(PRODUCT_SEARCH_MIN_SCORE).toBeGreaterThan(0)
  })

  it('caps the number of results', () => {
    expect(searchInvoiceProducts('', ITEMS, 2)).toHaveLength(2)
  })
})

describe('describeInvoiceLineMatch', () => {
  it('keeps the server match reason when the server item is still selected', () => {
    expect(
      describeInvoiceLineMatch({
        status: 'MATCHED',
        reason: 'SKU',
        serverItemId: 'i1',
        inventoryItemId: 'i1',
      }),
    ).toEqual({ label: 'MATCHED · SKU', tone: 'success' })
    expect(
      describeInvoiceLineMatch({
        status: 'MATCHED',
        reason: 'ALIAS',
        serverItemId: 'i1',
        inventoryItemId: 'i1',
      }).label,
    ).toBe('MATCHED · ALIAS')
    expect(
      describeInvoiceLineMatch({
        status: 'MATCHED',
        reason: 'FUZZY',
        serverItemId: 'i1',
        inventoryItemId: 'i1',
      }).label,
    ).toBe('MATCHED · FUZZY')
  })

  it('reports MANUAL MATCH when the selected item differs or was created from the line', () => {
    expect(
      describeInvoiceLineMatch({
        status: 'MATCHED',
        reason: 'SKU',
        serverItemId: 'i1',
        inventoryItemId: 'i2',
      }),
    ).toEqual({ label: 'MANUAL MATCH', tone: 'success' })
    expect(
      describeInvoiceLineMatch({
        status: 'NEW',
        reason: 'NONE',
        serverItemId: '',
        inventoryItemId: 'new-item',
      }).label,
    ).toBe('MANUAL MATCH')
  })

  it('reports UNMATCHED / NEW and AMBIGUOUS when no item is linked', () => {
    expect(
      describeInvoiceLineMatch({ status: 'NEW', reason: 'NONE', inventoryItemId: '' }),
    ).toEqual({ label: 'UNMATCHED / NEW', tone: 'warning' })
    expect(
      describeInvoiceLineMatch({ status: 'AMBIGUOUS', reason: 'FUZZY', inventoryItemId: '' }),
    ).toEqual({ label: 'AMBIGUOUS — PICK AN ITEM', tone: 'warning' })
    expect(describeInvoiceLineMatch({})).toEqual({
      label: 'UNMATCHED / NEW',
      tone: 'warning',
    })
  })
})
