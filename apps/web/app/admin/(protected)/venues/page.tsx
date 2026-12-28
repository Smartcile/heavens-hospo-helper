import { OrganisationClient } from '@/components/admin/OrganisationClient'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function VenuesPage() {
  const session = await getServerSession(authOptions)
  const activeVenueId = resolveActiveVenuePageId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  return (
    <OrganisationClient
      role={uiAccessRole(session)}
      sessionVenueId={session!.user.venueId}
      defaultVenueId={activeVenueId}
    />
  )
}
