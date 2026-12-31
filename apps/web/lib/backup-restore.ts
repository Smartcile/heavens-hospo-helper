/**
 * Pure restore-planning rules shared by `POST /api/admin/backup/restore`.
 * Prisma-free so the column/order/phase logic can be unit-tested in the fast
 * node environment.
 */
import { isDumpableTable, isSafeSqlIdentifier } from '@/lib/backup'

export type RestoreMode = 'replace' | 'merge'

/** Restoring a backup is expected to reproduce it on a fresh setup (#652). */
export const DEFAULT_RESTORE_MODE: RestoreMode = 'replace'

export interface ColumnInfo {
  name: string
  dataType: string
  nullable: boolean
  /** True when Postgres has a DEFAULT for the column (missing values stay omitted). */
  hasDefault?: boolean
}

export type TableColumns = Map<string, ColumnInfo>

export interface ForeignKeyEdge {
  sourceTable: string
  targetTable: string
  sourceColumn?: string
}

export interface SelectedColumn {
  column: string
  value: unknown
  isArray: boolean
}

export interface SelfFkUpdate {
  id: string
  values: Record<string, unknown>
}

export interface SelfFkPlan {
  /** Rows for the phase-1 INSERT (self-FK columns nulled where they have a value). */
  rows: Record<string, unknown>[]
  /** Phase-2 UPDATEs restoring the real self-FK values after all rows exist. */
  updates: SelfFkUpdate[]
  phased: boolean
}

