// Pure supplier delivery schedule + exception helpers (#680). Prisma-free and
// client-safe: shared by the exception API routes, the server half, the
// calendar overlay and the supplier screen panel.
//
// Dates are day-level UTC keys (`YYYY-MM-DD`, matching `@db.Date` rows and
// `formatDateKey`), weekdays use `getUTCDay()` (0=Sun..6=Sat, same convention
// as `Supplier.deliveryDays`), and times are zero-padded 24h `HH:mm` strings.

import { isValidHHmm } from '@/lib/checklist-activation'
import type { ParseResult } from '@/lib/supplier-terms'

export const SUPPLIER_DELIVERY_EXCEPTION_KINDS = [
  'NO_DELIVERY',
  'SPECIAL_DELIVERY',
  'CHANGED_TIME',
] as const

export type SupplierDeliveryExceptionKind = (typeof SUPPLIER_DELIVERY_EXCEPTION_KINDS)[number]

export const SUPPLIER_DELIVERY_EXCEPTION_KIND_LABELS: Record<SupplierDeliveryExceptionKind, string> = {
  NO_DELIVERY: 'NO DELIVERY',
  SPECIAL_DELIVERY: 'SPECIAL DELIVERY',
  CHANGED_TIME: 'CHANGED TIME',
}

export const SUPPLIER_DELIVERY_EXCEPTION_SOURCES = ['MANUAL', 'ICS', 'PUBLIC_HOLIDAY'] as const

export type SupplierDeliveryExceptionSource = (typeof SUPPLIER_DELIVERY_EXCEPTION_SOURCES)[number]

export const SUPPLIER_DELIVERY_EXCEPTION_SOURCE_LABELS: Record<SupplierDeliveryExceptionSource, string> = {
  MANUAL: 'MANUAL',
  ICS: 'ICS',
  PUBLIC_HOLIDAY: 'PUBLIC HOLIDAY',
}

export const SUPPLIER_DELIVERY_NOTE_MAX = 500
export const SUPPLIER_DELIVERY_MAX_DATES = 60
export const SUPPLIER_DELIVERY_RANGE_MAX_DAYS = 370
export const SUPPLIER_DELIVERY_ICS_MAX_BYTES = 100_000
export const SUPPLIER_DELIVERY_ICS_MAX_CANDIDATES = 200
export const SUPPLIER_DELIVERY_ICS_HORIZON_DAYS = 90

export function isExceptionKind(value: unknown): value is SupplierDeliveryExceptionKind {
  return typeof value === 'string' && (SUPPLIER_DELIVERY_EXCEPTION_KINDS as readonly string[]).includes(value)
}

export function isExceptionSource(value: unknown): value is SupplierDeliveryExceptionSource {
  return typeof value === 'string' && (SUPPLIER_DELIVERY_EXCEPTION_SOURCES as readonly string[]).includes(value)
}

// --- day-key helpers -------------------------------------------------------

