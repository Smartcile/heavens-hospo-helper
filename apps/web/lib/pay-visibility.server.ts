// Server half of hidden pay visibility (#453).
//
// Deliberately NOT `resolveAccess` / `effectiveGrants`: an unrestricted
// MANAGER passes every ordinary permission key, but hidden pay stays hidden
// until the person is explicitly granted `team.payroll.viewhidden` at this
// venue (a live StaffPermission row, or a live custom AccessRole carrying the
// key). ADMIN always sees/toggles hidden pay; floor STAFF never do.

import type { Session } from 'next-auth'
import { prisma } from '@hospo-ops/db'
import { HIDDEN_PAY_PERMISSION_KEY } from '@/lib/pay-visibility'

export async function hasHiddenPayGrant(
  staffId: string,
  venueId: string | null | undefined,
): Promise<boolean> {
  if (!staffId || !venueId) return false
  const [manual, roleAssignment] = await Promise.all([
    prisma.staffPermission.findFirst({
      where: { staffId, venueId, permissionKey: HIDDEN_PAY_PERMISSION_KEY, deletedAt: null },
      select: { id: true },
    }),
    prisma.staffAccessRole.findFirst({
      where: {
        staffId,
        venueId,
        deletedAt: null,
        role: {
          deletedAt: null,
          isActive: true,
          permissions: { some: { permissionKey: HIDDEN_PAY_PERMISSION_KEY } },
        },
      },
      select: { id: true },
    }),
  ])
  return Boolean(manual || roleAssignment)
}

/** ADMIN, or a MANAGER explicitly granted hidden-pay access at this venue. */
export async function canViewHiddenPay(
  session: Session | null,
  venueId: string | null | undefined,
): Promise<boolean> {
  if (!session) return false
  if (session.user.role === 'ADMIN') return true
  if (session.user.role !== 'MANAGER') return false
  return hasHiddenPayGrant(session.user.id, venueId)
}
