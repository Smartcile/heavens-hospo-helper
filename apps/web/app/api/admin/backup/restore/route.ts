import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { isDumpableTable, isSafeSqlIdentifier, looksLikeSqlDump } from '@/lib/backup'
import {
  DEFAULT_RESTORE_MODE,
  insertColumnsFor,
  isRecord,
  orderSelfFkRows,
  planSelfFkPhases,
  planTableOrder,
  sqlLiteral,
  truncateStatement,
  type ColumnInfo,
  type ForeignKeyEdge,
  type RestoreMode,
  type SelfFkPlan,
  type SelfFkUpdate,
  type SelectedColumn,
  type TableColumns,
} from '@/lib/backup-restore'
import { restoreUploads } from '@/lib/backup.server'
import { guardGlobalAccess } from '@/lib/permissions'

// Large tables (GiftCardPosEvent, StaffAvailability, …) and replace-mode's
// single transaction need room well beyond Prisma's 5 s default.
const RESTORE_BATCH_SIZE = 200
const RESTORE_TRANSACTION_TIMEOUT_MS = 10 * 60 * 1000
const RESTORE_TRANSACTION_MAX_WAIT_MS = 60 * 1000

const COLUMN_CATALOG_SQL = `
  SELECT c.table_name, c.column_name, c.data_type, c.is_nullable, c.column_default
  FROM information_schema.columns c
  JOIN pg_catalog.pg_tables t
    ON t.schemaname = c.table_schema AND t.tablename = c.table_name
  WHERE c.table_schema = 'public'
  ORDER BY c.table_name, c.ordinal_position`

// One row per FK column pair so a composite/self FK is easy to map.
const FK_CATALOG_SQL = `
  SELECT src.relname AS source_table,
         tgt.relname AS target_table,
         srcatt.attname AS source_column
  FROM pg_constraint con
  JOIN pg_class src ON src.oid = con.conrelid
  JOIN pg_namespace srcns ON srcns.oid = src.relnamespace AND srcns.nspname = 'public'
  JOIN pg_class tgt ON tgt.oid = con.confrelid
  JOIN pg_namespace tgtns ON tgtns.oid = tgt.relnamespace AND tgtns.nspname = 'public'
  JOIN LATERAL unnest(con.conkey, con.confkey) AS keys(src_attnum, tgt_attnum) ON true
  JOIN pg_attribute srcatt ON srcatt.attrelid = con.conrelid AND srcatt.attnum = keys.src_attnum
  WHERE con.contype = 'f'`

interface ColumnCatalogRow {
  table_name?: unknown
  column_name?: unknown
  data_type?: unknown
  is_nullable?: unknown
  column_default?: unknown
}

interface ForeignKeyCatalogRow {
  source_table?: unknown
  target_table?: unknown
  source_column?: unknown
}

/** The raw-query surface needed to write rows on a transaction client. */
interface RestoreTx {
  $executeRawUnsafe(query: string): Promise<number>
}

interface InsertEntry {
  id: string
  selected: SelectedColumn[]
}

interface PreparedModel {
  model: string
  rows: Record<string, unknown>[]
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : typeof err === 'string' ? err : 'RESTORE FAILED'
}

function parseColumnCatalog(rows: unknown): Map<string, TableColumns> {
  const tables: Map<string, TableColumns> = new Map()
  if (!Array.isArray(rows)) return tables
  for (const raw of rows) {
    if (!isRecord(raw)) continue
    const row = raw as ColumnCatalogRow
    const table = typeof row.table_name === 'string' ? row.table_name : ''
    const column = typeof row.column_name === 'string' ? row.column_name : ''
    if (!table || !column || !isDumpableTable(table)) continue
    let columns = tables.get(table)
    if (!columns) {
      columns = new Map()
      tables.set(table, columns)
    }
    const info: ColumnInfo = {
      name: column,
      dataType: typeof row.data_type === 'string' ? row.data_type : '',
      nullable: String(row.is_nullable ?? 'NO').toUpperCase() === 'YES',
      hasDefault:
        row.column_default !== null &&
        row.column_default !== undefined &&
        String(row.column_default) !== '',
    }
    columns.set(column, info)
  }
  return tables
}

