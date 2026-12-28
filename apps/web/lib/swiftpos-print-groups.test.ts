import { describe, it, expect } from 'vitest'
import {
  SWIFTPOS_PRINTER_MAPPING_UNAVAILABLE_NOTE,
  buildSwiftPosPrintGroupDetailsFromFallback,
  parseLookupPrintGroups,
  parsePrintGroupsResponse,
  parseProductFilters,
  planSwiftPosPrintGroupImport,
  type SwiftPosPrintGroupDetails,
} from '@/lib/swiftpos-print-groups'

describe('parsePrintGroupsResponse (§5.12)', () => {
  it('parses print groups (including 0/20), categories and printerMapping', () => {
    const details = parsePrintGroupsResponse({
      printGroups: [
        {
          printGroupNumber: 1,
          printGroupName: 'Main Meals',
          categories: [
            { categoryNumber: 1, categoryName: 'Mains' },
            { categoryNumber: 3, categoryName: null },
          ],
        },
        { printGroupNumber: 0, printGroupName: null, categories: [] },
        { printGroupNumber: 20, printGroupName: 'Global Instructions', categories: [] },
      ],
      printerMapping: {
        available: false,
        note: 'SwiftPOS does not expose a reliable print-group to kitchen-printer mapping; manage printer assignments locally.',
      },
    })
    expect(details.printGroups.map((g) => g.printGroupNumber)).toEqual([0, 1, 20])
    expect(details.printGroups[0]).toEqual({
      printGroupNumber: 0,
      printGroupName: null,
      categories: [],
    })
    expect(details.printGroups[1].categories).toEqual([
      { categoryNumber: 1, categoryName: 'Mains' },
      { categoryNumber: 3, categoryName: null },
    ])
    expect(details.printerMapping).toEqual({
      available: false,
      note: 'SwiftPOS does not expose a reliable print-group to kitchen-printer mapping; manage printer assignments locally.',
    })
  })

  it('accepts PascalCase and tolerates malformed / empty payloads', () => {
    const pascal = parsePrintGroupsResponse({
      PrintGroups: [
        {
          PrintGroupNumber: '4',
          PrintGroupName: 'Pizzas',
          Categories: [{ CategoryNumber: '12', CategoryName: 'Pizza' }],
        },
      ],
      PrinterMapping: { Available: false, Note: 'n/a' },
    })
    expect(pascal.printGroups).toEqual([
      {
        printGroupNumber: 4,
        printGroupName: 'Pizzas',
        categories: [{ categoryNumber: 12, categoryName: 'Pizza' }],
      },
    ])
    expect(pascal.printerMapping).toEqual({ available: false, note: 'n/a' })

    expect(parsePrintGroupsResponse(null)).toEqual({ printGroups: [], printerMapping: null })
    expect(parsePrintGroupsResponse({ printGroups: 'nope' })).toEqual({
      printGroups: [],
      printerMapping: null,
    })
    expect(parsePrintGroupsResponse({ printGroups: [{ printGroupName: 'no number' }, null] })).toEqual({
      printGroups: [],
      printerMapping: null,
    })
  })
})

describe('lookups / product-filters fallback', () => {
  it('parses lookup print groups (string values) and product-filter lists', () => {
    expect(
      parseLookupPrintGroups({
        printGroups: [
          { value: '4', text: 'Pizzas' },
          { value: '1', text: 'Main Meals' },
          { value: 'not-a-number', text: 'Ignored' },
        ],
      }),
    ).toEqual([
      { printGroupNumber: 1, printGroupName: 'Main Meals', categories: [] },
      { printGroupNumber: 4, printGroupName: 'Pizzas', categories: [] },
    ])
    const filters = parseProductFilters({
      categories: [{ value: '12', text: 'Pizzas' }],
      printGroups: [{ value: '4', text: 'Pizzas' }],
      masterGroups: [],
    })
    expect(filters).toEqual({
      categories: [{ categoryNumber: 12, categoryName: 'Pizzas' }],
      printGroups: [{ printGroupNumber: 4, printGroupName: 'Pizzas' }],
    })
  })

  it('builds mapping details from lookups + product rows (old build fallback)', () => {
    const details = buildSwiftPosPrintGroupDetailsFromFallback({
      lookupGroups: parseLookupPrintGroups({ printGroups: [{ value: '1', text: 'Main Meals' }] }),
      filterLists: parseProductFilters({
        categories: [{ value: '12', text: 'Pizzas' }],
        printGroups: [{ value: '4', text: 'Pizzas' }],
      }),
      products: [
        { category: 'Mains', categoryNumber: 3, printGroupNumber: 1, printGroupName: 'Main Meals' },
        { category: 'Pizzas', categoryNumber: 12, printGroupNumber: 4, printGroupName: 'Pizzas' },
        { category: 'Unassigned', categoryNumber: 9, printGroupNumber: null },
      ],
    })
    expect(details.printGroups).toEqual([
      {
        printGroupNumber: 1,
        printGroupName: 'Main Meals',
        categories: [{ categoryNumber: 3, categoryName: 'Mains' }],
      },
      {
        printGroupNumber: 4,
        printGroupName: 'Pizzas',
        categories: [{ categoryNumber: 12, categoryName: 'Pizzas' }],
      },
    ])
    expect(details.printerMapping).toEqual({
      available: false,
      note: SWIFTPOS_PRINTER_MAPPING_UNAVAILABLE_NOTE,
    })
  })
})

