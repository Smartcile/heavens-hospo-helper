// Venue ownership checks for notice targeting. NoticeAudience.targetId is
// polymorphic (no FK), so the worker authoring routes must prove every picked
// department / section / position belongs to the worker's venue before writing
// (the admin POST did not, and the worker routes must not copy that gap).

import { prisma } from '@hospo-ops/db'
import type { NoticeAudienceRow } from '@/lib/notice-audience'

const TARGET_LABEL: Record<NoticeAudienceRow['kind'], string> = {
  DEPARTMENT: 'DEPARTMENT',
  SECTION: 'SECTION',
  POSITION: 'POSITION',
}

/**
 * Returns an error message when the legacy department or any audience target is
 * not live in the venue, otherwise null. Kinds are grouped so one query per
 * kind is enough regardless of how many targets were picked.
 */
export async function validateNoticeTargets(
  venueId: string,
  departmentId: string | null,
  audiences: readonly NoticeAudienceRow[],
): Promise<string | null> {
  const bad = (kind: string) => `A TARGETED ${kind} DOES NOT BELONG TO THIS VENUE`

  if (departmentId) {
    const department = await prisma.department.count({
      where: { id: departmentId, venueId, deletedAt: null },
    })
    if (department !== 1) return bad('DEPARTMENT')
  }

  const byKind = new Map<NoticeAudienceRow['kind'], string[]>()
  for (const audience of audiences) {
    const ids = byKind.get(audience.kind) ?? []
    if (!ids.includes(audience.targetId)) ids.push(audience.targetId)
    byKind.set(audience.kind, ids)
  }

  for (const [kind, ids] of byKind) {
    const where = { id: { in: ids }, venueId, deletedAt: null }
    const found =
      kind === 'DEPARTMENT'
        ? await prisma.department.count({ where })
        : kind === 'SECTION'
          ? await prisma.section.count({ where })
          : await prisma.position.count({ where })
    if (found !== ids.length) return bad(TARGET_LABEL[kind])
  }

  return null
}
