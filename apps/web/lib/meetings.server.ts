// Manager meeting CRUD, attendee materialisation and template apply (#269
// Phase 2). Prisma only — never import from a client component.
//
// A meeting owns its blocks (copied from a template on create, never linked
// live), its attendee list (present/absent), minutes and action items. A METRICS
// block stores a snapshot captured under the creator's/refresher's permissions;
// the client can never submit or overwrite that snapshot.

import { prisma, Prisma } from '@hospo-ops/db'
import { accessTierFromRoleAssignments } from '@/lib/access-tier.server'
import { isValidTime } from '@/lib/calendar'
import { formatDateKey } from '@/lib/scheduling'
import { cleanNoticeAudiences, type NoticeAudienceRow } from '@/lib/notice-audience'
import {
  defaultMeetingBlocks,
  normaliseMeetingBlocks,
  normaliseTemplateBlocks,
  type MeetingBlockKind,
} from '@/lib/meeting-blocks'
import {
  filterMeetingMetrics,
  meetingMetricsPeriodError,
  mergeRefreshedGroups,
  type MeetingMetricsPeriod,
  type MeetingMetricsSnapshot,
} from '@/lib/meeting-metrics'
import {
  captureMeetingMetrics,
  defaultMeetingMetricsPeriod,
} from '@/lib/meeting-metrics.server'
import { sortMeetingActions, type MeetingActionLike } from '@/lib/meeting-actions'

type Tx = Omit<typeof prisma, '$connect' | '$disconnect' | '$on' | '$transaction' | '$use' | '$extends'>

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function trim(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function validDateKey(value: string): boolean {
  const match = DATE_RE.exec(value)
  if (!match) return false
  const d = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
  return (
    d.getUTCFullYear() === Number(match[1]) &&
    d.getUTCMonth() === Number(match[2]) - 1 &&
    d.getUTCDate() === Number(match[3])
  )
}

export interface MeetingFields {
  title: string
  description: string | null
  location: string | null
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
}

export type MeetingFieldsResult =
  | { ok: true; value: MeetingFields }
  | { ok: false; error: string }

/**
 * Validate a meeting form payload. Times are venue-local wall clock stored in
 * UTC fields (the staff-event/manual-event convention). An end at or before the
 * start rolls to the next day; an explicit later end date says where it closes.
 */
export function buildMeetingFields(input: Record<string, unknown>): MeetingFieldsResult {
  const title = trim(input.title).toUpperCase()
  if (!title) return { ok: false, error: 'A MEETING TITLE IS REQUIRED' }

  const date = trim(input.date)
  if (!validDateKey(date)) return { ok: false, error: 'A VALID DATE IS REQUIRED' }

  const endDateInput = trim(input.endDate)
  const endDate = endDateInput || date
  if (endDateInput && !validDateKey(endDateInput)) {
    return { ok: false, error: 'THE END DATE IS INVALID' }
  }
  if (endDate < date) return { ok: false, error: 'THE END DATE IS BEFORE THE START DATE' }

  const allDay = !!input.allDay
  const startsAt = new Date(`${date}T${allDay ? '00:00' : trim(input.startTime)}:00Z`)
  let endsAt: Date | null = null

  if (allDay) {
    endsAt = new Date(`${endDate}T23:59:00Z`)
  } else {
    if (!isValidTime(trim(input.startTime))) {
      return { ok: false, error: 'A VALID START TIME IS REQUIRED' }
    }
    const endTime = trim(input.endTime)
    if (endTime) {
      if (!isValidTime(endTime)) return { ok: false, error: 'A VALID END TIME IS REQUIRED' }
      endsAt = new Date(`${endDate}T${endTime}:00Z`)
      if (endDate === date && endsAt.getTime() <= startsAt.getTime()) {
        endsAt = new Date(endsAt.getTime() + 86_400_000)
      }
    }
  }

  return {
    ok: true,
    value: {
      title,
      description: trim(input.description) || null,
      location: trim(input.location) || null,
      startsAt,
      endsAt,
      allDay,
    },
  }
}

/** Default attendees carried on a template: `{ audiences, staffIds }`. */
export interface MeetingDefaultAttendees {
  audiences: NoticeAudienceRow[]
  staffIds: string[]
}

export function normaliseDefaultAttendees(raw: unknown): MeetingDefaultAttendees {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { audiences: [], staffIds: [] }
  }
  const object = raw as Record<string, unknown>
  const audiences = cleanNoticeAudiences(object.audiences)
  const staffIds = Array.isArray(object.staffIds)
    ? [
        ...new Set(
          object.staffIds
            .map((id) => (typeof id === 'string' ? id.trim() : ''))
            .filter(Boolean),
        ),
      ]
    : []
  return { audiences, staffIds }
}

