import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, sessionGrantedAreas } from '@/lib/permissions'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId, resolveActiveVenuePageId } from '@/lib/active-venue'
import { EventsClient } from '@/components/admin/EventsClient'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function EventsPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const activeVenueId = resolveActiveVenueId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const pageVenueId = resolveActiveVenuePageId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)
  const venueId = activeVenueId || session.user.venueId
  const [grantedAreas, venue, canCelebrate, canRequestReview] = await Promise.all([
    sessionGrantedAreas(session, activeVenueId),
    venueId ? prisma.venue.findUnique({ where: { id: venueId }, select: { timezone: true } }) : null,
    venueId
      ? Promise.all([
          canAccessAtVenue(session, venueId, 'events.events.view'),
          canAccessAtVenue(session, venueId, 'performance.giftcards.view'),
        ]).then(([eventsView, giftCards]) => eventsView && giftCards)
      : Promise.resolve(false),
    venueId
      ? Promise.all([
          canAccessAtVenue(session, venueId, 'events.events.view'),
          canAccessAtVenue(session, venueId, 'feedback.requests.manage'),
        ]).then(([eventsView, requestsManage]) => eventsView && requestsManage)
      : Promise.resolve(false),
  ])

  return (
    <EventsClient
      role={uiAccessRole(session)}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      grantedAreas={grantedAreas}
      venueTimezone={venue?.timezone ?? null}
      canCelebrate={canCelebrate}
      canRequestReview={canRequestReview}
    />
  )
}
