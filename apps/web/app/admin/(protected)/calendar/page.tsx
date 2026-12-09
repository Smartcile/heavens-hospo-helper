import { CalendarClient } from '@/components/admin/CalendarClient'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { resolveAccess } from '@/lib/permissions'
import { resolveEffectiveVenueId } from '@/lib/venue-scope'

export default async function CalendarPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const cookieStore = cookies()
  const cookieVenueId = cookieStore.get('admin-active-venue')?.value ?? null
  const activeVenueId =
    session.user.role === 'MANAGER'
      ? resolveEffectiveVenueId(session, cookieVenueId) ?? session.user.venueId
      : cookieVenueId ?? session.user.defaultVenueId ?? undefined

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

  return (
    <CalendarClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={activeVenueId}
      canNotify={canNotify}
      canViewMeetings={canViewMeetings}
    />
  )
}
