// Duty manager change notices (#418 Phase 1) — pure rules shared by the admin
// register panel, the manager-change routes and the dashboard ATTENTION line.
// Prisma-free on purpose: the panel is a client component and importing the
// server half would drag the pg driver into the browser bundle.
//
// A management change is recorded against a licensed venue (Sale and Supply of
// Alcohol Act 2012 s.231): new certificate holder, temporary manager (s.229),
// acting manager (s.230) or termination/cancellation of appointment. The form
// must be forwarded within TWO WORKING DAYS of the appointment/termination to
// the DLC (council) and NZ Police. These helpers validate the record, derive
// the deadline/outstanding notifications, build the copyable email and derive
// each person's current duty-manager state from the event history. Nothing is
// sent automatically and nothing here verifies legal compliance.

import { formatDateDMY } from './date-nav'
import { isLicenceDay, licenceDayKey } from './licences'

export const MANAGER_CHANGE_WORKING_DAYS = 2
export const MANAGER_CHANGE_NAME_MAX = 160
export const MANAGER_CHANGE_REASON_MAX = 500
export const MANAGER_CHANGE_CERTIFICATE_MAX = 60
export const MANAGER_CHANGE_ADDRESS_MAX = 300
export const MANAGER_CHANGE_NOTES_MAX = 1000
export const MANAGER_CHANGE_METHOD_MAX = 80
export const MANAGER_CHANGE_REFERENCE_MAX = 120

/** Default recipients from the council form footer; overridable in Settings. */
export const DEFAULT_DLC_NOTIFICATION_EMAIL = 'managernotifications@aucklandcouncil.govt.nz'
export const DEFAULT_POLICE_NOTIFICATION_EMAIL = 'TMAlcoholAdmin@police.govt.nz'

export type ManagerChangeKind =
  | 'NEW_CERTIFICATE_HOLDER'
  | 'TEMPORARY_MANAGER'
  | 'ACTING_MANAGER'
  | 'TERMINATION'

export type ManagerChangeRecipient = 'DLC' | 'POLICE'
export type ManagerChangeNotifyTarget = ManagerChangeRecipient | 'BOTH'

export const MANAGER_CHANGE_KINDS: { key: ManagerChangeKind; label: string }[] = [
  { key: 'NEW_CERTIFICATE_HOLDER', label: 'NEW CERTIFICATE HOLDER MANAGER' },
  { key: 'TEMPORARY_MANAGER', label: 'TEMPORARY MANAGER (s.229)' },
  { key: 'ACTING_MANAGER', label: 'ACTING MANAGER (s.230)' },
  { key: 'TERMINATION', label: 'TERMINATION / CANCELLATION' },
]

export const MANAGER_CHANGE_RECIPIENTS: ManagerChangeRecipient[] = ['DLC', 'POLICE']

export function isManagerChangeKind(value: unknown): value is ManagerChangeKind {
  return typeof value === 'string' && MANAGER_CHANGE_KINDS.some((k) => k.key === value)
}

export function isManagerChangeRecipient(value: unknown): value is ManagerChangeRecipient {
  return value === 'DLC' || value === 'POLICE'
}

export function isManagerChangeNotifyTarget(value: unknown): value is ManagerChangeNotifyTarget {
  return value === 'DLC' || value === 'POLICE' || value === 'BOTH'
}

export function managerChangeKindLabel(kind: ManagerChangeKind | string | null | undefined): string {
  return MANAGER_CHANGE_KINDS.find((k) => k.key === kind)?.label ?? 'MANAGEMENT CHANGE'
}

/** s.229 / s.230 changes run for a fixed period (end date required). */
export function managerChangeRequiresEffectiveTo(kind: ManagerChangeKind): boolean {
  return kind === 'TEMPORARY_MANAGER' || kind === 'ACTING_MANAGER'
}

/** s.229 / s.230 changes must name who the manager is replacing. */
export function managerChangeRequiresReplacement(kind: ManagerChangeKind): boolean {
  return kind === 'TEMPORARY_MANAGER' || kind === 'ACTING_MANAGER'
}

// ── Input validation ───────────────────────────────────────────────────────

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function optionalText(value: unknown, max: number): string | null {
  const clean = text(value)
  return clean ? clean.slice(0, max) : null
}

