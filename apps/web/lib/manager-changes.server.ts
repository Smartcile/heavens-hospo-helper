// Server half of the duty manager change notices (#418 Phase 1) — Prisma only,
// never imported by a client component. One brain shared by the change routes
// and the dashboard ATTENTION summary.
//
// Venue scoping: a change is recorded at (and visible only to) its venue —
// cross-venue ids simply 404, never leak. MANAGER venue locking happens in the
// routes via resolveScopedVenueId. Staff must currently work at the venue
// (`staffWorksAtVenue`, the same shared-staff resolver the licence register uses).
//
// Sensitive fields (`dateOfBirth`, `residentialAddress`) are stored for the
// council notice form but never returned by list reads; only the edit-gated
// detail read (`includeSensitive: true`) returns them for editing.

import { prisma, type Prisma } from '@hospo-ops/db'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { formatDateDMY } from '@/lib/date-nav'
import { licenceDayKey } from './licences'
import {
  MANAGER_CHANGE_METHOD_MAX,
  MANAGER_CHANGE_NOTES_MAX,
  MANAGER_CHANGE_REFERENCE_MAX,
  isManagerChangeNotifyTarget,
  managerChangeCalendarEntries,
  normaliseManagerChangeInput,
  notificationDeadline,
  outstandingRecipients,
  type ManagerChangeCalendarEntry,
  type ManagerChangeInput,
  type ManagerChangeKind,
  type ManagerChangeNotificationLike,
  type ManagerChangeNotifyTarget,
  type ManagerChangeRecipient,
  type NotificationDeadlineStatus,
} from './manager-changes'

export type ManagerChangeFailure = { ok: false; status: number; error: string }

// ── Shapes ─────────────────────────────────────────────────────────────────

export interface ManagerChangeNotificationRow {
  recipient: ManagerChangeRecipient
  notifiedAt: string | null
  notifiedByName: string | null
  method: string | null
  reference: string | null
  note: string | null
}

export interface ManagerChangeRow {
  id: string
  venueId: string
  staffId: string
  staffName: string
  staffActive: boolean
  kind: ManagerChangeKind
  /** YYYY-MM-DD */
  effectiveFrom: string
  /** YYYY-MM-DD or null */
  effectiveTo: string | null
  replacedStaffId: string | null
  replacedStaffName: string | null
  replacesName: string | null
  reason: string | null
  licenceId: string | null
  certificateNumber: string | null
  /** YYYY-MM-DD or null */
  certificateExpiry: string | null
  notes: string | null
  recordedByName: string | null
  createdAt: string
  notifications: ManagerChangeNotificationRow[]
  /** Recipients still awaiting notification (stable DLC, POLICE order). */
  outstanding: ManagerChangeRecipient[]
  deadline: string | null
  deadlineStatus: NotificationDeadlineStatus
  deadlineLabel: string
}

/** Edit-gated detail shape — the ONLY shape allowed to carry sensitive fields. */
export interface ManagerChangeDetail extends ManagerChangeRow {
  dateOfBirth: string | null
  residentialAddress: string | null
}

export interface ManagerChangeStaffOption {
  id: string
  name: string
}

export interface ManagerChangeLicenceOption {
  id: string
  staffId: string
  label: string
}

const managerChangeInclude = {
  staff: { select: { firstName: true, lastName: true, isActive: true, deletedAt: true } },
  replacedStaff: { select: { firstName: true, lastName: true } },
  recordedBy: { select: { firstName: true, lastName: true } },
  notifications: {
    where: { deletedAt: null },
    select: {
      id: true,
      recipient: true,
      notifiedAt: true,
      notifiedById: true,
      method: true,
      reference: true,
      note: true,
      notifiedBy: { select: { firstName: true, lastName: true } },
    },
  },
} as const

type ManagerChangeWithRelations = Prisma.DutyManagerChangeGetPayload<{
  include: typeof managerChangeInclude
}>

const personName = (
  person: { firstName: string; lastName: string } | null | undefined,
): string | null => (person ? `${person.firstName} ${person.lastName}`.trim() : null)

/** Stored `@db.Date` values are UTC midnights — build/parse as day keys. */
function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

// ── Venue clock + public holidays ──────────────────────────────────────────

/** The venue-local today key for a venue (falls back to the default zone). */
export async function managerChangeTodayForVenue(venueId: string): Promise<string> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  return formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland'))
}

