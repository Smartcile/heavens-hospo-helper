import { describe, expect, it } from 'vitest'
import {
  UNGROUPED_LABEL,
  filterSupplierDirectory,
  groupSuppliers,
  normaliseSupplierGroupName,
  parseGroupIds,
  parseGroupSortOrder,
  shapeSupplierGroup,
  sortSupplierGroups,
  supplierGroupChips,
  workerSupplierSections,
  type SupplierDirectoryRow,
  type SupplierGroupRef,
} from './supplier-groups'

const GROUPS: SupplierGroupRef[] = [
  { id: 'g-b', name: 'BAR', sortOrder: 2, isActive: true },
  { id: 'g-a', name: 'KITCHEN', sortOrder: 1, isActive: true },
  { id: 'g-old', name: 'OLD GROUP', sortOrder: 0, isActive: false },
]

function row(over: Partial<SupplierDirectoryRow> = {}): SupplierDirectoryRow {
  return {
    id: 's1',
    name: 'BIDFOOD',
    isActive: true,
    groups: [],
    ...over,
  }
}

describe('supplier grouping helpers', () => {
  it('normalises group names', () => {
    expect(normaliseSupplierGroupName('  front   of house ')).toBe('FRONT OF HOUSE')
    expect(normaliseSupplierGroupName('')).toBe('')
    expect(normaliseSupplierGroupName(null)).toBe('')
    expect(normaliseSupplierGroupName(123)).toBe('')
  })

  it('parses group sort order and group id lists', () => {
    expect(parseGroupSortOrder(null)).toEqual({ ok: true, value: null })
    expect(parseGroupSortOrder('')).toEqual({ ok: true, value: null })
    expect(parseGroupSortOrder(' 3 ')).toEqual({ ok: true, value: 3 })
    expect(parseGroupSortOrder(-2)).toEqual({ ok: true, value: -2 })
    expect(parseGroupSortOrder('1.5').ok).toBe(false)
    expect(parseGroupSortOrder('abc').ok).toBe(false)
    expect(parseGroupSortOrder(true).ok).toBe(false)

    expect(parseGroupIds(['g1', ' g2 ', 'g1'])).toEqual({ ok: true, value: ['g1', 'g2'] })
    expect(parseGroupIds([])).toEqual({ ok: true, value: [] })
    expect(parseGroupIds('g1').ok).toBe(false)
    expect(parseGroupIds(['g1', '']).ok).toBe(false)
    expect(parseGroupIds(['g1', 2]).ok).toBe(false)
  })

  it('orders groups by sortOrder then name and shapes chips with inactive labels', () => {
    expect(sortSupplierGroups([...GROUPS].reverse()).map((g) => g.id)).toEqual([
      'g-old',
      'g-a',
      'g-b',
    ])
    expect(
      supplierGroupChips({
        groups: [
          { id: 'g-b', name: 'BAR', sortOrder: 2 },
          { id: 'g-old', name: 'OLD GROUP', sortOrder: 0, isActive: false },
          { id: 'g-b', name: 'BAR', sortOrder: 2 },
        ],
      }),
    ).toEqual([
      {
        id: 'g-old',
        name: 'OLD GROUP',
        isActive: false,
        sortOrder: 0,
        label: 'OLD GROUP [INACTIVE]',
      },
      { id: 'g-b', name: 'BAR', isActive: true, sortOrder: 2, label: 'BAR' },
    ])
  })

  it('groups multi-group suppliers in each section, dedupes and puts UNGROUPED last', () => {
    const rows = [
      row({ id: 's1', name: 'ZETA', groups: [GROUPS[1], GROUPS[0]] }),
      row({ id: 's2', name: 'ALPHA', groups: [GROUPS[1], GROUPS[1]] }),
      row({ id: 's3', name: 'MID', groups: [GROUPS[0]] }),
      row({ id: 's4', name: 'PLAIN' }),
    ]
    const sections = groupSuppliers(rows, GROUPS)
    expect(sections.map((s) => [s.key, s.name, s.suppliers.map((r) => r.name)])).toEqual([
      ['g-a', 'KITCHEN', ['ALPHA', 'ZETA']],
      ['g-b', 'BAR', ['MID', 'ZETA']],
      [UNGROUPED_LABEL, UNGROUPED_LABEL, ['PLAIN']],
    ])
    // Each supplier appears once in its section even if listed twice.
    expect(sections[0].suppliers.filter((r) => r.id === 's2')).toHaveLength(1)
  })

  it('includes inactive group sections only with includeInactive, and puts inactive-only rows in UNGROUPED for workers', () => {
    const rows = [row({ id: 's1', name: 'OLD ONLY', groups: [GROUPS[2]] })]
    const worker = workerSupplierSections(rows)
    expect(worker.map((s) => s.key)).toEqual([UNGROUPED_LABEL])
    expect(worker[0].suppliers[0].name).toBe('OLD ONLY')

    const admin = groupSuppliers(rows, GROUPS, { includeInactive: true })
    expect(admin).toHaveLength(1)
    expect(admin[0].key).toBe('g-old')
    expect(admin[0].label).toBe('OLD GROUP [INACTIVE]')
    expect(admin[0].suppliers[0].name).toBe('OLD ONLY')
  })

  it('filters by search across supplier, group, contact, rep and drop-off fields', () => {
    const rows = [
      row({
        id: 's1',
        name: 'BIDFOOD',
        contact: 'JO',
        email: 'orders@bidfood.co.nz',
        phone: '0800 123',
        repName: 'JANE DOE',
        repRole: 'ACCOUNT MANAGER',
        repEmail: 'jane@bidfood.co.nz',
        repPhone: '021 555',
        dropOffGuide: { title: 'BACK DOOR DROP-OFF', status: 'PUBLISHED' },
        groups: [GROUPS[1]],
      }),
      row({ id: 's2', name: 'NEW WORLD', groups: [GROUPS[0]] }),
    ]
    expect(filterSupplierDirectory(rows, { query: 'bid' }).map((r) => r.id)).toEqual(['s1'])
    expect(filterSupplierDirectory(rows, { query: 'kitchen' }).map((r) => r.id)).toEqual(['s1'])
    expect(filterSupplierDirectory(rows, { query: 'account manager' }).map((r) => r.id)).toEqual([
      's1',
    ])
    expect(filterSupplierDirectory(rows, { query: 'back door' }).map((r) => r.id)).toEqual(['s1'])
    expect(filterSupplierDirectory(rows, { query: 'new' }).map((r) => r.id)).toEqual(['s2'])
  })

  it('filters by group id, UNGROUPED and ALL', () => {
    const rows = [
      row({ id: 's1', name: 'A', groups: [GROUPS[0]] }),
      row({ id: 's2', name: 'B', groups: [GROUPS[1], GROUPS[2]] }),
      row({ id: 's3', name: 'C' }),
    ]
    expect(filterSupplierDirectory(rows, { groupId: 'ALL' }).map((r) => r.id)).toEqual([
      's1',
      's2',
      's3',
    ])
    expect(filterSupplierDirectory(rows, { groupId: 'g-a' }).map((r) => r.id)).toEqual(['s2'])
    expect(filterSupplierDirectory(rows, { groupId: 'g-b' }).map((r) => r.id)).toEqual(['s1'])
    expect(filterSupplierDirectory(rows, { groupId: 'g-old' }).map((r) => r.id)).toEqual(['s2'])
    expect(filterSupplierDirectory(rows, { groupId: 'UNGROUPED' }).map((r) => r.id)).toEqual(['s3'])
  })

  it('shapes supplier group rows', () => {
    expect(
      shapeSupplierGroup({
        id: 'g1',
        name: 'KITCHEN',
        departmentId: 'd1',
        sortOrder: 1,
        isActive: true,
        department: { name: 'BOH' },
        _count: { members: 3 },
      }),
    ).toEqual({
      id: 'g1',
      name: 'KITCHEN',
      departmentId: 'd1',
      departmentName: 'BOH',
      sortOrder: 1,
      isActive: true,
      supplierCount: 3,
    })
  })
})
