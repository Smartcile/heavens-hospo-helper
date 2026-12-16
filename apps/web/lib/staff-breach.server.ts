// Server half of the staff conduct breach register — Prisma only, never
// imported by a client component. One brain shared by the admin routes and the
// worker routes so the venue rules, the server-stamped source and the
// lifecycle cannot drift between the two surfaces.
//
// Batched reads only: the list is one query with includes, and the pickers are
// two more (staff + guides). No per-row lookups.

import { prisma, type Prisma } from '@hospo-ops/db'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import {
  breachTransitionError,
  dayKeyOf,
  normaliseBreachInput,
  sortBreaches,
  STAFF_BREACH_NOTE_MAX,
  type StaffBreachAction,
  type StaffBreachFilters,
  type StaffBreachInput,
  type StaffBreachStatus,
  type StaffBreachValues,
} from './staff-breach'

export interface StaffBreachRow {
  id: string
  staffId: string
  /** Null when the subject has been purged — the UI renders STAFF REMOVED. */
  staffName: string | null
  staffActive: boolean
  kind: string
  severity: string
  /** YYYY-MM-DD (venue-local calendar day). */
  occurredOn: string
  summary: string
  detail: string | null
  status: StaffBreachStatus
  source: string
  reportedById: string | null
  reportedByName: string | null
  linkedGuideId: string | null
  linkedGuideTitle: string | null
  acknowledgedAt: string | null
  acknowledgedById: string | null
  acknowledgedByName: string | null
  resolvedById: string | null
  resolvedByName: string | null
  resolvedAt: string | null
  resolutionNote: string | null
  createdAt: string
}

export interface StaffBreachStaffOption {
  id: string
  name: string
}

export interface StaffBreachGuideOption {
  id: string
  title: string
}

export type StaffBreachFailure = { ok: false; status: number; error: string }

const breachInclude = {
  staff: { select: { firstName: true, lastName: true, isActive: true, deletedAt: true } },
  reportedBy: { select: { firstName: true, lastName: true } },
  acknowledgedBy: { select: { firstName: true, lastName: true } },
  resolvedBy: { select: { firstName: true, lastName: true } },
  linkedGuide: { select: { id: true, title: true } },
} as const

const personName = (
  person: { firstName: string; lastName: string } | null | undefined,
): string | null => (person ? `${person.firstName} ${person.lastName}`.trim() : null)

/** Stored `@db.Date` values are UTC midnights — parse and format as a day key. */
function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

type BreachWithPeople = {
  id: string
  staffId: string
  kind: string
  severity: string
  occurredOn: Date
  summary: string
  detail: string | null
  status: string
  source: string
  reportedById: string | null
  linkedGuideId: string | null
  acknowledgedAt: Date | null
  acknowledgedById: string | null
  resolvedById: string | null
  resolvedAt: Date | null
  resolutionNote: string | null
  createdAt: Date
  staff: { firstName: string; lastName: string; isActive: boolean; deletedAt: Date | null } | null
  reportedBy: { firstName: string; lastName: string } | null
  acknowledgedBy: { firstName: string; lastName: string } | null
  resolvedBy: { firstName: string; lastName: string } | null
  linkedGuide: { id: string; title: string } | null
}

/** One row → the API/UI shape (dates as day keys / ISO stamps). */
export function toStaffBreachRow(row: BreachWithPeople): StaffBreachRow {
  const subject = row.staff
  return {
    id: row.id,
    staffId: row.staffId,
    staffName: personName(subject),
    staffActive: !!subject && !subject.deletedAt,
    kind: row.kind,
    severity: row.severity,
    occurredOn: dayKeyOf(row.occurredOn),
    summary: row.summary,
    detail: row.detail,
    status: row.status === 'RESOLVED' ? 'RESOLVED' : 'OPEN',
    source: row.source,
    reportedById: row.reportedById,
    reportedByName: personName(row.reportedBy),
    linkedGuideId: row.linkedGuideId,
    linkedGuideTitle: row.linkedGuide?.title ?? null,
    acknowledgedAt: row.acknowledgedAt?.toISOString() ?? null,
    acknowledgedById: row.acknowledgedById,
    acknowledgedByName: personName(row.acknowledgedBy),
    resolvedById: row.resolvedById,
    resolvedByName: personName(row.resolvedBy),
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    resolutionNote: row.resolutionNote,
    createdAt: row.createdAt.toISOString(),
  }
}

