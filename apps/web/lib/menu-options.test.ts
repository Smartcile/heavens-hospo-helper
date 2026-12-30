import { describe, it, expect } from 'vitest'
import {
  normaliseOptionName,
  normaliseOptionAction,
  normalisePriceDelta,
  normaliseSignedPriceDelta,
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
  resolveOptionCode,
  buildOptionCodeOwnership,
  validateOptionSwiftPosCodes,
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

  it('allows a negative delta for REMOVE only', () => {
    expect(normalisePriceDelta(-2, 'REMOVE')).toBe(-2)
    expect(normalisePriceDelta('-$2.567', 'REMOVE')).toBe(-2.57)
    expect(normalisePriceDelta(3, 'REMOVE')).toBe(3)
    expect(normalisePriceDelta(-2, 'ADD')).toBe(0)
    expect(normalisePriceDelta(-2, null)).toBe(0)
  })
})

describe('normaliseOptionAction', () => {
  it('treats null/blank/unknown as ADD and REMOVE case-insensitively', () => {
    expect(normaliseOptionAction('remove')).toBe('REMOVE')
    expect(normaliseOptionAction(' ADD ')).toBe('ADD')
    expect(normaliseOptionAction(null)).toBe('ADD')
    expect(normaliseOptionAction('nonsense')).toBe('ADD')
  })
})