describe('planSwiftPosPrintGroupImport', () => {
  const details: SwiftPosPrintGroupDetails = {
    printGroups: [
      {
        printGroupNumber: 1,
        printGroupName: 'Main Meals',
        categories: [
          { categoryNumber: 1, categoryName: 'Mains' },
          { categoryNumber: 3, categoryName: 'Functions' },
        ],
      },
      { printGroupNumber: 0, printGroupName: null, categories: [] },
      {
        printGroupNumber: 4,
        printGroupName: 'Pizzas',
        categories: [{ categoryNumber: 12, categoryName: 'Pizzas' }],
      },
    ],
    printerMapping: null,
  }

  it('creates missing groups/categories, matches existing ones and never moves a mapped category', () => {
    const plan = planSwiftPosPrintGroupImport({
      details,
      existingGroups: [
        { id: 'local-grill', name: 'Grill', swiftPosPrintGroupNumber: 1 },
        { id: 'local-bar', name: 'Bar', swiftPosPrintGroupNumber: null },
      ],
      existingCategories: [
        // Functions was manually moved to the local Bar group: import must keep it there.
        { categoryKey: 'FUNCTIONS', printGroupId: 'local-bar', swiftPosCategoryNumber: 3 },
      ],
    })

    expect(plan.groupsToCreate).toEqual([
      { swiftPosPrintGroupNumber: 0, name: 'PRINT GROUP 0' },
      { swiftPosPrintGroupNumber: 4, name: 'Pizzas' },
    ])
    expect(plan.matchedGroupIdsByNumber.get(1)).toBe('local-grill')
    expect(plan.categoriesToCreate).toEqual([
      {
        sourceGroupNumber: 1,
        categoryKey: '#1',
        label: 'Mains',
        swiftPosCategoryNumber: 1,
      },
      {
        sourceGroupNumber: 4,
        categoryKey: '#12',
        label: 'Pizzas',
        swiftPosCategoryNumber: 12,
      },
    ])
    expect(plan.counts).toEqual({
      groupsCreated: 2,
      groupsMatched: 1,
      categoriesCreated: 2,
      categoriesExisting: 1,
    })
  })

  it('matches an existing group by name when it has no SwiftPOS number yet', () => {
    const plan = planSwiftPosPrintGroupImport({
      details: {
        printGroups: [
          {
            printGroupNumber: 4,
            printGroupName: 'Pizzas',
            categories: [],
          },
        ],
        printerMapping: null,
      },
      existingGroups: [{ id: 'p', name: ' pizzas ', swiftPosPrintGroupNumber: null }],
      existingCategories: [],
    })
    expect(plan.groupsToCreate).toEqual([])
    expect(plan.matchedGroupIdsByNumber.get(4)).toBe('p')
    expect(plan.counts.groupsMatched).toBe(1)
  })

  it('falls back to a numeric category key when the category name is null', () => {
    const plan = planSwiftPosPrintGroupImport({
      details: {
        printGroups: [
          {
            printGroupNumber: 2,
            printGroupName: 'Sides',
            categories: [{ categoryNumber: 14, categoryName: null }],
          },
        ],
        printerMapping: null,
      },
      existingGroups: [],
      existingCategories: [],
    })
    expect(plan.categoriesToCreate).toEqual([
      {
        sourceGroupNumber: 2,
        categoryKey: '#14',
        label: 'CATEGORY 14',
        swiftPosCategoryNumber: 14,
      },
    ])
  })
})
