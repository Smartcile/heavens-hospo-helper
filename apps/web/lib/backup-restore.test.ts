import { describe, expect, it } from 'vitest'
import {
  insertColumnsFor,
  orderSelfFkRows,
  planSelfFkPhases,
  planTableOrder,
  sqlLiteral,
  truncateStatement,
  type ColumnInfo,
} from './backup-restore'

const columns = (...entries: ColumnInfo[]): Map<string, ColumnInfo> =>
  new Map(entries.map((entry) => [entry.name, entry]))

const iso = '2026-12-29T00:00:00.000Z'

describe('insertColumnsFor', () => {
  const table = columns(
    { name: 'id', dataType: 'text', nullable: false },
    { name: 'title', dataType: 'text', nullable: false },
    { name: 'createdAt', dataType: 'timestamp without time zone', nullable: false, hasDefault: true },
    { name: 'updatedAt', dataType: 'timestamp without time zone', nullable: false, hasDefault: false },
    { name: 'deletedAt', dataType: 'timestamp without time zone', nullable: true, hasDefault: false },
    { name: 'imageUrls', dataType: 'ARRAY', nullable: false },
  )

  it('keeps timestamps and soft-delete from the backup row but excludes id', () => {
    const selected = insertColumnsFor(
      {
        id: 't1',
        title: 'CLEAN',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-02T00:00:00.000Z',
        deletedAt: '2026-01-03T00:00:00.000Z',
        imageUrls: ['/a.png'],
      },
      table,
      new Date(iso),
    )

    expect(selected.map((entry) => entry.column)).toEqual([
      'title',
      'createdAt',
      'updatedAt',
      'deletedAt',
      'imageUrls',
    ])
    expect(selected.find((entry) => entry.column === 'updatedAt')?.value).toBe(
      '2026-01-02T00:00:00.000Z',
    )
    expect(selected.find((entry) => entry.column === 'deletedAt')?.value).toBe(
      '2026-01-03T00:00:00.000Z',
    )
    expect(selected.find((entry) => entry.column === 'imageUrls')?.isArray).toBe(true)
  })

  it('preserves an explicit null deletedAt', () => {
    const selected = insertColumnsFor(
      { id: 't1', title: 'CLEAN', createdAt: iso, updatedAt: iso, deletedAt: null },
      table,
      new Date(iso),
    )
    const deleted = selected.find((entry) => entry.column === 'deletedAt')
    expect(deleted).toBeTruthy()
    expect(deleted?.value).toBeNull()
  })

  it('injects now for a missing updatedAt with no database default', () => {
    const selected = insertColumnsFor(
      { id: 't1', title: 'CLEAN', createdAt: '2026-01-01T00:00:00.000Z' },
      table,
      new Date(iso),
    )
    expect(selected.map((entry) => entry.column)).toContain('updatedAt')
    expect(selected.find((entry) => entry.column === 'updatedAt')?.value).toBe(iso)
  })

  it('injects now for a missing createdAt when the column has no default', () => {
    const noDefault = columns(
      { name: 'createdAt', dataType: 'timestamp with time zone', nullable: false },
      { name: 'updatedAt', dataType: 'timestamp with time zone', nullable: false },
    )
    const selected = insertColumnsFor({ id: 't1', title: 'CLEAN' }, noDefault, new Date(iso))
    expect(selected.find((entry) => entry.column === 'createdAt')?.value).toBe(iso)
    expect(selected.find((entry) => entry.column === 'updatedAt')?.value).toBe(iso)
  })

  it('does not inject nullable columns or columns with a database default', () => {
    const selected = insertColumnsFor({ id: 't1', title: 'CLEAN', updatedAt: iso }, table, new Date(iso))
    expect(selected.map((entry) => entry.column)).toEqual(['title', 'updatedAt'])
  })

  it('injects false for a missing NOT NULL boolean without a default', () => {
    const tableWithFlag = columns(
      { name: 'title', dataType: 'text', nullable: false },
      { name: 'ok', dataType: 'boolean', nullable: false, hasDefault: false },
      { name: 'isActive', dataType: 'boolean', nullable: false, hasDefault: true },
    )
    const selected = insertColumnsFor({ id: 't1', title: 'CLEAN' }, tableWithFlag, new Date(iso))
    expect(selected.find((entry) => entry.column === 'ok')).toMatchObject({
      column: 'ok',
      value: false,
      isArray: false,
    })
    expect(selected.find((entry) => entry.column === 'isActive')).toBeUndefined()
  })

  it('keeps the id-only path for a row with only an id', () => {
    expect(insertColumnsFor({ id: 'v1' }, table, new Date(iso))).toEqual([])
  })

  it('works without catalog metadata', () => {
    const selected = insertColumnsFor({ id: 't1', title: 'CLEAN' }, undefined, new Date(iso))
    expect(selected).toEqual([{ column: 'title', value: 'CLEAN', isArray: false }])
  })
})