const DATE_KEY_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** True for a real calendar day in `YYYY-MM-DD` form (no locale parsing). */
export function isDateKey(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const match = DATE_KEY_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

/** UTC midnight for a validated day key. */
export function dayKeyToUtcDate(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

/** `YYYY-MM-DD` from a UTC-anchored date (e.g. a `@db.Date` row). */
export function utcDateToDayKey(value: Date): string {
  return value.toISOString().slice(0, 10)
}

/** Weekday index 0=Sun..6=Sat for a day key (UTC, matching `deliveryDays`). */
export function weekdayOfDayKey(key: string): number {
  return dayKeyToUtcDate(key).getUTCDay()
}

/** Add whole days to a day key (UTC arithmetic). */
export function addDaysToKey(key: string, days: number): string {
  const date = dayKeyToUtcDate(key)
  date.setUTCDate(date.getUTCDate() + days)
  return utcDateToDayKey(date)
}

/** Inclusive day count between two day keys (`from` <= `to`). */
export function countDaysInclusive(fromKey: string, toKey: string): number {
  return Math.round((dayKeyToUtcDate(toKey).getTime() - dayKeyToUtcDate(fromKey).getTime()) / 86400000) + 1
}

/** Inclusive list of day keys from `fromKey` to `toKey`. */
export function dayKeysBetween(fromKey: string, toKey: string): string[] {
  const out: string[] = []
  if (!isDateKey(fromKey) || !isDateKey(toKey) || fromKey > toKey) return out
  let cur = fromKey
  while (cur <= toKey) {
    out.push(cur)
    cur = addDaysToKey(cur, 1)
  }
  return out
}

/**
 * Validate a `?from=&to=` range, falling back to the defaults for blanks.
 * Caps the span so a caller cannot ask for years of days at once.
 */
export function parseDeliveryDateRange(
  rawFrom: unknown,
  rawTo: unknown,
  defaultFrom: string,
  defaultTo: string,
): ParseResult<{ from: string; to: string }> {
  const from =
    rawFrom === null || rawFrom === undefined || rawFrom === ''
      ? defaultFrom
      : typeof rawFrom === 'string'
        ? rawFrom.trim()
        : ''
  const to =
    rawTo === null || rawTo === undefined || rawTo === ''
      ? defaultTo
      : typeof rawTo === 'string'
        ? rawTo.trim()
        : ''
  if (!isDateKey(from) || !isDateKey(to)) {
    return { ok: false, error: 'FROM AND TO MUST BE VALID DAYS (YYYY-MM-DD)' }
  }
  if (from > to) return { ok: false, error: 'FROM MUST BE ON OR BEFORE TO' }
  if (countDaysInclusive(from, to) > SUPPLIER_DELIVERY_RANGE_MAX_DAYS) {
    return { ok: false, error: `DATE RANGE MUST BE ${SUPPLIER_DELIVERY_RANGE_MAX_DAYS} DAYS OR FEWER` }
  }
  return { ok: true, value: { from, to } }
}

// --- validation ------------------------------------------------------------

function parseWindow(
  rawFrom: unknown,
  rawTo: unknown,
): ParseResult<{ timeFrom: string | null; timeTo: string | null }> {
  const cleanFrom = rawFrom === null || rawFrom === undefined ? '' : rawFrom
  const cleanTo = rawTo === null || rawTo === undefined ? '' : rawTo
  if (typeof cleanFrom !== 'string' || typeof cleanTo !== 'string') {
    return { ok: false, error: 'DELIVERY WINDOW TIMES MUST BE VALID HH:MM' }
  }
  const from = cleanFrom.trim()
  const to = cleanTo.trim()
  if (!from && !to) return { ok: true, value: { timeFrom: null, timeTo: null } }
  if (!from || !to) {
    return { ok: false, error: 'DELIVERY WINDOW NEEDS BOTH A START AND AN END TIME' }
  }
  if (!isValidHHmm(from) || !isValidHHmm(to)) {
    return { ok: false, error: 'DELIVERY WINDOW TIMES MUST BE VALID HH:MM' }
  }
  if (to <= from) {
    return { ok: false, error: 'DELIVERY WINDOW END MUST BE AFTER THE START' }
  }
  return { ok: true, value: { timeFrom: from, timeTo: to } }
}

/** Blank/null/undefined -> null; otherwise trimmed note, max 500 characters. */
export function parseExceptionNote(value: unknown): ParseResult<string | null> {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, error: 'NOTE MUST BE TEXT' }
  const trimmed = value.trim()
  if (!trimmed) return { ok: true, value: null }
  if (trimmed.length > SUPPLIER_DELIVERY_NOTE_MAX) {
    return { ok: false, error: `NOTE MUST BE ${SUPPLIER_DELIVERY_NOTE_MAX} CHARACTERS OR FEWER` }
  }
  return { ok: true, value: trimmed }
}

export interface ExceptionPairInput {
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom?: unknown
  timeTo?: unknown
  replacementDate?: unknown
}

export interface ExceptionPairValue {
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  replacementDate: string | null
}

/**
 * Validate one supplier+date exception:
 * - `NO_DELIVERY`: no window; optional replacement date (a different valid day).
 * - `CHANGED_TIME`: window required.
 * - `SPECIAL_DELIVERY`: window optional.
 * - Window is both-or-neither, valid `HH:mm`, `to > from`; replacement only on
 *   `NO_DELIVERY`.
 */
export function validateExceptionPair(input: ExceptionPairInput): ParseResult<ExceptionPairValue> {
  if (!isDateKey(input.date)) {
    return { ok: false, error: 'DATE MUST BE A VALID DAY (YYYY-MM-DD)' }
  }
  if (!isExceptionKind(input.kind)) {
    return { ok: false, error: 'KIND MUST BE NO_DELIVERY, SPECIAL_DELIVERY OR CHANGED_TIME' }
  }
  const window = parseWindow(input.timeFrom, input.timeTo)
  if (!window.ok) return window

  let replacementDate: string | null = null
  const rawReplacement = input.replacementDate
  if (rawReplacement !== null && rawReplacement !== undefined && rawReplacement !== '') {
    if (typeof rawReplacement !== 'string' || !isDateKey(rawReplacement.trim())) {
      return { ok: false, error: 'REPLACEMENT DATE MUST BE A VALID DAY (YYYY-MM-DD)' }
    }
    replacementDate = rawReplacement.trim()
  }

  if (input.kind === 'NO_DELIVERY') {
    if (window.value.timeFrom || window.value.timeTo) {
      return { ok: false, error: 'NO DELIVERY CANNOT SET A TIME WINDOW' }
    }
  } else if (input.kind === 'CHANGED_TIME') {
    if (!window.value.timeFrom || !window.value.timeTo) {
      return { ok: false, error: 'CHANGED TIME NEEDS A START AND AN END TIME' }
    }
  }

  if (replacementDate) {
    if (input.kind !== 'NO_DELIVERY') {
      return { ok: false, error: 'REPLACEMENT DATE IS ONLY ALLOWED ON NO DELIVERY' }
    }
    if (replacementDate === input.date) {
      return { ok: false, error: 'REPLACEMENT DATE MUST BE A DIFFERENT DAY' }
    }
  }

  return {
    ok: true,
    value: {
      date: input.date,
      kind: input.kind,
      timeFrom: window.value.timeFrom,
      timeTo: window.value.timeTo,
      replacementDate,
    },
  }
}

export interface SupplierDeliveryExceptionInput {
  dates: string[]
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  replacementDate: string | null
  note: string | null
  source: SupplierDeliveryExceptionSource
}

/** Parse + validate a POST body: `{ dates, kind, timeFrom?, timeTo?, replacementDate?, note?, source? }`. */
export function parseExceptionInput(raw: unknown): ParseResult<SupplierDeliveryExceptionInput> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'INVALID REQUEST' }
  }
  const body = raw as Record<string, unknown>

  if (!Array.isArray(body.dates) || body.dates.length === 0) {
    return { ok: false, error: 'AT LEAST ONE DATE IS REQUIRED' }
  }
  if (body.dates.length > SUPPLIER_DELIVERY_MAX_DATES) {
    return { ok: false, error: `NO MORE THAN ${SUPPLIER_DELIVERY_MAX_DATES} DATES AT ONCE` }
  }
  const dates: string[] = []
  for (const rawDate of body.dates) {
    if (!isDateKey(rawDate)) return { ok: false, error: 'DATES MUST BE VALID DAYS (YYYY-MM-DD)' }
    if (!dates.includes(rawDate)) dates.push(rawDate)
  }

  const kind = body.kind
  if (!isExceptionKind(kind)) {
    return { ok: false, error: 'KIND MUST BE NO_DELIVERY, SPECIAL_DELIVERY OR CHANGED_TIME' }
  }

  let source: SupplierDeliveryExceptionSource = 'MANUAL'
  if (body.source !== undefined && body.source !== null && body.source !== '') {
    if (!isExceptionSource(body.source)) {
      return { ok: false, error: 'SOURCE MUST BE MANUAL, ICS OR PUBLIC_HOLIDAY' }
    }
    source = body.source
  }

  const rawReplacement = body.replacementDate
  const hasReplacement =
    rawReplacement !== null && rawReplacement !== undefined && rawReplacement !== ''
  if (hasReplacement && dates.length > 1) {
    return { ok: false, error: 'REPLACEMENT DATE CAN ONLY BE SET FOR A SINGLE DATE' }
  }

  const pair = validateExceptionPair({
    date: dates[0],
    kind,
    timeFrom: body.timeFrom,
    timeTo: body.timeTo,
    replacementDate: rawReplacement,
  })
  if (!pair.ok) return pair

  const note = parseExceptionNote(body.note)
  if (!note.ok) return note

  return {
    ok: true,
    value: {
      dates,
      kind,
      timeFrom: pair.value.timeFrom,
      timeTo: pair.value.timeTo,
      replacementDate: pair.value.replacementDate,
      note: note.value,
      source,
    },
  }
}

