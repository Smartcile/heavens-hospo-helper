import { describe, expect, it } from 'vitest'
import {
  filterProducts,
  formatStockOnHand,
  normaliseProductFilter,
  stockOnHandFor,
  type ProductCard,
} from './products'

function card(over: Partial<ProductCard> & Pick<ProductCard, 'id' | 'kind' | 'name'>): ProductCard {
  return {
    isActive: true,
    categoryName: null,
    unit: null,
    stockOnHand: null,
    supplier: null,
    keg: null,
    collectionPartner: null,
    costPrice: null,
    yieldQty: null,
    yieldUnit: null,
    stockedRecipe: null,
    price: null,
    variations: [],
    swiftPosId: null,
    isShared: false,
    sharedFromVenueId: null,
    sharedFromVenueName: null,
    build: null,
    serves: [],
    optionGroups: [],
    posCodes: [],
    usedIn: { recipeLines: [], serves: [], optionChoices: [], menus: [], products: [] },
    usageCounts: { recipeLines: 0, serves: 0, optionChoices: 0, menus: 0, products: 0 },
    ...over,
  }
}

describe('lib/products', () => {
  it('prefers a live StockBalance qty over totalQty, else falls back', () => {
    expect(
      stockOnHandFor({ totalQty: 10, unit: 'KG', stockBalance: { qty: 7.5, unit: 'KG', deletedAt: null } }),
    ).toEqual({ qty: 7.5, unit: 'KG', source: 'LEDGER' })
    expect(
      stockOnHandFor({ totalQty: 10, unit: 'KG', stockBalance: { qty: 7.5, unit: 'KG', deletedAt: new Date() } }),
    ).toEqual({ qty: 10, unit: 'KG', source: 'TOTAL' })
    expect(stockOnHandFor({ totalQty: 24, unit: 'EA', stockBalance: null })).toEqual({
      qty: 24,
      unit: 'EA',
      source: 'TOTAL',
    })
    expect(stockOnHandFor(null)).toBeNull()
  })

  it('formats stock on hand', () => {
    expect(formatStockOnHand({ qty: 12, unit: 'EA', source: 'TOTAL' })).toBe('12 EA')
    expect(formatStockOnHand({ qty: 2.5, unit: 'L', source: 'LEDGER' })).toBe('2.5 L')
    expect(formatStockOnHand({ qty: 0, unit: '', source: 'TOTAL' })).toBe('0')
    expect(formatStockOnHand(null)).toBe('—')
  })

  it('normalises the kind filter, falling back to ALL', () => {
    expect(normaliseProductFilter('made')).toBe('MADE')
    expect(normaliseProductFilter('SOLD')).toBe('SOLD')
    expect(normaliseProductFilter('purchased')).toBe('PURCHASED')
    expect(normaliseProductFilter('all')).toBe('ALL')
    expect(normaliseProductFilter('bogus')).toBe('ALL')
    expect(normaliseProductFilter(null)).toBe('ALL')
  })

  it('filters by kind + searches name and POS codes', () => {
    const products = [
      card({ id: 'i1', kind: 'PURCHASED', name: 'FLOUR' }),
      card({
        id: 'm1',
        kind: 'SOLD',
        name: 'BEEF BURGER',
        posCodes: [{ code: 'BURG01', source: 'PRODUCT', label: 'PRODUCT' }],
      }),
      card({
        id: 'r1',
        kind: 'MADE',
        name: 'AIOLI',
        serves: [
          {
            id: 's1',
            label: 'SIDE',
            method: 'OTHER',
            qty: 1,
            uomName: 'EA',
            targetKind: 'RECIPE',
            targetId: 'r1',
            targetName: 'AIOLI',
            swiftPosId: null,
            price: null,
            pricePeriods: [],
          },
        ],
        optionGroups: [
          {
            id: 'g1',
            name: 'SIDE',
            minSelect: 0,
            maxSelect: 1,
            choices: [
              {
                id: 'c1',
                groupId: 'g1',
                groupName: 'SIDE',
                name: 'NO ONION',
                action: 'REMOVE',
                priceDelta: -1,
                swiftPosCode: 'NOONION',
                isDefault: false,
                targetKind: null,
                targetId: null,
                targetName: null,
              },
            ],
          },
        ],
      }),
    ]

    expect(filterProducts(products, 'ALL', '').map((p) => p.id)).toEqual(['i1', 'm1', 'r1'])
    expect(filterProducts(products, 'MADE', '').map((p) => p.id)).toEqual(['r1'])
    expect(filterProducts(products, 'ALL', 'burg').map((p) => p.id)).toEqual(['m1'])
    expect(filterProducts(products, 'ALL', 'noonion').map((p) => p.id)).toEqual(['r1'])
    expect(filterProducts(products, 'ALL', 'side').map((p) => p.id)).toEqual(['r1'])
    expect(filterProducts(products, 'ALL', 'nothing').map((p) => p.id)).toEqual([])
  })
})
