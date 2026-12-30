// Menu serving days/hours (#470). A menu can declare weekly serving windows
// (`MenuServingWindow` rows: dayOfWeek 0=Sun..6=Sat, venue-local "HH:mm"
// from/to, null toTime = open to end of day). Zero windows = always available,
// so every existing menu behaves exactly as before.
//
// Pure and Prisma-free so the admin API, the order gate and the browser read
// the same rule. No overnight wrap-around: a window's `toTime` must be after
// its `fromTime` (blank `toTime` means end of day). The caller supplies the
// venue-local day-of-week + "HH:mm" — no helper reads the device clock.

import { DAY_LABELS, END_OF_DAY, isValidHHmm } from './checklist-activation'
import type { Violation } from './menu-rules'

/** A serving window as the rule reads it. */
export interface MenuServingWindowLike {
  dayOfWeek: number
  fromTime: string
  toTime?: string | null
}

/** A validated serving window ready to be written. */
export interface CleanMenuServingWindow {
  dayOfWeek: number
  fromTime: string
  toTime: string | null
}

export interface ServingWindowsValidation {
  ok: boolean
  windows: CleanMenuServingWindow[]
  error?: string
}

/** One validated weekly window row, shared by menu windows and serve price periods. */
export interface WindowRowValidation {
  ok: boolean
  row?: CleanMenuServingWindow
  error?: string
}

/**
 * Validate one weekly window row (day 0–6, venue-local "HH:mm" from/to, no
 * overnight wrap; blank toTime = end of day). `noun` prefixes the UPPERCASE
 * error messages — "SERVING" preserves the #470 menu-window messages.
 */
export function validateWindowRow(raw: unknown, noun = 'SERVING'): WindowRowValidation {
  if (!raw || typeof raw !== 'object') {
    return { ok: false, error: `INVALID ${noun} ROW` }
  }
  const row = raw as { dayOfWeek?: unknown; fromTime?: unknown; toTime?: unknown }
  if (
    typeof row.dayOfWeek !== 'number' ||
    !Number.isInteger(row.dayOfWeek) ||
    row.dayOfWeek < 0 ||
    row.dayOfWeek > 6
  ) {
    return { ok: false, error: `${noun} DAY MUST BE 0–6 (SUN–SAT)` }
  }
  if (!isValidHHmm(row.fromTime)) {
    return { ok: false, error: `${noun} FROM TIME MUST BE HH:MM` }
  }
  let toTime: string | null = null
  if (row.toTime !== undefined && row.toTime !== null && row.toTime !== '') {
    if (!isValidHHmm(row.toTime)) {
      return { ok: false, error: `${noun} TO TIME MUST BE HH:MM` }
    }
    toTime = row.toTime
  }
  if (toTime != null && toTime <= row.fromTime) {
    return { ok: false, error: `${noun} TO TIME MUST BE AFTER FROM TIME` }
  }
  return { ok: true, row: { dayOfWeek: row.dayOfWeek, fromTime: row.fromTime, toTime } }
}

const DAY_NAMES = [
  'SUNDAY',
  'MONDAY',
  'TUESDAY',
  'WEDNESDAY',
  'THURSDAY',
  'FRIDAY',
  'SATURDAY',
] as const

// Monday-first so weekend days group as SAT–SUN in labels.
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0]

/**
 * Validate a client `servingWindows` payload. An omitted/null value is valid
 * and means "no windows" (the caller decides whether that leaves the stored
 * rows untouched or clears them); an empty array clears them.
 */
export function validateServingWindows(input: unknown): ServingWindowsValidation {
  if (input === undefined || input === null) return { ok: true, windows: [] }
  if (!Array.isArray(input)) {
    return { ok: false, windows: [], error: 'SERVING WINDOWS MUST BE A LIST' }
  }

  const windows: CleanMenuServingWindow[] = []
  const seen = new Set<string>()
  for (const raw of input) {
    const validated = validateWindowRow(raw, 'SERVING')
    if (!validated.ok || !validated.row) {
      return { ok: false, windows: [], error: validated.error ?? 'INVALID SERVING WINDOW ROW' }
    }
    const row = validated.row
    const key = `${row.dayOfWeek}:${row.fromTime}`
    if (seen.has(key)) {
      return { ok: false, windows: [], error: 'DUPLICATE SERVING WINDOW' }
    }
    seen.add(key)
    windows.push(row)
  }

  windows.sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.fromTime.localeCompare(b.fromTime))
  return { ok: true, windows }
}

