import { describe, it, expect } from 'vitest'
import {
  normaliseOptionName,
  normalisePriceDelta,
  normaliseQuantityBasis,
  describeQuantityBasis,
  normaliseOptionGroups,
  validateOptionGroup,
  validateOptionGroups,
  describeOptionRule,
  describeOptionGroup,
  formatPriceDelta,
  summariseOptionChoices,
  defaultOptionChoice,
  type MenuOptionGroup,
} from './menu-options'

describe('normaliseOptionName', () => {
  it('trims, collapses whitespace and uppercases', () => {
    expect(normaliseOptionName('  side   of   fries ')).toBe('SIDE OF FRIES')
  })
})

describe('normalisePriceDelta', () => {
  it('keeps positive upcharges rounded to cents', () => {
    expect(normalisePriceDelta(3)).toBe(3)
    expect(normalisePriceDelta('+$3.005')).toBe(3.01)
  })

  it('floors zero, negative and invalid values to 0', () => {
    expect(normalisePriceDelta(0)).toBe(0)
    expect(normalisePriceDelta(-2)).toBe(0)
    expect(normalisePriceDelta('x')).toBe(0)
  })
})

describe('normaliseOptionGroups', () => {
  it('uppercases names, preserves ids and sorts by array order', () => {
    expect(
      normaliseOptionGroups([
        {
          id: 'g1',
          name: ' side ',
          minSelect: '1',
          maxSelect: '2',
          choices: [
            { id: 'c1', name: 'fries', priceDelta: '+$3', isDefault: true },
            { name: 'salad' },
          ],
        },
      ]),
    ).toEqual([
      {
        id: 'g1',
        name: 'SIDE',
        minSelect: 1,
        maxSelect: 2,
        sortOrder: 0,
        choices: [
          { id: 'c1', name: 'FRIES', priceDelta: 3, isDefault: true, sortOrder: 0 },
          { name: 'SALAD', priceDelta: 0, isDefault: false, sortOrder: 1 },
        ],
      },
    ])
  })

  it('drops blank names and duplicate unique keys', () => {
    const out = normaliseOptionGroups([
      { name: 'SIDE', choices: [{ name: 'FRIES' }, { name: 'FRIES' }, { name: '  ' }] },
      { name: ' side ', choices: [{ name: 'SALAD' }] },
      { name: '', choices: [{ name: 'X' }] },
    ])
    expect(out).toHaveLength(1)
    expect(out[0].choices.map((c) => c.name)).toEqual(['FRIES'])
  })

  it('defaults min/max when absent or invalid', () => {
    const [group] = normaliseOptionGroups([{ name: 'SIDE', choices: [{ name: 'FRIES' }] }])
    expect(group.minSelect).toBe(0)
    expect(group.maxSelect).toBe(1)
  })

  it('keeps component target fields, quantityBasis and the $0 POS code', () => {
    const [group] = normaliseOptionGroups([
      {
        name: 'MAIN',
        minSelect: 1,
        maxSelect: 1,
        quantityBasis: 'per_cover',
        choices: [
          { name: 'STEAK', menuItemId: 'child-1', componentQty: '2', swiftPosCode: ' plu steak ' },
          { name: 'SAUCE', recipeId: 'r1', componentQty: 0.5 },
          { name: 'FRIES', inventoryItemId: 'i1', qty: '150', uomId: 'u1' },
        ],
      },
    ])
    expect(group.quantityBasis).toBe('PER_COVER')
    expect(group.choices[0]).toMatchObject({
      name: 'STEAK',
      menuItemId: 'child-1',
      componentQty: 2,
      swiftPosCode: 'PLU STEAK',
    })
    expect(group.choices[1]).toMatchObject({ recipeId: 'r1', componentQty: 0.5 })
    expect(group.choices[2]).toMatchObject({ inventoryItemId: 'i1', qty: 150, uomId: 'u1' })
    // Unset optional fields stay omitted so legacy rows keep their exact shape.
    expect(group.choices[0]).not.toHaveProperty('recipeId')
    expect(group.choices[0]).not.toHaveProperty('inventoryItemId')
  })

  it('omits quantityBasis when absent and normalises unknown values', () => {
    const [plain] = normaliseOptionGroups([{ name: 'SIDE', choices: [{ name: 'FRIES' }] }])
    expect(plain).not.toHaveProperty('quantityBasis')
    expect(normaliseQuantityBasis('PER_COVER')).toBe('PER_COVER')
    expect(normaliseQuantityBasis('nonsense')).toBe('PER_ITEM')
    expect(normaliseQuantityBasis(null)).toBe('PER_ITEM')
    expect(describeQuantityBasis('PER_COVER')).toMatch(/PER COVER/)
    expect(describeQuantityBasis('PER_ITEM')).toMatch(/PER ITEM/)
  })
})