export interface SupplierDeliveryExceptionPatch {
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  replacementDate: string | null
  note: string | null
}

export interface SupplierDeliveryExceptionExisting {
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom?: string | null
  timeTo?: string | null
  replacementDate?: string | null
  note?: string | null
}

/**
 * Merge a PUT patch (`kind`/`timeFrom`/`timeTo`/`replacementDate`/`note`) over
 * the existing exception and validate the merged result. Date and supplier are
 * immutable (ignored when present).
 */
export function parseExceptionPatch(
  existing: SupplierDeliveryExceptionExisting,
  raw: unknown,
): ParseResult<SupplierDeliveryExceptionPatch> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'INVALID REQUEST' }
  }
  const body = raw as Record<string, unknown>
  const has = (key: string) => Object.prototype.hasOwnProperty.call(body, key)

  const kindRaw = has('kind') ? body.kind : existing.kind
  if (!isExceptionKind(kindRaw)) {
    return { ok: false, error: 'KIND MUST BE NO_DELIVERY, SPECIAL_DELIVERY OR CHANGED_TIME' }
  }
  const pair = validateExceptionPair({
    date: existing.date,
    kind: kindRaw,
    timeFrom: has('timeFrom') ? body.timeFrom : existing.timeFrom,
    timeTo: has('timeTo') ? body.timeTo : existing.timeTo,
    replacementDate: has('replacementDate') ? body.replacementDate : existing.replacementDate,
  })
  if (!pair.ok) return pair

  const note = parseExceptionNote(has('note') ? body.note : existing.note)
  if (!note.ok) return note

  return {
    ok: true,
    value: {
      kind: pair.value.kind,
      timeFrom: pair.value.timeFrom,
      timeTo: pair.value.timeTo,
      replacementDate: pair.value.replacementDate,
      note: note.value,
    },
  }
}