/** National + venue PublicHoliday day keys (skipped by the working-day clock). */
export async function venueHolidayKeys(venueId: string): Promise<string[]> {
  const rows = await prisma.publicHoliday.findMany({
    where: { deletedAt: null, OR: [{ venueId: null }, { venueId }] },
    select: { date: true },
    take: 500,
  })
  const keys: string[] = []
  for (const row of rows) {
    const key = licenceDayKey(row.date)
    if (key) keys.push(key)
  }
  return keys
}

// ── Row shaping ────────────────────────────────────────────────────────────

function toNotificationRows(row: ManagerChangeWithRelations): ManagerChangeNotificationRow[] {
  const order: Record<ManagerChangeRecipient, number> = { DLC: 0, POLICE: 1 }
  return row.notifications
    .slice()
    .sort((a, b) => order[a.recipient as ManagerChangeRecipient] - order[b.recipient as ManagerChangeRecipient])
    .map((notification) => ({
      recipient: notification.recipient as ManagerChangeRecipient,
      notifiedAt: notification.notifiedAt?.toISOString() ?? null,
      notifiedByName: personName(notification.notifiedBy),
      method: notification.method,
      reference: notification.reference,
      note: notification.note,
    }))
}

/** List-safe row: sensitive fields are never present on this object. */
export function toManagerChangeRow(
  row: ManagerChangeWithRelations,
  today: string,
  holidays: readonly string[],
): ManagerChangeRow {
  const effectiveFrom = licenceDayKey(row.effectiveFrom) ?? ''
  const notifications = toNotificationRows(row)
  const outstanding = outstandingRecipients(row.notifications as ManagerChangeNotificationLike[])
  const deadline = notificationDeadline({
    effectiveFrom,
    today,
    holidays,
    outstanding: outstanding.length > 0,
  })
  return {
    id: row.id,
    venueId: row.venueId,
    staffId: row.staffId,
    staffName: personName(row.staff) ?? 'STAFF REMOVED',
    staffActive: !!row.staff && !row.staff.deletedAt && row.staff.isActive,
    kind: row.kind as ManagerChangeKind,
    effectiveFrom,
    effectiveTo: licenceDayKey(row.effectiveTo),
    replacedStaffId: row.replacedStaffId,
    replacedStaffName: personName(row.replacedStaff),
    replacesName: row.replacesName,
    reason: row.reason,
    licenceId: row.licenceId,
    certificateNumber: row.certificateNumber,
    certificateExpiry: licenceDayKey(row.certificateExpiry),
    notes: row.notes,
    recordedByName: personName(row.recordedBy),
    createdAt: row.createdAt.toISOString(),
    notifications,
    outstanding,
    deadline: deadline.deadline,
    deadlineStatus: deadline.status,
    deadlineLabel: deadline.label,
  }
}

/** Detail shape (edit-gated route only): adds the server-only sensitive fields. */
export function toManagerChangeDetail(
  row: ManagerChangeWithRelations,
  today: string,
  holidays: readonly string[],
): ManagerChangeDetail {
  return {
    ...toManagerChangeRow(row, today, holidays),
    dateOfBirth: licenceDayKey(row.dateOfBirth),
    residentialAddress: row.residentialAddress,
  }
}

// ── Staff + reference validation ───────────────────────────────────────────

async function staffWorksAtVenue(staffId: string, venueId: string): Promise<boolean> {
  const sourceVenueIds = await staffShareSourceVenueIds()
  const found = await prisma.staff.findFirst({
    where: {
      id: staffId,
      deletedAt: null,
      ...operationalStaffWhere(),
      ...staffVenueAccessWhere([venueId], sourceVenueIds),
    },
    select: { id: true },
  })
  return !!found
}

async function validateReferences(
  values: { staffId: string; replacedStaffId: string | null; licenceId: string | null },
  venueId: string,
): Promise<ManagerChangeFailure | null> {
  if (!(await staffWorksAtVenue(values.staffId, venueId))) {
    return { ok: false, status: 404, error: 'STAFF NOT FOUND AT THIS VENUE' }
  }
  if (values.replacedStaffId && !(await staffWorksAtVenue(values.replacedStaffId, venueId))) {
    return { ok: false, status: 404, error: 'REPLACING STAFF NOT FOUND AT THIS VENUE' }
  }
  if (values.licenceId) {
    const licence = await prisma.staffLicence.findFirst({
      where: { id: values.licenceId, deletedAt: null, staffId: values.staffId },
      select: { id: true },
    })
    if (!licence) {
      return { ok: false, status: 400, error: 'LICENCE NOT FOUND FOR THIS STAFF MEMBER' }
    }
  }
  return null
}