function parseForeignKeyCatalog(rows: unknown): ForeignKeyEdge[] {
  const edges: ForeignKeyEdge[] = []
  if (!Array.isArray(rows)) return edges
  for (const raw of rows) {
    if (!isRecord(raw)) continue
    const row = raw as ForeignKeyCatalogRow
    const sourceTable = typeof row.source_table === 'string' ? row.source_table : ''
    const targetTable = typeof row.target_table === 'string' ? row.target_table : ''
    const sourceColumn = typeof row.source_column === 'string' ? row.source_column : ''
    if (!sourceTable || !targetTable) continue
    edges.push({
      sourceTable,
      targetTable,
      ...(sourceColumn ? { sourceColumn } : {}),
    })
  }
  return edges
}

/** Validate rows before any write and drop entries without an id (legacy shape). */
function prepareRows(rawRows: unknown[]): Record<string, unknown>[] {
  const rows: Record<string, unknown>[] = []
  for (const raw of rawRows) {
    if (!isRecord(raw)) throw new Error('INVALID ROW IN BACKUP')
    const id = raw.id
    if (typeof id !== 'string' || !id) continue
    for (const column of Object.keys(raw)) {
      if (!isSafeSqlIdentifier(column)) throw new Error(`INVALID COLUMN IN BACKUP: ${column}`)
    }
    rows.push(raw)
  }
  return rows
}

function normalizeAffected(affected: unknown, attempted: number): number {
  if (typeof affected === 'number' && Number.isFinite(affected)) {
    return Math.min(Math.max(0, Math.trunc(affected)), attempted)
  }
  if (typeof affected === 'bigint') {
    return Math.min(Math.max(0, Number(affected)), attempted)
  }
  // A mock/client that returns nothing is treated as a full success.
  return attempted
}

function batchByColumns(entries: InsertEntry[]): InsertEntry[][] {
  const groups = new Map<string, InsertEntry[]>()
  for (const entry of entries) {
    const signature = entry.selected.map((column) => column.column).join('\u0000')
    const group = groups.get(signature)
    if (group) group.push(entry)
    else groups.set(signature, [entry])
  }
  const batches: InsertEntry[][] = []
  for (const group of groups.values()) {
    for (let i = 0; i < group.length; i += RESTORE_BATCH_SIZE) {
      batches.push(group.slice(i, i + RESTORE_BATCH_SIZE))
    }
  }
  return batches
}

function hasDuplicateIds(entries: InsertEntry[]): boolean {
  if (entries.length < 2) return false
  const seen = new Set<string>()
  for (const entry of entries) {
    if (seen.has(entry.id)) return true
    seen.add(entry.id)
  }
  return false
}

function buildInsertSql(model: string, entries: InsertEntry[], mode: RestoreMode): string {
  const header = entries[0].selected
  const columnSql =
    header.length > 0
      ? `"id", ${header.map((column) => `"${column.column}"`).join(', ')}`
      : '"id"'
  const valuesSql = entries
    .map(({ id, selected }) => {
      const values = selected.map((column) => sqlLiteral(column.value, column.isArray))
      return `(${sqlLiteral(id)}${values.length > 0 ? `, ${values.join(', ')}` : ''})`
    })
    .join(', ')
  const conflict =
    mode === 'merge' && model === 'Venue' && header.length > 0
      ? `ON CONFLICT (id) DO UPDATE SET ${header
          .map((column) => `"${column.column}" = EXCLUDED."${column.column}"`)
          .join(', ')}`
      : 'ON CONFLICT DO NOTHING'
  return `INSERT INTO "${model}" (${columnSql}) VALUES ${valuesSql} ${conflict}`
}