// --- overlay resolution ----------------------------------------------------

export type ResolvedDeliveryStatus = 'REGULAR' | 'SPECIAL' | 'CHANGED' | 'NO_DELIVERY' | 'MOVED_IN'

export const RESOLVED_DELIVERY_STATUS_LABELS: Record<ResolvedDeliveryStatus, string> = {
  REGULAR: 'REGULAR',
  SPECIAL: 'SPECIAL',
  CHANGED: 'CHANGED',
  NO_DELIVERY: 'NO DELIVERY',
  MOVED_IN: 'MOVED',
}

export interface DeliverySupplierLike {
  id: string
  name: string
  isActive?: boolean | null
  deliveryDays?: readonly number[] | null
  deliveryWindowFrom?: string | null
  deliveryWindowTo?: string | null
}

export interface DeliveryExceptionLike {
  id: string
  supplierId: string
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom?: string | null
  timeTo?: string | null
  replacementDate?: string | null
  note?: string | null
  source?: SupplierDeliveryExceptionSource | null
  deletedAt?: string | Date | null
}

export interface ResolvedDelivery {
  supplierId: string
  supplierName: string
  supplierActive: boolean
  status: ResolvedDeliveryStatus
  /** Exception kind behind the entry; null for a regular weekly delivery. */
  kind: SupplierDeliveryExceptionKind | null
  date: string
  timeFrom: string | null
  timeTo: string | null
  /** Set on a NO_DELIVERY entry that moves the delivery elsewhere. */
  replacementDate: string | null
  note: string | null
  source: SupplierDeliveryExceptionSource | null
  exceptionId: string | null
  /** For MOVED_IN: the suppressed source date. */
  movedFrom: string | null
}

