import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import {
  ACTIVE_VENUE_COOKIE,
  resolveActiveVenuePageId,
} from '@/lib/active-venue'
import { NoticesClient } from '@/components/admin/NoticesClient'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function NoticesPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const cookieStore = cookies()
  const pageVenueId = resolveActiveVenuePageId(
    session,
    cookieStore.get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )

  return (
    <div className="space-y-4">
      <div className="p-4 md:p-6 pb-0">
        <VenueScopeNotice />
      </div>
      <NoticesClient
        role={uiAccessRole(session)}
        sessionVenueId={session.user.venueId}
        defaultVenueId={pageVenueId}
      />
    </div>
  )
}
