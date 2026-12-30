import { describe, it, expect } from 'vitest'
import {
  MAX_BULK_LINKS,
  codeConflictMessage,
  codeKey,
  findCodeHolder,
  menuLinkCsvFilename,
  orphanCodesCsv,
  planBulkLinks,
  suggestProductLinks,
  unmatchedProductsCsv,
  type SuggestionRow,
} from '@/lib/swiftpos-link-planner'
import type { MenuItemRef, ProductLinkRow, SwiftPosProduct } from '@/lib/swiftpos-products'

function product(over: Partial<SwiftPosProduct> & { inventoryCode: string }): SwiftPosProduct {
  return {
    description: over.inventoryCode,
    category: 'BEER',
    categoryNumber: null,
    printGroupNumber: null,
    printGroupName: 'BAR',
    masterGroupName: 'BEVERAGE',
    active: true,
    discontinued: false,
    price: 0,
    ...over,
  }
}

function row(over: Partial<ProductLinkRow> & { inventoryCode: string }): ProductLinkRow {
  return { ...product(over), linked: over.linked ?? [], ...over }
}

const item = (
  id: string,
  name: string,
  swiftPosId: string | null = null,
): MenuItemRef => ({ id, name, swiftPosId })

describe('codeKey / findCodeHolder', () => {
  it('normalises case and trims', () => {
    expect(codeKey('  tap asahi ')).toBe('TAP ASAHI')
  })

  it('finds another holder case-insensitively and ignores the edited item', () => {
    const items = [
      item('m1', 'ONE', ' tap asahi '),
      item('m2', 'TWO', 'TAP ASAHI'),
      item('m3', 'THREE', null),
    ]
    expect(findCodeHolder(items, 'm1', 'tap asahi')).toEqual({ id: 'm2', name: 'TWO' })
    expect(findCodeHolder([items[0], items[2]], 'm1', 'TAP ASAHI')).toBeNull()
    expect(findCodeHolder(items, 'm1', '   ')).toBeNull()
    expect(codeConflictMessage('TWO', 'TAP ASAHI')).toBe(
      'TWO IS ALREADY LINKED TO SWIFTPOS CODE TAP ASAHI',
    )
  })
})

describe('planBulkLinks', () => {
  it('marks an uncoded item READY and allows apply', () => {
    const plan = planBulkLinks([{ menuItemId: 'm1', inventoryCode: 'TAP ASAHI' }], [item('m1', 'ASAHI')])
    expect(plan.rows[0]).toMatchObject({
      status: 'READY',
      issue: null,
      itemName: 'ASAHI',
      currentCode: null,
      holder: null,
    })
    expect(plan.counts).toEqual({ total: 1, ready: 1, replace: 0, noop: 0, conflict: 0 })
    expect(plan.canApply).toBe(true)
  })

  it('marks a different existing code REPLACE and names the current code', () => {
    const plan = planBulkLinks(
      [{ menuItemId: 'm1', inventoryCode: 'NEW CODE' }],
      [item('m1', 'ASAHI', 'OLD CODE')],
    )
    expect(plan.rows[0].status).toBe('REPLACE')
    expect(plan.rows[0].currentCode).toBe('OLD CODE')
    expect(plan.counts.replace).toBe(1)
    expect(plan.canApply).toBe(true)
  })

  it('marks the same code NOOP (case-insensitive) without conflicts', () => {
    const plan = planBulkLinks(
      [{ menuItemId: 'm1', inventoryCode: ' tap asahi ' }],
      [item('m1', 'ASAHI', 'TAP ASAHI')],
    )
    expect(plan.rows[0].status).toBe('NOOP')
    expect(plan.counts.noop).toBe(1)
    expect(plan.canApply).toBe(true)
  })

  it('conflicts CODE_TAKEN when another local item holds the code', () => {
    const plan = planBulkLinks(
      [{ menuItemId: 'm1', inventoryCode: 'tap asahi' }],
      [item('m1', 'ASAHI'), item('m2', 'OTHER ASAHI', 'TAP ASAHI')],
    )
    expect(plan.rows[0]).toMatchObject({
      status: 'CONFLICT',
      issue: 'CODE_TAKEN',
      holder: { id: 'm2', name: 'OTHER ASAHI' },
    })
    expect(plan.conflicts).toHaveLength(1)
    expect(plan.conflicts[0].message).toBe(
      'OTHER ASAHI IS ALREADY LINKED TO SWIFTPOS CODE tap asahi',
    )
    expect(plan.canApply).toBe(false)
  })

  it('does not treat an item re-saving its own code as CODE_TAKEN', () => {
    const plan = planBulkLinks(
      [{ menuItemId: 'm1', inventoryCode: 'TAP ASAHI' }],
      [item('m1', 'ASAHI', 'tap asahi')],
    )
    expect(plan.rows[0].status).toBe('NOOP')
    expect(plan.rows[0].issue).toBeNull()
  })

  it('conflicts CODE_REPEATED when the same code appears twice', () => {
    const plan = planBulkLinks(
      [
        { menuItemId: 'm1', inventoryCode: 'DUP' },
        { menuItemId: 'm2', inventoryCode: 'dup' },
      ],
      [item('m1', 'ONE'), item('m2', 'TWO')],
    )
    expect(plan.rows.map((r) => r.issue)).toEqual(['CODE_REPEATED', 'CODE_REPEATED'])
    expect(plan.counts.conflict).toBe(2)
    expect(plan.canApply).toBe(false)
  })

  it('conflicts ITEM_REPEATED when the same local item appears twice', () => {
    const plan = planBulkLinks(
      [
        { menuItemId: 'm1', inventoryCode: 'A' },
        { menuItemId: 'm1', inventoryCode: 'B' },
      ],
      [item('m1', 'ONE')],
    )
    expect(plan.rows.map((r) => r.issue)).toEqual(['ITEM_REPEATED', 'ITEM_REPEATED'])
    expect(plan.canApply).toBe(false)
  })

  it('conflicts BLANK_CODE and UNKNOWN_ITEM', () => {
    const blank = planBulkLinks([{ menuItemId: 'm1', inventoryCode: '   ' }], [item('m1', 'ONE')])
    expect(blank.rows[0]).toMatchObject({ status: 'CONFLICT', issue: 'BLANK_CODE' })

    const unknown = planBulkLinks(
      [{ menuItemId: 'nope', inventoryCode: 'CODE' }],
      [item('m1', 'ONE')],
    )
    expect(unknown.rows[0]).toMatchObject({ status: 'CONFLICT', issue: 'UNKNOWN_ITEM' })
    expect(unknown.canApply).toBe(false)
  })

  it('treats an empty batch as not applicable and counts mixed rows', () => {
    const empty = planBulkLinks([], [item('m1', 'ONE')])
    expect(empty.canApply).toBe(false)
    expect(empty.counts.total).toBe(0)

    const mixed = planBulkLinks(
      [
        { menuItemId: 'm1', inventoryCode: 'NEW' },
        { menuItemId: 'm2', inventoryCode: 'NEWER' },
        { menuItemId: 'm3', inventoryCode: 'KEEP' },
      ],
      [item('m1', 'ONE'), item('m2', 'TWO', 'OLD'), item('m3', 'THREE', 'KEEP')],
    )
    expect(mixed.counts).toEqual({ total: 3, ready: 1, replace: 1, noop: 1, conflict: 0 })
    expect(mixed.canApply).toBe(true)
    expect(MAX_BULK_LINKS).toBe(200)
  })
})

