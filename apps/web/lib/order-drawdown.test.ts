import { describe, it, expect } from 'vitest'
import {
  choiceDrawdownMap,
  choiceDrawdownQty,
  mergeDrawdown,
  type DrawdownChoice,
  type DrawdownWarning,
} from './order-drawdown'
import type { UomLike } from './unit-convert'

const ML: UomLike = { id: 'u-ml', name: 'ML', baseUnit: 'ml', conversionRatio: 1, kind: 'VOLUME' }
const G: UomLike = { id: 'u-g', name: 'G', baseUnit: 'g', conversionRatio: 1, kind: 'MASS' }
const KG: UomLike = { id: 'u-kg', name: 'KG', baseUnit: 'g', conversionRatio: 1000, kind: 'MASS' }
const EA: UomLike = { id: 'u-ea', name: 'EA', baseUnit: 'ea', conversionRatio: 1, kind: 'COUNT' }

function choice(over: Partial<DrawdownChoice> = {}): DrawdownChoice {
  return { inventoryItemId: 'i1', qty: 1, uom: EA, item: null, ...over }
}

describe('choiceDrawdownQty', () => {
  it('converts through the UOM ratio in base units when there is no bridge', () => {
    expect(choiceDrawdownQty(choice({ qty: 2, uom: EA }))).toBe(2)
    expect(choiceDrawdownQty(choice({ qty: 0.2, uom: KG }))).toBe(200)
  })

  it('is gram-aware via the item density bridge', () => {
    // 50 mL at 1.2 g/mL = 60 g
    expect(choiceDrawdownQty(choice({ qty: 50, uom: ML, item: { densityGramsPerMl: 1.2 } }))).toBe(60)
    // 2 EA at 40 g each = 80 g
    expect(choiceDrawdownQty(choice({ qty: 2, uom: EA, item: { weightPerUnitGrams: 40 } }))).toBe(80)
  })

  it('is zero for an unmapped choice', () => {
    expect(choiceDrawdownQty(choice({ inventoryItemId: null }))).toBe(0)
    expect(choiceDrawdownQty(choice({ qty: 0 }))).toBe(0)
    expect(choiceDrawdownQty(choice({ qty: -3 }))).toBe(0)
  })

  it('scales by the sold quantity multiplier', () => {
    expect(choiceDrawdownQty(choice({ qty: 50, uom: ML, item: { densityGramsPerMl: 1.2 } }), 2)).toBe(120)
  })
})

describe('mergeDrawdown', () => {
  it('adds a mapped choice to the base recipe explosion', () => {
    const base = new Map([['i1', 100]])
    const out = mergeDrawdown(base, [choice({ qty: 30, uom: G })])
    expect(out.get('i1')).toBe(130)
  })

  it('adds a gram-aware choice to a gram base for the same item', () => {
    const base = new Map([['i1', 100]])
    const out = mergeDrawdown(base, [choice({ qty: 50, uom: ML, item: { densityGramsPerMl: 1.2 } })])
    expect(out.get('i1')).toBe(160)
  })

  it('keeps separate items separate', () => {
    const base = new Map([['i1', 10]])
    const out = mergeDrawdown(base, [
      choice({ inventoryItemId: 'i1', qty: 5, uom: EA }),
      choice({ inventoryItemId: 'i2', qty: 2, uom: EA }),
    ])
    expect([...out.entries()].sort()).toEqual([['i1', 15], ['i2', 2]])
  })

  it('treats an unmapped choice as a no-op', () => {
    const base = new Map([['i1', 10]])
    const out = mergeDrawdown(base, [
      choice({ inventoryItemId: null, qty: 5 }),
      choice({ qty: 0 }),
    ])
    expect(out).toEqual(base)
  })

  it('scales choices by the sold line quantity', () => {
    const out = mergeDrawdown(new Map(), [choice({ qty: 10, uom: EA })], 3)
    expect(out.get('i1')).toBe(30)
  })

  it('does not mutate the base map', () => {
    const base = new Map([['i1', 10]])
    mergeDrawdown(base, [choice({ qty: 5, uom: EA })])
    expect(base.get('i1')).toBe(10)
  })

  it('handles an empty choice list', () => {
    const base = new Map([['i1', 10]])
    expect(mergeDrawdown(base, [])).toEqual(base)
  })
})