export type MeetingMetricsPeriodInput = MeetingMetricsPeriod

export type MeetingMetricsPeriodResult =
  | { ok: true; value: MeetingMetricsPeriodInput }
  | { ok: false; error: string }

/**
 * Parse a submitted data window. An invalid/blank window falls back to the
 * seven days ending on the meeting date; a VALID but over-long window is a
 * 422 (`THE DATA WINDOW IS TOO LONG`) rather than a silent clamp.
 */
export function parseMeetingMetricsPeriod(
  raw: unknown,
  fallbackStartsAt: Date,
): MeetingMetricsPeriodResult {
  const object =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null
  const from = trim(object?.from)
  const to = trim(object?.to)
  if (validDateKey(from) && validDateKey(to) && from <= to) {
    const period = { from, to }
    const tooLong = meetingMetricsPeriodError(period)
    if (tooLong) return { ok: false, error: tooLong }
    return { ok: true, value: period }
  }
  const fallback = defaultMeetingMetricsPeriod(fallbackStartsAt)
  return {
    ok: true,
    value: { from: formatDateKey(fallback.from), to: formatDateKey(fallback.to) },
  }
}

function periodDates(period: MeetingMetricsPeriodInput): { from: Date; to: Date } {
  return {
    from: new Date(`${period.from}T00:00:00Z`),
    to: new Date(`${period.to}T00:00:00Z`),
  }
}

// --- attendee materialisation ----------------------------------------------

interface AttendeeContext {
  id: string
  departmentId: string | null
  sectionIds: ReadonlySet<string>
  positionIds: ReadonlySet<string>
}

async function loadActiveStaff(
  client: Tx,
  venueId: string,
): Promise<(AttendeeContext & { role: string })[]> {
  const staff = await client.staff.findMany({
    where: { venueId, deletedAt: null, isActive: true },
    select: {
      id: true,
      departmentId: true,
      sections: { select: { sectionId: true } },
      positions: { select: { positionId: true } },
      accessRoles: {
        where: { deletedAt: null, venueId },
        select: {
          deletedAt: true,
          role: {
            select: {
              deletedAt: true,
              isActive: true,
              permissions: { select: { permissionKey: true } },
            },
          },
        },
      },
    },
  })
  return staff.map((person) => ({
    id: person.id,
    role: accessTierFromRoleAssignments(person.accessRoles),
    departmentId: person.departmentId,
    sectionIds: new Set(person.sections.map((s) => s.sectionId)),
    positionIds: new Set(person.positions.map((p) => p.positionId)),
  }))
}

function audienceMatches(person: AttendeeContext, audiences: readonly NoticeAudienceRow[]): boolean {
  return audiences.some(
    (audience) =>
      (audience.kind === 'DEPARTMENT' && person.departmentId === audience.targetId) ||
      (audience.kind === 'SECTION' && person.sectionIds.has(audience.targetId)) ||
      (audience.kind === 'POSITION' && person.positionIds.has(audience.targetId)),
  )
}

/** Resolve a target set: audience matches ∪ explicit people. */
export function resolveMeetingAttendees(
  staff: readonly (AttendeeContext & { role?: string })[],
  audiences: readonly NoticeAudienceRow[],
  explicitStaffIds: readonly string[],
): string[] {
  const explicit = new Set(explicitStaffIds)
  const targets = new Set<string>()
  for (const person of staff) {
    if (explicit.has(person.id) || audienceMatches(person, audiences)) targets.add(person.id)
  }
  return [...targets].sort()
}

