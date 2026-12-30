import { describe, it, expect } from 'vitest'
import {
  defaultMadeServe,
  defaultStockServe,
  serveTargetKind,
  validateServe,
  serveSizeLabel,
  summariseServes,
  summariseMethods,
  cleanServes,
  type ServeLike,
} from './menu-serves'

function serve(over: Partial<ServeLike> = {}): ServeLike {
  return {
    method: 'POURED',
    label: null,
    qty: 30,
    uom: { name: 'ML' },
    recipe: null,
    inventoryItem: { name: 'SEA LOVERS GIN' },
    ...over,
  }
}

describe('default serves', () => {
  it('defaultMadeServe is a MADE serve pointing at the recipe, qty 1, no unit', () => {
    expect(defaultMadeServe('r1')).toEqual({
      label: null,
      method: 'MADE',
      recipeId: 'r1',
      inventoryItemId: null,
      qty: 1,
      uomId: null,
      sortOrder: 0,
    })
    expect(validateServe(defaultMadeServe('r1'))).toBeNull()
  })

  it('defaultStockServe is an OTHER serve pointing at the stock item with the EACH unit', () => {
    expect(defaultStockServe('i1', 'uom-each')).toEqual({
      label: null,
      method: 'OTHER',
      recipeId: null,
      inventoryItemId: 'i1',
      qty: 1,
      uomId: 'uom-each',
      sortOrder: 0,
    })
    expect(validateServe(defaultStockServe('i1', 'uom-each'))).toBeNull()
  })
})

describe('serveTargetKind', () => {
  it('is recipe, stock, or null', () => {
    expect(serveTargetKind({ recipeId: 'r1' })).toBe('RECIPE')
    expect(serveTargetKind({ inventoryItemId: 'i1' })).toBe('STOCK')
    expect(serveTargetKind({})).toBeNull()
  })
})

describe('validateServe', () => {
  it('requires exactly one target', () => {
    expect(validateServe({})).toMatch(/RECIPE OR A STOCK ITEM/)
    expect(validateServe({ recipeId: 'r', inventoryItemId: 'i', qty: 1 })).toMatch(/ONE TARGET/)
  })

  it('requires a positive quantity', () => {
    expect(validateServe({ recipeId: 'r', qty: 0 })).toMatch(/QUANTITY/)
  })

  it('requires a unit for a stock serve', () => {
    expect(validateServe({ inventoryItemId: 'i', qty: 30 })).toMatch(/PICK A UNIT/)
  })

  it('rejects a cross-kind serve — the bottle-sold-as-a-cup case', () => {
    expect(
      validateServe({ inventoryItemId: 'i', qty: 1, uomId: 'u' }, { targetKind: 'COUNT', uomKind: 'VOLUME' }),
    ).toMatch(/UNIT MISMATCH/)
    expect(
      validateServe({ inventoryItemId: 'i', qty: 30, uomId: 'u' }, { targetKind: 'VOLUME', uomKind: 'VOLUME' }),
    ).toBeNull()
  })

  it('allows a recipe serve with no unit', () => {
    expect(validateServe({ recipeId: 'r', qty: 1 })).toBeNull()
  })
})

describe('labels & summaries', () => {
  it('serveSizeLabel trims', () => {
    expect(serveSizeLabel(400, 'ML')).toBe('400 ML')
    expect(serveSizeLabel(1.4, 'L')).toBe('1.4 L')
    expect(serveSizeLabel(1, null)).toBe('1')
  })

  it('summariseServes joins sizes and prefixes the label', () => {
    expect(
      summariseServes([
        serve({ label: '400ML', qty: 400 }),
        serve({ label: '1.4L', qty: 1.4, uom: { name: 'L' } }),
      ]),
    ).toBe('400ML · 400 ML / 1.4L · 1.4 L')
    expect(summariseServes([])).toBeNull()
  })

  it('summariseServes appends a serve price and price periods when set (#666)', () => {
    expect(
      summariseServes([
        serve({
          label: 'GLASS',
          qty: 150,
          price: 12.5,
          pricePeriods: [
            { label: 'HAPPY HOUR', price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' },
          ],
        }),
        serve({ label: 'BOTTLE', qty: 750 }),
      ]),
    ).toBe(
      'GLASS · 150 ML — $12.50 · HAPPY HOUR MON 16:00–18:00 $9.00 / BOTTLE · 750 ML',
    )
  })

  it('summariseMethods de-dupes and preserves order', () => {
    expect(
      summariseMethods([{ method: 'DRAUGHT' }, { method: 'DRAUGHT' }, { method: 'WINE' }]),
    ).toBe('DRAUGHT, WINE')
    expect(summariseMethods([])).toBeNull()
  })
})

describe('cleanServes', () => {
  it('drops rows with no target or two targets and applies defaults', () => {
    const cleaned = cleanServes([
      { method: 'POURED', inventoryItemId: 'i', qty: 30, uomId: 'u', label: ' 30ml ' },
      { recipeId: 'r', inventoryItemId: 'i' },
      {},
      { recipeId: 'r2' },
    ])
    expect(cleaned).toEqual([
      { label: '30ML', method: 'POURED', recipeId: null, inventoryItemId: 'i', qty: 30, uomId: 'u' },
      { label: null, method: 'OTHER', recipeId: 'r2', inventoryItemId: null, qty: 1, uomId: null },
    ])
  })

  it('keeps the new id / POS code / price / period fields when supplied (#666)', () => {
    const cleaned = cleanServes([
      {
        id: ' s1 ',
        recipeId: 'r1',
        qty: 1,
        swiftPosId: '  CODE  ',
        price: '12.5',
        pricePeriods: [{ price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00' }],
      },
    ])
    expect(cleaned).toEqual([
      {
        label: null,
        method: 'OTHER',
        recipeId: 'r1',
        inventoryItemId: null,
        qty: 1,
        uomId: null,
        id: 's1',
        swiftPosId: 'CODE',
        price: 12.5,
        pricePeriods: [
          { label: null, price: 9, dayOfWeek: 1, fromTime: '16:00', toTime: '18:00', sortOrder: 0 },
        ],
      },
    ])
  })
})