describe('planTableOrder', () => {
  it('put parents before children regardless of payload order', () => {
    const { order, cycles } = planTableOrder(
      ['Task', 'Staff', 'Venue', 'StaffVenue', 'Department', 'Section'],
      [
        { sourceTable: 'Staff', targetTable: 'Venue' },
        { sourceTable: 'StaffVenue', targetTable: 'Staff' },
        { sourceTable: 'StaffVenue', targetTable: 'Venue' },
        { sourceTable: 'Staff', targetTable: 'Department' },
        { sourceTable: 'Section', targetTable: 'Venue' },
        { sourceTable: 'Task', targetTable: 'Venue' },
        { sourceTable: 'Task', targetTable: 'Section' },
      ],
    )

    expect(cycles).toEqual([])
    expect(order.indexOf('Venue')).toBeLessThan(order.indexOf('Task'))
    expect(order.indexOf('Department')).toBeLessThan(order.indexOf('Staff'))
    expect(order.indexOf('Section')).toBeLessThan(order.indexOf('Task'))
    expect(order.indexOf('Staff')).toBeLessThan(order.indexOf('StaffVenue'))
    expect(order.indexOf('Venue')).toBeLessThan(order.indexOf('StaffVenue'))
  })

  it('breaks ties deterministically using payload order', () => {
    const order = planTableOrder(['C', 'A', 'B'], []).order
    expect(order).toEqual(['C', 'A', 'B'])
  })

  it('ignores self edges and edges to tables missing from the backup', () => {
    const { order, cycles } = planTableOrder(
      ['Venue', 'Task'],
      [
        { sourceTable: 'Venue', targetTable: 'Venue', sourceColumn: 'sharedWooVenueId' },
        { sourceTable: 'Task', targetTable: 'MissingParent' },
      ],
    )
    expect(cycles).toEqual([])
    expect(order).toEqual(['Venue', 'Task'])
  })

  it('appends cyclic tables and their dependents in payload order and reports them', () => {
    const { order, cycles } = planTableOrder(
      ['C', 'A', 'B', 'Root'],
      [
        { sourceTable: 'A', targetTable: 'B' },
        { sourceTable: 'B', targetTable: 'A' },
        { sourceTable: 'C', targetTable: 'A' },
      ],
    )
    expect(order[0]).toBe('Root')
    expect(new Set(cycles)).toEqual(new Set(['C', 'A', 'B']))
    expect(order.slice(1)).toEqual(['C', 'A', 'B'])
  })
})