/** Reject explicit people who are not active at the venue — never drop them. */
export function invalidExplicitAttendees(
  staff: readonly { id: string }[],
  explicitStaffIds: readonly string[],
): string[] {
  const known = new Set(staff.map((s) => s.id))
  return [...new Set(explicitStaffIds)].filter((id) => !known.has(id))
}

export interface MeetingAttendeeInput {
  staffId: string
  present?: boolean | null
  note?: string | null
}

export function normaliseMeetingAttendeeInput(raw: unknown): MeetingAttendeeInput[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<string>()
  const out: MeetingAttendeeInput[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const staffId = typeof row.staffId === 'string' ? row.staffId.trim() : ''
    if (!staffId || seen.has(staffId)) continue
    seen.add(staffId)
    out.push({
      staffId,
      present: typeof row.present === 'boolean' ? row.present : null,
      note: typeof row.note === 'string' ? row.note.trim() || null : null,
    })
  }
  return out
}

async function defaultAttendeeIds(client: Tx, venueId: string): Promise<string[]> {
  const managers = await client.staff.findMany({
    where: { venueId, deletedAt: null, isActive: true, role: { in: ['ADMIN', 'MANAGER'] } },
    select: { id: true },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  })
  return managers.map((s) => s.id)
}

// --- block helpers ----------------------------------------------------------

interface BlockWrite {
  id: string | null
  type: MeetingBlockKind
  title: string | null
  config: Record<string, unknown>
  sortOrder: number
}

async function templateBlocks(
  client: Tx,
  templateId: string,
  venueId: string,
): Promise<BlockWrite[] | null> {
  const template = await client.meetingTemplate.findFirst({
    where: {
      id: templateId,
      deletedAt: null,
      OR: [{ venueId }, { venueId: null, isBuiltIn: true }],
    },
    select: { blocks: true, defaultAttendees: true },
  })
  if (!template) return null
  const parsed = normaliseTemplateBlocks(template.blocks)
  if (!parsed.ok) return []
  return parsed.blocks.map((block, index) => ({
    id: null,
    type: block.type,
    title: block.title,
    config: block.config,
    sortOrder: index,
  }))
}

async function loadTemplateDefaults(
  client: Tx,
  templateId: string,
  venueId: string,
): Promise<MeetingDefaultAttendees | null> {
  const template = await client.meetingTemplate.findFirst({
    where: {
      id: templateId,
      deletedAt: null,
      OR: [{ venueId }, { venueId: null, isBuiltIn: true }],
    },
    select: { defaultAttendees: true },
  })
  if (!template) return null
  return normaliseDefaultAttendees(template.defaultAttendees)
}

// --- meeting CRUD -----------------------------------------------------------

export type MeetingCrudResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; error: string }

export interface CreateMeetingOptions {
  venueId: string
  createdById: string
  input: Record<string, unknown>
  can: (key: string) => boolean
  now?: Date
}

/**
 * Create a meeting. Copies template blocks + default attendees when no explicit
 * blocks/list are supplied, captures a metrics snapshot for every METRICS block
 * and materialises the attendee rows — all writes in one transaction after the
 * (potentially slow) SwiftPOS read has finished.
 */
