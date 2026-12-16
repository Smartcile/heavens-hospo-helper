// Pure planner for the one-off "time off must block time" normalisation (#266).
//
// `timeOff` used to be a pure label: a day could be fully AVAILABLE and still
// carry the time-off flag. The invariant is now "time off blocks at least some
// of the day" (the blocked windows are the leave), enforced on every save. This
// planner finds the legacy contradictions and rewrites them to all-day
// UNAVAILABLE, keeping the stored status.
//
// Manual/dev-only (`npm run db:migrate-timeoff-blocks`) — never on boot. It
// rewrites manager-approved evidence, so an explicit operator action is right.
// DECLINED rows are never touched: the declined proposal is evidence of what
// was refused. `previousState` / `declinedAt` (#250) are never written here.
//
// Prisma-free on purpose: the script and its tests share this planner.

export const TIME_OFF_NORMALISE_COMMENT = 'NORMALISED: TIME OFF DAY WAS FULLY AVAILABLE — MARKED UNAVAILABLE'

/** The audit comment body, carrying the run date for the operator's record. */
export function timeOffNormaliseComment(runDateKey: string): string {
  return `${TIME_OFF_NORMALISE_COMMENT} (${runDateKey})`
}

export interface TimeOffBlockRow {
  id: string
  venueId: string
  staffId: string
  date: Date
  seriesId: string | null
  type: string
  isAllDay: boolean
  startTime: string | null
  endTime: string | null
  segments: unknown
  timeOff: boolean
  status: string
}

export interface TimeOffBlockAction {
  row: TimeOffBlockRow
  comment: string
}

/** The fields the "does it block time?" rule needs. */
export type TimeOffBlockSource = Pick<
  TimeOffBlockRow,
  'timeOff' | 'status' | 'type' | 'isAllDay' | 'startTime' | 'endTime' | 'segments'
>

const MINUTES_PER_DAY = 24 * 60

interface MinuteInterval {
  start: number
  end: number
}

/** "HH:mm" (00:00–23:59) → minutes, else null. */
function minutesOfTime(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value)
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/** "HH:mm" or the window-end-only "24:00" → minutes, else null. */
function minutesOfWindowEnd(value: unknown): number | null {
  if (value === '24:00') return MINUTES_PER_DAY
  return minutesOfTime(value)
}

interface StoredWindow {
  type: 'AVAILABLE' | 'UNAVAILABLE'
  start: number
  end: number
}

/** The stored windows, mirroring `entryWindows` (including the legacy single window). */
function storedWindows(row: TimeOffBlockSource): StoredWindow[] {
  const out: StoredWindow[] = []
  const raw = Array.isArray(row.segments) ? row.segments : []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const { type, startTime, endTime } = item as { type?: unknown; startTime?: unknown; endTime?: unknown }
    if (type !== 'AVAILABLE' && type !== 'UNAVAILABLE') continue
    const start = minutesOfTime(startTime)
    const end = minutesOfWindowEnd(endTime)
    if (start === null || end === null || end <= start) continue
    out.push({ type, start, end })
  }
  if (out.length === 0 && row.isAllDay === false) {
    const start = minutesOfTime(row.startTime)
    const end = minutesOfWindowEnd(row.endTime)
    if (start !== null && end !== null && end > start) {
      out.push({
        type: row.type === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE',
        start,
        end,
      })
    }
  }
  return out
}

function mergeIntervals(list: MinuteInterval[]): MinuteInterval[] {
  const sorted = [...list].sort((a, b) => a.start - b.start)
  const out: MinuteInterval[] = []
  for (const iv of sorted) {
    const last = out[out.length - 1]
    if (last && iv.start <= last.end) last.end = Math.max(last.end, iv.end)
    else out.push({ ...iv })
  }
  return out
}

