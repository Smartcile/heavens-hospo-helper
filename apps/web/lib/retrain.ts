// Re-train propagation. When a task or guide changes "significantly", we post a
// must-acknowledge notice to the relevant people. Staff confirm on /w/notices
// (GOT IT); managers see who's across it on /admin/notices. This reuses the
// existing notice + ack infrastructure rather than inventing a new surface.
//
// Two targeting modes:
//   audiences  a group (department / section / position) — the task path.
//   staffIds   individual recipients (NoticeRecipient) — the guide path, so a
//              guide that only reaches someone via an individual assignment
//              still notifies them, and nobody outside the applicable set does.

import { prisma } from '@hospo-ops/db'
import { cleanNoticeAudiences } from '@/lib/notice-audience'

export interface RetrainNoticeOptions {
  venueId: string
  departmentId: string | null
  title: string
  summary?: string | null
  /** Mirror of the guide/task audiences; when empty, the department/venue fallback applies. */
  audiences?: readonly { kind: string; targetId: string }[] | null
  createdById?: string | null
  /** Per-person recipients. When supplied the notice reaches ONLY these people. */
  staffIds?: readonly string[] | null
}

/** Plain body copy shared by the public helper and the transactional guide path. */
export function retrainNoticeBody(title: string, summary?: string | null): string {
  const clean = summary?.trim()
  return clean
    ? `WHAT CHANGED: ${clean}\n\nReview the update, then tap GOT IT to confirm you're across it.`
    : `"${title}" was updated. Review the change, then tap GOT IT to confirm you're across it.`
}

/** `RE-TRAIN: <title>`, uppercased and capped to the notice title length. */
export function retrainNoticeTitle(title: string): string {
  return `RE-TRAIN: ${title}`.toUpperCase().slice(0, 120)
}

/** Trim, drop blanks and de-dupe a submitted recipient list. */
export function cleanRecipientIds(raw: readonly unknown[] | null | undefined): string[] {
  if (!raw) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const value of raw) {
    if (typeof value !== 'string') continue
    const id = value.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(id)
  }
  return out
}

/**
 * The `prisma.notice.create` data for a retrain notice. Exported so the guide
 * schedule can create it INSIDE its transaction (version bump + requests +
 * notice all land together, or none of them do).
 */
export function retrainNoticeCreateData(opts: RetrainNoticeOptions) {
  const audiences = cleanNoticeAudiences(opts.audiences)
  return {
    venueId: opts.venueId,
    departmentId: opts.departmentId, // null = whole venue (unless recipients narrow it)
    title: retrainNoticeTitle(opts.title),
    body: retrainNoticeBody(opts.title, opts.summary),
    priority: 'IMPORTANT' as const,
    requiresAck: true,
    pinned: true,
    startsAt: new Date(),
    createdById: opts.createdById ?? null,
    ...(audiences.length ? { audiences: { create: audiences } } : {}),
  }
}

/** NoticeRecipient rows for a list of people. */
export function retrainRecipientRows(noticeId: string, staffIds: readonly string[]) {
  return cleanRecipientIds(staffIds).map((staffId) => ({ noticeId, staffId }))
}

export async function postRetrainNotice(opts: RetrainNoticeOptions): Promise<void> {
  const recipients = cleanRecipientIds(opts.staffIds)

  // Task path (no per-person targeting): one notice write, unchanged.
  if (!recipients.length) {
    await prisma.notice.create({ data: retrainNoticeCreateData(opts) })
    return
  }

  // Per-person path: the notice and its recipients must land together. A notice
  // that exists without its recipient rows would silently become whole-venue.
  await prisma.$transaction(async (tx) => {
    const notice = await tx.notice.create({
      data: retrainNoticeCreateData(opts),
      select: { id: true },
    })
    await tx.noticeRecipient.createMany({ data: retrainRecipientRows(notice.id, recipients) })
  })
}