export async function createMeeting(
  options: CreateMeetingOptions,
): Promise<MeetingCrudResult<{ id: string }>> {
  const { venueId, createdById, input, can } = options
  const fieldsResult = buildMeetingFields(input)
  if (!fieldsResult.ok) return { ok: false, status: 400, error: fieldsResult.error }
  const fields = fieldsResult.value

  const templateIdRaw = trim(input.templateId)
  const templateId = templateIdRaw || null
  if (templateId) {
    const exists = await prisma.meetingTemplate.count({
      where: {
        id: templateId,
        deletedAt: null,
        OR: [{ venueId }, { venueId: null, isBuiltIn: true }],
      },
    })
    if (exists !== 1) return { ok: false, status: 422, error: 'THE TEMPLATE IS NOT AVAILABLE' }
  }

  // Blocks: explicit set > template copy > the default library set.
  let blocks: BlockWrite[]
  if (input.blocks !== undefined) {
    const parsed = normaliseMeetingBlocks(input.blocks)
    if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
    blocks = parsed.blocks
  } else if (templateId) {
    // An empty template is a deliberate "start empty" choice; only a missing
    // template (null) falls back to the default library set.
    const copied = await templateBlocks(prisma, templateId, venueId)
    blocks = copied ?? defaultMeetingBlocks().map((b, i) => ({ ...b, id: null, sortOrder: i }))
  } else {
    blocks = defaultMeetingBlocks().map((b, i) => ({ ...b, id: null, sortOrder: i }))
  }

  // Attendees: explicit > template defaults > every active manager/admin.
  const staff = await loadActiveStaff(prisma, venueId)
  const explicitIds = Array.isArray(input.staffIds)
    ? [...new Set(input.staffIds.map((id) => (typeof id === 'string' ? id.trim() : '')).filter(Boolean))]
    : []
  const invalid = invalidExplicitAttendees(staff, explicitIds)
  if (invalid.length > 0) {
    return { ok: false, status: 422, error: 'ONE OR MORE ATTENDEES ARE NOT ACTIVE STAFF AT THIS VENUE' }
  }
  let audiences = cleanNoticeAudiences(input.audiences)
  let attendeeTargets: string[]
  if (audiences.length > 0 || explicitIds.length > 0) {
    attendeeTargets = resolveMeetingAttendees(staff, audiences, explicitIds)
  } else if (templateId) {
    const defaults = (await loadTemplateDefaults(prisma, templateId, venueId)) ?? {
      audiences: [],
      staffIds: [],
    }
    audiences = defaults.audiences
    attendeeTargets =
      defaults.audiences.length > 0 || defaults.staffIds.length > 0
        ? resolveMeetingAttendees(staff, defaults.audiences, defaults.staffIds)
        : await defaultAttendeeIds(prisma, venueId)
  } else {
    attendeeTargets = staff
      .filter((person) => person.role === 'ADMIN' || person.role === 'MANAGER')
      .map((person) => person.id)
  }

  const parsedPeriod = parseMeetingMetricsPeriod(input.metricsPeriod, fields.startsAt)
  if (!parsedPeriod.ok) return { ok: false, status: 422, error: parsedPeriod.error }
  const { from, to } = periodDates(parsedPeriod.value)
  const hasMetrics = blocks.some((block) => block.type === 'METRICS')
  const snapshot = hasMetrics
    ? await captureMeetingMetrics({
        venueId,
        from,
        to,
        can,
        now: options.now,
      })
    : null

  const preparedBlocks = blocks.map((block) => ({
    ...block,
    config: block.type === 'METRICS' && snapshot ? (snapshot as unknown as Record<string, unknown>) : block.config,
  }))

  try {
    const created = await prisma.$transaction(async (tx) => {
      const meeting = await tx.managerMeeting.create({
        data: {
          venueId,
          title: fields.title,
          description: fields.description,
          location: fields.location,
          startsAt: fields.startsAt,
          endsAt: fields.endsAt,
          allDay: fields.allDay,
          templateId,
          createdById,
          minutes: trim(input.minutes) || null,
        },
        select: { id: true },
      })
      for (const block of preparedBlocks) {
        await tx.meetingBlock.create({
          data: {
            meetingId: meeting.id,
            type: block.type,
            title: block.title,
            config: block.config as unknown as Prisma.InputJsonValue,
            sortOrder: block.sortOrder,
          },
        })
      }
      for (const staffId of attendeeTargets) {
        await tx.meetingAttendee.create({ data: { meetingId: meeting.id, staffId } })
      }
      return meeting
    })
    return { ok: true, value: created }
  } catch (e) {
    console.error('meeting create failed', e)
    return { ok: false, status: 500, error: 'SAVE FAILED' }
  }
}

export interface UpdateMeetingOptions {
  meetingId: string
  input: Record<string, unknown>
  can: (key: string) => boolean
  now?: Date
}