function filterWhere(venueId: string, filters: StaffBreachFilters): Prisma.StaffBreachWhereInput {
  const where: Prisma.StaffBreachWhereInput = { venueId, deletedAt: null }
  if (filters.status) where.status = filters.status
  if (filters.kind) where.kind = filters.kind
  if (filters.severity) where.severity = filters.severity
  if (filters.staffId) where.staffId = filters.staffId
  if (filters.from || filters.to) {
    where.occurredOn = {
      ...(filters.from ? { gte: dateValue(filters.from) } : {}),
      ...(filters.to ? { lte: dateValue(filters.to) } : {}),
    }
  }
  return where
}

/** Every live breach for a venue, filtered. Newest OPEN work first. */
export async function listStaffBreaches(
  venueId: string,
  filters: StaffBreachFilters = {},
): Promise<StaffBreachRow[]> {
  const rows = await prisma.staffBreach.findMany({
    where: filterWhere(venueId, filters),
    include: breachInclude,
    take: 500,
  })
  return sortBreaches(rows.map(toStaffBreachRow))
}

/**
 * The people + guides a manager can pick from. Venue-scoped, active only.
 * `excludeStaffId` drops the session person from the picker — self-recording is
 * refused server-side (422); this just stops the phone offering it.
 */
export async function staffBreachPickers(
  venueId: string,
  options: { excludeStaffId?: string | null } = {},
): Promise<{
  staffOptions: StaffBreachStaffOption[]
  guideOptions: StaffBreachGuideOption[]
}> {
  const excludeStaffId = options.excludeStaffId?.trim() || null
  const sourceVenueIds = await staffShareSourceVenueIds()
  const [staff, guides] = await Promise.all([
    prisma.staff.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        ...operationalStaffWhere(),
        ...(excludeStaffId ? { id: { not: excludeStaffId } } : {}),
        ...staffVenueAccessWhere([venueId], sourceVenueIds),
      },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 500,
    }),
    prisma.guide.findMany({
      where: { venueId, deletedAt: null, status: 'PUBLISHED' },
      select: { id: true, title: true },
      orderBy: { title: 'asc' },
      take: 500,
    }),
  ])
  return {
    staffOptions: staff.map((person) => ({ id: person.id, name: personName(person) ?? '' })),
    guideOptions: guides.map((guide) => ({ id: guide.id, title: guide.title })),
  }
}

/** The session person's own record (used by the worker tile + own view). */
export async function ownBreachSummary(
  venueId: string,
  staffId: string,
): Promise<{ total: number; unacknowledged: number }> {
  const rows = await prisma.staffBreach.findMany({
    where: { venueId, staffId, deletedAt: null },
    select: { acknowledgedAt: true },
  })
  return {
    total: rows.length,
    unacknowledged: rows.filter((row) => !row.acknowledgedAt).length,
  }
}

/** Runs before create: a soft, non-blocking duplicate warning. */
async function hasOpenDuplicate(
  venueId: string,
  values: Pick<StaffBreachValues, 'staffId' | 'kind' | 'occurredOn'>,
): Promise<boolean> {
  const existing = await prisma.staffBreach.findFirst({
    where: {
      venueId,
      staffId: values.staffId,
      kind: values.kind,
      occurredOn: dateValue(values.occurredOn),
      status: 'OPEN',
      deletedAt: null,
    },
    select: { id: true },
  })
  return !!existing
}

export interface CreateStaffBreachArgs {
  venueId: string
  /** The manager who recorded it — always taken from the session. */
  reportedById: string
  /** Stamped from the route, never from the request body. */
  source: 'ADMIN' | 'WORKER'
  input: StaffBreachInput
  /** Venue-local today (YYYY-MM-DD) so today's breach is never "in the future". */
  today?: string
}

/**
 * Record one breach. The subject must work at the venue (404 otherwise, so a
 * cross-venue id cannot leak existence) and the correction guide, when sent,
 * must exist in the same venue. A linked guide is also assigned to the subject
 * best-effort, so it lands in their My Guides list — that can never block the
 * breach itself.
 */
