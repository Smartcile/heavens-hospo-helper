// Server half of calendar notifications (Phase 1 of #269). Prisma only —
// never imported by a client component.

import { prisma } from '@hospo-ops/db'
import type { NotificationAudienceStaff } from '@/lib/calendar-notifications'
import { operationalStaffWhere } from '@/lib/staff-profile'

/** Active staff + their section/position memberships, for target resolution. */
export async function loadNotificationStaff(venueId: string): Promise<NotificationAudienceStaff[]> {
  const rows = await prisma.staff.findMany({
    where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
    select: {
      id: true,
      role: true,
      departmentId: true,
      sections: { select: { sectionId: true } },
      positions: { select: { positionId: true } },
    },
  })
  return rows.map((s) => ({
    id: s.id,
    role: s.role,
    departmentId: s.departmentId,
    sectionIds: new Set(s.sections.map((x) => x.sectionId)),
    positionIds: new Set(s.positions.map((x) => x.positionId)),
  }))
}

/** Clean a submitted specific-people list into unique trimmed ids. */
export function cleanStaffIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return [
    ...new Set(
      raw
        .filter((v): v is string => typeof v === 'string')
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ]
}
