import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { cookies } from 'next/headers'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'
import { ComplianceClient } from '@/components/admin/ComplianceClient'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function CompliancePage() {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const activeVenueId = resolveActiveVenuePageId(session, cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null)

  return (
    <ComplianceClient
      role={uiAccessRole(session)}
      sessionVenueId={session.user.venueId}
      defaultVenueId={activeVenueId}
    />
  )
}