export async function createStaffBreach(
  args: CreateStaffBreachArgs,
): Promise<{ ok: true; breach: StaffBreachRow; duplicate: boolean } | StaffBreachFailure> {
  const parsed = normaliseBreachInput(args.input, { today: args.today })
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const values = parsed.value

  if (values.staffId === args.reportedById) {
    return { ok: false, status: 422, error: 'YOU CANNOT RECORD A BREACH AGAINST YOURSELF' }
  }

  const sourceVenueIds = await staffShareSourceVenueIds()
  const subject = await prisma.staff.findFirst({
    where: {
      id: values.staffId,
      deletedAt: null,
      ...operationalStaffWhere(),
      ...staffVenueAccessWhere([args.venueId], sourceVenueIds),
    },
    select: { id: true },
  })
  if (!subject) return { ok: false, status: 404, error: 'STAFF NOT FOUND AT THIS VENUE' }

  if (values.linkedGuideId) {
    const guide = await prisma.guide.findFirst({
      where: {
        id: values.linkedGuideId,
        venueId: args.venueId,
        deletedAt: null,
        // Same set the picker offers: a crafted request must not attach (and
        // auto-assign) a draft correction guide.
        status: 'PUBLISHED',
      },
      select: { id: true },
    })
    if (!guide) return { ok: false, status: 400, error: 'GUIDE NOT FOUND IN THIS VENUE' }
  }

  const duplicate = await hasOpenDuplicate(args.venueId, values)

  const created = await prisma.staffBreach.create({
    data: {
      venueId: args.venueId,
      staffId: values.staffId,
      kind: values.kind,
      severity: values.severity,
      occurredOn: dateValue(values.occurredOn),
      summary: values.summary,
      detail: values.detail,
      status: 'OPEN',
      source: args.source,
      reportedById: args.reportedById,
      linkedGuideId: values.linkedGuideId,
    },
    include: breachInclude,
  })

  if (values.linkedGuideId) {
    try {
      await prisma.guideAssignment.upsert({
        where: { guideId_staffId: { guideId: values.linkedGuideId, staffId: values.staffId } },
        update: { deletedAt: null, assignedById: args.reportedById, reason: 'BREACH CORRECTION' },
        create: {
          guideId: values.linkedGuideId,
          staffId: values.staffId,
          assignedById: args.reportedById,
          reason: 'BREACH CORRECTION',
        },
      })
    } catch (error) {
      // The breach is already saved; an assignment failure must not lose it.
      console.error('staff breach guide assignment failed', error)
    }
  }

  return { ok: true, breach: toStaffBreachRow(created), duplicate }
}

export interface UpdateStaffBreachArgs {
  id: string
  venueId: string
  input: StaffBreachInput
  today?: string
}

/**
 * Edit the field set while the row is OPEN. A RESOLVED record is immutable
 * apart from REOPEN (the plan's "no editing a resolved record").
 */
export async function updateStaffBreach(
  args: UpdateStaffBreachArgs,
): Promise<{ ok: true; breach: StaffBreachRow } | StaffBreachFailure> {
  const existing = await prisma.staffBreach.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true, status: true, staffId: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }
  if (existing.status !== 'OPEN') {
    return { ok: false, status: 409, error: 'REOPEN THIS BREACH BEFORE EDITING IT' }
  }

  // The subject never changes — reuse the stored id so one validator covers
  // both create and edit.
  const parsed = normaliseBreachInput({ ...args.input, staffId: existing.staffId }, { today: args.today })
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const values = parsed.value

  if (values.linkedGuideId) {
    const guide = await prisma.guide.findFirst({
      where: {
        id: values.linkedGuideId,
        venueId: args.venueId,
        deletedAt: null,
        status: 'PUBLISHED',
      },
      select: { id: true },
    })
    if (!guide) return { ok: false, status: 400, error: 'GUIDE NOT FOUND IN THIS VENUE' }
  }

  // Conditional on OPEN: a concurrent RESOLVE must win rather than let an edit
  // land on a resolved row (same rule as the transition path).
  const result = await prisma.staffBreach.updateMany({
    where: {
      id: args.id,
      venueId: args.venueId,
      deletedAt: null,
      status: 'OPEN',
    },
    data: {
      kind: values.kind,
      severity: values.severity,
      occurredOn: dateValue(values.occurredOn),
      summary: values.summary,
      detail: values.detail,
      linkedGuideId: values.linkedGuideId,
    },
  })
  if (result.count === 0) {
    const current = await prisma.staffBreach.findFirst({
      where: { id: args.id, venueId: args.venueId, deletedAt: null },
      select: { status: true },
    })
    if (!current) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }
    return { ok: false, status: 409, error: 'REOPEN THIS BREACH BEFORE EDITING IT' }
  }

  const updated = await prisma.staffBreach.findUnique({
    where: { id: args.id },
    include: breachInclude,
  })
  if (!updated) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }
  return { ok: true, breach: toStaffBreachRow(updated) }
}

