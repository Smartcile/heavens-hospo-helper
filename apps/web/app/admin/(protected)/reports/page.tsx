import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'
import { ReportsClient } from '@/components/admin/ReportsClient'
import { uiAccessRole } from '@/lib/access-tier.server'

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Record<string, string | string[] | undefined>
}) {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const pageVenueId = resolveActiveVenuePageId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  const rawStaffId = searchParams?.staffId
  const initialStaffId =
    typeof rawStaffId === 'string' ? rawStaffId : Array.isArray(rawStaffId) ? rawStaffId[0] : undefined
  return (
    <ReportsClient
      role={uiAccessRole(session)}
      sessionVenueId={session.user.venueId}
      defaultVenueId={pageVenueId}
      initialStaffId={initialStaffId}
    />
  )
}
