import { describe, expect, it } from 'vitest'
import {
  MENU_ITEM_NAME_EXISTS_MESSAGE,
  RECIPE_NAME_EXISTS_MESSAGE,
  prefillProductFromSwiftPosRow,
  prefillRecipeFromSwiftPosRow,
  validateProductCreate,
  validateRecipeCreate,
} from '@/lib/swiftpos-create'
import { codeConflictMessage } from '@/lib/swiftpos-link-planner'

const CONTEXT = {
  menuItems: [] as { id: string; name: string; swiftPosId: string | null }[],
  recipes: [] as { id: string; name: string }[],
}

describe('prefill from a SwiftPOS row', () => {
  it('prefills name (UPPERCASE), price and trimmed code', () => {
    const prefill = prefillProductFromSwiftPosRow({
      inventoryCode: '  btl heineken ',
      description: '  Heineken  330ml ',
      price: 12.5,
    })
    expect(prefill).toMatchObject({
      swiftPosId: 'btl heineken',
      name: 'HEINEKEN 330ML',
      price: 12.5,
    })
    expect(prefill.variations).toEqual([])
    expect(prefill.imageUrl).toBeNull()
  })

  it('falls back to the code when description is blank and clamps bad prices to 0', () => {
    expect(
      prefillProductFromSwiftPosRow({ inventoryCode: 'BTL-01', description: '   ', price: NaN }),
    ).toMatchObject({ name: 'BTL-01', price: 0 })
    expect(
      prefillProductFromSwiftPosRow({ inventoryCode: 'BTL-02', description: null, price: -4 }),
    ).toMatchObject({ name: 'BTL-02', price: 0 })
    expect(
      prefillProductFromSwiftPosRow({ inventoryCode: 'BTL-03', description: '', price: 'abc' }),
    ).toMatchObject({ name: 'BTL-03', price: 0 })
  })

  it('prefills a recipe with yield 1 and blank instructions', () => {
    const prefill = prefillRecipeFromSwiftPosRow({
      inventoryCode: 'TAP ASAHI',
      description: 'Asahi',
      price: 11,
    })
    expect(prefill).toEqual({
      swiftPosId: 'TAP ASAHI',
      name: 'ASAHI',
      price: 11,
      yieldQty: 1,
      instructions: '',
      prepTime: null,
      shortDescription: '',
    })
  })
})

describe('validateProductCreate', () => {
  it('passes a clean product', () => {
    const result = validateProductCreate(
      { name: 'Asahi', price: '12', swiftPosId: 'TAP ASAHI' },
      CONTEXT,
    )
    expect(result).toEqual({ ok: true, errors: [], issues: [] })
  })

  it('requires a name, a non-negative numeric price and a code', () => {
    expect(validateProductCreate({ name: '  ', price: '1', swiftPosId: 'X' }, CONTEXT).errors).toContain(
      'LOCAL NAME REQUIRED',
    )
    expect(validateProductCreate({ name: 'A', price: '-1', swiftPosId: 'X' }, CONTEXT).errors).toContain(
      'PRICE MUST BE A NUMBER 0 OR MORE',
    )
    expect(validateProductCreate({ name: 'A', price: 'abc', swiftPosId: 'X' }, CONTEXT).errors).toContain(
      'PRICE MUST BE A NUMBER 0 OR MORE',
    )
    expect(validateProductCreate({ name: 'A', price: '1', swiftPosId: ' ' }, CONTEXT).errors).toContain(
      'SWIFTPOS CODE REQUIRED',
    )
  })

  it('reports a code already held by another local product', () => {
    const result = validateProductCreate(
      { name: 'NEW NAME', price: '5', swiftPosId: 'tap asahi' },
      { menuItems: [{ id: 'm1', name: 'ASAHI', swiftPosId: 'TAP ASAHI' }] },
    )
    expect(result.ok).toBe(false)
    expect(result.errors).toContain(codeConflictMessage('ASAHI', 'tap asahi'))
  })

  it('reports a duplicate local product name normalised for case and spacing', () => {
    const result = validateProductCreate(
      { name: '  fish   chips ', price: '18', swiftPosId: 'FC' },
      { menuItems: [{ id: 'm1', name: 'FISH CHIPS', swiftPosId: null }] },
    )
    expect(result.ok).toBe(false)
    expect(result.errors).toContain(MENU_ITEM_NAME_EXISTS_MESSAGE)
  })
})

