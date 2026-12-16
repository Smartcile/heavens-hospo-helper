import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'
import { ExecutionClient } from '@/components/admin/ExecutionClient'

export default async function ExecutionPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const activeVenueId = resolveActiveVenuePageId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)

  return (
    <ExecutionClient
      role={session.user.role}
      sessionVenueId={session.user.venueId}
      defaultVenueId={activeVenueId}
    />
  )
}
