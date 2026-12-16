// Scheduling retraining for a guide — the server half.
//
// Only the people the guide APPLIES to are asked: an individual assignment, an
// onboarding guide, or a section / position / department audience (the same
// `guideSource` predicate as the guide lists). People who already completed
// after the declared content change, and people who already have a pending
// request, are skipped — never asked twice, never nagged about a version they
// have already read.
//
// Prisma-backed: never import from a client component.

import { prisma } from '@hospo-ops/db'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { guideSource, type GuideAudienceRow, type GuideSource, type StaffContext } from '@/lib/guides'
import { retrainNoticeCreateData, retrainRecipientRows } from '@/lib/retrain'

export type RetrainPersonStatus = 'ASK' | 'ALREADY_COMPLETED' | 'ALREADY_REQUESTED'

export interface RetrainPerson {
  staffId: string
  name: string
  /** Why the guide reaches this person (ASSIGNED / ONBOARDING / …). */
  source: GuideSource
  completionAt: string | null
  status: RetrainPersonStatus
}

export interface GuideRetrainPreview {
  guideId: string
  guideTitle: string
  guideStatus: string
  isTracked: boolean
  /** Guards a double submit — the schedule only bumps THIS version. */
  guideVersion: number
  /** The content stamp that will be declared significant. */
  changeAt: string
  people: RetrainPerson[]
  applicable: number
  willAsk: number
  alreadyCompleted: number
  alreadyRequested: number
  canSchedule: boolean
  /** Why scheduling is not possible / would write nothing. */
  blockedReason: string | null
}

/**
 * The preview plus the exact stored stamps the schedule must re-match. Kept
 * internal so the API payload stays people + counts, while a conditional bump
 * can prove nothing was saved between preview and schedule.
 */
interface RetrainContext {
  preview: GuideRetrainPreview
  guard: {
    version: number
    lastContentChangeAt: Date | null
    updatedAt: Date
  }
}

/** One guide load + four batched reads; shared by preview and schedule. */
async function loadRetrainContext(args: {
  venueId: string
  guideId: string
}): Promise<RetrainContext | null> {
  const guide = await prisma.guide.findFirst({
    where: { id: args.guideId, venueId: args.venueId, deletedAt: null },
    select: {
      id: true,
      title: true,
      status: true,
      isTracked: true,
      version: true,
      isOnboarding: true,
      departmentId: true,
      lastContentChangeAt: true,
      updatedAt: true,
      audiences: { select: { kind: true, targetId: true } },
    },
  })
  if (!guide) return null

  const [staff, assignments, completions, requests] = await Promise.all([
    prisma.staff.findMany({
      where: { venueId: args.venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        departmentId: true,
        sections: { select: { sectionId: true } },
        positions: { select: { positionId: true } },
      },
      orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
    }),
    prisma.guideAssignment.findMany({
      where: { guideId: guide.id, deletedAt: null },
      select: { staffId: true },
    }),
    prisma.guideCompletion.findMany({
      where: { guideId: guide.id },
      select: { staffId: true, completedAt: true },
    }),
    prisma.guideRetrainRequest.findMany({
      where: { venueId: args.venueId, guideId: guide.id, status: 'PENDING', deletedAt: null },
      select: { staffId: true },
    }),
  ])

  const assignedStaff = new Set(assignments.map((a) => a.staffId))
  const completedAt = new Map(completions.map((c) => [c.staffId, c.completedAt]))
  const pending = new Set(requests.map((r) => r.staffId))
  // A deferred schedule declares the latest CONTENT edit; a legacy guide with no
  // content stamp falls back to updatedAt so the first declaration is meaningful.
  const changeAt = guide.lastContentChangeAt ?? guide.updatedAt

  const audience: GuideAudienceRow[] = guide.audiences
  const people: RetrainPerson[] = []
  for (const person of staff) {
    const ctx: StaffContext = {
      departmentId: person.departmentId,
      sectionIds: new Set(person.sections.map((s) => s.sectionId)),
      positionIds: new Set(person.positions.map((p) => p.positionId)),
      // guideSource asks "is THIS guide assigned?", so the set is either this
      // guide's id or empty for the person — never the raw staffId list.
      assignedGuideIds: new Set(assignedStaff.has(person.id) ? [guide.id] : []),
    }
    const source = guideSource(
      {
        id: guide.id,
        isOnboarding: guide.isOnboarding,
        departmentId: guide.departmentId,
        audiences: audience,
      },
      ctx,
    )
    if (!source) continue

    const done = completedAt.get(person.id) ?? null
    let status: RetrainPersonStatus
    if (pending.has(person.id)) status = 'ALREADY_REQUESTED'
    else if (done && done.getTime() >= changeAt.getTime()) status = 'ALREADY_COMPLETED'
    else status = 'ASK'

    people.push({
      staffId: person.id,
      name: `${person.lastName}, ${person.firstName}`,
      source,
      completionAt: done ? done.toISOString() : null,
      status,
    })
  }

  const willAsk = people.filter((p) => p.status === 'ASK').length
  const alreadyCompleted = people.filter((p) => p.status === 'ALREADY_COMPLETED').length
  const alreadyRequested = people.filter((p) => p.status === 'ALREADY_REQUESTED').length

  let blockedReason: string | null = null
  if (guide.status !== 'PUBLISHED') blockedReason = 'PUBLISH THE GUIDE BEFORE SCHEDULING RETRAINING'
  else if (!guide.isTracked) blockedReason = 'REFERENCE GUIDES ARE NOT TRACKED — THERE IS NOBODY TO RETRAIN'
  else if (people.length === 0) blockedReason = 'NOBODY SEES THIS GUIDE — ADD AN AUDIENCE OR ASSIGN IT FIRST'

  return {
    preview: {
      guideId: guide.id,
      guideTitle: guide.title,
      guideStatus: guide.status,
      isTracked: guide.isTracked,
      guideVersion: guide.version,
      changeAt: changeAt.toISOString(),
      people,
      applicable: people.length,
      willAsk,
      alreadyCompleted,
      alreadyRequested,
      canSchedule: blockedReason === null,
      blockedReason,
    },
    guard: {
      version: guide.version,
      lastContentChangeAt: guide.lastContentChangeAt,
      updatedAt: guide.updatedAt,
    },
  }
}

