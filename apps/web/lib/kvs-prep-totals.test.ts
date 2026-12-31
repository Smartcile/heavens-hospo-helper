import { describe, expect, it } from 'vitest'
import {
  buildKvsCompositionMap,
  buildKvsCookTotals,
  normaliseCompositionKey,
  type KvsCompositionEntry,
  type KvsCompositionMap,
  type KvsCompositionProductRow,
} from './kvs-prep-totals'
import type { DocketLine } from './swiftpos-dockets'

function line(overrides: Partial<DocketLine> = {}): DocketLine {
  return {
    detailId: 1,
    lineKey: '1',
    addedAt: '2026-12-17 12:00:00',
    inventoryCode: '',
    description: '',
    quantity: 1,
    value: 0,
    seat: null,
    clerk: null,
    printGroup: 'GRILL',
    pluText: '',
    system: false,
    instruction: false,
    ...overrides,
  }
}

describe('buildKvsCompositionMap (#467 PR4)', () => {
  it('maps the parent code, choice $0 POS codes and child product codes', () => {
    const rows: KvsCompositionProductRow[] = [
      {
        id: 'catch',
        name: "today's catch",
        swiftPosId: ' catch ',
        optionGroups: [
          {
            id: 'g-side',
            name: 'SIDE',
            quantityBasis: 'per_cover',
            choices: [
              {
                id: 'ch-half',
                name: 'half-fry',
                swiftPosCode: ' half-fry ',
                componentQty: 2,
                menuItem: null,
              },
              {
                id: 'ch-main',
                name: 'main',
                swiftPosCode: 'plu-main',
                componentQty: null,
                menuItem: {
                  id: 'steak',
                  name: 'ribeye',
                  swiftPosId: 'set-steak',
                  deletedAt: null,
                },
              },
            ],
          },
        ],
      },
    ]

    const map = buildKvsCompositionMap(rows)

    expect(map.CATCH).toEqual({
      role: 'PARENT',
      productName: "TODAY'S CATCH",
      choiceName: null,
      parent: null,
      itemId: 'catch',
    })
    expect(map['HALF-FRY']).toEqual({
      role: 'COMPONENT',
      productName: 'HALF-FRY',
      choiceName: 'HALF-FRY',
      parent: { itemId: 'catch', productName: "TODAY'S CATCH" },
      componentQty: 2,
      quantityBasis: 'PER_COVER',
      choiceId: 'ch-half',
    })
    // The choice's $0 POS code matches the PLU / instruction text; the child
    // product's own swiftPosId matches a child product line.
    expect(map['PLU-MAIN']).toMatchObject({
      role: 'COMPONENT',
      productName: 'RIBEYE',
      choiceName: 'MAIN',
      componentQty: 1,
      quantityBasis: 'PER_COVER',
    })
    expect(map['SET-STEAK']).toEqual(map['PLU-MAIN'])
  })

  it('skips soft-deleted products, groups, choices and children and tolerates missing rows', () => {
    const rows: KvsCompositionProductRow[] = [
      { id: 'plain', name: 'PLAIN PRODUCT', swiftPosId: 'PLAIN' },
      {
        id: 'gone',
        name: 'DELETED',
        swiftPosId: 'GONE',
        deletedAt: new Date('2026-12-01'),
        optionGroups: [{ choices: [{ name: 'X', swiftPosCode: 'X' }] }],
      },
      {
        id: 'live',
        name: 'LIVE',
        swiftPosId: 'LIVE',
        optionGroups: [
          { deletedAt: new Date('2026-12-01'), choices: [{ name: 'OLD', swiftPosCode: 'OLD' }] },
          {
            choices: [
              { name: 'OLD CHOICE', swiftPosCode: 'OLD-CHOICE', deletedAt: new Date('2026-12-01') },
              {
                name: 'DELETED CHILD',
                swiftPosCode: 'CHILD-PLU',
                menuItem: {
                  id: 'kid',
                  name: 'KID',
                  swiftPosId: 'KID-CODE',
                  deletedAt: new Date('2026-12-01'),
                },
              },
            ],
          },
        ],
      },
    ]

    const map = buildKvsCompositionMap(rows)
    expect(map.PLAIN).toBeUndefined()
    expect(map.GONE).toBeUndefined()
    expect(map['OLD-CHOICE']).toBeUndefined()
    expect(map['KID-CODE']).toBeUndefined()
    // A deleted child falls back to the choice name but still maps its PLU.
    expect(map['CHILD-PLU']).toMatchObject({
      role: 'COMPONENT',
      productName: 'DELETED CHILD',
      choiceName: 'DELETED CHILD',
    })
    expect(normaliseCompositionKey('  half   fry  ')).toBe('HALF FRY')
    expect(buildKvsCompositionMap([])).toEqual({})
  })

  it('lets a component entry override the same key as a parent product code', () => {
    const map = buildKvsCompositionMap([
      { id: 'fries', name: 'FRIES', swiftPosId: 'FRIES', optionGroups: [] },
      {
        id: 'burger',
        name: 'BURGER',
        swiftPosId: 'BURGER',
        optionGroups: [
          {
            choices: [
              {
                id: 'ch-fries',
                name: 'FRIES',
                swiftPosCode: 'FRIES',
                menuItem: { id: 'fries', name: 'FRIES', swiftPosId: 'FRIES', deletedAt: null },
              },
            ],
          },
        ],
      },
    ])
    const burger = map.BURGER as KvsCompositionEntry
    const fries = map.FRIES as KvsCompositionEntry
    expect(burger.role).toBe('PARENT')
    expect(fries.role).toBe('COMPONENT')
    expect(fries.parent).toEqual({ itemId: 'burger', productName: 'BURGER' })
  })

  it('keeps every owner for a shared modifier code instead of first-wins (#667)', () => {
    const map = buildKvsCompositionMap([
      {
        id: 'burger',
        name: 'BURGER',
        swiftPosId: 'BURGER',
        optionGroups: [
          {
            choices: [{ id: 'ch-b', name: 'NO ONION', swiftPosCode: 'SHARED', componentQty: 1 }],
          },
        ],
      },
      {
        id: 'wrap',
        name: 'WRAP',
        swiftPosId: 'WRAP',
        optionGroups: [
          {
            choices: [{ id: 'ch-w', name: 'NO ONION', swiftPosCode: 'SHARED', componentQty: 2 }],
          },
        ],
      },
    ])
    const shared = map.SHARED
    expect(Array.isArray(shared)).toBe(true)
    const owners = shared as KvsCompositionEntry[]
    expect(owners).toHaveLength(2)
    expect(owners.map((entry) => entry.parent?.itemId)).toEqual(['burger', 'wrap'])
  })
})

