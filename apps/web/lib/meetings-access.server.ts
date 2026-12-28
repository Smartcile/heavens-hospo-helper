// One permission resolver for the meeting routes (#631): admin-side access is
// purely the permission keys granted by the live Access Role at the venue.

import { effectiveGrants, resolveAccess } from '@/lib/permissions'

export interface MeetingAccess {
  can: (key: string) => boolean
  canView: boolean
  canManage: boolean
  canCreateTask: boolean
}

interface SessionLike {
  user: { id: string }
}

export async function meetingAccessFor(
  session: SessionLike | null,
  venueId: string | null,
): Promise<MeetingAccess> {
  if (!session || !venueId) {
    return {
      can: () => false,
      canView: false,
      canManage: false,
      canCreateTask: false,
    }
  }

  const effective = await effectiveGrants(session.user.id, venueId)
  const can = (key: string) => resolveAccess(effective.grants, key)
  return {
    can,
    canView: can('team.meetings.view'),
    canManage: can('team.meetings.manage'),
    canCreateTask: can('execution.tasks.create'),
  }
}