export interface ManagerChangeInput {
  kind?: unknown
  staffId?: unknown
  effectiveFrom?: unknown
  effectiveTo?: unknown
  replacedStaffId?: unknown
  replacesName?: unknown
  reason?: unknown
  licenceId?: unknown
  certificateNumber?: unknown
  certificateExpiry?: unknown
  dateOfBirth?: unknown
  residentialAddress?: unknown
  notes?: unknown
}

export interface ManagerChangeValues {
  kind: ManagerChangeKind
  staffId: string
  /** YYYY-MM-DD */
  effectiveFrom: string
  /** YYYY-MM-DD or null (required only for temporary/acting changes). */
  effectiveTo: string | null
  replacedStaffId: string | null
  replacesName: string | null
  reason: string | null
  licenceId: string | null
  /** Preserved exactly as typed (never uppercased). */
  certificateNumber: string | null
  /** YYYY-MM-DD or null */
  certificateExpiry: string | null
  /** YYYY-MM-DD or null — server-only */
  dateOfBirth: string | null
  residentialAddress: string | null
  notes: string | null
}

export type ManagerChangeValidation =
  | { ok: true; value: ManagerChangeValues }
  | { ok: false; error: string }

/**
 * Validate + normalise a duty manager change. Per the council form sections:
 *  - NEW_CERTIFICATE_HOLDER / TERMINATION need the staff member + effectiveFrom;
 *  - TEMPORARY_MANAGER / ACTING_MANAGER also need effectiveTo, who they are
 *    replacing and a reason;
 * every provided date must be a real calendar day and effectiveTo >= effectiveFrom.
 */
export function normaliseManagerChangeInput(input: ManagerChangeInput): ManagerChangeValidation {
  const rawKind = text(input.kind).toUpperCase()
  if (!isManagerChangeKind(rawKind)) return { ok: false, error: 'CHOOSE THE TYPE OF CHANGE' }
  const kind = rawKind

  const staffId = text(input.staffId)
  if (!staffId) return { ok: false, error: 'CHOOSE A STAFF MEMBER' }

  const effectiveFrom = text(input.effectiveFrom)
  if (!effectiveFrom) return { ok: false, error: 'CHOOSE AN EFFECTIVE DATE' }
  if (!isLicenceDay(effectiveFrom)) {
    return { ok: false, error: 'THE EFFECTIVE FROM DATE IS NOT A VALID DATE' }
  }

  const effectiveToRaw = text(input.effectiveTo)
  if (effectiveToRaw && !isLicenceDay(effectiveToRaw)) {
    return { ok: false, error: 'THE EFFECTIVE TO DATE IS NOT A VALID DATE' }
  }
  const needsEnd = managerChangeRequiresEffectiveTo(kind)
  if (needsEnd && !effectiveToRaw) {
    return { ok: false, error: 'CHOOSE AN EFFECTIVE TO DATE FOR THIS CHANGE' }
  }
  if (effectiveToRaw && effectiveToRaw < effectiveFrom) {
    return { ok: false, error: 'THE EFFECTIVE TO DATE CANNOT BE BEFORE THE EFFECTIVE FROM DATE' }
  }
  // Only temporary/acting changes have a period; other sections are single-date.
  const effectiveTo = needsEnd ? effectiveToRaw : null

  const replacedStaffId = optionalText(input.replacedStaffId, 80)
  const replacesName = optionalText(input.replacesName, MANAGER_CHANGE_NAME_MAX)
  if (managerChangeRequiresReplacement(kind) && !replacedStaffId && !replacesName) {
    return { ok: false, error: 'RECORD WHO THIS MANAGER IS REPLACING' }
  }

  const reason = optionalText(input.reason, MANAGER_CHANGE_REASON_MAX)
  if (managerChangeRequiresReplacement(kind) && !reason) {
    return { ok: false, error: 'GIVE A REASON FOR THIS CHANGE' }
  }

  const certificateNumber = optionalText(input.certificateNumber, MANAGER_CHANGE_CERTIFICATE_MAX)
  const certExpiryRaw = text(input.certificateExpiry)
  if (certExpiryRaw && !isLicenceDay(certExpiryRaw)) {
    return { ok: false, error: 'THE CERTIFICATE EXPIRY IS NOT A VALID DATE' }
  }

  const dobRaw = text(input.dateOfBirth)
  if (dobRaw && !isLicenceDay(dobRaw)) {
    return { ok: false, error: 'THE DATE OF BIRTH IS NOT A VALID DATE' }
  }

  return {
    ok: true,
    value: {
      kind,
      staffId,
      effectiveFrom,
      effectiveTo,
      replacedStaffId,
      replacesName,
      reason,
      licenceId: optionalText(input.licenceId, 80),
      certificateNumber,
      certificateExpiry: certExpiryRaw || null,
      dateOfBirth: dobRaw || null,
      residentialAddress: optionalText(input.residentialAddress, MANAGER_CHANGE_ADDRESS_MAX),
      notes: optionalText(input.notes, MANAGER_CHANGE_NOTES_MAX),
    },
  }
}