function supplierFallbackWindow(supplier: DeliverySupplierLike): {
  timeFrom: string | null
  timeTo: string | null
} {
  const from = supplier.deliveryWindowFrom?.trim() ?? ''
  const to = supplier.deliveryWindowTo?.trim() ?? ''
  if (isValidHHmm(from) && isValidHHmm(to) && to > from) {
    return { timeFrom: from, timeTo: to }
  }
  return { timeFrom: null, timeTo: null }
}

function statusForKind(kind: SupplierDeliveryExceptionKind): ResolvedDeliveryStatus {
  if (kind === 'NO_DELIVERY') return 'NO_DELIVERY'
  if (kind === 'CHANGED_TIME') return 'CHANGED'
  return 'SPECIAL'
}

/**
 * Resolve the supplier delivery overlay for a day range.
 *
 * For each live supplier × each day a live exception on that date wins over
 * the weekly `deliveryDays` pattern:
 * - `NO_DELIVERY` suppresses the regular delivery (emits a struck NO_DELIVERY
 *   entry) and, when `replacementDate` is set, adds a MOVED_IN entry on that
 *   destination date (additive — a destination that also has a regular delivery
 *   shows both).
 * - `SPECIAL_DELIVERY` / `CHANGED_TIME` emit one delivery whose window is the
 *   exception window, falling back to the supplier's delivery window, then none.
 * - Otherwise an active supplier's weekday in `deliveryDays` emits REGULAR.
 *
 * Inactive suppliers skip the weekly pattern but their explicit exceptions
 * still show (flagged `supplierActive: false`). Soft-deleted exceptions are
 * ignored. Public holidays are never auto-suppressed here — they only appear
 * when explicitly stored as NO_DELIVERY exception rows.
 */