function subtractInterval(list: MinuteInterval[], cut: MinuteInterval): MinuteInterval[] {
  const out: MinuteInterval[] = []
  for (const iv of list) {
    if (cut.end <= iv.start || cut.start >= iv.end) {
      out.push(iv)
      continue
    }
    if (cut.start > iv.start) out.push({ start: iv.start, end: cut.start })
    if (cut.end < iv.end) out.push({ start: cut.end, end: iv.end })
  }
  return out
}

/** The day's free time — the same model as `freeWindows` in the app. */
function freeIntervals(row: TimeOffBlockSource): MinuteInterval[] {
  if (row.isAllDay !== false) {
    return row.type === 'UNAVAILABLE' ? [] : [{ start: 0, end: MINUTES_PER_DAY }]
  }
  const windows = storedWindows(row)
  if (windows.length === 0) {
    return row.type === 'UNAVAILABLE' ? [] : [{ start: 0, end: MINUTES_PER_DAY }]
  }
  const available = windows.filter((w) => w.type === 'AVAILABLE')
  let free: MinuteInterval[] = available.length > 0
    ? mergeIntervals(available.map((w) => ({ start: w.start, end: w.end })))
    : [{ start: 0, end: MINUTES_PER_DAY }]
  for (const block of windows.filter((w) => w.type === 'UNAVAILABLE')) {
    free = subtractInterval(free, { start: block.start, end: block.end })
  }
  return mergeIntervals(free)
}

/** True when the row's free time covers the whole day — it blocks no time. */
function coversWholeDay(row: TimeOffBlockSource): boolean {
  const free = freeIntervals(row)
  return free.length === 1 && free[0].start === 0 && free[0].end === MINUTES_PER_DAY
}

/**
 * True when this row is the legacy contradiction: live leave (PENDING or
 * APPROVED) that blocks no time. A DECLINED row is not live leave.
 */
export function timeOffNeedsBlocking(row: TimeOffBlockSource): boolean {
  if (!row.timeOff || row.status === 'DECLINED') return false
  return coversWholeDay(row)
}

/**
 * Plan the normalisation: one action per fully available time-off day, carrying
 * the audit comment to append. Applying the action makes the row all-day
 * UNAVAILABLE, so a re-run plans nothing (idempotent).
 */
export function planTimeOffBlockNormalisation(
  rows: TimeOffBlockRow[],
  runDateKey: string,
): TimeOffBlockAction[] {
  const comment = timeOffNormaliseComment(runDateKey)
  return rows.filter(timeOffNeedsBlocking).map((row) => ({ row, comment }))
}

/**
 * The write side of the script, injectable so the runner is testable without a
 * database.
 */
export interface TimeOffBlockStore {
  listRows(): Promise<TimeOffBlockRow[]>
  /**
   * Apply one planned action. The caller must re-check that the row is still a
   * live time-off row — `updateMany({ where: { id, deletedAt: null, timeOff:
   * true } })` — and only append the SYSTEM audit comment (in the same
   * transaction) when that update actually changed a row. Returns true only
   * when the row changed.
   */
  apply(action: TimeOffBlockAction): Promise<boolean>
}

export interface TimeOffBlockResult {
  /** Rows the planner selected. */
  planned: number
  /** Rows actually normalised. */
  normalised: number
  /** Rows left alone — already blocked, DECLINED, or stale at write time. */
  skipped: number
}

/**
 * Plan → execute. A row can change between the plan and its write (edited,
 * soft-deleted, already normalised by an earlier run), so the store re-checks
 * the conditions; a no-op is counted as skipped and gets no audit comment.
 */
export async function runTimeOffBlockNormalisation(
  store: TimeOffBlockStore,
  runDateKey: string,
): Promise<TimeOffBlockResult> {
  const rows = await store.listRows()
  const actions = planTimeOffBlockNormalisation(rows, runDateKey)
  let normalised = 0
  let skipped = rows.length - actions.length
  for (const action of actions) {
    if (await store.apply(action)) normalised++
    else skipped++
  }
  return { planned: actions.length, normalised, skipped }
}
