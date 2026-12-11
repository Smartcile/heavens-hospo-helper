import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'
import { ReportsClient } from '@/components/admin/ReportsClient'

export default async function ReportsPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const pageVenueId = resolveActiveVenuePageId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  return (
    <ReportsClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
    />
  )
}