// ── Reads ──────────────────────────────────────────────────────────────────

/** Every live change recorded at a venue, newest first. */
export async function listManagerChanges(args: {
  venueId: string
  today: string
  holidays: string[]
}): Promise<ManagerChangeRow[]> {
  const rows = await prisma.dutyManagerChange.findMany({
    where: { venueId: args.venueId, deletedAt: null },
    include: managerChangeInclude,
    orderBy: [{ effectiveFrom: 'desc' }, { createdAt: 'desc' }],
    take: 1000,
  })
  return rows.map((row) => toManagerChangeRow(row, args.today, args.holidays))
}

/**
 * Calendar lane (#438): project live venue changes onto the visible month's
 * day keys. Reuses `listManagerChanges` (which computes outstanding/deadline
 * from today + holidays) and the pure `managerChangeCalendarEntries`. Read-only
 * — never writes CalendarEvent rows.
 */
export async function managerChangeCalendarLane(args: {
  venueId: string
  first: Date
  last: Date
  today: string
  holidays: string[]
}): Promise<Record<string, ManagerChangeCalendarEntry[]>> {
  const firstKey = licenceDayKey(args.first)
  const lastKey = licenceDayKey(args.last)
  if (!firstKey || !lastKey || firstKey > lastKey) return {}
  const rows = await listManagerChanges({
    venueId: args.venueId,
    today: args.today,
    holidays: args.holidays,
  })
  return managerChangeCalendarEntries(rows, { firstKey, lastKey })
}

/** One live change at a venue (404 otherwise — no cross-venue leak). */
export async function getManagerChange(args: {
  id: string
  venueId: string
  today: string
  holidays: string[]
  includeSensitive?: boolean
}): Promise<{ ok: true; change: ManagerChangeRow | ManagerChangeDetail } | ManagerChangeFailure> {
  const row = await prisma.dutyManagerChange.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    include: managerChangeInclude,
  })
  if (!row) return { ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' }
  return {
    ok: true,
    change: args.includeSensitive
      ? toManagerChangeDetail(row, args.today, args.holidays)
      : toManagerChangeRow(row, args.today, args.holidays),
  }
}

/** Staff + licence options for the add-change form. */
export async function managerChangePickerOptions(venueId: string): Promise<{
  staffOptions: ManagerChangeStaffOption[]
  licenceOptions: ManagerChangeLicenceOption[]
}> {
  const sourceVenueIds = await staffShareSourceVenueIds()
  const staff = await prisma.staff.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      ...operationalStaffWhere(),
      ...staffVenueAccessWhere([venueId], sourceVenueIds),
    },
    select: { id: true, firstName: true, lastName: true },
    orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
    take: 500,
  })
  const staffIds = staff.map((person) => person.id)
  const licences =
    staffIds.length === 0
      ? []
      : await prisma.staffLicence.findMany({
          where: { deletedAt: null, staffId: { in: staffIds } },
          select: {
            id: true,
            staffId: true,
            licenceNumber: true,
            expiresOn: true,
            licenceType: { select: { name: true } },
          },
          orderBy: { expiresOn: 'asc' },
          take: 1000,
        })
  return {
    staffOptions: staff.map((person) => ({
      id: person.id,
      name: personName(person) ?? '',
    })),
    licenceOptions: licences.map((licence) => {
      const parts = [licence.licenceType?.name ?? 'LICENCE']
      if (licence.licenceNumber) parts.push(licence.licenceNumber)
      const expires = licenceDayKey(licence.expiresOn)
      if (expires) parts.push(`expires ${formatDateDMY(expires)}`)
      return { id: licence.id, staffId: licence.staffId, label: parts.join(' — ') }
    }),
  }
}

// ── Writes ─────────────────────────────────────────────────────────────────

export interface CreateManagerChangeArgs {
  venueId: string
  input: ManagerChangeInput
  /** The manager who recorded it (stamped from the session). */
  actorId: string
  today: string
  holidays: string[]
}