/**
 * True when a menu with these windows is served at the given venue-local
 * day-of-week + "HH:mm". Empty windows = always served. Window boundaries are
 * inclusive (matching `isScheduleOpen`), and a null `toTime` runs to end of day.
 */
export function isMenuServedAt(
  windows: readonly MenuServingWindowLike[] | null | undefined,
  dayOfWeek: number,
  timeHHmm: string,
): boolean {
  if (!windows || windows.length === 0) return true
  return windows.some(
    (w) =>
      w.dayOfWeek === dayOfWeek &&
      timeHHmm >= w.fromTime &&
      timeHHmm <= (w.toTime || END_OF_DAY),
  )
}

/**
 * Compact serving summary, e.g. `MON–FRI 11:30–14:30 · SAT–SUN 09:00–14:00`.
 * Null when the menu has no windows (always available).
 */
export function describeMenuServing(
  windows: readonly MenuServingWindowLike[] | null | undefined,
): string | null {
  if (!windows || windows.length === 0) return null
  const byDay = new Map<number, MenuServingWindowLike[]>()
  for (const w of windows) {
    if (!Number.isInteger(w.dayOfWeek) || w.dayOfWeek < 0 || w.dayOfWeek > 6) continue
    const list = byDay.get(w.dayOfWeek) ?? []
    list.push(w)
    byDay.set(w.dayOfWeek, list)
  }

  const segments: { startDow: number; endDow: number; text: string }[] = []
  let current: { startDow: number; endDow: number; text: string } | null = null
  for (const dow of WEEK_ORDER) {
    const rows = (byDay.get(dow) ?? [])
      .slice()
      .sort((a, b) => a.fromTime.localeCompare(b.fromTime))
    const text = rows
      .map((w) => `${w.fromTime}–${w.toTime || END_OF_DAY}`)
      .join(', ')
    if (!text) {
      if (current) {
        segments.push(current)
        current = null
      }
      continue
    }
    if (current && current.text === text) {
      current.endDow = dow
    } else {
      if (current) segments.push(current)
      current = { startDow: dow, endDow: dow, text }
    }
  }
  if (current) segments.push(current)
  if (segments.length === 0) return null

  return segments
    .map((s) => {
      const days =
        s.startDow === s.endDow
          ? DAY_LABELS[s.startDow]
          : `${DAY_LABELS[s.startDow]}–${DAY_LABELS[s.endDow]}`
      return `${days} ${s.text}`
    })
    .join(' · ')
}

/**
 * Human "next opening" label for a menu that is currently unavailable, e.g.
 * `OPENS THU 11:30`. Scans up to a full week ahead. Null when the menu has no
 * windows (always available) or none in the future.
 */
export function describeNextMenuServing(
  windows: readonly MenuServingWindowLike[] | null | undefined,
  dayOfWeek: number,
  nowHHmm: string,
): string | null {
  if (!windows || windows.length === 0) return null
  if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) return null
  for (let offset = 0; offset <= 7; offset++) {
    const target = (dayOfWeek + offset) % 7
    const starts = windows
      .filter((w) => w.dayOfWeek === target && (offset > 0 || w.fromTime > nowHHmm))
      .map((w) => w.fromTime)
      .sort()
    if (starts.length > 0) return `OPENS ${DAY_LABELS[target]} ${starts[0]}`
  }
  return null
}

/**
 * The order gate's serving-hours violation, or null when the menu is served.
 * Empty windows never violate. A missing/unparseable time falls back to a
 * date-only check (the day simply must have at least one window).
 */
export function menuServingViolation(
  menuName: string,
  windows: readonly MenuServingWindowLike[] | null | undefined,
  dayOfWeek: number,
  timeHHmm?: string | null,
): Violation | null {
  if (!windows || windows.length === 0) return null
  if (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6) return null
  const name = String(menuName ?? '').trim().toUpperCase()

  if (timeHHmm && isValidHHmm(timeHHmm)) {
    if (isMenuServedAt(windows, dayOfWeek, timeHHmm)) return null
    const label = describeMenuServing(windows)
    return {
      kind: 'OUTSIDE_SERVING_HOURS',
      message: `${name} IS NOT SERVED AT ${timeHHmm}${label ? ` (${label})` : ''}`,
    }
  }

  if (windows.some((w) => w.dayOfWeek === dayOfWeek)) return null
  return {
    kind: 'OUTSIDE_SERVING_HOURS',
    message: `${name} IS NOT SERVED ON ${DAY_NAMES[dayOfWeek]}`,
  }
}
