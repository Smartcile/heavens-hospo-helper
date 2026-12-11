import { OrganisationClient } from '@/components/admin/OrganisationClient'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId } from '@/lib/active-venue'

export default async function VenuesPage() {
  const session = await getServerSession(authOptions)
  const activeVenueId = resolveActiveVenueId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  return (
    <OrganisationClient
      role={session!.user.role}
      sessionVenueId={session!.user.venueId}
      defaultVenueId={activeVenueId || undefined}
    />
  )
}