export async function updateMeeting(
  options: UpdateMeetingOptions,
): Promise<MeetingCrudResult<{ id: string }>> {
  const { meetingId, input, can } = options
  const meeting = await prisma.managerMeeting.findFirst({
    where: { id: meetingId, deletedAt: null },
    select: {
      id: true,
      venueId: true,
      startsAt: true,
      blocks: { where: { deletedAt: null }, select: { id: true, type: true, config: true } },
      attendees: { where: { deletedAt: null }, select: { staffId: true } },
    },
  })
  if (!meeting) return { ok: false, status: 404, error: 'MEETING NOT FOUND' }

  const fieldsResult = buildMeetingFields(input)
  if (!fieldsResult.ok) return { ok: false, status: 400, error: fieldsResult.error }
  const fields = fieldsResult.value

  // A template link must belong to this venue (or be a global built-in), the
  // same rule createMeeting applies. Never trust a client-supplied id.
  const templateId = typeof input.templateId === 'string' ? input.templateId.trim() || null : null
  if (templateId) {
    const exists = await prisma.meetingTemplate.count({
      where: {
        id: templateId,
        deletedAt: null,
        OR: [{ venueId: meeting.venueId }, { venueId: null, isBuiltIn: true }],
      },
    })
    if (exists !== 1) return { ok: false, status: 422, error: 'THE TEMPLATE IS NOT AVAILABLE' }
  }

  let submittedBlocks: BlockWrite[] | null = null
  if (input.blocks !== undefined) {
    const parsed = normaliseMeetingBlocks(input.blocks)
    if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
    submittedBlocks = parsed.blocks
  }

  // A newly added METRICS block needs a capture; an existing one always keeps
  // its stored snapshot (the client may only ever see a permission-filtered
  // slice and must never overwrite the hidden groups).
  const existingMetrics = new Map(meeting.blocks.filter((b) => b.type === 'METRICS').map((b) => [b.id, b.config]))
  const needsCapture =
    !!submittedBlocks && submittedBlocks.some((block) => block.type === 'METRICS' && (!block.id || !existingMetrics.has(block.id)))
  const existingMetricsSnapshot = meeting.blocks.find((b) => b.type === 'METRICS')?.config as
    | MeetingMetricsSnapshot
    | undefined
  const parsedPeriod = parseMeetingMetricsPeriod(
    input.metricsPeriod,
    existingMetricsSnapshot?.period
      ? new Date(`${existingMetricsSnapshot.period.from}T00:00:00Z`)
      : meeting.startsAt,
  )
  if (!parsedPeriod.ok) return { ok: false, status: 422, error: parsedPeriod.error }
  const period = parsedPeriod.value
  const snapshot = needsCapture
    ? await captureMeetingMetrics({
        venueId: meeting.venueId,
        from: new Date(`${period.from}T00:00:00Z`),
        to: new Date(`${period.to}T00:00:00Z`),
        can,
        now: options.now,
      })
    : null

  // Attendees: a full list replaces the set; otherwise leave it alone. Only
  // NEWLY added people are validated, so a departed attendee on an old meeting
  // never blocks editing the minutes or marking who was present.
  const attendeeInput = input.attendees !== undefined
    ? normaliseMeetingAttendeeInput(input.attendees)
    : null
  let staff: Awaited<ReturnType<typeof loadActiveStaff>> | null = null
  if (attendeeInput) {
    staff = await loadActiveStaff(prisma, meeting.venueId)
    const existingIds = new Set((meeting.attendees ?? []).map((attendee) => attendee.staffId))
    const newlyAdded = attendeeInput
      .map((attendee) => attendee.staffId)
      .filter((staffId) => !existingIds.has(staffId))
    const invalid = invalidExplicitAttendees(staff, newlyAdded)
    if (invalid.length > 0) {
      const known = await prisma.staff.findMany({
        where: { id: { in: invalid }, venueId: meeting.venueId },
        select: { firstName: true, lastName: true },
      })
      const names = known.map((person) => `${person.firstName} ${person.lastName}`.trim())
      const label = names.length > 0 ? names.join(', ') : invalid.join(', ')
      return {
        ok: false,
        status: 422,
        error: `NOT ACTIVE AT THIS VENUE: ${label}`,
      }
    }
  }

  try {
    await prisma.$transaction(async (tx) => {
      await tx.managerMeeting.update({
        where: { id: meeting.id },
        data: {
          title: fields.title,
          description: fields.description,
          location: fields.location,
          startsAt: fields.startsAt,
          endsAt: fields.endsAt,
          allDay: fields.allDay,
          minutes: typeof input.minutes === 'string' ? input.minutes.trim() || null : undefined,
          ...(typeof input.templateId === 'string' ? { templateId } : {}),
        },
      })

      if (submittedBlocks) {
        const kept = new Set<string>()
        for (const block of submittedBlocks) {
          const existingConfig =
            block.id && existingMetrics.has(block.id) ? existingMetrics.get(block.id) : undefined
          const config =
            block.type === 'METRICS'
              ? (existingConfig ?? snapshot ?? block.config)
              : block.config
          if (block.id && meeting.blocks.some((b) => b.id === block.id)) {
            kept.add(block.id)
            await tx.meetingBlock.update({
              where: { id: block.id },
              data: {
                type: block.type,
                title: block.title,
                config: config as unknown as Prisma.InputJsonValue,
                sortOrder: block.sortOrder,
                deletedAt: null,
              },
            })
          } else {
            await tx.meetingBlock.create({
              data: {
                meetingId: meeting.id,
                type: block.type,
                title: block.title,
                config: config as unknown as Prisma.InputJsonValue,
                sortOrder: block.sortOrder,
              },
            })
          }
        }
        const removed = meeting.blocks.filter((b) => !kept.has(b.id)).map((b) => b.id)
        if (removed.length > 0) {
          await tx.meetingBlock.updateMany({
            where: { id: { in: removed } },
            data: { deletedAt: new Date() },
          })
        }
      }

      if (attendeeInput && staff) {
        const keep = new Set(attendeeInput.map((a) => a.staffId))
        await tx.meetingAttendee.updateMany({
          where: { meetingId: meeting.id, deletedAt: null, staffId: { notIn: [...keep] } },
          data: { deletedAt: new Date() },
        })
        for (const attendee of attendeeInput) {
          await tx.meetingAttendee.upsert({
            where: { meetingId_staffId: { meetingId: meeting.id, staffId: attendee.staffId } },
            update: { present: attendee.present, note: attendee.note, deletedAt: null },
            create: {
              meetingId: meeting.id,
              staffId: attendee.staffId,
              present: attendee.present,
              note: attendee.note,
            },
          })
        }
      }
    })
    return { ok: true, value: { id: meeting.id } }
  } catch (e) {
    console.error('meeting update failed', e)
    return { ok: false, status: 500, error: 'SAVE FAILED' }
  }
}

