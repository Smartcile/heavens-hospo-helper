import { CalendarClient } from '@/components/admin/CalendarClient'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { resolveAccess } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'

export default async function CalendarPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const cookieStore = cookies()
  const activeVenueId = resolveActiveVenueId(session, cookieStore.get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const pageVenueId = resolveActiveVenuePageId(session, cookieStore.get(ACTIVE_VENUE_COOKIE)?.value ?? null)

  const staff = session.user.role === 'MANAGER'
    ? await prisma.staff.findUnique({ where: { id: session.user.id }, select: { restricted: true } })
    : null
  const grants = staff?.restricted
    ? await prisma.staffPermission.findMany({
        where: { staffId: session.user.id, venueId: activeVenueId, deletedAt: null },
        select: { permissionKey: true },
      })
    : []
  const access = {
    role: session.user.role,
    restricted: staff?.restricted ?? false,
    grants: grants.map((g) => g.permissionKey),
  }
  const canNotify = resolveAccess(access, 'calendar.calendar.notify')
  const canViewMeetings = resolveAccess(access, 'team.meetings.view')
  const canViewLicences = resolveAccess(access, 'team.licences.view')

  return (
    <CalendarClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      canNotify={canNotify}
      canViewMeetings={canViewMeetings}
      canViewLicences={canViewLicences}
    />
  )
}