export async function createManagerChange(
  args: CreateManagerChangeArgs,
): Promise<{ ok: true; change: ManagerChangeRow } | ManagerChangeFailure> {
  const parsed = normaliseManagerChangeInput(args.input)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const values = parsed.value

  const refFailure = await validateReferences(values, args.venueId)
  if (refFailure) return refFailure

  const created = await prisma.dutyManagerChange.create({
    data: {
      venueId: args.venueId,
      staffId: values.staffId,
      kind: values.kind,
      effectiveFrom: dateValue(values.effectiveFrom),
      effectiveTo: values.effectiveTo ? dateValue(values.effectiveTo) : null,
      replacedStaffId: values.replacedStaffId,
      replacesName: values.replacesName,
      reason: values.reason,
      licenceId: values.licenceId,
      certificateNumber: values.certificateNumber,
      certificateExpiry: values.certificateExpiry ? dateValue(values.certificateExpiry) : null,
      dateOfBirth: values.dateOfBirth ? dateValue(values.dateOfBirth) : null,
      residentialAddress: values.residentialAddress,
      notes: values.notes,
      recordedById: args.actorId,
    },
    include: managerChangeInclude,
  })
  return { ok: true, change: toManagerChangeRow(created, args.today, args.holidays) }
}

export interface UpdateManagerChangeArgs {
  id: string
  venueId: string
  input: ManagerChangeInput
  actorId: string
  today: string
  holidays: string[]
}

/**
 * Edit a change recorded at the acting venue. The person is fixed (a
 * correction never moves the change to someone else); existing notification
 * rows are kept and the deadline recomputes from the new effectiveFrom.
 * Sensitive fields are only overwritten when the key is present in the body,
 * so an edit that never loaded them cannot silently wipe them.
 */
export async function updateManagerChange(
  args: UpdateManagerChangeArgs,
): Promise<{ ok: true; change: ManagerChangeRow } | ManagerChangeFailure> {
  const existing = await prisma.dutyManagerChange.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true, staffId: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' }

  const parsed = normaliseManagerChangeInput({ ...args.input, staffId: existing.staffId })
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const values = parsed.value

  const refFailure = await validateReferences(values, args.venueId)
  if (refFailure) return refFailure

  const data: Prisma.DutyManagerChangeUncheckedUpdateManyInput = {
    kind: values.kind,
    effectiveFrom: dateValue(values.effectiveFrom),
    effectiveTo: values.effectiveTo ? dateValue(values.effectiveTo) : null,
    replacedStaffId: values.replacedStaffId,
    replacesName: values.replacesName,
    reason: values.reason,
    licenceId: values.licenceId,
    certificateNumber: values.certificateNumber,
    certificateExpiry: values.certificateExpiry ? dateValue(values.certificateExpiry) : null,
    notes: values.notes,
  }
  if (args.input.dateOfBirth !== undefined) {
    data.dateOfBirth = values.dateOfBirth ? dateValue(values.dateOfBirth) : null
  }
  if (args.input.residentialAddress !== undefined) {
    data.residentialAddress = values.residentialAddress
  }

  await prisma.dutyManagerChange.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data,
  })

  const updated = await prisma.dutyManagerChange.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    include: managerChangeInclude,
  })
  if (!updated) return { ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' }
  return { ok: true, change: toManagerChangeRow(updated, args.today, args.holidays) }
}

function cleanOptional(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim().slice(0, max)
  return clean ? clean : null
}

export interface NotifyManagerChangeArgs {
  id: string
  venueId: string
  recipient: unknown
  actorId: string
  method?: unknown
  reference?: unknown
  note?: unknown
  today: string
  holidays: string[]
}

/**
 * Record that the DLC / police (or both) were notified. One row per recipient,
 * keyed by the unique `(changeId, recipient)` pair which spans soft-deleted
 * rows, so re-notifying revives the same row. The actor and timestamp are
 * stamped server-side; `method`/`reference`/`note` are preserved when omitted.
 */
