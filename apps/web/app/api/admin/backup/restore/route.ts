import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { isSafeSqlIdentifier, looksLikeSqlDump } from '@/lib/backup'
import { restoreUploads } from '@/lib/backup.server'
import { guardGlobalAccess } from '@/lib/permissions'

// Parent tables first, then children. Anything not listed is restored afterwards
// so a newer backup is not silently dropped.
const RESTORE_ORDER = [
  'Venue', 'SwiftPosPromotion', 'SwiftPosPromotionSyncState', 'Department', 'SupplierGroup', 'Section', 'Staff', 'StaffCall', 'StaffVenue', 'StaffSection',
  'DepartmentLink',
  'Task', 'TaskRequiredTraining', 'TrainingModule', 'TrainingStep', 'TrainingAssignment', 'TrainingCompletion',
  'StepTask', 'StepModule', 'StepInventoryItem', 'ModuleDepartment', 'ModuleTask',
  'ResourceSection', 'ResourceLink',
  'Checklist', 'ChecklistTask',
  'Notice',
  'InventoryCategory', 'UnitOfMeasure', 'IngredientReference',
  // Guide before Supplier (Supplier.dropOffGuideId -> Guide) and CollectionPartner
  // (CollectionPartner.guideId -> Guide); CollectionPartner before InventoryItem
  // (InventoryItem.collectionPartnerId -> CollectionPartner); SupplierItemCode
  // follows InventoryItem (SupplierItemCode.inventoryItemId -> InventoryItem).
  'Guide', 'Supplier', 'SupplierOrderingAccount', 'SupplierCredentialReveal', 'SupplierGroupMember',
  'CollectionPartner', 'InventoryItem', 'ElementInventoryItem', 'SupplierItemCode',
  'CollectionPickup', 'CollectionPickupLine',
  'TableProfile', 'TableProfileItem', 'TableGroup',
  'FloorPlan', 'FloorPlanElement', 'FloorPlanSetup', 'SetupItem',
  'SectionBoundary',
  'Recipe', 'RecipeLineItem', 'MenuItem', 'MenuItemVenue',
  'WooIntegration', 'SyncLog', 'WooOrder', 'WooOrderItem',
  'CalendarEvent',
  'Booking', 'BookingTable',
  'BudgetPeriod', 'BudgetCategory', 'BudgetDay', 'BudgetDayAllocation',
  'StocktakeRecord', 'StocktakeLineItem',
  'Shift', 'ShiftNote', 'RosterTemplate', 'RosterTemplateShift', 'RosterSlot', 'TimeOffRequest',
  'StaffNotice',
  'PaletteDefault',
  'QRCode',
  'FollowUp',
  'TrainingModuleLink',
  'GiftCard',
  'TimeClock', 'PayPeriod',
]

// Fresh timestamps on restore (the historical behaviour) — ids and data are kept.
const SKIP_COLUMNS = new Set(['id', 'createdAt', 'updatedAt', 'deletedAt'])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

/** The raw-query surface needed to look up a table's array-typed columns. */
interface RawQueryRunner {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>
}

/**
 * Columns whose Postgres type is an array (`String[]`, `Int[]`…). Raw JSON
 * arrays must be emitted as `ARRAY[...]`, not a quoted JSON blob, or the
 * INSERT is rejected. JSON columns (arrays of objects) stay JSON strings.
 */
async function arrayColumnsFor(client: RawQueryRunner, model: string): Promise<Set<string>> {
  try {
    const rows = await client.$queryRawUnsafe<{ column_name: string }[]>(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND data_type = 'ARRAY'`,
      model,
    )
    return new Set(Array.isArray(rows) ? rows.map((row) => row.column_name) : [])
  } catch {
    return new Set()
  }
}

/** Render a JSON value as a SQL literal (single quotes escaped). */
function sqlLiteral(value: unknown, arrayColumn = false): string {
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

/**
 * JSON backup restore (the shape `GET /api/admin/backup` writes). SQL dumps are
 * refused: the runtime image has no `psql`, and the old path attempted a
 * destructive `DROP SCHEMA` before failing.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const denied = await guardGlobalAccess(session, 'settings.backups.manage')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const formData = await req.formData()
  const file = formData.get('file') as File | null
  if (!file) return NextResponse.json({ error: 'No file uploaded' }, { status: 400 })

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
  const models = Object.keys(data).filter((model) => Array.isArray(data[model]) && (data[model] as unknown[]).length > 0)
  if (models.length === 0) {
    return NextResponse.json({ error: 'Invalid backup file format' }, { status: 400 })
  }
  const ordered = [...RESTORE_ORDER.filter((model) => models.includes(model)), ...models.filter((model) => !RESTORE_ORDER.includes(model))]

  const { prisma } = await import('@hospo-ops/db')
  const restored: string[] = []
  const failed: { model: string; error: string }[] = []

  for (const model of ordered) {
    if (!isSafeSqlIdentifier(model)) {
      failed.push({ model, error: 'INVALID TABLE NAME IN BACKUP' })
      continue
    }

    const rows = data[model] as unknown[]
    try {
      const arrayColumns = await arrayColumnsFor(prisma, model)
      await prisma.$transaction(async (tx) => {
        for (const row of rows) {
          if (!isRecord(row)) throw new Error('INVALID ROW IN BACKUP')
          const id = row.id
          if (typeof id !== 'string' || !id) continue

          const columns = Object.keys(row).filter((column) => !SKIP_COLUMNS.has(column))
          for (const column of columns) {
            if (!isSafeSqlIdentifier(column)) throw new Error(`INVALID COLUMN IN BACKUP: ${column}`)
          }

          const values = columns.map((column) => sqlLiteral(row[column], arrayColumns.has(column)))

          if (columns.length === 0) {
            await tx.$executeRawUnsafe(
              `INSERT INTO "${model}" ("id") VALUES (${sqlLiteral(id)}) ON CONFLICT (id) DO NOTHING`,
            )
            continue
          }

          const conflictClause = model === 'Venue'
            ? `ON CONFLICT (id) DO UPDATE SET ${columns.map((column, i) => `"${column}" = ${values[i]}`).join(', ')}`
            : 'ON CONFLICT (id) DO NOTHING'

          await tx.$executeRawUnsafe(
            `INSERT INTO "${model}" ("id", ${columns.map((column) => `"${column}"`).join(', ')}) VALUES (${sqlLiteral(id)}, ${values.join(', ')}) ${conflictClause}`,
          )
        }
      })
      restored.push(model)
    } catch (err) {
      // Keep the tables that did restore; report the ones that did not.
      failed.push({ model, error: err instanceof Error ? err.message : 'RESTORE FAILED' })
    }
  }

  // Restore uploaded files (nested paths + traversal checks live in the helper).
  const uploads = isRecord(parsed.uploads) ? await restoreUploads(parsed.uploads) : null

  if (restored.length === 0 && failed.length > 0) {
    return NextResponse.json(
      { error: 'RESTORE FAILED — NO TABLES RESTORED', restored, failed, ...(uploads ? { uploads } : {}) },
      { status: 500 },
    )
  }

  return NextResponse.json({
    success: true,
    type: 'json',
    models: restored.length,
    restored,
    failed,
    ...(uploads ? { uploads } : {}),
  })
}
