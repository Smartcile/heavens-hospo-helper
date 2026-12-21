import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'
import { SalesReportClient } from '@/components/admin/SalesReportClient'

export const dynamic = 'force-dynamic'

export default async function SalesPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const venueId = resolveActiveVenuePageId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )

  return (
    <div className="min-h-screen bg-black p-4 md:p-6">
      <SalesReportClient venueId={venueId} />
    </div>
  )
}