export interface TableOrderPlan {
  order: string[]
  /** Tables left over because they sit in (or depend on) a FK cycle. */
  cycles: string[]
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** Render a JSON value as a SQL literal (single quotes escaped). */
export function sqlLiteral(value: unknown, arrayColumn = false): string {
  if (Array.isArray(value)) {
    if (!arrayColumn) return `'${JSON.stringify(value).replace(/'/g, "''")}'`
    if (value.length === 0) return `'{}'`
    return `ARRAY[${value.map((item) => sqlLiteral(item)).join(', ')}]`
  }
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL'
  if (typeof value === 'string') return `'${value.replace(/'/g, "''")}'`
  return `'${JSON.stringify(value).replace(/'/g, "''")}'`
}

function isTimestampType(dataType: string): boolean {
  return /^(timestamp|date)/i.test(dataType)
}

function toColumnMap(tableColumns: TableColumns | readonly ColumnInfo[] | undefined): TableColumns {
  if (!tableColumns) return new Map()
  if (tableColumns instanceof Map) return tableColumns as TableColumns
  const map: TableColumns = new Map()
  for (const info of tableColumns) map.set(info.name, info)
  return map
}

/**
 * Columns to write for a backup row.
 *
 * Only `id` is excluded (it is always written explicitly). `createdAt`,
 * `updatedAt` and `deletedAt` keep the backup values when present — a
 * soft-deleted row must not come back active (#652). A NOT NULL timestamp /
 * boolean column that is missing from an older row is filled with now / false
 * only when the database column has no default of its own (`@updatedAt` is a
 * Prisma-client behaviour, not a Postgres default, so raw INSERTs left it NULL).
 * Rows carrying only an `id` keep the minimal id-only INSERT path.
 */
export function insertColumnsFor(
  row: Record<string, unknown>,
  tableColumns: TableColumns | readonly ColumnInfo[] | undefined,
  now: Date = new Date(),
): SelectedColumn[] {
  const keys = Object.keys(row).filter((column) => column !== 'id')
  if (keys.length === 0) return []

  const meta = toColumnMap(tableColumns)
  const selected: SelectedColumn[] = []
  const present = new Set<string>(['id'])

  for (const column of keys) {
    present.add(column)
    selected.push({
      column,
      value: row[column],
      isArray: meta.get(column)?.dataType?.toUpperCase() === 'ARRAY',
    })
  }

  const nowIso = now.toISOString()
  for (const info of meta.values()) {
    if (present.has(info.name)) continue
    if (info.nullable || info.hasDefault) continue
    const lower = info.name.toLowerCase()
    if ((lower === 'createdat' || lower === 'updatedat') && isTimestampType(info.dataType)) {
      selected.push({ column: info.name, value: nowIso, isArray: false })
      continue
    }
    if (info.dataType.toLowerCase() === 'boolean') {
      selected.push({ column: info.name, value: false, isArray: false })
    }
  }

  return selected
}

/**
 * Order tables so every referenced parent is restored before its children.
 * Deterministic: ties keep the backup payload order. Self-edges and edges to
 * tables that are not in the backup do not constrain the order. Nodes stuck in
 * (or depending on) a cycle are appended in payload order and reported.
 */
export function planTableOrder(
  models: readonly string[],
  fkEdges: readonly ForeignKeyEdge[],
): TableOrderPlan {
  const index = new Map<string, number>()
  for (const model of models) {
    if (!index.has(model)) index.set(model, index.size)
  }
  const unique = [...index.keys()]
  const children = new Map<string, Set<string>>()
  const indegree = new Map<string, number>()
  for (const model of unique) {
    children.set(model, new Set())
    indegree.set(model, 0)
  }

  for (const edge of fkEdges) {
    const child = edge.sourceTable
    const parent = edge.targetTable
    if (child === parent) continue
    if (!index.has(child) || !index.has(parent)) continue
    const set = children.get(parent)!
    if (set.has(child)) continue
    set.add(child)
    indegree.set(child, (indegree.get(child) ?? 0) + 1)
  }

  const byPayloadOrder = (a: string, b: string) => (index.get(a) ?? 0) - (index.get(b) ?? 0)
  const ready = unique.filter((model) => (indegree.get(model) ?? 0) === 0).sort(byPayloadOrder)
  const order: string[] = []

  while (ready.length > 0) {
    const next = ready.shift()!
    order.push(next)
    for (const child of children.get(next) ?? []) {
      const remaining = (indegree.get(child) ?? 0) - 1
      indegree.set(child, remaining)
      if (remaining === 0) {
        ready.push(child)
        ready.sort(byPayloadOrder)
      }
    }
  }

  const cycles = unique.filter((model) => !order.includes(model)).sort(byPayloadOrder)
  order.push(...cycles)
  return { order, cycles }
}

/**
 * Two-phase plan for self-referencing tables (Venue shared* refs,
 * Task.parentTaskId, BudgetLine.parentId, …). Phase 1 inserts every row with
 * its nullable self-FK columns NULL; phase 2 writes the real values once all
 * rows exist. Handles out-of-order rows and cycles. Without any non-null
 * self-FK value the rows stay a single pass.
 */
export function planSelfFkPhases(
  rows: readonly Record<string, unknown>[],
  selfFkColumns: readonly string[],
): SelfFkPlan {
  const columns = [...new Set(selfFkColumns.filter((column) => column && column !== 'id'))]
  if (columns.length === 0) return { rows: [...rows], updates: [], phased: false }

  const phaseRows: Record<string, unknown>[] = []
  const updates: SelfFkUpdate[] = []

  for (const row of rows) {
    const id = row.id
    const values: Record<string, unknown> = {}
    for (const column of columns) {
      const value = row[column]
      if (value !== null && value !== undefined) values[column] = value
    }
    if (Object.keys(values).length === 0 || typeof id !== 'string' || !id) {
      phaseRows.push(row)
      continue
    }
    const clone = { ...row }
    for (const column of Object.keys(values)) clone[column] = null
    phaseRows.push(clone)
    updates.push({ id, values })
  }

  if (updates.length === 0) return { rows: [...rows], updates: [], phased: false }
  return { rows: phaseRows, updates, phased: true }
}

/**
 * Fallback for a self-FK column that cannot be NULLed: insert rows in
 * dependency order (parent before child) with a deterministic payload-order
 * tie-break. Rows still in a cycle are appended and left to the database.
 */
export function orderSelfFkRows(
  rows: readonly Record<string, unknown>[],
  selfFkColumns: readonly string[],
): Record<string, unknown>[] {
  const columns = [...new Set(selfFkColumns.filter((column) => column && column !== 'id'))]
  if (columns.length === 0 || rows.length <= 1) return [...rows]

  const index = new Map<string, number>()
  rows.forEach((row, position) => {
    if (typeof row.id === 'string' && row.id && !index.has(row.id)) index.set(row.id, position)
  })
  const children = new Map<string, Set<string>>()
  const indegree = new Map<string, number>()
  for (const id of index.keys()) {
    children.set(id, new Set())
    indegree.set(id, 0)
  }

  for (const row of rows) {
    const id = typeof row.id === 'string' ? row.id : null
    if (!id || !index.has(id)) continue
    for (const column of columns) {
      const parent = row[column]
      if (typeof parent !== 'string' || parent === id || !index.has(parent)) continue
      const childSet: Set<string> = children.get(parent)!
      if (childSet.has(id)) continue
      childSet.add(id)
      indegree.set(id, (indegree.get(id) ?? 0) + 1)
    }
  }

  const byPayloadOrder = (a: string, b: string) => (index.get(a) ?? 0) - (index.get(b) ?? 0)
  const ready = [...index.keys()].filter((id) => (indegree.get(id) ?? 0) === 0).sort(byPayloadOrder)
  const orderedIds: string[] = []
  while (ready.length > 0) {
    const next = ready.shift()!
    orderedIds.push(next)
    for (const child of children.get(next) ?? []) {
      const remaining = (indegree.get(child) ?? 0) - 1
      indegree.set(child, remaining)
      if (remaining === 0) {
        ready.push(child)
        ready.sort(byPayloadOrder)
      }
    }
  }
  for (const id of [...index.keys()].sort(byPayloadOrder)) {
    if (!orderedIds.includes(id)) orderedIds.push(id)
  }
  const rank = new Map(orderedIds.map((id, position) => [id, position]))
  return rows
    .map((row, position) => ({
      row,
      position,
      rank: typeof row.id === 'string' && rank.has(row.id) ? rank.get(row.id)! : orderedIds.length,
    }))
    .sort((a, b) => a.rank - b.rank || a.position - b.position)
    .map((entry) => entry.row)
}

/**
 * One TRUNCATE over every public dumpable table (including tables that were
 * empty in the backup so seed rows cannot survive a replace). Never touches
 * `_prisma_migrations` or other Prisma/Postgres internals.
 */
export function truncateStatement(tables: readonly string[]): string | null {
  const safe = [...new Set(tables)]
    .filter((table) => isDumpableTable(table) && isSafeSqlIdentifier(table))
    .sort()
  if (safe.length === 0) return null
  return `TRUNCATE TABLE ${safe.map((table) => `"${table}"`).join(', ')} CASCADE`
}
