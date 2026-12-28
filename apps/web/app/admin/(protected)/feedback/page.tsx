import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { canAccessAtVenue } from '@/lib/permissions'
import { getTodayDate } from '@/lib/utils'
import { FeedbackClient } from '@/components/admin/FeedbackClient'
import { uiAccessRole } from '@/lib/access-tier.server'

export const dynamic = 'force-dynamic'

export default async function FeedbackPage({
  searchParams,
}: {
  searchParams?: Record<string, string | string[] | undefined>
}) {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const pageVenueId = resolveActiveVenuePageId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  const accessibleVenueIds = getAccessibleVenueIds(session)
  const venueRows =
    accessibleVenueIds.length > 0
      ? await prisma.venue.findMany({
          where: { id: { in: accessibleVenueIds }, deletedAt: null },
          select: { id: true, name: true, timezone: true },
          orderBy: { name: 'asc' },
        })
      : []
  const activeVenue = venueRows.find((venue) => venue.id === pageVenueId)
  const today = getTodayDate(activeVenue?.timezone ?? process.env.DEFAULT_TIMEZONE).toISOString().slice(0, 10)
  const tabRaw = Array.isArray(searchParams?.tab) ? searchParams?.tab[0] : searchParams?.tab
  const initialTab =
    tabRaw === 'reports'
      ? 'reports'
      : tabRaw === 'sources'
        ? 'sources'
        : tabRaw === 'requests'
          ? 'requests'
          : 'inbox'

  const [canViewRequests, canManageRequests] = await Promise.all([
    canAccessAtVenue(session, pageVenueId, 'feedback.requests.view'),
    canAccessAtVenue(session, pageVenueId, 'feedback.requests.manage'),
  ])

  return (
    <div className="min-h-screen bg-black p-4 md:p-6 space-y-4">
      <FeedbackClient
        venueId={pageVenueId}
        venues={venueRows.map((venue) => ({ id: venue.id, name: venue.name }))}
        today={today}
        role={uiAccessRole(session)}
        initialTab={initialTab}
        initialCanViewRequests={canViewRequests}
        initialCanManageRequests={canManageRequests}
      />
    </div>
  )
}