function buildSelfFkUpdateSql(
  model: string,
  update: SelfFkUpdate,
  columns: TableColumns | undefined,
): string {
  const assignments = Object.entries(update.values)
    .map(([column, value]) => {
      const isArray = columns?.get(column)?.dataType?.toUpperCase() === 'ARRAY'
      return `"${column}" = ${sqlLiteral(value, isArray)}`
    })
    .join(', ')
  return `UPDATE "${model}" SET ${assignments} WHERE "id" = ${sqlLiteral(update.id)}`
}

interface RestoreModelOptions {
  model: string
  rows: Record<string, unknown>[]
  columns: TableColumns | undefined
  fkEdges: ForeignKeyEdge[]
  mode: RestoreMode
  now: Date
  warnings: string[]
}

async function restoreModel(
  tx: RestoreTx,
  options: RestoreModelOptions,
): Promise<{ restored: number; skipped: number }> {
  const { model, rows, columns, fkEdges, mode, now, warnings } = options

  const selfColumns = [
    ...new Set(
      fkEdges
        .filter(
          (edge) =>
            edge.sourceTable === model && edge.targetTable === model && Boolean(edge.sourceColumn),
        )
        .map((edge) => edge.sourceColumn as string),
    ),
  ]
  const knownSelfColumns = columns
    ? selfColumns.filter((column) => columns.has(column))
    : selfColumns

  let rowPlan: SelfFkPlan
  if (knownSelfColumns.length === 0) {
    rowPlan = { rows, updates: [], phased: false }
  } else {
    const nonNullable = columns
      ? knownSelfColumns.filter((column) => columns.get(column)?.nullable === false)
      : []
    if (nonNullable.length > 0) {
      // Never NULL a non-null self-FK; insert rows in dependency order instead.
      warnings.push(
        `${model}: SELF-REFERENCE ${nonNullable.join(', ')} IS NOT NULL — INSERTED IN DEPENDENCY ORDER`,
      )
      rowPlan = {
        rows: orderSelfFkRows(rows, knownSelfColumns),
        updates: [],
        phased: false,
      }
    } else {
      rowPlan = planSelfFkPhases(rows, knownSelfColumns)
    }
  }

  const entries: InsertEntry[] = rowPlan.rows.map((row) => ({
    id: row.id as string,
    selected: insertColumnsFor(row, columns, now),
  }))

  let restored = 0
  let skipped = 0

  if (rowPlan.phased) {
    // Single-row phase 1 so skipped conflicts are tracked per id and phase 2
    // only updates rows that actually landed.
    const insertedIds = new Set<string>()
    for (const entry of entries) {
      const affected = await tx.$executeRawUnsafe(buildInsertSql(model, [entry], mode))
      const changed = normalizeAffected(affected, 1)
      restored += changed
      if (changed > 0) insertedIds.add(entry.id)
      else skipped += 1
    }
    for (const update of rowPlan.updates) {
      if (!insertedIds.has(update.id)) continue
      await tx.$executeRawUnsafe(buildSelfFkUpdateSql(model, update, columns))
    }
  } else {
    for (const batch of batchByColumns(entries)) {
      // ON CONFLICT (id) DO UPDATE cannot affect the same row twice in one
      // statement — run duplicate-id Venue upsert batches one row at a time.
      if (mode === 'merge' && model === 'Venue' && hasDuplicateIds(batch)) {
        for (const entry of batch) {
          const affected = await tx.$executeRawUnsafe(buildInsertSql(model, [entry], mode))
          const changed = normalizeAffected(affected, 1)
          restored += changed
          skipped += 1 - changed
        }
        continue
      }
      const affected = await tx.$executeRawUnsafe(buildInsertSql(model, batch, mode))
      const changed = normalizeAffected(affected, batch.length)
      restored += changed
      skipped += batch.length - changed
    }
  }

  return { restored, skipped }
}