/**
 * Everyone the guide applies to, with what scheduling would do to each. Fixed
 * query count (5) regardless of venue size.
 */
export async function previewGuideRetrain(args: {
  venueId: string
  guideId: string
}): Promise<GuideRetrainPreview | null> {
  const context = await loadRetrainContext(args)
  return context?.preview ?? null
}

export type ScheduleRetrainOutcome =
  | {
      ok: true
      scheduled: number
      noticeId: string | null
      alreadyCompleted: number
      alreadyRequested: number
      /** Set when nobody needed asking (nothing was written). */
      message: string | null
    }
  | { ok: false; status: number; error: string }

class RetrainVersionConflict extends Error {}

/**
 * Declare the current content a retraining event: bump the version, stamp
 * `lastSignificantChangeAt`, raise one request per applicable person and post
 * one pinned must-ack notice addressed to exactly those people — all in one
 * transaction so a half-scheduled guide cannot exist.
 */
export async function scheduleGuideRetrain(args: {
  venueId: string
  guideId: string
  requestedById?: string | null
  summary?: string | null
}): Promise<ScheduleRetrainOutcome> {
  const context = await loadRetrainContext({ venueId: args.venueId, guideId: args.guideId })
  if (!context) return { ok: false, status: 404, error: 'GUIDE NOT FOUND' }
  const { preview, guard } = context
  if (!preview.canSchedule) {
    return { ok: false, status: 422, error: preview.blockedReason ?? 'CANNOT SCHEDULE RETRAINING' }
  }

  const ask = preview.people.filter((p) => p.status === 'ASK').map((p) => p.staffId)
  if (!ask.length) {
    return {
      ok: true,
      scheduled: 0,
      noticeId: null,
      alreadyCompleted: preview.alreadyCompleted,
      alreadyRequested: preview.alreadyRequested,
      message: 'EVERYONE IS ALREADY CURRENT — NOTHING WAS SCHEDULED',
    }
  }

  const summary = args.summary?.trim() || null
  const changeAt = new Date(preview.changeAt)

  try {
    const noticeId = await prisma.$transaction(async (tx) => {
      // Conditional on EXACTLY what the preview described: still live, still the
      // same version, and no save (content or cosmetic) in between — updatedAt
      // moves on every write, so a concurrent edit can never be silently
      // declared significant. A loser writes nothing and gets a 409.
      const bumped = await tx.guide.updateMany({
        where: {
          id: args.guideId,
          deletedAt: null,
          version: guard.version,
          lastContentChangeAt: guard.lastContentChangeAt,
          updatedAt: guard.updatedAt,
        },
        data: { version: { increment: 1 }, lastSignificantChangeAt: changeAt },
      })
      if (bumped.count === 0) throw new RetrainVersionConflict()

      await tx.guideRetrainRequest.createMany({
        data: ask.map((staffId) => ({
          venueId: args.venueId,
          staffId,
          guideId: args.guideId,
          reason: summary ?? 'SIGNIFICANT GUIDE CHANGE',
          requestedById: args.requestedById ?? null,
        })),
      })

      const notice = await tx.notice.create({
        data: retrainNoticeCreateData({
          venueId: args.venueId,
          departmentId: null, // reaches the recipients, not the whole venue
          title: preview.guideTitle,
          summary,
          createdById: args.requestedById ?? null,
        }),
        select: { id: true },
      })
      await tx.noticeRecipient.createMany({ data: retrainRecipientRows(notice.id, ask) })
      return notice.id
    })

    return {
      ok: true,
      scheduled: ask.length,
      noticeId,
      alreadyCompleted: preview.alreadyCompleted,
      alreadyRequested: preview.alreadyRequested,
      message: null,
    }
  } catch (error) {
    if (error instanceof RetrainVersionConflict) {
      return { ok: false, status: 409, error: 'THIS GUIDE CHANGED WHILE SCHEDULING — TRY AGAIN' }
    }
    throw error
  }
}
