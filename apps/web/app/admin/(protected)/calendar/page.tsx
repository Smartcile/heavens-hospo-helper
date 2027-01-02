import { CalendarClient } from '@/components/admin/CalendarClient'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { effectiveGrants, resolveAccess } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'
import { uiAccessRole } from '@/lib/access-tier.server'
import { CLOSED_DAY_WRITE_PERMISSIONS, hasAnyGrant } from '@/lib/closed-days'

export default async function CalendarPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const cookieStore = cookies()
  const activeVenueId = resolveActiveVenueId(session, cookieStore.get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const pageVenueId = resolveActiveVenuePageId(session, cookieStore.get(ACTIVE_VENUE_COOKIE)?.value ?? null)

  const effective = await effectiveGrants(session.user.id, activeVenueId)
  const canNotify = resolveAccess(effective.grants, 'calendar.calendar.notify')
  const canViewMeetings = resolveAccess(effective.grants, 'team.meetings.view')
  const canViewLicences = resolveAccess(effective.grants, 'team.licences.view')
  const canViewSupplierDeliveries = resolveAccess(effective.grants, 'ops.inventory.view')
  const canEditClosures = hasAnyGrant(effective.grants, CLOSED_DAY_WRITE_PERMISSIONS)

  return (
    <CalendarClient
      role={uiAccessRole(session)}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      canNotify={canNotify}
      canViewMeetings={canViewMeetings}
      canViewLicences={canViewLicences}
      canViewSupplierDeliveries={canViewSupplierDeliveries}
      canEditClosures={canEditClosures}
    />
  )
}