describe('buildKvsCookTotals (#467 PR4)', () => {
  const COMPOSITION: KvsCompositionMap = {
    CATCH: { role: 'PARENT', productName: "TODAY'S CATCH", choiceName: null, parent: null },
    'HALF-FRY': {
      role: 'COMPONENT',
      productName: 'HALF-FRY',
      choiceName: 'HALF-FRY',
      parent: { itemId: 'catch', productName: "TODAY'S CATCH" },
      componentQty: 1,
      quantityBasis: 'PER_COVER',
    },
  }

  it('aggregates parent dishes and attached $0 modifier portions across tickets', () => {
    const tickets = [
      {
        lines: [
          line({ description: "TODAY'S CATCH", inventoryCode: 'CATCH', quantity: 3 }),
          line({ description: 'HALF-FRY', quantity: 0, instruction: true }),
        ],
      },
      {
        lines: [
          line({ description: "TODAY'S CATCH", inventoryCode: 'CATCH', quantity: 2 }),
          line({ description: 'HALF FRY', pluText: 'HALF-FRY', quantity: 1, instruction: true }),
        ],
      },
    ]

    const totals = buildKvsCookTotals(tickets, COMPOSITION)

    expect(totals.rows).toEqual([
      {
        key: "PARENT:TODAY'S CATCH",
        label: "TODAY'S CATCH",
        role: 'PARENT',
        quantity: 5,
        parents: [],
        ticketCount: 2,
      },
      {
        key: 'COMPONENT:HALF-FRY',
        label: 'HALF-FRY',
        role: 'COMPONENT',
        // PER_COVER expands by the parent line qty (3 + 2).
        quantity: 5,
        parents: ["TODAY'S CATCH"],
        ticketCount: 2,
      },
    ])
    expect(totals.unmatched).toEqual([])
    expect(totals.ticketCount).toBe(2)
  })

  it('scales the component quantity by componentQty and attaches child-product lines to the parent', () => {
    const composition: KvsCompositionMap = {
      SET65: {
        role: 'PARENT',
        productName: '3 COURSE SET MENU',
        choiceName: null,
        parent: null,
      },
      'SET-STEAK': {
        role: 'COMPONENT',
        productName: 'STEAK',
        choiceName: 'MAIN',
        parent: { itemId: 'set', productName: '3 COURSE SET MENU' },
        componentQty: 2,
        quantityBasis: 'PER_COVER',
      },
      'SET-PLATTER': {
        role: 'COMPONENT',
        productName: 'PLATTER',
        choiceName: 'PLATTER',
        parent: { itemId: 'set', productName: '3 COURSE SET MENU' },
        componentQty: 1,
        quantityBasis: 'PER_ITEM',
      },
      'PLATTER-CHEF': {
        role: 'COMPONENT',
        productName: 'CHEF SPECIAL',
        choiceName: 'CHEF SPECIAL',
        parent: { itemId: 'set', productName: '3 COURSE SET MENU' },
        componentQty: 1,
        quantityBasis: 'PER_COVER',
      },
    }
    const tickets = [
      {
        lines: [
          line({ description: 'SET MENU', inventoryCode: 'SET65', quantity: 2 }),
          line({
            detailId: 2,
            description: 'STEAK',
            inventoryCode: 'SET-STEAK',
            quantity: 1,
            value: 0,
          }),
          line({
            detailId: 3,
            description: 'PLATTER',
            inventoryCode: 'SET-PLATTER',
            quantity: 1,
            value: 0,
          }),
          // Follows a component dish — still attaches to the parent dish.
          line({
            detailId: 4,
            description: 'CHEF SPECIAL',
            pluText: 'PLATTER-CHEF',
            quantity: 0,
            instruction: true,
          }),
        ],
      },
    ]

    const totals = buildKvsCookTotals(tickets, composition)

    expect(totals.rows.map((row) => `${row.role}:${row.label} ×${row.quantity}`)).toEqual([
      'PARENT:3 COURSE SET MENU ×2',
      'COMPONENT:STEAK ×4',
      'COMPONENT:CHEF SPECIAL ×2',
      'COMPONENT:PLATTER ×2',
    ])
    // No separate parent rows for the child-product lines.
    expect(totals.rows.filter((row) => row.role === 'PARENT')).toHaveLength(1)
    expect(totals.unmatched).toEqual([])
  })

  it('treats a component line with no preceding dish as a standalone dish row', () => {
    const composition: KvsCompositionMap = {
      'SET-STEAK': {
        role: 'COMPONENT',
        productName: 'STEAK',
        choiceName: 'MAIN',
        parent: { itemId: 'set', productName: '3 COURSE SET MENU' },
        componentQty: 1,
        quantityBasis: 'PER_COVER',
      },
    }
    const totals = buildKvsCookTotals(
      [
        {
          lines: [
            line({ description: 'STEAK', inventoryCode: 'SET-STEAK', quantity: 2, value: 0 }),
          ],
        },
      ],
      composition,
    )
    expect(totals.rows).toEqual([
      {
        key: 'PARENT:STEAK',
        label: 'STEAK',
        role: 'PARENT',
        quantity: 2,
        parents: [],
        ticketCount: 1,
      },
    ])
  })

  it('only attaches across a blank or matching print group, never across stations', () => {
    const tickets = [
      {
        lines: [
          line({ description: "TODAY'S CATCH", inventoryCode: 'CATCH', quantity: 1 }),
          line({ description: 'HALF-FRY', printGroup: '', quantity: 0, instruction: true }),
        ],
      },
      {
        lines: [
          line({ description: "TODAY'S CATCH", inventoryCode: 'CATCH', quantity: 5 }),
          line({ description: 'HALF-FRY', printGroup: 'BAR', quantity: 0, instruction: true }),
        ],
      },
    ]

    const totals = buildKvsCookTotals(tickets, COMPOSITION)

    expect(totals.rows).toEqual([
      {
        key: "PARENT:TODAY'S CATCH",
        label: "TODAY'S CATCH",
        role: 'PARENT',
        quantity: 6,
        parents: [],
        ticketCount: 2,
      },
      {
        key: 'COMPONENT:HALF-FRY',
        label: 'HALF-FRY',
        role: 'COMPONENT',
        // Ticket 1 expands by the parent qty (1); ticket 2 is a separate print
        // group so it is counted on its own (1), not ×5.
        quantity: 2,
        parents: ["TODAY'S CATCH"],
        ticketCount: 2,
      },
    ])
    expect(totals.unmatched).toEqual([])
  })

  it('excludes SERVED lines and respects the station filter', () => {
    const tickets = [
      {
        lines: [
          line({
            description: "TODAY'S CATCH",
            inventoryCode: 'CATCH',
            quantity: 2,
            printGroup: 'GRILL',
          }),
          line({ description: 'HALF-FRY', quantity: 0, instruction: true, printGroup: 'GRILL' }),
          line({
            detailId: 3,
            description: 'LAGER',
            inventoryCode: 'LAGER',
            quantity: 4,
            printGroup: 'BAR',
          }),
        ],
      },
      {
        lines: [
          line({
            detailId: 4,
            description: "TODAY'S CATCH",
            inventoryCode: 'CATCH',
            quantity: 1,
            printGroup: 'GRILL',
            status: 'SERVED',
          }),
          // Attached to a SERVED parent — excluded with it.
          line({
            detailId: 5,
            description: 'HALF-FRY',
            quantity: 0,
            instruction: true,
            printGroup: 'GRILL',
          }),
          line({
            detailId: 6,
            description: 'SERVED CHILD',
            inventoryCode: 'SET-STEAK',
            quantity: 1,
            printGroup: 'GRILL',
            status: 'SERVED',
          }),
        ],
      },
    ]
    const composition: KvsCompositionMap = {
      ...COMPOSITION,
      'SET-STEAK': {
        role: 'COMPONENT',
        productName: 'STEAK',
        choiceName: 'MAIN',
        parent: { itemId: 'set', productName: 'SET' },
        componentQty: 1,
        quantityBasis: 'PER_COVER',
      },
    }

    const all = buildKvsCookTotals(tickets, composition)
    expect(all.rows.map((row) => `${row.label} ×${row.quantity}`)).toEqual([
      'LAGER ×4',
      "TODAY'S CATCH ×2",
      'HALF-FRY ×2',
    ])

    const grill = buildKvsCookTotals(tickets, composition, { station: 'GRILL' })
    expect(grill.rows.map((row) => `${row.label} ×${row.quantity}`)).toEqual([
      "TODAY'S CATCH ×2",
      'HALF-FRY ×2',
    ])

    const bar = buildKvsCookTotals(tickets, composition, { station: 'BAR' })
    expect(bar.rows.map((row) => `${row.label} ×${row.quantity}`)).toEqual(['LAGER ×4'])
  })

  it('lists unmatched modifiers separately, weighted by parent qty, and ignores system rows', () => {
    const tickets = [
      {
        lines: [
          line({ description: 'STEAK', quantity: 2 }),
          line({ detailId: 2, description: 'NO SAUCE', quantity: 0, instruction: true }),
          line({ detailId: 3, description: 'COMMENTS', system: true, instruction: false }),
        ],
      },
      {
        lines: [
          line({ description: 'STEAK', quantity: 1 }),
          line({ detailId: 2, description: 'no  sauce', quantity: 0, instruction: true }),
        ],
      },
    ]

    const totals = buildKvsCookTotals(tickets, {})

    expect(totals.rows).toEqual([
      {
        key: 'PARENT:STEAK',
        label: 'STEAK',
        role: 'PARENT',
        quantity: 3,
        parents: [],
        ticketCount: 2,
      },
    ])
    expect(totals.unmatched).toEqual([
      { label: 'NO SAUCE', count: 3, ticketCount: 2 },
    ])
    expect(totals.ticketCount).toBe(2)
  })

  it('resolves a shared modifier key against the preceding dish parent id (#667)', () => {
    const composition: KvsCompositionMap = {
      BURGER: { role: 'PARENT', productName: 'BURGER', choiceName: null, parent: null, itemId: 'burger' },
      WRAP: { role: 'PARENT', productName: 'WRAP', choiceName: null, parent: null, itemId: 'wrap' },
      SHARED: [
        {
          role: 'COMPONENT',
          productName: 'ONION',
          choiceName: 'NO ONION',
          parent: { itemId: 'burger', productName: 'BURGER' },
          componentQty: 2,
          quantityBasis: 'PER_COVER',
        },
        {
          role: 'COMPONENT',
          productName: 'ONION',
          choiceName: 'NO ONION',
          parent: { itemId: 'wrap', productName: 'WRAP' },
          componentQty: 1,
          quantityBasis: 'PER_COVER',
        },
      ],
    }
    const tickets = [
      {
        lines: [
          line({ detailId: 1, description: 'BURGER', inventoryCode: 'BURGER', quantity: 2 }),
          line({
            detailId: 2,
            description: 'NO ONION',
            pluText: 'SHARED',
            quantity: 0,
            instruction: true,
          }),
        ],
      },
      {
        lines: [
          line({ detailId: 3, description: 'WRAP', inventoryCode: 'WRAP', quantity: 3 }),
          line({
            detailId: 4,
            description: 'NO ONION',
            pluText: 'SHARED',
            quantity: 0,
            instruction: true,
          }),
        ],
      },
    ]

    const totals = buildKvsCookTotals(tickets, composition)

    expect(totals.rows).toEqual([
      { key: 'PARENT:WRAP', label: 'WRAP', role: 'PARENT', quantity: 3, parents: [], ticketCount: 1 },
      { key: 'PARENT:BURGER', label: 'BURGER', role: 'PARENT', quantity: 2, parents: [], ticketCount: 1 },
      {
        key: 'COMPONENT:ONION',
        label: 'ONION',
        role: 'COMPONENT',
        // Burger: 2 × 2, wrap: 3 × 1 — each resolved to its own parent.
        quantity: 7,
        parents: ['BURGER', 'WRAP'],
        ticketCount: 2,
      },
    ])
    expect(totals.unmatched).toEqual([])
  })

  it('surfaces a shared modifier with no matching parent as an ambiguous unmatched modifier (#667)', () => {
    const composition: KvsCompositionMap = {
      SHARED: [
        {
          role: 'COMPONENT',
          productName: 'ONION',
          choiceName: 'NO ONION',
          parent: { itemId: 'burger', productName: 'BURGER' },
          componentQty: 1,
          quantityBasis: 'PER_COVER',
        },
        {
          role: 'COMPONENT',
          productName: 'ONION',
          choiceName: 'NO ONION',
          parent: { itemId: 'wrap', productName: 'WRAP' },
          componentQty: 1,
          quantityBasis: 'PER_COVER',
        },
      ],
    }
    const tickets = [
      {
        lines: [
          line({ detailId: 1, description: 'MYSTERY DISH', quantity: 2 }),
          line({
            detailId: 2,
            description: 'NO ONION',
            pluText: 'SHARED',
            quantity: 0,
            instruction: true,
          }),
        ],
      },
    ]

    const totals = buildKvsCookTotals(tickets, composition)

    expect(totals.rows).toEqual([
      {
        key: 'PARENT:MYSTERY DISH',
        label: 'MYSTERY DISH',
        role: 'PARENT',
        quantity: 2,
        parents: [],
        ticketCount: 1,
      },
    ])
    expect(totals.unmatched).toEqual([
      { label: 'NO ONION', count: 2, ticketCount: 1, ambiguous: true },
    ])
  })

  it('prefers parentDetailId / parentLineCounter over the preceding dish (#667)', () => {
    const composition: KvsCompositionMap = {
      DISH_A: { role: 'PARENT', productName: 'DISH A', choiceName: null, parent: null, itemId: 'a' },
      DISH_B: { role: 'PARENT', productName: 'DISH B', choiceName: null, parent: null, itemId: 'b' },
      'SIDE X': {
        role: 'COMPONENT',
        productName: 'SIDE X',
        choiceName: 'SIDE X',
        parent: { itemId: 'a', productName: 'DISH A' },
        componentQty: 1,
        quantityBasis: 'PER_COVER',
      },
    }
    const tickets = [
      {
        lines: [
          line({ detailId: 1, lineKey: '1', description: 'DISH A', inventoryCode: 'DISH_A', quantity: 2 }),
          line({ detailId: 5, lineKey: '5', description: 'DISH B', inventoryCode: 'DISH_B', quantity: 4 }),
          line({
            detailId: 6,
            lineKey: '6',
            description: 'SIDE X',
            quantity: 0,
            instruction: true,
            parentLineCounter: 1,
          }),
        ],
      },
      {
        lines: [
          line({ detailId: 1, lineKey: '1', description: 'DISH A', inventoryCode: 'DISH_A', quantity: 3 }),
          line({ detailId: 2, lineKey: '2', description: 'DISH B', inventoryCode: 'DISH_B', quantity: 5 }),
          line({
            detailId: 3,
            lineKey: '3',
            description: 'SIDE X',
            quantity: 0,
            instruction: true,
            parentDetailId: 1,
          }),
        ],
      },
    ]

    const totals = buildKvsCookTotals(tickets, composition)

    const side = totals.rows.find((row) => row.label === 'SIDE X')!
    // Ticket 1: DISH A ×2; ticket 2: DISH A ×3 (not DISH B ×5).
    expect(side.quantity).toBe(5)
    expect(side.parents).toEqual(['DISH A'])
  })

  it('returns empty totals when there are no tickets', () => {
    expect(buildKvsCookTotals([], COMPOSITION)).toEqual({
      rows: [],
      unmatched: [],
      ticketCount: 0,
    })
  })
})