describe('suggestProductLinks', () => {
  const menu: MenuItemRef[] = [
    item('m1', 'TAP ASAHI'),
    item('m2', 'HEINEKEN'),
    item('m3', 'CAESAR SALAD'),
    item('m4', 'GONE PRODUCT', 'GONE'),
  ]

  it('matches normalised code as name first', () => {
    const suggestions = suggestProductLinks(
      [row({ inventoryCode: 'tap asahi', description: 'Asahi' })],
      [item('m1', 'tap asahi')],
    )
    expect(suggestions).toHaveLength(1)
    expect(suggestions[0]).toMatchObject({
      inventoryCode: 'tap asahi',
      menuItemId: 'm1',
      reason: 'CODE_AS_NAME',
      ambiguous: false,
    })
  })

  it('falls back to exact normalised description match', () => {
    const suggestions = suggestProductLinks(
      [row({ inventoryCode: 'BTL HEINEKEN', description: 'heineken' })],
      menu,
    )
    expect(suggestions[0]).toMatchObject({ menuItemId: 'm2', reason: 'NAME', ambiguous: false })
  })

  it('uses similarity when no exact match exists', () => {
    const suggestions = suggestProductLinks(
      [row({ inventoryCode: 'X1', description: 'CAESAR SALAD BOWL' })],
      menu,
    )
    expect(suggestions[0].menuItemId).toBe('m3')
    expect(suggestions[0].reason).toBe('SIMILAR')
    expect(suggestions[0].score).toBeGreaterThanOrEqual(0.5)
  })

  it('returns no candidate when nothing is close', () => {
    const suggestions = suggestProductLinks(
      [row({ inventoryCode: 'ZZZ', description: 'COMPLETELY DIFFERENT' })],
      menu,
    )
    expect(suggestions[0]).toMatchObject({
      menuItemId: null,
      reason: null,
      ambiguous: false,
      candidates: [],
    })
  })

  it('leaves ambiguous ties unpicked and lists up to 3 candidates', () => {
    const suggestions = suggestProductLinks(
      [row({ inventoryCode: 'SALAD', description: 'SIDE SALAD' })],
      [item('a', 'SIDE SALAD'), item('b', 'SIDE SALAD'), item('c', 'SIDE SALAD'), item('d', 'SIDE SALAD')],
    )
    expect(suggestions[0].ambiguous).toBe(true)
    expect(suggestions[0].menuItemId).toBeNull()
    expect(suggestions[0].candidates).toHaveLength(3)
  })

  it('skips already-linked POS rows', () => {
    const suggestions = suggestProductLinks(
      [
        row({
          inventoryCode: 'LINKED CODE',
          description: 'HEINEKEN',
          linked: [{ id: 'm2', name: 'HEINEKEN' }],
        }),
      ],
      menu,
    )
    expect(suggestions).toHaveLength(0)
  })

  it('suggests orphan-coded relinks only when the catalogue is not truncated', () => {
    const rows = [row({ inventoryCode: 'NEW', description: 'GONE PRODUCT' })]
    const full = suggestProductLinks(rows, menu, { truncated: false })
    expect(full[0].menuItemId).toBe('m4')
    expect(full[0].reason).toBe('NAME')
    expect(full[0].candidates[0].currentCode).toBe('GONE')

    const truncated = suggestProductLinks(rows, menu, { truncated: true })
    expect(truncated[0].menuItemId).toBeNull()
    expect(truncated[0].candidates).toEqual([])
  })

  it('never proposes an item whose code is still in the POS catalogue', () => {
    const suggestions = suggestProductLinks(
      [
        row({ inventoryCode: 'CURRENT CODE', description: 'Something else' }),
        row({ inventoryCode: 'NEW CODE', description: 'CURRENT DISH' }),
      ],
      [item('m1', 'CURRENT DISH', 'CURRENT CODE')],
      { truncated: false },
    )
    // CURRENT CODE is in the catalogue → the item is not an orphan and cannot be relinked.
    expect(suggestions.find((s) => s.inventoryCode === 'NEW CODE')?.menuItemId).toBeNull()
  })

  it('treats rows without a linked array as linked via menuItems', () => {
    const bare: SuggestionRow[] = [
      product({ inventoryCode: 'CURRENT', description: 'HEINEKEN' }),
    ]
    const suggestions = suggestProductLinks(bare, [item('m1', 'HEINEKEN', 'current')])
    expect(suggestions).toHaveLength(0)
  })
})