/** The owning venue of a live meeting, for route venue checks. */
export async function meetingVenueId(meetingId: string): Promise<string | null> {
  const meeting = await prisma.managerMeeting.findFirst({
    where: { id: meetingId, deletedAt: null },
    select: { venueId: true },
  })
  return meeting?.venueId ?? null
}

export async function deleteMeeting(meetingId: string): Promise<boolean> {
  const meeting = await prisma.managerMeeting.findFirst({
    where: { id: meetingId, deletedAt: null },
    select: { id: true },
  })
  if (!meeting) return false
  const now = new Date()
  await prisma.$transaction(async (tx) => {
    await tx.managerMeeting.update({ where: { id: meetingId }, data: { deletedAt: now } })
    await tx.meetingBlock.updateMany({ where: { meetingId, deletedAt: null }, data: { deletedAt: now } })
    await tx.meetingAttendee.updateMany({ where: { meetingId, deletedAt: null }, data: { deletedAt: now } })
    await tx.meetingAction.updateMany({ where: { meetingId, deletedAt: null }, data: { deletedAt: now } })
  })
  return true
}

export async function completeMeeting(meetingId: string): Promise<MeetingCrudResult<{ id: string }>> {
  const result = await prisma.managerMeeting.updateMany({
    where: { id: meetingId, deletedAt: null, status: 'SCHEDULED' },
    data: { status: 'COMPLETED', completedAt: new Date() },
  })
  if (result.count === 1) return { ok: true, value: { id: meetingId } }
  const exists = await prisma.managerMeeting.count({ where: { id: meetingId, deletedAt: null } })
  return exists
    ? { ok: false, status: 409, error: 'ONLY A SCHEDULED MEETING CAN BE COMPLETED' }
    : { ok: false, status: 404, error: 'MEETING NOT FOUND' }
}