export function resolveSupplierDeliveries(
  suppliers: readonly DeliverySupplierLike[],
  exceptions: readonly DeliveryExceptionLike[],
  fromKey: string,
  toKey: string,
): Record<string, ResolvedDelivery[]> {
  const out: Record<string, ResolvedDelivery[]> = {}
  const days = dayKeysBetween(fromKey, toKey)
  if (days.length === 0) return out
  const daySet = new Set(days)

  const live = exceptions.filter(
    (exception) => !exception.deletedAt && isDateKey(exception.date) && isExceptionKind(exception.kind),
  )
  const bySupplierDate = new Map<string, DeliveryExceptionLike>()
  for (const exception of live) {
    bySupplierDate.set(`${exception.supplierId}|${exception.date}`, exception)
  }

  const movedInByDate = new Map<string, DeliveryExceptionLike[]>()
  for (const exception of live) {
    if (
      exception.kind === 'NO_DELIVERY' &&
      typeof exception.replacementDate === 'string' &&
      isDateKey(exception.replacementDate) &&
      daySet.has(exception.replacementDate)
    ) {
      const list = movedInByDate.get(exception.replacementDate) ?? []
      list.push(exception)
      movedInByDate.set(exception.replacementDate, list)
    }
  }

  for (const day of days) {
    const entries: ResolvedDelivery[] = []
    for (const supplier of suppliers) {
      const active = supplier.isActive !== false
      const base = {
        supplierId: supplier.id,
        supplierName: supplier.name,
        supplierActive: active,
        date: day,
      }
      const exception = bySupplierDate.get(`${supplier.id}|${day}`)
      if (exception) {
        if (exception.kind === 'NO_DELIVERY') {
          entries.push({
            ...base,
            status: 'NO_DELIVERY',
            kind: 'NO_DELIVERY',
            timeFrom: null,
            timeTo: null,
            replacementDate:
              typeof exception.replacementDate === 'string' && isDateKey(exception.replacementDate)
                ? exception.replacementDate
                : null,
            note: exception.note ?? null,
            source: exception.source ?? 'MANUAL',
            exceptionId: exception.id,
            movedFrom: null,
          })
        } else {
          const fallback = supplierFallbackWindow(supplier)
          entries.push({
            ...base,
            status: statusForKind(exception.kind),
            kind: exception.kind,
            timeFrom: exception.timeFrom ?? fallback.timeFrom,
            timeTo: exception.timeTo ?? fallback.timeTo,
            replacementDate: null,
            note: exception.note ?? null,
            source: exception.source ?? 'MANUAL',
            exceptionId: exception.id,
            movedFrom: null,
          })
        }
      } else if (active) {
        const deliveryDays = supplier.deliveryDays ?? []
        if (deliveryDays.includes(weekdayOfDayKey(day))) {
          const window = supplierFallbackWindow(supplier)
          entries.push({
            ...base,
            status: 'REGULAR',
            kind: null,
            timeFrom: window.timeFrom,
            timeTo: window.timeTo,
            replacementDate: null,
            note: null,
            source: null,
            exceptionId: null,
            movedFrom: null,
          })
        }
      }

      for (const moved of movedInByDate.get(day) ?? []) {
        if (moved.supplierId !== supplier.id) continue
        // The destination day's own NO_DELIVERY exception suppresses the move.
        if (bySupplierDate.get(`${supplier.id}|${day}`)?.kind === 'NO_DELIVERY') continue
        const window = supplierFallbackWindow(supplier)
        entries.push({
          ...base,
          status: 'MOVED_IN',
          kind: 'NO_DELIVERY',
          timeFrom: window.timeFrom,
          timeTo: window.timeTo,
          replacementDate: null,
          note: moved.note ?? null,
          source: moved.source ?? 'MANUAL',
          exceptionId: moved.id,
          movedFrom: moved.date,
        })
      }
    }
    if (entries.length > 0) out[day] = entries
  }

  return out
}

export function deliveryStatusLabel(status: ResolvedDeliveryStatus): string {
  return RESOLVED_DELIVERY_STATUS_LABELS[status] ?? status
}

/** Compact chip label: `SUPPLIER · STATUS · HH:mm–HH:mm`. */
export function describeDelivery(
  entry: Pick<ResolvedDelivery, 'supplierName' | 'status' | 'timeFrom' | 'timeTo'>,
): string {
  const parts = [entry.supplierName, deliveryStatusLabel(entry.status)]
  if (entry.timeFrom && entry.timeTo) parts.push(`${entry.timeFrom}\u2013${entry.timeTo}`)
  return parts.join(' \u00b7 ')
}

// --- public holiday suggestions --------------------------------------------

export interface PublicHolidayLike {
  date: string
  name: string
  isRegional?: boolean | null
}

export interface PublicHolidaySuggestion {
  date: string
  name: string
  isRegional: boolean
}

/**
 * Public holidays that fall on one of the supplier's delivery weekdays and do
 * not already have an exception. Holidays are never auto-applied — the caller
 * turns the chosen suggestions into explicit NO_DELIVERY rows.
 */
