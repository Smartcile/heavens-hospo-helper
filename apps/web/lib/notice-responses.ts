// Who a notice reaches, joined to acknowledgements. The admin notices list
// (`applicableCount`) and the admin acks modal used to disagree because the
// modal ignored audiences; this is the single resolver both use now, and the
// worker acks / manage routes reuse it. Pure and Prisma-free so it can be
// unit-tested and imported by any route without pulling in the pg driver.

import { noticeAppliesTo, type NoticeAudienceRow, type NoticeTargeting } from './notice-audience'

export interface NoticeResponseStaff {
  id: string
  firstName: string
  lastName: string
  departmentId: string | null
  sectionIds: ReadonlySet<string>
  positionIds: ReadonlySet<string>
  /** Optional so a caller that already filtered can omit them. */
  isActive?: boolean
  deletedAt?: Date | null
}

export interface NoticeAckRow {
  staffId: string
  ackedAt: Date | null
}

export interface NoticeResponseRow {
  id: string
  name: string
  acked: boolean
  ackedAt: Date | null
}

export interface NoticeResponseSummary {
  applicable: number
  acked: number
}

/**
 * The applicable, active people for a notice, with their ack state. A notice
 * with no audiences, no department and no recipients is whole-venue; anything
 * narrower is resolved by the shared `noticeAppliesTo` predicate.
 */
export function buildNoticeResponseRows(
  notice: NoticeTargeting,
  staff: readonly NoticeResponseStaff[],
  acks: readonly NoticeAckRow[],
): NoticeResponseRow[] {
  const ackMap = new Map(acks.map((a) => [a.staffId, a.ackedAt]))
  return staff
    .filter((person) => person.isActive !== false && person.deletedAt == null)
    .filter((person) =>
      noticeAppliesTo(notice, {
        staffId: person.id,
        departmentId: person.departmentId,
        sectionIds: person.sectionIds,
        positionIds: person.positionIds,
      }),
    )
    .map((person) => ({
      id: person.id,
      name: `${person.firstName} ${person.lastName}`,
      acked: ackMap.has(person.id),
      ackedAt: ackMap.get(person.id) ?? null,
    }))
}

export function summariseNoticeResponses(rows: readonly NoticeResponseRow[]): NoticeResponseSummary {
  return { applicable: rows.length, acked: rows.filter((r) => r.acked).length }
}

/** Normalise a Prisma audience row to the shared targeting shape. */
export function noticeAudienceRows(audiences: readonly { kind: string; targetId: string }[]): NoticeAudienceRow[] {
  return audiences.map((a) => ({ kind: a.kind as NoticeAudienceRow['kind'], targetId: a.targetId }))
}
