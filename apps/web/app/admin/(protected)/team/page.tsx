import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { prisma } from '@hospo-ops/db'
import { effectiveGrants, resolveAccess } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { TeamClient } from '@/components/admin/TeamClient'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function TeamPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const activeVenueId = resolveActiveVenueId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const pageVenueId = resolveActiveVenuePageId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const effectiveVenueId = activeVenueId

  const effective = await effectiveGrants(session.user.id, effectiveVenueId)
  const access = effective.grants
  const canEditAvailability = resolveAccess(access, 'team.availability.edit')

  // Venue-local today for the Clocks tab (#419). Absent under ALL VENUES so the
  // client falls back to the device-local day.
  let venueToday: string | undefined
  if (pageVenueId) {
    const venue = await prisma.venue.findUnique({
      where: { id: pageVenueId },
      select: { timezone: true },
    })
    venueToday = formatDateKey(getTodayDate(venue?.timezone ?? undefined))
  }

  return (
    <TeamClient
      role={uiAccessRole(session)}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      venueToday={venueToday}
      canEditAvailability={canEditAvailability}
      canViewStaffBreaches={resolveAccess(access, 'team.staffbreaches.view')}
      canCreateStaffBreaches={resolveAccess(access, 'team.staffbreaches.create')}
      canResolveStaffBreaches={resolveAccess(access, 'team.staffbreaches.resolve')}
      canViewMeetings={resolveAccess(access, 'team.meetings.view')}
      canManageMeetings={resolveAccess(access, 'team.meetings.manage')}
      canViewLicences={resolveAccess(access, 'team.licences.view')}
      canEditLicences={resolveAccess(access, 'team.licences.edit')}
      canManageWorkerProfiles={resolveAccess(access, 'team.staff.access')}
      canTransfer={resolveAccess(access, 'team.clocks.transfer')}
      canViewHiddenPay={await canViewHiddenPay(session, effectiveVenueId)}
      canViewContacts={resolveAccess(access, 'team.staff.contacts')}
      canEditContacts={
        resolveAccess(access, 'team.staff.contacts') &&
        resolveAccess(access, 'team.staff.edit')
      }
    />
  )
}
