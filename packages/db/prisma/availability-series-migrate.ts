// Runner for the `seriesStartDate` backfill. Dependencies are injected so the
// boot script and the tests execute exactly the same plan → write path.

import { planSeriesStartBackfill, type SeriesStartRow } from './availability-series-backfill'

export interface SeriesStartBackfillResult {
  groups: number
  rows: number
  skipped: number
}

export async function runSeriesStartBackfill(deps: {
  listRows: () => Promise<SeriesStartRow[]>
  updateGroup: (update: { staffId: string; seriesId: string; startDate: string; rowIds: string[] }) => Promise<number>
}): Promise<SeriesStartBackfillResult> {
  const rows = await deps.listRows()
  const updates = planSeriesStartBackfill(rows)
  let touched = 0
  for (const update of updates) {
    touched += await deps.updateGroup(update)
  }
  return { groups: updates.length, rows: touched, skipped: 0 }
}