describe('REMOVE modifiers (#666 Phase 3)', () => {
  it('gives a REMOVE choice a negative signed drawdown map', () => {
    const out = choiceDrawdownMap(
      choice({ inventoryItemId: 'i1', qty: 2, uom: EA, action: 'REMOVE' }),
      3,
    )
    expect(out.get('i1')).toBe(-6)
  })

  it('negates a resolved RECIPE / PRODUCT component target on REMOVE', () => {
    const out = choiceDrawdownMap(
      {
        recipeId: 'r1',
        action: 'REMOVE',
        componentQty: 2,
        resolved: new Map([
          ['i1', 50],
          ['i2', 20],
        ]),
      },
      3,
    )
    expect(out.get('i1')).toBe(-300)
    expect(out.get('i2')).toBe(-120)
  })

  it('subtracts a REMOVE component from the parent base build', () => {
    const base = new Map([['i1', 100]])
    const out = mergeDrawdown(base, [
      choice({ inventoryItemId: 'i1', qty: 30, uom: G, action: 'REMOVE' }),
    ])
    expect(out.get('i1')).toBe(70)
    expect(base.get('i1')).toBe(100)
  })

  it('clamps at 0 and warns when the parent build lacks the component', () => {
    const warnings: DrawdownWarning[] = []
    const out = mergeDrawdown(
      new Map([['i1', 10]]),
      [choice({ name: 'NO ONION', inventoryItemId: 'i2', qty: 5, uom: G, action: 'REMOVE' })],
      1,
      warnings,
    )
    expect(out.get('i2')).toBe(0)
    expect(out.get('i1')).toBe(10)
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toMatchObject({
      kind: 'REMOVE_NOT_IN_BUILD',
      inventoryItemId: 'i2',
      choiceName: 'NO ONION',
    })
    expect(warnings[0].message).toMatch(/DOES NOT CONTAIN THIS COMPONENT/)
  })

  it('clamps at 0 and warns when the removal exceeds the build', () => {
    const warnings: DrawdownWarning[] = []
    const out = mergeDrawdown(
      new Map([['i1', 10]]),
      [choice({ name: 'NO FRIES', inventoryItemId: 'i1', qty: 25, uom: G, action: 'REMOVE' })],
      1,
      warnings,
    )
    expect(out.get('i1')).toBe(0)
    expect(warnings).toHaveLength(1)
    expect(warnings[0].kind).toBe('REMOVE_CLAMPED')
    expect(warnings[0].message).toMatch(/ONLY HAS 10/)
  })

  it('does not warn when the removal exactly matches the build', () => {
    const warnings: DrawdownWarning[] = []
    const out = mergeDrawdown(
      new Map([['i1', 10]]),
      [choice({ name: 'NO FRIES', inventoryItemId: 'i1', qty: 10, uom: G, action: 'REMOVE' })],
      1,
      warnings,
    )
    expect(out.get('i1')).toBe(0)
    expect(warnings).toEqual([])
  })

  it('applies ADDs before REMOVEs regardless of choice order', () => {
    const add = choice({ inventoryItemId: 'i1', qty: 100, uom: G })
    const remove = choice({ inventoryItemId: 'i1', qty: 100, uom: G, action: 'REMOVE' })
    const warningsA: DrawdownWarning[] = []
    const warningsB: DrawdownWarning[] = []
    const removeFirst = mergeDrawdown(new Map([['i1', 50]]), [remove, add], 1, warningsA)
    const addFirst = mergeDrawdown(new Map([['i1', 50]]), [add, remove], 1, warningsB)
    expect(removeFirst.get('i1')).toBe(50)
    expect(addFirst.get('i1')).toBe(50)
    expect(warningsA).toEqual([])
    expect(warningsB).toEqual([])
  })

  it('merges ADD and REMOVE choices together without changing ADD behaviour', () => {
    const warnings: DrawdownWarning[] = []
    const out = mergeDrawdown(
      new Map([['i1', 100]]),
      [
        choice({ inventoryItemId: 'i1', qty: 30, uom: G, action: 'REMOVE' }),
        choice({ inventoryItemId: 'i1', qty: 20, uom: G }),
        choice({ inventoryItemId: 'i2', qty: 5, uom: EA }),
      ],
      1,
      warnings,
    )
    expect(out.get('i1')).toBe(90)
    expect(out.get('i2')).toBe(5)
    expect(warnings).toEqual([])
  })
})

describe('component targets (#461/#467)', () => {
  it('merges a pre-resolved recipe / child-product choice scaled by componentQty', () => {
    const out = mergeDrawdown(
      new Map([['i1', 10]]),
      [
        {
          recipeId: 'r1',
          componentQty: 2,
          resolved: new Map([
            ['i1', 50],
            ['i2', 20],
          ]),
        },
      ],
      3,
    )
    expect(out.get('i1')).toBe(10 + 300)
    expect(out.get('i2')).toBe(120)
  })

  it('defaults componentQty to 1 when omitted or invalid', () => {
    const out = mergeDrawdown(new Map(), [
      { menuItemId: 'child', resolved: new Map([['i1', 4]]), componentQty: null },
      { menuItemId: 'child', resolved: new Map([['i2', 5]]), componentQty: -2 },
    ])
    expect(out.get('i1')).toBe(4)
    expect(out.get('i2')).toBe(5)
  })

  it('keeps the stock-item target on qty/uom and ignores componentQty for it', () => {
    const out = choiceDrawdownMap(choice({ inventoryItemId: 'i1', qty: 2, uom: EA, componentQty: 5 }), 4)
    expect(out.get('i1')).toBe(8)
  })

  it('returns an empty map for an unresolved component', () => {
    expect(choiceDrawdownMap({ recipeId: 'missing', resolved: null }, 2).size).toBe(0)
  })
})