// ── Sensitive-field redaction ──────────────────────────────────────────────

export const MANAGER_CHANGE_SENSITIVE_KEYS = ['dateOfBirth', 'residentialAddress'] as const

/**
 * Return a copy with the server-only sensitive fields removed. List payloads
 * must use this (omit the keys entirely, not just null them) so a DOB or
 * residential address can never leak to a browser or a log line.
 */
export function redactManagerChange<T extends object>(
  row: T,
): Omit<T, 'dateOfBirth' | 'residentialAddress'> {
  const copy = { ...row } as Record<string, unknown>
  delete copy.dateOfBirth
  delete copy.residentialAddress
  return copy as Omit<T, 'dateOfBirth' | 'residentialAddress'>
}

// ── Notification state ─────────────────────────────────────────────────────

export interface ManagerChangeNotificationLike {
  recipient: ManagerChangeRecipient
  notifiedAt?: string | Date | null
  deletedAt?: string | Date | null
}

/** The recipients that have a live, notified row. */
export function notifiedRecipients(
  notifications: readonly ManagerChangeNotificationLike[],
): Set<ManagerChangeRecipient> {
  const notified = new Set<ManagerChangeRecipient>()
  for (const row of notifications) {
    if (row.deletedAt) continue
    if (row.notifiedAt) notified.add(row.recipient)
  }
  return notified
}

/** DLC / POLICE recipients still awaiting a notification (stable order). */
export function outstandingRecipients(
  notifications: readonly ManagerChangeNotificationLike[],
): ManagerChangeRecipient[] {
  const notified = notifiedRecipients(notifications)
  return MANAGER_CHANGE_RECIPIENTS.filter((recipient) => !notified.has(recipient))
}

// ── Working-day deadline ───────────────────────────────────────────────────

function holidayKeySet(holidays: Iterable<string> | null | undefined): Set<string> {
  const keys = new Set<string>()
  if (!holidays) return keys
  for (const value of holidays) {
    if (typeof value !== 'string') continue
    const key = value.slice(0, 10)
    if (isLicenceDay(key)) keys.add(key)
  }
  return keys
}

function isWorkingDay(key: string, holidays: Set<string>): boolean {
  if (holidays.has(key)) return false
  const dow = new Date(`${key}T00:00:00.000Z`).getUTCDay()
  return dow !== 0 && dow !== 6
}

/**
 * Add `workingDays` Monday–Friday working days to a YYYY-MM-DD day key,
 * skipping dates in `holidays` (national + venue PublicHoliday keys). The
 * starting day never counts; the walk uses UTC calendar arithmetic so it is
 * unaffected by DST. Returns null for an invalid start key.
 */
export function addWorkingDays(
  fromKey: string,
  workingDays: number,
  holidays?: Iterable<string> | null,
): string | null {
  if (!isLicenceDay(fromKey)) return null
  const count = Math.max(0, Math.trunc(workingDays))
  if (count === 0) return fromKey
  const skip = holidayKeySet(holidays)
  const cursor = new Date(`${fromKey}T00:00:00.000Z`)
  let added = 0
  // Guard against a pathological holiday list covering every weekday forever.
  let steps = 0
  while (added < count && steps < 3660) {
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    steps += 1
    const key = cursor.toISOString().slice(0, 10)
    if (isWorkingDay(key, skip)) added += 1
  }
  return cursor.toISOString().slice(0, 10)
}

export type NotificationDeadlineStatus = 'MET' | 'DUE' | 'OVERDUE'