export function publicHolidaySuggestions(
  holidays: readonly PublicHolidayLike[],
  supplier: Pick<DeliverySupplierLike, 'deliveryDays'>,
  existing: readonly (string | { date: string })[],
): PublicHolidaySuggestion[] {
  const deliveryDays = new Set(supplier.deliveryDays ?? [])
  if (deliveryDays.size === 0) return []
  const existingDates = new Set(
    existing.map((entry) => (typeof entry === 'string' ? entry : entry.date)),
  )
  const seen = new Set<string>()
  const out: PublicHolidaySuggestion[] = []
  for (const holiday of holidays) {
    if (!isDateKey(holiday.date)) continue
    if (seen.has(holiday.date) || existingDates.has(holiday.date)) continue
    if (!deliveryDays.has(weekdayOfDayKey(holiday.date))) continue
    seen.add(holiday.date)
    out.push({ date: holiday.date, name: holiday.name, isRegional: Boolean(holiday.isRegional) })
  }
  return out.sort((a, b) => a.date.localeCompare(b.date))
}

// --- .ics candidate mapping ------------------------------------------------

export interface IcsDeliveryEvent {
  title: string
  description?: string | null
  startsAt: Date
  endsAt?: Date | null
  allDay?: boolean | null
}

export interface IcsDeliveryCandidate {
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  note: string | null
  title: string
  allDay: boolean
  /** True when this supplier already has a live exception on that date. */
  existing: boolean
}

function clockHHmm(date: Date): string {
  return `${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}`
}

/**
 * Map parsed `.ics` events to editable supplier delivery-exception candidates
 * within `[fromKey, toKey]` (inclusive):
 * - all-day events → `NO_DELIVERY` (date only; DTEND is exclusive so ignored)
 * - timed events with a same-day `HH:mm` window → `CHANGED_TIME` on one of the
 *   supplier's delivery weekdays, otherwise `SPECIAL_DELIVERY`
 * - timed events without a usable end time → `SPECIAL_DELIVERY` with no window
 * One candidate per date (first event wins); capped at 200.
 */
export function icsEventsToDeliveryCandidates(
  events: readonly IcsDeliveryEvent[],
  supplier: Pick<DeliverySupplierLike, 'deliveryDays'>,
  existing: readonly (string | { date: string })[],
  fromKey: string,
  toKey: string,
): IcsDeliveryCandidate[] {
  if (!isDateKey(fromKey) || !isDateKey(toKey) || fromKey > toKey) return []
  const deliveryDays = new Set(supplier.deliveryDays ?? [])
  const existingDates = new Set(
    existing.map((entry) => (typeof entry === 'string' ? entry : entry.date)),
  )
  const seen = new Set<string>()
  const out: IcsDeliveryCandidate[] = []

  for (const event of events) {
    if (!(event.startsAt instanceof Date) || Number.isNaN(event.startsAt.getTime())) continue
    const date = utcDateToDayKey(event.startsAt)
    if (date < fromKey || date > toKey) continue
    if (seen.has(date)) continue
    seen.add(date)

    const title = (event.title ?? '').trim() || 'UNTITLED'
    const allDay = Boolean(event.allDay)
    const onDeliveryDay = deliveryDays.has(weekdayOfDayKey(date))
    let kind: SupplierDeliveryExceptionKind
    let timeFrom: string | null = null
    let timeTo: string | null = null
    if (allDay) {
      kind = 'NO_DELIVERY'
    } else {
      const startClock = clockHHmm(event.startsAt)
      const endsAt =
        event.endsAt instanceof Date && !Number.isNaN(event.endsAt.getTime()) ? event.endsAt : null
      if (endsAt && utcDateToDayKey(endsAt) === date && clockHHmm(endsAt) > startClock) {
        timeFrom = startClock
        timeTo = clockHHmm(endsAt)
        kind = onDeliveryDay ? 'CHANGED_TIME' : 'SPECIAL_DELIVERY'
      } else {
        kind = 'SPECIAL_DELIVERY'
      }
    }

    const note = title.length > SUPPLIER_DELIVERY_NOTE_MAX ? title.slice(0, SUPPLIER_DELIVERY_NOTE_MAX).trim() : title
    out.push({
      date,
      kind,
      timeFrom,
      timeTo,
      note: note || null,
      title,
      allDay,
      existing: existingDates.has(date),
    })
  }

  return out
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, SUPPLIER_DELIVERY_ICS_MAX_CANDIDATES)
}