/**
 * JSON backup restore (the shape `GET /api/admin/backup` writes). SQL dumps are
 * refused: the runtime image has no `psql`, and the old path attempted a
 * destructive `DROP SCHEMA` before failing.
 *
 * Modes:
 * - `replace` (default): TRUNCATE every public dumpable table, then load all
 *   rows in one transaction — a failure leaves the database untouched.
 * - `merge`: add rows by id (Venue updates), skipping any unique conflict per
 *   row instead of aborting the whole table.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const denied = await guardGlobalAccess(session, 'settings.backups.manage')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const formData = await req.formData()
  const file = formData.get('file') as File | null
  if (!file) return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })

  const rawMode = formData.get('mode')
  const modeText = rawMode === null ? '' : typeof rawMode === 'string' ? rawMode.trim().toLowerCase() : null
  const mode: RestoreMode = modeText === '' ? DEFAULT_RESTORE_MODE : (modeText as RestoreMode)
  if (modeText === null || (mode !== 'merge' && mode !== 'replace')) {
    return NextResponse.json(
      { error: 'INVALID RESTORE MODE — USE REPLACE OR MERGE' },
      { status: 400 },
    )
  }

  const content = await file.text()

  if (looksLikeSqlDump(file.name, content)) {
    return NextResponse.json(
      { error: 'SQL RESTORE NEEDS psql — USE A JSON BACKUP' },
      { status: 422 },
    )
  }

  // Validate the whole payload before writing anything.
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch {
    return NextResponse.json(
      { error: 'INVALID BACKUP FILE — USE THE JSON EXPORT FROM DOWNLOAD BACKUP' },
      { status: 400 },
    )
  }
  if (!isRecord(parsed) || !isRecord(parsed.data)) {
    return NextResponse.json({ error: 'Invalid backup file format' }, { status: 400 })
  }

  const data = parsed.data
  const models = Object.keys(data).filter(
    (model) => Array.isArray(data[model]) && (data[model] as unknown[]).length > 0,
  )
  if (models.length === 0) {
    return NextResponse.json({ error: 'Invalid backup file format' }, { status: 400 })
  }

  const { prisma } = await import('@hospo-ops/db')
  const warnings: string[] = []

  let columnsByTable: Map<string, TableColumns> = new Map()
  try {
    columnsByTable = parseColumnCatalog(await prisma.$queryRawUnsafe(COLUMN_CATALOG_SQL))
    if (columnsByTable.size === 0) warnings.push('DATABASE COLUMN CATALOG WAS EMPTY')
  } catch (err) {
    warnings.push(`DATABASE COLUMN CATALOG FAILED — ${errorMessage(err)}`)
  }

  let fkEdges: ForeignKeyEdge[] = []
  let fkOrderAvailable = true
  try {
    fkEdges = parseForeignKeyCatalog(await prisma.$queryRawUnsafe(FK_CATALOG_SQL))
  } catch (err) {
    fkOrderAvailable = false
    warnings.push(`FK METADATA UNAVAILABLE — RESTORED IN BACKUP ORDER (${errorMessage(err)})`)
  }

  const tableOrder = fkOrderAvailable
    ? planTableOrder(models, fkEdges)
    : { order: [...models], cycles: [] as string[] }
  if (tableOrder.cycles.length > 0) {
    warnings.push(`FK CYCLE — APPENDED IN BACKUP ORDER: ${tableOrder.cycles.join(', ')}`)
  }

  const restored: string[] = []
  const failed: { model: string; error: string }[] = []
  const skipped: { model: string; skipped: number }[] = []
  let rowsRestored = 0

  // Validate every table/row/column up front (no writes on invalid input).
  const preparedModels: PreparedModel[] = []
  for (const model of tableOrder.order) {
    if (!isSafeSqlIdentifier(model)) {
      failed.push({ model, error: 'INVALID TABLE NAME IN BACKUP' })
      continue
    }
    if (!isDumpableTable(model)) {
      failed.push({ model, error: 'TABLE NOT ALLOWED IN BACKUP' })
      continue
    }
    try {
      preparedModels.push({ model, rows: prepareRows(data[model] as unknown[]) })
    } catch (err) {
      failed.push({ model, error: errorMessage(err) })
    }
  }

  const now = new Date()
  const uploads = isRecord(parsed.uploads) ? parsed.uploads : null
  if (failed.length > 0 && mode === 'replace') {
    // Input validation failed: never TRUNCATE / write anything (DB or uploads).
    return NextResponse.json(
      {
        error: 'RESTORE FAILED — NO TABLES RESTORED',
        mode,
        restored,
        failed,
        skipped,
        rowsRestored,
        warnings,
      },
      { status: 500 },
    )
  }

  if (mode === 'replace') {
    const truncateSql = truncateStatement([...columnsByTable.keys()])
    if (!truncateSql) {
      return NextResponse.json(
        {
          error: 'RESTORE FAILED — DATABASE TABLES COULD NOT BE READ',
          mode,
          restored: [],
          failed: [],
          skipped: [],
          rowsRestored: 0,
          warnings,
        },
        { status: 500 },
      )
    }

    let currentModel: string | null = null
    try {
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRawUnsafe(truncateSql)
          for (const { model, rows } of preparedModels) {
            currentModel = model
            const result = await restoreModel(tx, {
              model,
              rows,
              columns: columnsByTable.get(model),
              fkEdges,
              mode,
              now,
              warnings,
            })
            restored.push(model)
            rowsRestored += result.restored
            if (result.skipped > 0) skipped.push({ model, skipped: result.skipped })
          }
        },
        {
          timeout: RESTORE_TRANSACTION_TIMEOUT_MS,
          maxWait: RESTORE_TRANSACTION_MAX_WAIT_MS,
        },
      )
    } catch (err) {
      failed.push({
        model: currentModel ?? 'DATABASE',
        error: errorMessage(err),
      })
      // The transaction rolled back; nothing was restored and uploads stay untouched.
      restored.length = 0
      skipped.length = 0
      rowsRestored = 0
      warnings.length = 0
      return NextResponse.json(
        {
          error: 'RESTORE FAILED — NO TABLES RESTORED',
          mode,
          restored,
          failed,
          skipped,
          rowsRestored,
          warnings,
        },
        { status: 500 },
      )
    }
  } else {
    for (const { model, rows } of preparedModels) {
      try {
        const result = await prisma.$transaction(
          async (tx) =>
            restoreModel(tx, {
              model,
              rows,
              columns: columnsByTable.get(model),
              fkEdges,
              mode,
              now,
              warnings,
            }),
          {
            timeout: RESTORE_TRANSACTION_TIMEOUT_MS,
            maxWait: RESTORE_TRANSACTION_MAX_WAIT_MS,
          },
        )
        restored.push(model)
        rowsRestored += result.restored
        if (result.skipped > 0) skipped.push({ model, skipped: result.skipped })
      } catch (err) {
        failed.push({ model, error: errorMessage(err) })
      }
    }
  }

  // Restore uploaded files (nested paths + traversal checks live in the helper).
  const restoredUploads = uploads ? await restoreUploads(uploads) : null

  if (restored.length === 0 && failed.length > 0) {
    return NextResponse.json(
      {
        error: 'RESTORE FAILED — NO TABLES RESTORED',
        mode,
        restored,
        failed,
        skipped,
        rowsRestored,
        warnings,
        ...(restoredUploads ? { uploads: restoredUploads } : {}),
      },
      { status: 500 },
    )
  }

  // #655: mark the boot seed as skipped from now on. A failed marker write is a
  // warning only — the restore already committed and the seed's own data checks
  // (real venues / seed email conflicts) still protect the next boot.
  try {
    await prisma.backupSettings.upsert({
      where: { id: 'global' },
      create: { id: 'global', restoredAt: now },
      update: { restoredAt: now },
    })
  } catch (err) {
    warnings.push(`RESTORE MARKER NOT SAVED — BOOT SEED WILL RELY ON DATA CHECKS (${errorMessage(err)})`)
  }

  return NextResponse.json({
    success: true,
    type: 'json',
    mode,
    models: restored.length,
    restored,
    failed,
    skipped,
    rowsRestored,
    warnings,
    ...(restoredUploads ? { uploads: restoredUploads } : {}),
  })
}