export interface NotificationDeadline {
  deadline: string | null
  status: NotificationDeadlineStatus
  label: string
  overdue: boolean
}

/**
 * The s.231 deadline: the notice must be forwarded within two working days of
 * the appointment/termination, so the anchor is `effectiveFrom`. When every
 * recipient has been notified the deadline is MET and no warning is shown.
 */
export function notificationDeadline(input: {
  effectiveFrom: string | Date | null | undefined
  today: string
  holidays?: Iterable<string> | null
  outstanding: boolean
  workingDays?: number
}): NotificationDeadline {
  const start = licenceDayKey(input.effectiveFrom)
  const deadline = start
    ? addWorkingDays(start, input.workingDays ?? MANAGER_CHANGE_WORKING_DAYS, input.holidays)
    : null
  if (!input.outstanding) {
    return { deadline, status: 'MET', label: 'NOTIFICATIONS MET', overdue: false }
  }
  if (!deadline) {
    return { deadline: null, status: 'DUE', label: 'SET AN EFFECTIVE DATE', overdue: false }
  }
  const today = isLicenceDay(input.today) ? input.today : ''
  if (today && today > deadline) {
    return {
      deadline,
      status: 'OVERDUE',
      label: `OVERDUE — DUE ${formatDateDMY(deadline)}`,
      overdue: true,
    }
  }
  return { deadline, status: 'DUE', label: `DUE ${formatDateDMY(deadline)}`, overdue: false }
}

// ── Calendar lane projection (#438) ────────────────────────────────────────

export type ManagerChangeCalendarPhase = 'EFFECTIVE' | 'DEADLINE'

export interface ManagerChangeCalendarEntry {
  id: string
  staffName: string
  kind: ManagerChangeKind
  phase: ManagerChangeCalendarPhase
  effectiveFrom: string
  effectiveTo: string | null
  deadline: string | null
  deadlineStatus: NotificationDeadlineStatus
  outstanding: ManagerChangeRecipient[]
}

/** Structural input for the pure calendar projection (the server row satisfies it). */
export interface ManagerChangeCalendarRowLike {
  id: string
  staffName?: string | null
  kind: ManagerChangeKind
  effectiveFrom: string | Date | null | undefined
  effectiveTo?: string | Date | null
  deadline?: string | Date | null
  deadlineStatus: NotificationDeadlineStatus
  outstanding: readonly ManagerChangeRecipient[]
}

function managerChangeSpansEffectiveDays(kind: ManagerChangeKind): boolean {
  return kind === 'TEMPORARY_MANAGER' || kind === 'ACTING_MANAGER'
}

/** Inclusive YYYY-MM-DD keys from `start` to `end` (UTC calendar arithmetic). */
function dayKeysInRange(start: string, end: string): string[] {
  const keys: string[] = []
  const cursor = new Date(`${start}T00:00:00.000Z`)
  const stop = new Date(`${end}T00:00:00.000Z`)
  let guard = 0
  while (cursor.getTime() <= stop.getTime() && guard < 4000) {
    keys.push(cursor.toISOString().slice(0, 10))
    cursor.setUTCDate(cursor.getUTCDate() + 1)
    guard += 1
  }
  return keys
}

