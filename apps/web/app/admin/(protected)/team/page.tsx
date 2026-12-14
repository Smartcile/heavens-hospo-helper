import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { prisma } from '@hospo-ops/db'
import { resolveAccess } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'
import { TeamClient } from '@/components/admin/TeamClient'

export default async function TeamPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const activeVenueId = resolveActiveVenueId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const pageVenueId = resolveActiveVenuePageId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const effectiveVenueId = activeVenueId

  const staff = session.user.role === 'MANAGER'
    ? await prisma.staff.findUnique({ where: { id: session.user.id }, select: { restricted: true } })
    : null
  const grants = staff?.restricted
    ? await prisma.staffPermission.findMany({
        where: { staffId: session.user.id, venueId: effectiveVenueId, deletedAt: null },
        select: { permissionKey: true },
      })
    : []
  const canEditAvailability = resolveAccess(
    { role: session.user.role, restricted: staff?.restricted ?? false, grants: grants.map((g) => g.permissionKey) },
    'team.availability.edit',
  )
  const access = {
    role: session.user.role,
    restricted: staff?.restricted ?? false,
    grants: grants.map((g) => g.permissionKey),
  }

  return (
    <TeamClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      canEditAvailability={canEditAvailability}
      canViewStaffBreaches={resolveAccess(access, 'team.staffbreaches.view')}
      canCreateStaffBreaches={resolveAccess(access, 'team.staffbreaches.create')}
      canResolveStaffBreaches={resolveAccess(access, 'team.staffbreaches.resolve')}
      canViewMeetings={resolveAccess(access, 'team.meetings.view')}
      canManageMeetings={resolveAccess(access, 'team.meetings.manage')}
      canViewLicences={resolveAccess(access, 'team.licences.view')}
      canEditLicences={resolveAccess(access, 'team.licences.edit')}
    />
  )
}