describe('validateRecipeCreate', () => {
  const okInput = {
    name: 'BATTER',
    price: 18,
    swiftPosId: 'BATTER',
    yieldQty: 1,
    yieldUnitId: 'uom-each',
    prepTime: 10,
    lineItems: [
      { qty: 2, uomId: 'uom-each', inventoryItemId: 'inv-flour', childRecipeId: null, ingredientReferenceId: null },
    ],
  }

  it('passes a complete recipe', () => {
    const result = validateRecipeCreate(okInput, {
      ...CONTEXT,
      uoms: [{ id: 'uom-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1 }],
      requireYieldUnit: true,
    })
    expect(result.ok).toBe(true)
  })

  it('reports recipe-name and menu-item-name duplicates', () => {
    const result = validateRecipeCreate(okInput, {
      menuItems: [{ id: 'm1', name: 'BATTER', swiftPosId: null }],
      recipes: [{ id: 'r1', name: 'Batter' }],
    })
    expect(result.errors).toContain(MENU_ITEM_NAME_EXISTS_MESSAGE)
    expect(result.errors).toContain(RECIPE_NAME_EXISTS_MESSAGE)
  })

  it('rejects yield qty <= 0, requires a yield unit in the modal and rejects unknown units', () => {
    const base = {
      ...CONTEXT,
      uoms: [{ id: 'uom-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1 }],
      requireYieldUnit: true,
    }
    expect(validateRecipeCreate({ ...okInput, yieldQty: 0 }, base).errors).toContain(
      'YIELD QTY MUST BE GREATER THAN 0',
    )
    expect(validateRecipeCreate({ ...okInput, yieldQty: 'abc' }, base).errors).toContain(
      'YIELD QTY MUST BE GREATER THAN 0',
    )
    expect(validateRecipeCreate({ ...okInput, yieldUnitId: '' }, base).errors).toContain(
      'YIELD UNIT REQUIRED',
    )
    expect(
      validateRecipeCreate({ ...okInput, yieldUnitId: 'uom-missing' }, base).errors,
    ).toContain('INVALID YIELD UNIT')
  })

  it('rejects invalid prep time', () => {
    expect(validateRecipeCreate({ ...okInput, prepTime: 'abc' }, CONTEXT).errors).toContain(
      'PREP TIME MUST BE A WHOLE NUMBER OF MINUTES',
    )
    expect(validateRecipeCreate({ ...okInput, prepTime: -2 }, CONTEXT).errors).toContain(
      'PREP TIME MUST BE A WHOLE NUMBER OF MINUTES',
    )
  })

  it('reports incomplete ingredient lines', () => {
    const result = validateRecipeCreate(
      {
        ...okInput,
        lineItems: [
          { qty: 0, uomId: '', inventoryItemId: null, childRecipeId: null, ingredientReferenceId: null },
          { qty: 1, uomId: 'uom-each', inventoryItemId: 'inv-1', childRecipeId: 'rec-1' },
        ],
      },
      {
        ...CONTEXT,
        uoms: [{ id: 'uom-each', name: 'EACH', baseUnit: 'ea', conversionRatio: 1 }],
      },
    )
    expect(result.ok).toBe(false)
    expect(result.errors).toContain('LINE 1: QTY MUST BE GREATER THAN 0')
    expect(result.errors).toContain('LINE 1: UNIT REQUIRED')
    expect(result.errors).toContain('LINE 1: CHOOSE ONE INGREDIENT, RECIPE OR PANTRY ITEM')
    expect(result.errors).toContain('LINE 2: CHOOSE ONE INGREDIENT, RECIPE OR PANTRY ITEM')
  })
})