describe('validateOptionGroup', () => {
  const base = (over: Partial<MenuOptionGroup> = {}): MenuOptionGroup => ({
    name: 'SIDE',
    minSelect: 1,
    maxSelect: 1,
    choices: [
      { name: 'FRIES', priceDelta: 0, isDefault: true },
      { name: 'SALAD', priceDelta: 3, isDefault: false },
    ],
    ...over,
  })

  it('accepts a valid single-select group', () => {
    expect(validateOptionGroup(base())).toEqual([])
  })

  it('rejects a negative min, zero max and min over max', () => {
    expect(validateOptionGroup(base({ minSelect: -1 })).join(' ')).toMatch(/MIN SELECT/)
    expect(validateOptionGroup(base({ maxSelect: 0 })).join(' ')).toMatch(/MAX SELECT MUST BE AT LEAST 1/)
    expect(validateOptionGroup(base({ minSelect: 2, maxSelect: 1 })).join(' ')).toMatch(/MIN SELECT CANNOT EXCEED/)
  })

  it('rejects max select beyond the choice count and an empty group', () => {
    expect(validateOptionGroup(base({ maxSelect: 3 })).join(' ')).toMatch(/NUMBER OF CHOICES/)
    expect(validateOptionGroup(base({ choices: [] })).join(' ')).toMatch(/AT LEAST ONE CHOICE/)
  })

  it('rejects more than one default only when single-select', () => {
    const twoDefaults = [
      { name: 'FRIES', priceDelta: 0, isDefault: true },
      { name: 'SALAD', priceDelta: 0, isDefault: true },
    ]
    expect(validateOptionGroup(base({ choices: twoDefaults })).join(' ')).toMatch(/ONLY ONE DEFAULT/)
    expect(validateOptionGroup(base({ maxSelect: 2, choices: twoDefaults }))).toEqual([])
  })

  it('rejects a negative upcharge', () => {
    const group = base({ choices: [{ name: 'FRIES', priceDelta: -1, isDefault: true }] })
    expect(validateOptionGroup(group).join(' ')).toMatch(/UPCHARGES CANNOT BE NEGATIVE/)
  })

  it('flattens errors across groups', () => {
    expect(validateOptionGroups([base(), base({ name: 'COOKING', choices: [] })])).toHaveLength(1)
  })

  it('allows at most one component target per choice', () => {
    const both = base({
      choices: [
        {
          name: 'STEAK',
          priceDelta: 0,
          isDefault: true,
          menuItemId: 'child-1',
          recipeId: 'r1',
        },
      ],
    })
    expect(validateOptionGroup(both).join(' ')).toMatch(/ONE COMPONENT TARGET/)
    const stockAndRecipe = base({
      choices: [
        { name: 'FRIES', priceDelta: 0, isDefault: true, inventoryItemId: 'i1', recipeId: 'r1' },
      ],
    })
    expect(validateOptionGroup(stockAndRecipe).join(' ')).toMatch(/ONE COMPONENT TARGET/)
    const one = base({
      choices: [{ name: 'STEAK', priceDelta: 0, isDefault: true, menuItemId: 'child-1', componentQty: 2 }],
    })
    expect(validateOptionGroup(one)).toEqual([])
  })

  it('rejects non-positive component qty and stock qty', () => {
    const zeroComponent = base({
      choices: [{ name: 'STEAK', priceDelta: 0, isDefault: true, menuItemId: 'child-1', componentQty: 0 }],
    })
    expect(validateOptionGroup(zeroComponent).join(' ')).toMatch(/COMPONENT QTY MUST BE GREATER THAN 0/)
    const zeroStock = base({
      choices: [{ name: 'FRIES', priceDelta: 0, isDefault: true, inventoryItemId: 'i1', qty: -1 }],
    })
    expect(validateOptionGroup(zeroStock).join(' ')).toMatch(/QTY MUST BE GREATER THAN 0/)
    const nan = base({
      choices: [{ name: 'STEAK', priceDelta: 0, isDefault: true, recipeId: 'r1', componentQty: Number.NaN }],
    })
    expect(validateOptionGroup(nan).join(' ')).toMatch(/COMPONENT QTY MUST BE GREATER THAN 0/)
  })
})

describe('display helpers', () => {
  it('describes the selection rule', () => {
    expect(describeOptionRule({ minSelect: 0, maxSelect: 1 })).toBe('OPTIONAL')
    expect(describeOptionRule({ minSelect: 1, maxSelect: 1 })).toBe('CHOOSE 1')
    expect(describeOptionRule({ minSelect: 1, maxSelect: 2 })).toBe('CHOOSE 1–2')
    expect(describeOptionRule({ minSelect: 0, maxSelect: 3 })).toBe('UP TO 3')
  })

  it('describes a group heading', () => {
    expect(describeOptionGroup({ name: 'SIDE', minSelect: 1, maxSelect: 1 })).toBe('SIDE (CHOOSE 1)')
    expect(describeOptionGroup({ name: '', minSelect: 0, maxSelect: 1 })).toBe('UNTITLED (OPTIONAL)')
  })

  it('formats deltas with a plus for upcharges', () => {
    expect(formatPriceDelta(3)).toBe('+$3.00')
    expect(formatPriceDelta(0)).toBe('$0.00')
    expect(formatPriceDelta(Number.NaN)).toBe('$0.00')
  })

  it('summarises choices and finds the default', () => {
    const group: MenuOptionGroup = {
      name: 'SIDE',
      minSelect: 1,
      maxSelect: 1,
      choices: [
        { name: 'FRIES', priceDelta: 0, isDefault: false },
        { name: 'SALAD', priceDelta: 3, isDefault: true },
      ],
    }
    expect(summariseOptionChoices(group)).toBe('FRIES $0.00 · SALAD +$3.00')
    expect(defaultOptionChoice(group)?.name).toBe('SALAD')
    expect(defaultOptionChoice({ ...group, choices: [] })).toBeNull()
  })
})
