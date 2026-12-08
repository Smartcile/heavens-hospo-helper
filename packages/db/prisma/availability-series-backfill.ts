// Pure planner for the `StaffAvailability.seriesStartDate` backfill (#264).
//
// A series used to store only its `seriesEndDate`; its start was inferred from
// whichever rows were still tagged. That inference moves forward when another
// series takes over the early dates, which is exactly what made an ALL edit
// expand from the wrong start. The backfill records the earliest live row per
// staff + series once; later runs never move a recorded start forward.

export interface SeriesStartRow {
  id: string
  staffId: string
  seriesId: string
  date: string // YYYY-MM-DD
  seriesStartDate: string | null
}

export interface SeriesStartUpdate {
  staffId: string
  seriesId: string
  startDate: string
  rowIds: string[]
}

/**
 * One update per staff + series whose earliest live row disagrees with the
 * stored start. A null start is filled; a start after the earliest row is
 * corrected backwards; a start at or before it is left alone (a merge can
 * legitimately declare a start earlier than the rows it has).
 */
export function planSeriesStartBackfill(rows: SeriesStartRow[]): SeriesStartUpdate[] {
  const groups = new Map<string, SeriesStartRow[]>()
  for (const row of rows) {
    if (!row.seriesId || !row.date) continue
    const key = `${row.staffId}|${row.seriesId}`
    const bucket = groups.get(key)
    if (bucket) bucket.push(row)
    else groups.set(key, [row])
  }

  const out: SeriesStartUpdate[] = []
  for (const bucket of groups.values()) {
    const dates = bucket.map((r) => r.date).sort()
    const earliest = dates[0]
    const stored = bucket
      .map((r) => r.seriesStartDate)
      .filter((d): d is string => !!d)
      .sort()[0] ?? null
    const next = !stored || earliest < stored ? earliest : stored
    if (next === stored) continue
    out.push({
      staffId: bucket[0].staffId,
      seriesId: bucket[0].seriesId,
      startDate: next,
      rowIds: bucket.map((r) => r.id),
    })
  }
  return out.sort((a, b) => a.staffId.localeCompare(b.staffId) || a.seriesId.localeCompare(b.seriesId))
}
