// Boot backfill for venue closed days (#706) — decision logic split from Prisma
// so it is testable.
//
// Before #706 a closed day only lived on BudgetDay.isWorkingDay = false. Every
// such day in a live budget period becomes one VenueClosedDay with all four
// areas affected and the budget day's label copied (trim/upper/80).
//
// Idempotent: the script inserts only missing rows. An existing row — including
// a soft-deleted (reopened) one — is never updated or resurrected, so a reboot
// cannot overwrite per-area opt-outs or bring a reopened day back.
//
// Must run AFTER `prisma db push` (the VenueClosedDay table is created by it).

export interface ClosedDayMigrationBudgetRow {
  venueId: string
  date: Date | string
  label?: string | null
  isWorkingDay: boolean
  periodDeletedAt?: Date | string | null
}

export interface PlannedVenueClosedDay {
  venueId: string
  date: Date
  label: string | null
}

export interface ClosedDayMigrationStore {
  listClosedBudgetDays(): Promise<ClosedDayMigrationBudgetRow[]>
  /**
   * Insert the closure only when no row exists for (venueId, date). An existing
   * live or soft-deleted row must be left untouched.
   */
  insertClosedDayIfMissing(row: PlannedVenueClosedDay): Promise<void>
}

export interface ClosedDayMigrationResult {
  scanned: number
  planned: number
}

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})/

function normaliseLabel(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed) return null
  return trimmed.toUpperCase().slice(0, 80)
}

function toUtcDate(value: Date | string): Date | null {
  let date: Date
  if (typeof value === 'string') {
    const match = DATE_KEY_RE.exec(value.trim())
    if (match) {
      date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    } else {
      date = new Date(value)
    }
  } else {
    date = value
  }
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
}

function dateKey(date: Date): string {
  const y = date.getUTCFullYear()
  const m = String(date.getUTCMonth() + 1).padStart(2, '0')
  const d = String(date.getUTCDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** Pure planner: dedupe closed budget days by venueId + date. */
export function planClosedDayMigration(
  rows: readonly ClosedDayMigrationBudgetRow[],
): PlannedVenueClosedDay[] {
  const byKey = new Map<string, PlannedVenueClosedDay>()

  for (const row of rows) {
    if (row.isWorkingDay !== false) continue
    if (row.periodDeletedAt != null) continue
    if (!row.venueId) continue
    const date = toUtcDate(row.date)
    if (!date) continue

    const key = `${row.venueId}|${dateKey(date)}`
    const label = normaliseLabel(row.label)
    const existing = byKey.get(key)
    if (existing) {
      if (!existing.label && label) existing.label = label
      continue
    }
    byKey.set(key, { venueId: row.venueId, date, label })
  }

  return [...byKey.values()].sort(
    (a, b) => a.venueId.localeCompare(b.venueId) || a.date.getTime() - b.date.getTime(),
  )
}

/** Run the backfill against a store (Prisma at boot, in-memory in tests). */
export async function runClosedDayMigration(
  store: ClosedDayMigrationStore,
): Promise<ClosedDayMigrationResult> {
  const rows = await store.listClosedBudgetDays()
  const planned = planClosedDayMigration(rows)
  for (const row of planned) {
    await store.insertClosedDayIfMissing(row)
  }
  return { scanned: rows.length, planned: planned.length }
}