describe('planSelfFkPhases', () => {
  it('stays single pass when there are no self-FK columns', () => {
    const rows = [{ id: 'a', title: 'A' }]
    const plan = planSelfFkPhases(rows, [])
    expect(plan.phased).toBe(false)
    expect(plan.rows).toEqual(rows)
    expect(plan.updates).toEqual([])
  })

  it('stays single pass when no row carries a self-FK value', () => {
    const rows = [
      { id: 'a', parentTaskId: null },
      { id: 'b', parentTaskId: null },
    ]
    const plan = planSelfFkPhases(rows, ['parentTaskId'])
    expect(plan.phased).toBe(false)
    expect(plan.rows).toEqual(rows)
    expect(plan.updates).toEqual([])
  })

  it('nulls Venue shared refs on insert and updates them afterwards', () => {
    const rows = [
      {
        id: 'events',
        name: 'AKARANA EVENTS',
        sharedWooVenueId: 'eatery',
        sharedIvvyVenueId: 'eatery',
        sharedLocationVenueId: null,
        sharedSwiftPosVenueId: 'eatery',
        sharedFtpVenueId: null,
      },
      {
        id: 'eatery',
        name: 'AKARANA EATERY',
        sharedWooVenueId: null,
        sharedIvvyVenueId: null,
        sharedLocationVenueId: null,
        sharedSwiftPosVenueId: null,
        sharedFtpVenueId: null,
      },
    ]
    const plan = planSelfFkPhases(rows, [
      'sharedWooVenueId',
      'sharedIvvyVenueId',
      'sharedLocationVenueId',
      'sharedSwiftPosVenueId',
      'sharedFtpVenueId',
    ])

    expect(plan.phased).toBe(true)
    expect(plan.rows[0]).toMatchObject({
      id: 'events',
      sharedWooVenueId: null,
      sharedIvvyVenueId: null,
      sharedLocationVenueId: null,
      sharedSwiftPosVenueId: null,
      sharedFtpVenueId: null,
    })
    expect(plan.rows[1].sharedWooVenueId).toBeNull()
    expect(plan.updates).toEqual([
      {
        id: 'events',
        values: {
          sharedWooVenueId: 'eatery',
          sharedIvvyVenueId: 'eatery',
          sharedSwiftPosVenueId: 'eatery',
        },
      },
    ])
    // Input rows are not mutated.
    expect(rows[0].sharedWooVenueId).toBe('eatery')
  })

  it('handles a Task child listed before its parent', () => {
    const rows = [
      { id: 'child', title: 'CHILD', parentTaskId: 'parent' },
      { id: 'parent', title: 'PARENT', parentTaskId: null },
    ]
    const plan = planSelfFkPhases(rows, ['parentTaskId'])
    expect(plan.phased).toBe(true)
    expect(plan.rows.map((row) => row.parentTaskId)).toEqual([null, null])
    expect(plan.updates).toEqual([{ id: 'child', values: { parentTaskId: 'parent' } }])
  })

  it('handles a two-node self-FK cycle', () => {
    const rows = [
      { id: 'a', supersedesId: 'b' },
      { id: 'b', supersedesId: 'a' },
    ]
    const plan = planSelfFkPhases(rows, ['supersedesId'])
    expect(plan.phased).toBe(true)
    expect(plan.rows).toEqual([
      { id: 'a', supersedesId: null },
      { id: 'b', supersedesId: null },
    ])
    expect(plan.updates).toEqual([
      { id: 'a', values: { supersedesId: 'b' } },
      { id: 'b', values: { supersedesId: 'a' } },
    ])
  })
})

describe('orderSelfFkRows', () => {
  it('orders parents before children as a fallback', () => {
    const rows = [
      { id: 'child', parentId: 'parent' },
      { id: 'grandchild', parentId: 'child' },
      { id: 'parent', parentId: null },
    ]
    const ordered = orderSelfFkRows(rows, ['parentId'])
    expect(ordered.map((row) => row.id)).toEqual(['parent', 'child', 'grandchild'])
  })
})

describe('truncateStatement', () => {
  it('truncates every dumpable table with CASCADE and excludes _prisma_migrations', () => {
    const sql = truncateStatement(['Venue', 'Task', '_prisma_migrations', 'EmptySeedTable'])
    expect(sql).toBe('TRUNCATE TABLE "EmptySeedTable", "Task", "Venue" CASCADE')
    expect(sql).not.toContain('_prisma_migrations')
  })

  it('drops postgres internals and unsafe identifiers', () => {
    const sql = truncateStatement(['Venue', 'pg_statistic', 'Bad Name', ''])
    expect(sql).toBe('TRUNCATE TABLE "Venue" CASCADE')
  })

  it('returns null when there is nothing to truncate', () => {
    expect(truncateStatement([])).toBeNull()
    expect(truncateStatement(['_prisma_migrations'])).toBeNull()
  })
})

describe('sqlLiteral', () => {
  it('escapes quotes and renders arrays only for array columns', () => {
    expect(sqlLiteral("O'Hare")).toBe("'O''Hare'")
    expect(sqlLiteral(['a', "b'c"], true)).toBe("ARRAY['a', 'b''c']")
    expect(sqlLiteral([], true)).toBe("'{}'")
    expect(sqlLiteral([{ a: 1 }], false)).toBe(`'[{"a":1}]'`)
    expect(sqlLiteral(null)).toBe('NULL')
    expect(sqlLiteral(true)).toBe('TRUE')
  })
})
