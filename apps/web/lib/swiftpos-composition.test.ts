import { describe, expect, it } from 'vitest'
import { rollupSalesComposition, type CompositionProductInput } from './swiftpos-composition'
import type { MatchedSale } from './swiftpos'

function sale(
  inventoryCode: string,
  qty: number,
  gross: number,
  itemId: string | null,
  itemName: string | null,
): MatchedSale {
  return { inventoryCode, label: itemName ?? inventoryCode, qty, gross, net: gross, itemId, itemName }
}

const PARENT: CompositionProductInput = {
  id: 'set',
  name: '3 COURSE SET MENU',
  swiftPosId: 'SET65',
  optionGroups: [
    {
      id: 'g-main',
      name: 'MAIN',
      minSelect: 1,
      maxSelect: 1,
      quantityBasis: 'PER_COVER',
      choices: [
        { id: 'ch-steak', name: 'STEAK', menuItemId: 'steak', swiftPosCode: 'PLU STEAK', componentQty: 1 },
        { id: 'ch-fish', name: 'FISH', menuItemId: 'fish', swiftPosCode: null, componentQty: 1 },
      ],
    },
    {
      id: 'g-platter',
      name: 'PLATTER',
      minSelect: 1,
      maxSelect: 1,
      quantityBasis: 'PER_ITEM',
      choices: [
        { id: 'ch-platter', name: 'SHARED PLATTER', menuItemId: 'platter', swiftPosCode: null, componentQty: 1 },
      ],
    },
  ],
}

const STEAK: CompositionProductInput = { id: 'steak', name: 'STEAK', swiftPosId: 'SET-STEAK', optionGroups: [] }
const FISH: CompositionProductInput = { id: 'fish', name: 'FISH', swiftPosId: 'SET-FISH', optionGroups: [] }
const PLATTER: CompositionProductInput = {
  id: 'platter',
  name: 'SHARED PLATTER',
  swiftPosId: 'SET-PLATTER',
  optionGroups: [],
}