function compareCalendarEntries(a: ManagerChangeCalendarEntry, b: ManagerChangeCalendarEntry): number {
  if (a.phase !== b.phase) return a.phase === 'EFFECTIVE' ? -1 : 1
  if (a.staffName !== b.staffName) return a.staffName < b.staffName ? -1 : 1
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

/**
 * Project duty manager change rows onto calendar day keys inside the visible
 * window. Each row already carries its computed `deadline` / `deadlineStatus`
 * (from `notificationDeadline`); this helper does no deadline recalculation and
 * writes nothing.
 *
 *  - EFFECTIVE appears on `effectiveFrom` for a new certificate holder or a
 *    termination, and on every covered day (clipped to the window) for a
 *    temporary/acting manager period (a missing/invalid `effectiveTo` falls
 *    back to the single `effectiveFrom` day).
 *  - DEADLINE appears on the computed deadline day only while notifications are
 *    outstanding (`outstanding.length > 0`) and the status is not MET.
 *  - Days outside `[firstKey, lastKey]` and invalid day keys are skipped.
 *  - Entries sort EFFECTIVE before DEADLINE, then staffName, then id.
 */
export function managerChangeCalendarEntries(
  rows: readonly ManagerChangeCalendarRowLike[],
  window: { firstKey: string; lastKey: string },
): Record<string, ManagerChangeCalendarEntry[]> {
  const { firstKey, lastKey } = window
  if (!isLicenceDay(firstKey) || !isLicenceDay(lastKey) || firstKey > lastKey) return {}

  const byDay: Record<string, ManagerChangeCalendarEntry[]> = {}
  const push = (dayKey: string, entry: ManagerChangeCalendarEntry) => {
    if (dayKey < firstKey || dayKey > lastKey) return
    if (!byDay[dayKey]) byDay[dayKey] = []
    byDay[dayKey].push(entry)
  }

  for (const row of rows) {
    const effectiveFrom = licenceDayKey(row.effectiveFrom)
    if (!effectiveFrom) continue
    const effectiveTo = licenceDayKey(row.effectiveTo)
    const deadline = licenceDayKey(row.deadline)
    const staffName =
      typeof row.staffName === 'string' && row.staffName.trim() ? row.staffName : 'STAFF REMOVED'
    const outstanding = Array.isArray(row.outstanding)
      ? row.outstanding.filter(isManagerChangeRecipient)
      : []
    const spans = managerChangeSpansEffectiveDays(row.kind)
    const spanTo = effectiveTo && effectiveTo >= effectiveFrom ? effectiveTo : null
    const base = {
      id: row.id,
      staffName,
      kind: row.kind,
      effectiveFrom,
      effectiveTo: spans ? spanTo : effectiveTo,
      deadline,
      deadlineStatus: row.deadlineStatus,
      outstanding,
    }

    if (spans) {
      const spanEnd = spanTo ?? effectiveFrom
      const clippedStart = effectiveFrom < firstKey ? firstKey : effectiveFrom
      const clippedEnd = spanEnd > lastKey ? lastKey : spanEnd
      if (clippedStart <= clippedEnd) {
        for (const dayKey of dayKeysInRange(clippedStart, clippedEnd)) {
          push(dayKey, { ...base, phase: 'EFFECTIVE' })
        }
      }
    } else {
      push(effectiveFrom, { ...base, phase: 'EFFECTIVE' })
    }

    if (outstanding.length > 0 && row.deadlineStatus !== 'MET' && deadline) {
      push(deadline, { ...base, phase: 'DEADLINE' })
    }
  }

  for (const key of Object.keys(byDay)) {
    byDay[key].sort(compareCalendarEntries)
  }
  return byDay
}

// ── Email template (copy / mailto only — never sent automatically) ─────────

export interface ManagerChangeEmailChange {
  kind: ManagerChangeKind
  staffName?: string | null
  effectiveFrom?: string | null
  effectiveTo?: string | null
  replacedStaffName?: string | null
  replacesName?: string | null
  reason?: string | null
  certificateNumber?: string | null
  certificateExpiry?: string | null
}

export interface ManagerChangeEmailVenue {
  name?: string | null
  address?: string | null
}

export interface ManagerChangeEmails {
  dlc?: string | null
  police?: string | null
}

export interface ManagerChangeEmail {
  to: string
  subject: string
  body: string
  mailto: string
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function displayDay(value: unknown): string | null {
  const key = licenceDayKey(typeof value === 'string' || value instanceof Date ? value : null)
  return key ? formatDateDMY(key) : cleanText(value)
}

/** Venue-configured recipient address, falling back to the form footer default. */
export function resolveManagerChangeRecipient(
  recipient: ManagerChangeRecipient,
  emails: ManagerChangeEmails | null | undefined,
): string {
  if (recipient === 'DLC') {
    return cleanText(emails?.dlc) ?? DEFAULT_DLC_NOTIFICATION_EMAIL
  }
  return cleanText(emails?.police) ?? DEFAULT_POLICE_NOTIFICATION_EMAIL
}

function recipientHeading(recipient: ManagerChangeRecipient): string {
  return recipient === 'DLC'
    ? 'DISTRICT LICENSING COMMITTEE (DLC)'
    : 'NEW ZEALAND POLICE (ALCOHOL LICENSING)'
}

/**
 * Build the copyable DLC / police notice email. The input deliberately has no
 * date-of-birth or residential-address fields, so those sensitive values can
 * never leak into an email body. Missing change fields are omitted.
 */
export function buildManagerChangeEmail(input: {
  recipient: ManagerChangeRecipient
  change: ManagerChangeEmailChange
  venue: ManagerChangeEmailVenue
  emails?: ManagerChangeEmails | null
}): ManagerChangeEmail {
  const change = input.change
  const manager = cleanText(change.staffName)
  const kindLabel = managerChangeKindLabel(change.kind)
  const from = displayDay(change.effectiveFrom)
  const to = displayDay(change.effectiveTo)
  const replacing = cleanText(change.replacedStaffName) ?? cleanText(change.replacesName)
  const reason = cleanText(change.reason)
  const certNumber = cleanText(change.certificateNumber)
  const certExpiry = displayDay(change.certificateExpiry)
  const venueName = cleanText(input.venue.name)
  const venueAddress = cleanText(input.venue.address)
  const toAddress = resolveManagerChangeRecipient(input.recipient, input.emails)

  const subject = `${input.recipient === 'DLC' ? 'DLC' : 'POLICE'} notice of management change: ${
    manager ? `${manager} — ` : ''
  }${kindLabel}`

  const details: string[] = []
  details.push(`Change: ${kindLabel}`)
  if (manager) details.push(`Manager: ${manager}`)
  if (from) details.push(`Effective from: ${from}`)
  if (to) details.push(`Effective to: ${to}`)
  if (replacing) details.push(`Replacing: ${replacing}`)
  if (reason) details.push(`Reason: ${reason}`)
  if (certNumber) details.push(`Certificate number: ${certNumber}`)
  if (certExpiry) details.push(`Certificate expiry: ${certExpiry}`)
  if (venueName) details.push(`Venue: ${venueName}`)
  if (venueAddress) details.push(`Address: ${venueAddress}`)

  const body = [
    `To: ${recipientHeading(input.recipient)}`,
    '',
    'Please find the details of the following notice of management change (Sale and Supply of Alcohol Act 2012, s.231).',
    '',
    ...details,
    '',
    'Attach the completed Notice of Management Change (council form) to this email before sending.',
    '',
    'Please forward/process this notice within two working days of the appointment or termination.',
    '',
    'Regards,',
    ...(venueName ? [venueName] : []),
  ].join('\n')

  const mailto = `mailto:${toAddress}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`

  return { to: toAddress, subject, body, mailto }
}

// ── Current duty-manager state derivation ──────────────────────────────────

export interface DutyManagerChangeLike {
  id: string
  staffId: string
  staffName?: string | null
  kind: ManagerChangeKind
  effectiveFrom: string | Date | null | undefined
  effectiveTo?: string | Date | null
  certificateNumber?: string | null
  certificateExpiry?: string | Date | null
  createdAt?: string | Date | null
}

export type DutyManagerStateStatus =
  | 'CURRENT'
  | 'TEMPORARY'
  | 'ACTING'
  | 'UPCOMING'
  | 'ENDED'
  | 'TERMINATED'

export interface DutyManagerState {
  staffId: string
  staffName: string
  status: DutyManagerStateStatus
  kind: ManagerChangeKind
  effectiveFrom: string | null
  effectiveTo: string | null
  terminatedOn: string | null
  /** True while the person still holds (or is about to start) the appointment. */
  stillEmployed: boolean
  latestChangeId: string
  certificateNumber: string | null
  certificateExpiry: string | null
}

function isoStamp(value: string | Date | null | undefined): string {
  if (!value) return ''
  if (value instanceof Date) return value.toISOString()
  return value
}

function isAppointmentKind(kind: ManagerChangeKind): boolean {
  return kind !== 'TERMINATION'
}

function appointmentStatus(kind: ManagerChangeKind): DutyManagerStateStatus {
  switch (kind) {
    case 'NEW_CERTIFICATE_HOLDER':
      return 'CURRENT'
    case 'TEMPORARY_MANAGER':
      return 'TEMPORARY'
    case 'ACTING_MANAGER':
      return 'ACTING'
    default:
      return 'CURRENT'
  }
}

interface NormalisedChange {
  source: DutyManagerChangeLike
  from: string
  to: string | null
  certExpiry: string | null
  createdAt: string
}

/**
 * "Still employed as duty manager" is derived from the change events, never a
 * Staff flag: the latest live TERMINATION closes the appointment, while a
 * later appointment reopens it. Temporary/acting periods whose effectiveTo has
 * passed read ENDED. Events dated after `today` only surface as UPCOMING when
 * no earlier event exists. Staff are returned in name order.
 */
export function deriveDutyManagerStates(
  changes: readonly DutyManagerChangeLike[],
  today: string,
): DutyManagerState[] {
  const todayKey = isLicenceDay(today) ? today : ''
  const byStaff = new Map<string, NormalisedChange[]>()
  for (const change of changes) {
    const from = licenceDayKey(change.effectiveFrom)
    if (!from) continue
    const list = byStaff.get(change.staffId) ?? []
    list.push({
      source: change,
      from,
      to: licenceDayKey(change.effectiveTo),
      certExpiry: licenceDayKey(change.certificateExpiry),
      createdAt: isoStamp(change.createdAt),
    })
    byStaff.set(change.staffId, list)
  }

  const states: DutyManagerState[] = []
  for (const [staffId, rows] of byStaff) {
    const ordered = [...rows].sort((a, b) => {
      if (a.from !== b.from) return a.from < b.from ? -1 : 1
      if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
      return a.source.id.localeCompare(b.source.id)
    })
    const staffName =
      [...ordered].reverse().map((r) => r.source.staffName).find((name) => !!name) ?? 'STAFF REMOVED'

    const past = todayKey ? ordered.filter((r) => r.from <= todayKey) : ordered
    const future = todayKey ? ordered.filter((r) => r.from > todayKey) : []

    let appointment: NormalisedChange | null = null
    let termination: NormalisedChange | null = null
    for (const row of past) {
      if (row.source.kind === 'TERMINATION') {
        termination = row
        appointment = null
      } else {
        appointment = row
        termination = null
      }
    }

    if (termination && !appointment) {
      states.push({
        staffId,
        staffName,
        status: 'TERMINATED',
        kind: 'TERMINATION',
        effectiveFrom: termination.from,
        effectiveTo: null,
        terminatedOn: termination.from,
        stillEmployed: false,
        latestChangeId: termination.source.id,
        certificateNumber: termination.source.certificateNumber ?? null,
        certificateExpiry: termination.certExpiry,
      })
      continue
    }

    if (appointment) {
      const ended =
        managerChangeRequiresEffectiveTo(appointment.source.kind) &&
        appointment.to !== null &&
        todayKey !== '' &&
        appointment.to < todayKey
      states.push({
        staffId,
        staffName,
        status: ended ? 'ENDED' : appointmentStatus(appointment.source.kind),
        kind: appointment.source.kind,
        effectiveFrom: appointment.from,
        effectiveTo: appointment.to,
        terminatedOn: null,
        stillEmployed: !ended,
        latestChangeId: appointment.source.id,
        certificateNumber: appointment.source.certificateNumber ?? null,
        certificateExpiry: appointment.certExpiry,
      })
      continue
    }

    const next = future[0]
    if (!next) continue
    const upcomingAppointment = isAppointmentKind(next.source.kind)
    states.push({
      staffId,
      staffName,
      status: upcomingAppointment ? 'UPCOMING' : 'TERMINATED',
      kind: next.source.kind,
      effectiveFrom: next.from,
      effectiveTo: next.to,
      terminatedOn: upcomingAppointment ? null : next.from,
      stillEmployed: upcomingAppointment,
      latestChangeId: next.source.id,
      certificateNumber: next.source.certificateNumber ?? null,
      certificateExpiry: next.certExpiry,
    })
  }

  return states.sort((a, b) => a.staffName.localeCompare(b.staffName) || a.staffId.localeCompare(b.staffId))
}

export function dutyManagerStateLabel(status: DutyManagerStateStatus): string {
  switch (status) {
    case 'CURRENT':
      return 'CURRENT — CERTIFICATE HOLDER'
    case 'TEMPORARY':
      return 'TEMPORARY MANAGER'
    case 'ACTING':
      return 'ACTING MANAGER'
    case 'UPCOMING':
      return 'STARTING SOON'
    case 'ENDED':
      return 'PERIOD ENDED'
    default:
      return 'TERMINATED'
  }
}