export async function notifyManagerChange(
  args: NotifyManagerChangeArgs,
): Promise<{ ok: true; change: ManagerChangeRow } | ManagerChangeFailure> {
  const rawRecipient =
    typeof args.recipient === 'string' ? args.recipient.trim().toUpperCase() : ''
  if (!isManagerChangeNotifyTarget(rawRecipient)) {
    return { ok: false, status: 422, error: 'CHOOSE DLC, POLICE OR BOTH' }
  }
  const target: ManagerChangeNotifyTarget = rawRecipient

  const change = await prisma.dutyManagerChange.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!change) return { ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' }

  const recipients: ManagerChangeRecipient[] = target === 'BOTH' ? ['DLC', 'POLICE'] : [target]
  const methodClean = cleanOptional(args.method, MANAGER_CHANGE_METHOD_MAX)
  const referenceClean = cleanOptional(args.reference, MANAGER_CHANGE_REFERENCE_MAX)
  const noteClean = cleanOptional(args.note, MANAGER_CHANGE_NOTES_MAX)
  const now = new Date()

  for (const recipient of recipients) {
    const existing = await prisma.managerChangeNotification.findUnique({
      where: { changeId_recipient: { changeId: args.id, recipient } },
    })
    if (existing) {
      await prisma.managerChangeNotification.update({
        where: { id: existing.id },
        data: {
          notifiedAt: now,
          notifiedById: args.actorId,
          method: args.method === undefined ? existing.method ?? null : methodClean,
          reference: args.reference === undefined ? existing.reference ?? null : referenceClean,
          note: args.note === undefined ? existing.note ?? null : noteClean,
          deletedAt: null,
        },
      })
    } else {
      await prisma.managerChangeNotification.create({
        data: {
          changeId: args.id,
          recipient,
          notifiedAt: now,
          notifiedById: args.actorId,
          method: args.method === undefined ? 'EMAIL' : methodClean,
          reference: referenceClean,
          note: noteClean,
        },
      })
    }
  }

  const updated = await prisma.dutyManagerChange.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    include: managerChangeInclude,
  })
  if (!updated) return { ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' }
  return { ok: true, change: toManagerChangeRow(updated, args.today, args.holidays) }
}

/** Soft delete the change and its notification rows (audit rows stay). */
export async function softDeleteManagerChange(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | ManagerChangeFailure> {
  const existing = await prisma.dutyManagerChange.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'MANAGER CHANGE NOT FOUND' }

  const now = new Date()
  await prisma.dutyManagerChange.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { deletedAt: now },
  })
  await prisma.managerChangeNotification.updateMany({
    where: { changeId: args.id, deletedAt: null },
    data: { deletedAt: now },
  })
  return { ok: true }
}

// ── Dashboard summary ──────────────────────────────────────────────────────

export interface ManagerChangeWarnings {
  /** Changes with at least one outstanding recipient. */
  outstandingChanges: number
  /** Total outstanding DLC/police notifications. */
  outstandingRecipients: number
  /** Outstanding changes past the 2-working-day deadline. */
  overdueChanges: number
  dlcOutstanding: number
  policeOutstanding: number
  /** Soonest deadline among outstanding changes (YYYY-MM-DD). */
  nearestDeadline: string | null
}

/**
 * Venue-wide counts for the dashboard ATTENTION line. The route gates the whole
 * call behind `team.licences.view`, so a viewer without the grant never
 * receives a count, a name or a deadline.
 */
export async function managerChangeDashboardWarnings(
  venueId: string,
): Promise<ManagerChangeWarnings> {
  const today = await managerChangeTodayForVenue(venueId)
  const holidays = await venueHolidayKeys(venueId)
  const rows = await listManagerChanges({ venueId, today, holidays })

  let outstandingChanges = 0
  let outstandingRecipientsCount = 0
  let overdueChanges = 0
  let dlcOutstanding = 0
  let policeOutstanding = 0
  let nearestDeadline: string | null = null

  for (const row of rows) {
    if (row.outstanding.length === 0) continue
    outstandingChanges += 1
    outstandingRecipientsCount += row.outstanding.length
    if (row.outstanding.includes('DLC')) dlcOutstanding += 1
    if (row.outstanding.includes('POLICE')) policeOutstanding += 1
    if (row.deadlineStatus === 'OVERDUE') overdueChanges += 1
    if (row.deadline && (!nearestDeadline || row.deadline < nearestDeadline)) {
      nearestDeadline = row.deadline
    }
  }

  return {
    outstandingChanges,
    outstandingRecipients: outstandingRecipientsCount,
    overdueChanges,
    dlcOutstanding,
    policeOutstanding,
    nearestDeadline,
  }
}