describe('normaliseSignedPriceDelta', () => {
  it('keeps signed deltas rounded to cents', () => {
    expect(normaliseSignedPriceDelta(-2)).toBe(-2)
    expect(normaliseSignedPriceDelta('-$2.567')).toBe(-2.57)
    expect(normaliseSignedPriceDelta('x')).toBe(0)
    expect(normaliseSignedPriceDelta(-0.001)).toBe(0)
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

  it('keeps the REMOVE action and its negative delta, while ADD stays omitted and clamped', () => {
    const [group] = normaliseOptionGroups([
      {
        name: 'FRIES',
        choices: [
          { name: 'no fries', action: 'remove', priceDelta: '-$2', inventoryItemId: 'i-fries' },
          { name: 'extra fries', action: 'ADD', priceDelta: '-2', inventoryItemId: 'i-fries' },
          { name: 'plain' },
        ],
      },
    ])
    expect(group.choices[0]).toMatchObject({
      name: 'NO FRIES',
      action: 'REMOVE',
      priceDelta: -2,
      inventoryItemId: 'i-fries',
    })
    // Default ADD is omitted so legacy rows keep their exact shape.
    expect(group.choices[1]).toMatchObject({ name: 'EXTRA FRIES', priceDelta: 0 })
    expect(group.choices[1]).not.toHaveProperty('action')
    expect(group.choices[2]).not.toHaveProperty('action')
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

  it('rejects a negative upcharge on ADD', () => {
    const group = base({ choices: [{ name: 'FRIES', priceDelta: -1, isDefault: true }] })
    expect(validateOptionGroup(group).join(' ')).toMatch(/UPCHARGES CANNOT BE NEGATIVE/)
  })

  it('allows a negative delta on REMOVE with a target', () => {
    const group = base({
      choices: [
        {
          name: 'NO FRIES',
          action: 'REMOVE',
          priceDelta: -2,
          isDefault: false,
          inventoryItemId: 'i-fries',
        },
      ],
    })
    expect(validateOptionGroup(group)).toEqual([])
  })

  it('requires a component target on a REMOVE choice', () => {
    const noTarget = base({
      choices: [{ name: 'NO ONION', action: 'REMOVE', priceDelta: 0, isDefault: false }],
    })
    expect(validateOptionGroup(noTarget).join(' ')).toMatch(
      /NO ONION — REMOVE CHOICES NEED A COMPONENT TARGET/,
    )
    const recipeTarget = base({
      choices: [
        { name: 'NO ONION', action: 'REMOVE', priceDelta: 0, isDefault: false, recipeId: 'r1' },
      ],
    })
    expect(validateOptionGroup(recipeTarget)).toEqual([])
    const productTarget = base({
      choices: [
        { name: 'NO FRIES', action: 'REMOVE', priceDelta: -2, isDefault: false, menuItemId: 'child' },
      ],
    })
    expect(validateOptionGroup(productTarget)).toEqual([])
  })

  it('rejects an unknown action', () => {
    const group = base({
      choices: [
        {
          name: 'NO FRIES',
          action: 'SUBTRACT' as unknown as 'ADD',
          priceDelta: -2,
          isDefault: false,
          inventoryItemId: 'i1',
        },
      ],
    })
    expect(validateOptionGroup(group).join(' ')).toMatch(/ACTION MUST BE ADD OR REMOVE/)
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

  it('formats deltas with a plus for upcharges and a minus for REMOVE discounts', () => {
    expect(formatPriceDelta(3)).toBe('+$3.00')
    expect(formatPriceDelta(-2)).toBe('-$2.00')
    expect(formatPriceDelta(0)).toBe('$0.00')
    expect(formatPriceDelta(-0.001)).toBe('$0.00')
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

describe('resolveOptionCode', () => {
  const parent = {
    id: 'p-burger',
    name: 'beef burger',
    swiftPosId: 'BURGER',
    optionGroups: [
      {
        id: 'g1',
        name: 'fries',
        choices: [
          {
            id: 'c-no-fries',
            name: 'NO FRIES',
            swiftPosCode: ' no-fries ',
            action: 'REMOVE',
            priceDelta: -2,
          },
          { id: 'c-extra', name: 'EXTRA FRIES', swiftPosCode: 'FRIES', action: null, priceDelta: 3 },
        ],
      },
      {
        id: 'g-deleted',
        name: 'OLD',
        deletedAt: new Date('2026-01-01'),
        choices: [{ id: 'c-old', name: 'OLD', swiftPosCode: 'OLD', priceDelta: 0 }],
      },
    ],
  }

  it('matches a choice code in the parent context with its action and signed delta', () => {
    expect(resolveOptionCode(parent, 'no-fries')).toEqual({
      kind: 'OPTION',
      parentId: 'p-burger',
      parentName: 'BEEF BURGER',
      code: 'NO-FRIES',
      groupId: 'g1',
      groupName: 'FRIES',
      choiceId: 'c-no-fries',
      choiceName: 'NO FRIES',
      action: 'REMOVE',
      priceDelta: -2,
    })
    expect(resolveOptionCode(parent, ' fries ')).toMatchObject({
      kind: 'OPTION',
      choiceId: 'c-extra',
      action: 'ADD',
      priceDelta: 3,
    })
  })

  it('matches the parent product code and returns NONE for unknown or deleted codes', () => {
    expect(resolveOptionCode(parent, 'burger')).toEqual({
      kind: 'PARENT',
      parentId: 'p-burger',
      parentName: 'BEEF BURGER',
      code: 'BURGER',
    })
    expect(resolveOptionCode(parent, 'OLD')).toEqual({ kind: 'NONE', parentId: 'p-burger', code: 'OLD' })
    expect(resolveOptionCode(parent, '')).toEqual({ kind: 'NONE', parentId: 'p-burger', code: '' })
    expect(resolveOptionCode(parent, 'UNKNOWN')).toEqual({
      kind: 'NONE',
      parentId: 'p-burger',
      code: 'UNKNOWN',
    })
  })

  it('interprets option codes per parent product', () => {
    const other = { id: 'p-wine', name: 'SAUV BLANC', swiftPosId: 'WINE', optionGroups: [] }
    expect(resolveOptionCode(other, 'NO-FRIES').kind).toBe('NONE')
    expect(resolveOptionCode(other, 'BURGER').kind).toBe('NONE')
  })

  it('reports AMBIGUOUS instead of guessing when choices share a code', () => {
    const clash = {
      id: 'p-clash',
      name: 'CLASH',
      optionGroups: [
        {
          id: 'g',
          name: 'G',
          choices: [
            { id: 'c1', name: 'ONE', swiftPosCode: 'DUP', priceDelta: 0 },
            { id: 'c2', name: 'TWO', swiftPosCode: 'dup', priceDelta: 1 },
          ],
        },
      ],
    }
    const result = resolveOptionCode(clash, 'DUP')
    expect(result.kind).toBe('AMBIGUOUS')
    if (result.kind === 'AMBIGUOUS') {
      expect(result.matches.map((m) => m.choiceId)).toEqual(['c1', 'c2'])
    }
  })
})

describe('option POS code ownership + validation (#667)', () => {
  const group = (choices: Array<{ name: string; swiftPosCode?: string }>, name = 'SIDE'): MenuOptionGroup => ({
    name,
    minSelect: 0,
    maxSelect: 1,
    choices: choices.map((choice) => ({
      name: choice.name,
      priceDelta: 0,
      isDefault: false,
      ...(choice.swiftPosCode ? { swiftPosCode: choice.swiftPosCode } : {}),
    })),
  })

  it('builds ownership and flags a code claimed by more than one choice/product', () => {
    const parents = [
      {
        id: 'p1',
        name: 'BURGER',
        swiftPosId: 'BURGER',
        optionGroups: [{ id: 'g1', name: 'SIDE', choices: [{ id: 'c1', name: 'FRIES', swiftPosCode: 'PLU FRIES' }] }],
      },
      {
        id: 'p2',
        name: 'WRAP',
        swiftPosId: 'WRAP',
        optionGroups: [{ id: 'g2', name: 'SIDE', choices: [{ id: 'c2', name: 'FRIES', swiftPosCode: 'plu fries' }] }],
      },
      {
        id: 'p3',
        name: 'DELETED',
        swiftPosId: 'PLU FRIES',
        deletedAt: new Date('2026-01-01'),
        optionGroups: [],
      },
    ]
    const ownership = buildOptionCodeOwnership(parents)
    expect(ownership.get('PLU FRIES')?.ambiguous).toBe(true)
    expect(ownership.get('PLU FRIES')?.owners.map((o) => `${o.kind}:${o.parentId}`)).toEqual([
      'CHOICE:p1',
      'CHOICE:p2',
    ])
    expect(ownership.get('BURGER')?.ambiguous).toBe(false)
    expect(ownership.get('WRAP')?.ambiguous).toBe(false)
  })

  it('rejects duplicate codes within the product, across venue products and against product codes', () => {
    const duplicateWithin = validateOptionSwiftPosCodes({
      parent: { id: 'p1', name: 'BURGER', swiftPosId: null },
      groups: [group([{ name: 'FRIES', swiftPosCode: 'PLU' }, { name: 'SALAD', swiftPosCode: ' plu ' }])],
    })
    expect(duplicateWithin.join(' ')).toMatch(/MORE THAN ONE CHOICE IN THIS PRODUCT/)

    const acrossProducts = validateOptionSwiftPosCodes({
      parent: { id: 'p1', name: 'BURGER', swiftPosId: null },
      groups: [group([{ name: 'FRIES', swiftPosCode: 'PLU FRIES' }])],
      otherChoices: [
        {
          id: 'c2',
          name: 'FRIES',
          swiftPosCode: 'plu fries',
          groupName: 'SIDE',
          productId: 'p2',
          productName: 'WRAP',
        },
      ],
    })
    expect(acrossProducts.join(' ')).toMatch(/ALREADY USED BY CHOICE/)
    expect(acrossProducts.join(' ')).toContain('WRAP')

    const productCollision = validateOptionSwiftPosCodes({
      parent: { id: 'p1', name: 'BURGER', swiftPosId: null },
      groups: [group([{ name: 'FRIES', swiftPosCode: 'FRIES' }])],
      products: [{ id: 'p2', name: 'FRIES', swiftPosId: 'FRIES' }],
    })
    expect(productCollision.join(' ')).toMatch(/MATCHES THE SWIFTPOS CODE OF PRODUCT FRIES/)

    const selfCollision = validateOptionSwiftPosCodes({
      parent: { id: 'p1', name: 'BURGER', swiftPosId: 'BURGER' },
      groups: [group([{ name: 'BURGER', swiftPosCode: 'burger' }])],
    })
    expect(selfCollision.join(' ')).toMatch(/MATCHES THIS PRODUCT'S SWIFTPOS CODE/)
  })

  it('ignores soft-deleted other choices/products and passes distinct codes', () => {
    const softDeleted = validateOptionSwiftPosCodes({
      parent: { id: 'p1', name: 'BURGER', swiftPosId: null },
      groups: [group([{ name: 'FRIES', swiftPosCode: 'PLU' }])],
      otherChoices: [
        {
          id: 'c2',
          name: 'OLD',
          swiftPosCode: 'PLU',
          productName: 'OLD PRODUCT',
          deletedAt: new Date('2026-01-01'),
        },
      ],
      products: [
        { id: 'p2', name: 'OLD PRODUCT', swiftPosId: 'PLU', deletedAt: new Date('2026-01-01') },
      ],
    })
    expect(softDeleted).toEqual([])

    const distinct = validateOptionSwiftPosCodes({
      parent: { id: 'p1', name: 'BURGER', swiftPosId: 'BURGER' },
      groups: [
        group([
          { name: 'FRIES', swiftPosCode: 'PLU FRIES' },
          { name: 'SALAD', swiftPosCode: 'PLU SALAD' },
        ]),
      ],
      otherChoices: [{ id: 'c2', name: 'FRIES', swiftPosCode: 'OTHER CODE', productName: 'WRAP' }],
      products: [
        { id: 'p1', name: 'BURGER', swiftPosId: 'BURGER' },
        { id: 'p2', name: 'WRAP', swiftPosId: 'WRAP' },
      ],
    })
    expect(distinct).toEqual([])
  })
})
