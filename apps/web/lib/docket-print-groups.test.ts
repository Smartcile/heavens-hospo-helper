import { describe, it, expect } from 'vitest'
import {
  DOCKET_ALL_PRINT_GROUPS,
  DOCKET_UNMAPPED_PRINT_GROUP,
  docketPrintGroupFilterOptions,
  docketPrintGroupStorageKey,
  filterDocketLinesByPrintGroup,
  filterDocketsByPrintGroup,
  isDocketPrintGroupAllScope,
  normaliseDocketPrintGroupCategoryKey,
  normaliseDocketPrintGroupOptions,
  readDocketPrintGroupSelection,
  resolveDocketLinePrintGroup,
  resolveDocketPrintGroupSelection,
  resolveDocketTicketPrintGroupIds,
  writeDocketPrintGroupSelection,
  type DocketPrintGroupContext,
} from '@/lib/docket-print-groups'

const CONTEXT: DocketPrintGroupContext = {
  groups: [
    { id: 'g-grill', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
    { id: 'g-bar', name: 'Bar', swiftPosPrintGroupNumber: 4, sortOrder: 2 },
    { id: 'g-renamed', name: 'Cold Larder', swiftPosPrintGroupNumber: 9, sortOrder: 3 },
  ],
  categories: [
    { categoryKey: 'PIZZAS', printGroupId: 'g-bar', swiftPosCategoryNumber: 12 },
    { categoryKey: 'MAINS', printGroupId: 'g-grill', swiftPosCategoryNumber: 3 },
    { categoryKey: '#77', printGroupId: 'g-renamed', swiftPosCategoryNumber: 77 },
  ],
  products: [
    { inventoryCode: 'PIZZA-MARG', category: 'Pizzas', categoryNumber: 12 },
    { inventoryCode: 'STEAK', category: 'Mains', categoryNumber: 3 },
    { inventoryCode: 'SIDE', category: 'Unmapped Cat', categoryNumber: 50 },
    { inventoryCode: 'NONAME', category: '', categoryNumber: 77 },
  ],
}

describe('normaliseDocketPrintGroupCategoryKey', () => {
  it('trims, collapses whitespace and uppercases', () => {
    expect(normaliseDocketPrintGroupCategoryKey('  main   meals ')).toBe('MAIN MEALS')
    expect(normaliseDocketPrintGroupCategoryKey(12)).toBe('12')
    expect(normaliseDocketPrintGroupCategoryKey(null)).toBe('')
  })
})

describe('resolveDocketLinePrintGroup — precedence', () => {
  it('uses the manual category mapping before the line print group number or label', () => {
    // PIZZA-MARG is category PIZZAS -> mapped to Bar, even though the line says Grill/1.
    expect(
      resolveDocketLinePrintGroup(
        {
          inventoryCode: 'pizza-marg',
          printGroupNumber: 1,
          printGroup: 'Grill',
        },
        CONTEXT,
      ),
    ).toBe('g-bar')
  })

  it('resolves a manual category mapping by category number when the name is missing', () => {
    expect(
      resolveDocketLinePrintGroup(
        { inventoryCode: 'NONAME', printGroupNumber: 1, printGroup: 'Grill' },
        CONTEXT,
      ),
    ).toBe('g-renamed')
  })

  it('falls back to line printGroupNumber when the product/category is not mapped', () => {
    expect(
      resolveDocketLinePrintGroup(
        { inventoryCode: 'SIDE', printGroupNumber: 9, printGroup: 'Grill' },
        CONTEXT,
      ),
    ).toBe('g-renamed')
  })

  it('falls back to the raw label (case/whitespace insensitive) when the number does not match', () => {
    expect(
      resolveDocketLinePrintGroup(
        { inventoryCode: 'UNKNOWN', printGroupNumber: 999, printGroup: '  bar ' },
        CONTEXT,
      ),
    ).toBe('g-bar')
  })

  it('returns null (UNMAPPED) when nothing matches, keeping print group 0 distinct', () => {
    expect(
      resolveDocketLinePrintGroup(
        { inventoryCode: 'UNKNOWN', printGroupNumber: 0, printGroup: 'Unassigned' },
        CONTEXT,
      ),
    ).toBeNull()
    expect(resolveDocketLinePrintGroup({ printGroupNumber: null, printGroup: '' }, CONTEXT)).toBeNull()
  })
})

describe('resolveDocketTicketPrintGroupIds — instructions follow their dish', () => {
  it('gives instruction rows the dish group even when their own print group is 0/20', () => {
    const ids = resolveDocketTicketPrintGroupIds(
      [
        { inventoryCode: 'STEAK', printGroupNumber: 1, instruction: false },
        { inventoryCode: 'SAUCE', printGroupNumber: 0, instruction: true },
        { description: 'NO ICE', printGroupNumber: 20, instruction: true } as never,
        { inventoryCode: 'PIZZA-MARG', printGroupNumber: 4, instruction: false },
      ],
      CONTEXT,
    )
    expect(ids).toEqual(['g-grill', 'g-grill', 'g-grill', 'g-bar'])
  })

  it('keeps a leading instruction (before any dish) on its own resolution and an unmapped dish unmapped', () => {
    const ids = resolveDocketTicketPrintGroupIds(
      [
        { description: 'GLOBAL NOTE', printGroupNumber: 20, instruction: true } as never,
        { inventoryCode: 'SIDE', printGroupNumber: 555, instruction: false },
        { description: 'EXTRA', printGroupNumber: 999, instruction: true },
      ],
      CONTEXT,
    )
    expect(ids).toEqual([null, null, null])
  })
})

describe('print-group scoping filter', () => {
  type Line = {
    description: string
    instruction: boolean
    printGroupId?: string | null
  }
  type Ticket = { transactionId: number; lines: Line[] }

  const tickets: Ticket[] = [
    {
      transactionId: 1,
      lines: [
        { description: 'STEAK', instruction: false, printGroupId: 'g-grill' },
        { description: 'NO SAUCE', instruction: true, printGroupId: 'g-grill' },
        { description: 'BEER', instruction: false, printGroupId: 'g-bar' },
      ],
    },
    {
      transactionId: 2,
      lines: [{ description: 'PIZZA', instruction: false, printGroupId: 'g-bar' }],
    },
    {
      transactionId: 3,
      lines: [{ description: 'MYSTERY', instruction: false, printGroupId: null }],
    },
  ]

  it('ALL / PASS returns every line and ticket', () => {
    expect(isDocketPrintGroupAllScope(DOCKET_ALL_PRINT_GROUPS)).toBe(true)
    expect(isDocketPrintGroupAllScope('')).toBe(true)
    expect(filterDocketsByPrintGroup(tickets, DOCKET_ALL_PRINT_GROUPS)).toEqual(tickets)
  })

  it('a selected group keeps only its lines and hides tickets with no matching lines', () => {
    const scoped = filterDocketsByPrintGroup(tickets, 'g-grill')
    expect(scoped).toHaveLength(1)
    expect(scoped[0].lines.map((l) => l.description)).toEqual(['STEAK', 'NO SAUCE'])
  })

  it('UNMAPPED keeps only unmapped lines and tickets', () => {
    const scoped = filterDocketsByPrintGroup(tickets, DOCKET_UNMAPPED_PRINT_GROUP)
    expect(scoped.map((t) => t.transactionId)).toEqual([3])
    expect(scoped[0].lines.map((l) => l.description)).toEqual(['MYSTERY'])
  })

  it('instructions without a resolved printGroupId follow the dish above', () => {
    const lines: Line[] = [
      { description: 'STEAK', instruction: false, printGroupId: 'g-grill' },
      { description: 'NO SAUCE', instruction: true },
      { description: 'BEER', instruction: false, printGroupId: 'g-bar' },
    ]
    expect(filterDocketLinesByPrintGroup(lines, 'g-grill').map((l) => l.description)).toEqual([
      'STEAK',
      'NO SAUCE',
    ])
  })
})

describe('per-device selection storage', () => {
  function memoryStorage() {
    const map = new Map<string, string>()
    return {
      map,
      getItem: (key: string) => map.get(key) ?? null,
      setItem: (key: string, value: string) => {
        map.set(key, value)
      },
    }
  }

  it('keys by venue and round-trips a selection', () => {
    const storage = memoryStorage()
    expect(docketPrintGroupStorageKey('venue-a')).toBe('hospo:dockets:printGroup:venue-a')
    expect(docketPrintGroupStorageKey('  ')).toBe('hospo:dockets:printGroup:default')
    expect(readDocketPrintGroupSelection(storage, 'venue-a')).toBe(DOCKET_ALL_PRINT_GROUPS)

    writeDocketPrintGroupSelection(storage, 'venue-a', 'g-grill')
    expect(readDocketPrintGroupSelection(storage, 'venue-a')).toBe('g-grill')
    // A different venue does not inherit the selection.
    expect(readDocketPrintGroupSelection(storage, 'venue-b')).toBe(DOCKET_ALL_PRINT_GROUPS)
  })

  it('tolerates missing/throwing storage', () => {
    expect(readDocketPrintGroupSelection(null, 'v')).toBe(DOCKET_ALL_PRINT_GROUPS)
    const throwing = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
    }
    expect(readDocketPrintGroupSelection(throwing, 'v')).toBe(DOCKET_ALL_PRINT_GROUPS)
    expect(() => writeDocketPrintGroupSelection(throwing, 'v', 'x')).not.toThrow()
  })

  it('falls back to ALL when the stored group no longer exists, keeping ALL / UNMAPPED', () => {
    const options = [{ id: 'g-grill' }, { id: 'g-bar' }]
    expect(resolveDocketPrintGroupSelection('g-bar', options)).toBe('g-bar')
    expect(resolveDocketPrintGroupSelection('g-removed', options)).toBe(DOCKET_ALL_PRINT_GROUPS)
    expect(resolveDocketPrintGroupSelection(DOCKET_ALL_PRINT_GROUPS, options)).toBe(
      DOCKET_ALL_PRINT_GROUPS,
    )
    expect(resolveDocketPrintGroupSelection(DOCKET_UNMAPPED_PRINT_GROUP, options)).toBe(
      DOCKET_UNMAPPED_PRINT_GROUP,
    )
    expect(resolveDocketPrintGroupSelection('', options)).toBe(DOCKET_ALL_PRINT_GROUPS)
  })
})

describe('normaliseDocketPrintGroupOptions + filter options', () => {
  it('sorts by sortOrder then name, skips invalid rows and includes ALL/UNMAPPED', () => {
    const options = normaliseDocketPrintGroupOptions([
      { id: 'b', name: 'Bar', swiftPosPrintGroupNumber: 4, sortOrder: 2 },
      { id: 'a', name: 'Grill', swiftPosPrintGroupNumber: '1', sortOrder: 1 },
      { id: 'a', name: 'Duplicate' },
      { name: 'no id' },
      null,
    ])
    expect(options).toEqual([
      { id: 'a', name: 'Grill', swiftPosPrintGroupNumber: 1, sortOrder: 1 },
      { id: 'b', name: 'Bar', swiftPosPrintGroupNumber: 4, sortOrder: 2 },
    ])
    expect(docketPrintGroupFilterOptions(options)).toEqual([
      { value: DOCKET_ALL_PRINT_GROUPS, label: 'ALL / PASS' },
      { value: 'a', label: 'GRILL' },
      { value: 'b', label: 'BAR' },
      { value: DOCKET_UNMAPPED_PRINT_GROUP, label: 'UNMAPPED' },
    ])
  })
})