export interface TransitionStaffBreachArgs {
  id: string
  venueId: string
  action: StaffBreachAction
  /** The manager resolving / reopening. */
  byId: string
  note?: string | null
}

/**
 * OPEN → RESOLVED (note required) or RESOLVED → OPEN. A concurrent change is a
 * 409: the conditional `updateMany` means two managers tapping RESOLVE cannot
 * both overwrite the audit stamp. REOPEN clears the resolution so an OPEN row
 * never reads as resolved.
 */
export async function transitionStaffBreach(
  args: TransitionStaffBreachArgs,
): Promise<{ ok: true; breach: StaffBreachRow } | StaffBreachFailure> {
  const existing = await prisma.staffBreach.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true, status: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }

  const transitionError = breachTransitionError(existing.status, args.action)
  if (transitionError) return { ok: false, status: 409, error: transitionError }

  let note: string | null = null
  if (args.action === 'RESOLVE') {
    note = (args.note ?? '').trim().slice(0, STAFF_BREACH_NOTE_MAX)
    if (!note) return { ok: false, status: 422, error: 'ADD A NOTE EXPLAINING THE RESOLUTION' }
  }

  const result = await prisma.staffBreach.updateMany({
    where: {
      id: args.id,
      venueId: args.venueId,
      deletedAt: null,
      status: args.action === 'RESOLVE' ? 'OPEN' : 'RESOLVED',
    },
    data:
      args.action === 'RESOLVE'
        ? { status: 'RESOLVED', resolvedById: args.byId, resolvedAt: new Date(), resolutionNote: note }
        : { status: 'OPEN', resolvedById: null, resolvedAt: null, resolutionNote: null },
  })
  if (result.count === 0) {
    return { ok: false, status: 409, error: breachTransitionError(existing.status, args.action) ?? 'BREACH CHANGED' }
  }

  const updated = await prisma.staffBreach.findUnique({ where: { id: args.id }, include: breachInclude })
  if (!updated) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }
  return { ok: true, breach: toStaffBreachRow(updated) }
}

export interface AcknowledgeStaffBreachArgs {
  id: string
  venueId: string
  /** The subject — a breach can only be acknowledged by the person it names. */
  staffId: string
}

/**
 * The subject confirms they have seen their record. Independent of RESOLVE and
 * idempotent: a second tap returns the existing stamp instead of a 409.
 */
export async function acknowledgeStaffBreach(
  args: AcknowledgeStaffBreachArgs,
): Promise<{ ok: true; breach: StaffBreachRow; already: boolean } | StaffBreachFailure> {
  const existing = await prisma.staffBreach.findFirst({
    where: { id: args.id, venueId: args.venueId, staffId: args.staffId, deletedAt: null },
    select: { id: true, acknowledgedAt: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }

  if (!existing.acknowledgedAt) {
    await prisma.staffBreach.updateMany({
      where: { id: args.id, venueId: args.venueId, staffId: args.staffId, acknowledgedAt: null, deletedAt: null },
      data: { acknowledgedAt: new Date(), acknowledgedById: args.staffId },
    })
  }

  const updated = await prisma.staffBreach.findUnique({ where: { id: args.id }, include: breachInclude })
  if (!updated) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }
  return { ok: true, breach: toStaffBreachRow(updated), already: !!existing.acknowledgedAt }
}

/** Soft delete only — the audit row stays. */
export async function softDeleteStaffBreach(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | StaffBreachFailure> {
  const deleted = await prisma.staffBreach.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  if (deleted.count === 0) return { ok: false, status: 404, error: 'BREACH NOT FOUND' }
  return { ok: true }
}