describe('CSV builders', () => {
  it('exports only unlinked products with escaped fields and headers', () => {
    const csv = unmatchedProductsCsv([
      row({
        inventoryCode: 'CODE,1',
        description: 'Fries, "large"',
        category: 'SIDES',
        printGroupName: 'KITCHEN',
        masterGroupName: 'FOOD',
        price: 12.5,
        active: true,
        discontinued: false,
      }),
      row({ inventoryCode: 'LINKED', description: 'Skip me', linked: [{ id: 'm1', name: 'X' }] }),
      row({
        inventoryCode: 'OLD',
        description: 'Retired',
        category: 'BEER',
        printGroupName: '',
        masterGroupName: '',
        price: 0,
        active: false,
        discontinued: true,
      }),
    ])
    const lines = csv.split('\r\n')
    expect(lines[0]).toBe(
      'CODE,DESCRIPTION,CATEGORY,PRINT/MASTER GROUP,PRICE,ACTIVE,DISCONTINUED',
    )
    expect(lines).toHaveLength(3)
    expect(lines[1]).toBe(
      '"CODE,1","Fries, ""large""",SIDES,KITCHEN · FOOD,12.5,YES,NO',
    )
    expect(lines[2]).toBe('OLD,Retired,BEER,,0,NO,YES')
    expect(csv).not.toContain('Skip me')
  })

  it('writes one row per local product for orphan codes', () => {
    const csv = orphanCodesCsv([
      {
        code: 'DUP',
        items: [
          { id: 'm1', name: 'DUP ONE, LARGE' },
          { id: 'm2', name: 'DUP "TWO"' },
        ],
      },
      { code: 'GONE', items: [{ id: 'm3', name: 'GONE PRODUCT' }] },
    ])
    expect(csv.split('\r\n')).toEqual([
      'CODE,LOCAL PRODUCT',
      'DUP,"DUP ONE, LARGE"',
      'DUP,"DUP ""TWO"""',
      'GONE,GONE PRODUCT',
    ])
  })

  it('labels serve-code orphans in the CSV (#666)', () => {
    const csv = orphanCodesCsv([
      {
        code: 'OLD SERVE',
        items: [{ id: 'w1', name: 'FICKLE MISTRESS', serveId: 's1', serveLabel: 'GLASS' }],
      },
    ])
    expect(csv.split('\r\n')).toEqual([
      'CODE,LOCAL PRODUCT',
      'OLD SERVE,FICKLE MISTRESS — GLASS',
    ])
  })

  it('builds kind-specific dated filenames', () => {
    expect(menuLinkCsvFilename('unmatched', '2026-12-15T10:00:00Z')).toBe(
      'swiftpos-unmatched-products-2026-12-15.csv',
    )
    expect(menuLinkCsvFilename('orphans', new Date('2026-12-15T00:00:00Z'))).toBe(
      'swiftpos-orphan-codes-2026-12-15.csv',
    )
  })
})