export interface RefreshMetricsOptions {
  meetingId: string
  blockId: string
  can: (key: string) => boolean
  from?: string | null
  to?: string | null
  now?: Date
}

export interface RefreshMetricsValue {
  block: {
    id: string
    type: string
    title: string | null
    config: MeetingMetricsSnapshot
    sortOrder: number
  }
}

export async function refreshMeetingMetrics(
  options: RefreshMetricsOptions,
): Promise<MeetingCrudResult<RefreshMetricsValue>> {
  const meeting = await prisma.managerMeeting.findFirst({
    where: { id: options.meetingId, deletedAt: null },
    select: { id: true, venueId: true, startsAt: true },
  })
  if (!meeting) return { ok: false, status: 404, error: 'MEETING NOT FOUND' }

  const block = await prisma.meetingBlock.findFirst({
    where: { id: options.blockId, meetingId: meeting.id, deletedAt: null },
    select: { id: true, type: true, title: true, config: true, sortOrder: true },
  })
  if (!block) return { ok: false, status: 404, error: 'BLOCK NOT FOUND' }
  if (block.type !== 'METRICS') return { ok: false, status: 422, error: 'ONLY A METRICS BLOCK CAN BE REFRESHED' }

  const existing = block.config as unknown as MeetingMetricsSnapshot | null
  const from = trim(options.from)
  const to = trim(options.to)
  const requested = validDateKey(from) && validDateKey(to) && from <= to
    ? { from, to }
    : existing?.period
  const parsedPeriod = parseMeetingMetricsPeriod(
    requested,
    existing?.period ? new Date(`${existing.period.from}T00:00:00Z`) : meeting.startsAt,
  )
  if (!parsedPeriod.ok) {
    return { ok: false, status: 422, error: parsedPeriod.error }
  }
  const period = parsedPeriod.value

  const captured = await captureMeetingMetrics({
    venueId: meeting.venueId,
    from: new Date(`${period.from}T00:00:00Z`),
    to: new Date(`${period.to}T00:00:00Z`),
    can: options.can,
    now: options.now,
  })
  if (captured.groups.every((group) => group.status === 'SKIPPED')) {
    return { ok: false, status: 422, error: 'NO METRIC GROUPS AVAILABLE TO YOU' }
  }
  const merged = mergeRefreshedGroups(existing, captured, options.can)
  await prisma.meetingBlock.update({
    where: { id: block.id },
    data: { config: merged as unknown as Prisma.InputJsonValue },
  })

  return {
    ok: true,
    value: {
      block: {
        id: block.id,
        type: block.type,
        title: block.title,
        config: filterMeetingMetrics(merged, options.can)!,
        sortOrder: block.sortOrder,
      },
    },
  }
}

// --- shaping ----------------------------------------------------------------

/** Active staff options for the attendee/action-owner pickers. */
export async function meetingStaffOptions(
  venueId: string,
): Promise<{ id: string; name: string; role: string }[]> {
  const staff = await prisma.staff.findMany({
    where: { venueId, deletedAt: null, isActive: true },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      accessRoles: {
        where: { deletedAt: null, venueId },
        select: {
          deletedAt: true,
          role: {
            select: {
              deletedAt: true,
              isActive: true,
              permissions: { select: { permissionKey: true } },
            },
          },
        },
      },
    },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  })
  return staff.map((person) => ({
    id: person.id,
    name: `${person.lastName}, ${person.firstName}`,
    role: accessTierFromRoleAssignments(person.accessRoles),
  }))
}

export interface MeetingListRow {
  id: string
  title: string
  description: string | null
  location: string | null
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
  status: string
  completedAt: Date | null
  templateId: string | null
  templateName: string | null
  attendeeCount: number
  actionCount: number
  openActionCount: number
}

/** One page of meetings (upcoming + past) for the Team hub list. */
export async function listMeetings(venueId: string): Promise<MeetingListRow[]> {
  const rows = await prisma.managerMeeting.findMany({
    where: { venueId, deletedAt: null },
    orderBy: { startsAt: 'desc' },
    take: 200,
    include: {
      template: { select: { name: true } },
      _count: {
        select: {
          attendees: { where: { deletedAt: null } },
          actions: { where: { deletedAt: null } },
        },
      },
      actions: { where: { deletedAt: null, status: 'OPEN' }, select: { id: true } },
    },
  })
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    description: row.description,
    location: row.location,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    allDay: row.allDay,
    status: row.status,
    completedAt: row.completedAt,
    templateId: row.templateId,
    templateName: row.template?.name ?? null,
    attendeeCount: row._count.attendees,
    actionCount: row._count.actions,
    openActionCount: row.actions.length,
  }))
}

