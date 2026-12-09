// One permission resolver for the meeting routes. ADMIN and an unrestricted
// MANAGER keep full access; a restricted MANAGER gets only their grants; a
// floor STAFF member gets nothing (admin routes are not for the floor).

import { prisma } from '@hospo-ops/db'
import { resolveAccess } from '@/lib/permissions'

export interface MeetingAccess {
  can: (key: string) => boolean
  canView: boolean
  canManage: boolean
  canCreateTask: boolean
}

interface SessionLike {
  user: { id: string; role: string }
}

export async function meetingAccessFor(
  session: SessionLike | null,
  venueId: string | null,
): Promise<MeetingAccess> {
  if (!session) {
    return {
      can: () => false,
      canView: false,
      canManage: false,
      canCreateTask: false,
    }
  }

  if (session.user.role === 'ADMIN') {
    return { can: () => true, canView: true, canManage: true, canCreateTask: true }
  }

  if (session.user.role !== 'MANAGER' || !venueId) {
    return { can: () => false, canView: false, canManage: false, canCreateTask: false }
  }

  const staff = await prisma.staff.findUnique({
    where: { id: session.user.id },
    select: { restricted: true },
  })
  if (!staff?.restricted) {
    return { can: () => true, canView: true, canManage: true, canCreateTask: true }
  }

  const grants = await prisma.staffPermission.findMany({
    where: { staffId: session.user.id, venueId, deletedAt: null },
    select: { permissionKey: true },
  })
  const access = {
    role: session.user.role,
    restricted: true,
    grants: grants.map((grant) => grant.permissionKey),
  }
  const can = (key: string) => resolveAccess(access, key)
  return {
    can,
    canView: can('team.meetings.view'),
    canManage: can('team.meetings.manage'),
    canCreateTask: can('execution.tasks.create'),
  }
}