describe('rollupSalesComposition', () => {
  it('nests component quantities under the parent without changing parent totals', () => {
    const sales = [
      sale('SET65', 2, 130, 'set', '3 COURSE SET MENU'),
      sale('SET-STEAK', 2, 0, 'steak', 'STEAK'),
      sale('SET-PLATTER', 2, 0, 'platter', 'SHARED PLATTER'),
    ]
    const rollup = rollupSalesComposition(sales, [PARENT, STEAK, FISH, PLATTER])

    expect(rollup.complete).toBe(true)
    expect(rollup.groups).toHaveLength(1)
    const parent = rollup.groups[0]
    // Parent revenue/qty unchanged — components are nested, never added.
    expect(parent.parentQty).toBe(2)
    expect(parent.parentGross).toBe(130)
    expect(parent.parentNet).toBe(130)

    const main = parent.groups.find((g) => g.groupId === 'g-main')!
    expect(main.basis).toBe('PER_COVER')
    const steak = main.choices.find((c) => c.choiceId === 'ch-steak')!
    expect(steak).toMatchObject({
      targetItemId: 'steak',
      targetName: 'STEAK',
      targetCode: 'SET-STEAK',
      rungQty: 2,
      expectedQty: 2,
      attributedQty: 2,
      standaloneQty: 0,
      standalone: false,
      gross: 0,
    })
    const fish = main.choices.find((c) => c.choiceId === 'ch-fish')!
    expect(fish.rungQty).toBe(0)
    expect(fish.expectedQty).toBe(2)
    expect(fish.standalone).toBe(false)

    const platterGroup = parent.groups.find((g) => g.groupId === 'g-platter')!
    expect(platterGroup.basis).toBe('PER_ITEM')
    expect(platterGroup.choices[0]).toMatchObject({
      rungQty: 2,
      expectedQty: 2,
      attributedQty: 2,
      standalone: false,
    })
  })

  it('scales expected qty by componentQty', () => {
    const parent: CompositionProductInput = {
      ...PARENT,
      optionGroups: [
        {
          id: 'g-side',
          name: 'SIDE',
          minSelect: 1,
          maxSelect: 1,
          quantityBasis: 'PER_COVER',
          choices: [
            { id: 'ch-fries', name: 'FRIES', menuItemId: 'steak', swiftPosCode: null, componentQty: 2 },
          ],
        },
      ],
    }
    const rollup = rollupSalesComposition(
      [sale('SET65', 3, 195, 'set', 'SET'), sale('SET-STEAK', 6, 0, 'steak', 'STEAK')],
      [parent, STEAK],
    )
    const choice = rollup.groups[0].groups[0].choices[0]
    expect(choice.componentQty).toBe(2)
    expect(choice.expectedQty).toBe(6)
    expect(choice.attributedQty).toBe(6)
    expect(choice.standalone).toBe(false)
  })

  it('flags component sales beyond the parent expectation as standalone with a caveat', () => {
    const rollup = rollupSalesComposition(
      [
        sale('SET65', 1, 65, 'set', '3 COURSE SET MENU'),
        sale('SET-STEAK', 4, 0, 'steak', 'STEAK'),
      ],
      [PARENT, STEAK, FISH, PLATTER],
    )
    const steak = rollup.groups[0].groups.find((g) => g.groupId === 'g-main')!.choices[0]
    expect(steak).toMatchObject({
      rungQty: 4,
      expectedQty: 1,
      attributedQty: 1,
      standaloneQty: 3,
      standalone: true,
    })
    expect(rollup.groups[0].caveats.join(' ')).toMatch(/STEAK \(STEAK\) RUNG 4 VS 1 EXPECTED — 3 SOLD STANDALONE/)
  })

  it('shows a composition group for standalone component sales with no parent sale', () => {
    const rollup = rollupSalesComposition(
      [sale('SET-STEAK', 2, 0, 'steak', 'STEAK')],
      [PARENT, STEAK, FISH, PLATTER],
    )
    expect(rollup.groups).toHaveLength(1)
    expect(rollup.groups[0].parentQty).toBe(0)
    expect(rollup.groups[0].parentGross).toBe(0)
    const steak = rollup.groups[0].groups.find((g) => g.groupId === 'g-main')!.choices[0]
    expect(steak).toMatchObject({ rungQty: 2, expectedQty: 0, attributedQty: 0, standaloneQty: 2, standalone: true })
  })

  it('drops parents with no sale and no component sales', () => {
    const rollup = rollupSalesComposition([], [PARENT, STEAK, FISH, PLATTER])
    expect(rollup.groups).toEqual([])
    expect(rollup.unmatchedComponents).toEqual([])
  })

  it('flags a component shared across several parent products', () => {
    const secondParent: CompositionProductInput = {
      id: 'set2',
      name: '2 COURSE SET',
      swiftPosId: 'SET45',
      optionGroups: [
        {
          id: 'g2',
          name: 'MAIN',
          minSelect: 1,
          maxSelect: 1,
          quantityBasis: 'PER_ITEM',
          choices: [{ id: 'ch2', name: 'STEAK', menuItemId: 'steak', swiftPosCode: null, componentQty: 1 }],
        },
      ],
    }
    const rollup = rollupSalesComposition(
      [sale('SET65', 1, 65, 'set', '3 COURSE SET MENU'), sale('SET45', 1, 45, 'set2', '2 COURSE SET')],
      [PARENT, secondParent, STEAK, FISH, PLATTER],
    )
    const steak = rollup.groups.find((g) => g.parentItemId === 'set')!.groups[0].choices[0]
    expect(steak.shared).toBe(true)
    expect(rollup.groups.find((g) => g.parentItemId === 'set')!.caveats.join(' ')).toMatch(/MULTIPLE SET MENUS/)
  })

  it('matches a $0 choice by its swiftPosCode against a matched sale code', () => {
    const parent: CompositionProductInput = {
      id: 'parent',
      name: 'TODAYS CATCH',
      swiftPosId: 'CATCH',
      optionGroups: [
        {
          id: 'g1',
          name: 'SIDE',
          minSelect: 0,
          maxSelect: 1,
          quantityBasis: 'PER_ITEM',
          choices: [
            { id: 'c1', name: 'FRIES', menuItemId: null, swiftPosCode: 'plu fries', componentQty: 1 },
          ],
        },
      ],
    }
    const rollup = rollupSalesComposition(
      [sale('CATCH', 2, 45.4, 'parent', 'TODAYS CATCH'), sale('PLU FRIES', 2, 0, null, null)],
      [parent],
    )
    const choice = rollup.groups[0].groups[0].choices[0]
    expect(choice).toMatchObject({
      targetItemId: null,
      targetCode: 'PLU FRIES',
      rungQty: 2,
      expectedQty: 2,
      attributedQty: 2,
      standalone: false,
    })
  })

  it('lists a component target with no POS code as unmatched', () => {
    const parent: CompositionProductInput = {
      id: 'parent',
      name: 'SET',
      swiftPosId: 'SET1',
      optionGroups: [
        {
          id: 'g1',
          name: 'MAIN',
          minSelect: 1,
          maxSelect: 1,
          quantityBasis: 'PER_ITEM',
          choices: [{ id: 'c1', name: 'STEAK', menuItemId: 'steak', swiftPosCode: null, componentQty: 1 }],
        },
      ],
    }
    const rollup = rollupSalesComposition(
      [sale('SET1', 1, 65, 'parent', 'SET')],
      [parent, { id: 'steak', name: 'STEAK', swiftPosId: null, optionGroups: [] }],
    )
    expect(rollup.unmatchedComponents).toEqual([
      { parentName: 'SET', choiceName: 'STEAK', code: null },
    ])
  })

  it('marks ambiguous component codes and reports partial/truncated caveats', () => {
    const rollup = rollupSalesComposition(
      [
        sale('SET65', 1, 65, 'set', '3 COURSE SET MENU'),
        sale('SET-STEAK', 1, 0, 'steak', 'STEAK'),
      ],
      [PARENT, STEAK, FISH, PLATTER],
      { partial: true, truncated: true, ambiguousCodes: ['SET-STEAK'] },
    )
    expect(rollup.complete).toBe(false)
    expect(rollup.caveats.join(' ')).toMatch(/PARTIAL/)
    expect(rollup.caveats.join(' ')).toMatch(/TRUNCATED/)
    const steak = rollup.groups[0].groups[0].choices[0]
    expect(steak.ambiguous).toBe(true)
    expect(rollup.groups[0].caveats.join(' ')).toMatch(/AMBIGUOUS/)
  })
})