interface MeetingDetailBlock {
  id: string
  type: string
  title: string | null
  config: Record<string, unknown>
  sortOrder: number
}

export interface MeetingDetailAction extends MeetingActionLike {
  meetingId: string
  /** True when the linked task was soft-deleted — the UI offers MAKE TASK again. */
  taskRemoved: boolean
  taskTitle: string | null
}

export interface MeetingDetail {
  id: string
  venueId: string
  title: string
  description: string | null
  location: string | null
  startsAt: Date
  endsAt: Date | null
  allDay: boolean
  status: string
  templateId: string | null
  templateName: string | null
  minutes: string | null
  createdById: string | null
  completedAt: Date | null
  blocks: MeetingDetailBlock[]
  attendees: {
    staffId: string
    name: string
    present: boolean | null
    note: string | null
  }[]
  actions: MeetingDetailAction[]
}

/**
 * Read one meeting, stripping metric groups the viewer is not granted. The
 * block type itself is kept (a METRICS block with no permitted groups renders
 * as an empty panel, never as a hidden CSS element).
 */
export async function getMeetingDetail(
  meetingId: string,
  can: (key: string) => boolean,
): Promise<MeetingDetail | null> {
  const meeting = await prisma.managerMeeting.findFirst({
    where: { id: meetingId, deletedAt: null },
    include: {
      template: { select: { name: true } },
      blocks: { where: { deletedAt: null }, orderBy: { sortOrder: 'asc' } },
      attendees: {
        where: { deletedAt: null },
        include: { staff: { select: { firstName: true, lastName: true } } },
      },
      actions: {
        where: { deletedAt: null },
        include: { task: { select: { id: true, title: true, deletedAt: true } } },
      },
    },
  })
  if (!meeting) return null

  const blocks: MeetingDetailBlock[] = meeting.blocks.map((block) => {
    if (block.type === 'METRICS') {
      const snapshot = block.config as unknown as MeetingMetricsSnapshot | null
      return {
        id: block.id,
        type: block.type,
        title: block.title,
        config: (filterMeetingMetrics(snapshot, can) ?? {}) as unknown as Record<string, unknown>,
        sortOrder: block.sortOrder,
      }
    }
    return {
      id: block.id,
      type: block.type,
      title: block.title,
      config: block.config as Record<string, unknown>,
      sortOrder: block.sortOrder,
    }
  })

  const actions = sortMeetingActions(
    meeting.actions.map((action) => ({
      id: action.id,
      meetingId: action.meetingId,
      venueId: action.venueId,
      text: action.text,
      ownerStaffId: action.ownerStaffId,
      ownerName: action.ownerName,
      dueDate: action.dueDate,
      status: action.status as 'OPEN' | 'DONE',
      completedAt: action.completedAt,
      taskId: action.taskId,
      taskRemoved: !!action.taskId && (!action.task || !!action.task.deletedAt),
      taskTitle: action.task && !action.task.deletedAt ? action.task.title : null,
      createdAt: action.createdAt,
    })),
  )

  return {
    id: meeting.id,
    venueId: meeting.venueId,
    title: meeting.title,
    description: meeting.description,
    location: meeting.location,
    startsAt: meeting.startsAt,
    endsAt: meeting.endsAt,
    allDay: meeting.allDay,
    status: meeting.status,
    templateId: meeting.templateId,
    templateName: meeting.template?.name ?? null,
    minutes: meeting.minutes,
    createdById: meeting.createdById,
    completedAt: meeting.completedAt,
    blocks,
    attendees: meeting.attendees.map((attendee) => ({
      staffId: attendee.staffId,
      name: `${attendee.staff.lastName}, ${attendee.staff.firstName}`,
      present: attendee.present,
      note: attendee.note,
    })),
    actions,
  }
}
