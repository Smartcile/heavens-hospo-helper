import { GiftCardsClient } from '@/components/admin/GiftCardsClient'
import { VenueScopeNotice } from '@/components/admin/VenueScopeNotice'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getTodayDate } from '@/lib/utils'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenuePageId } from '@/lib/active-venue'

export const dynamic = 'force-dynamic'

/**
 * The current calendar year for the ACTIVE venue (its own timezone, falling
 * back to DEFAULT_TIMEZONE) — the gift card page defaults its YEAR filter to
 * this so a refresh always shows this year's cards per the server's clock.
 */
async function currentVenueYear(venueId: string): Promise<number> {
  const venue = venueId
    ? await prisma.venue.findUnique({ where: { id: venueId }, select: { timezone: true } }).catch(() => null)
    : null
  return getTodayDate(venue?.timezone ?? process.env.DEFAULT_TIMEZONE).getUTCFullYear()
}

export default async function GiftCardsPage() {
  const session = await getServerSession(authOptions)
  if (!session) return null
  const pageVenueId = resolveActiveVenuePageId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )
  const year = await currentVenueYear(pageVenueId)
  return (
    <div className="min-h-screen bg-black p-4 md:p-6 space-y-4">
      <VenueScopeNotice />
      {pageVenueId ? (
        <GiftCardsClient defaultYear={String(year)} venueId={pageVenueId} />
      ) : (
        <p className="font-mono text-xs uppercase border border-warning px-3 py-2 text-warning">
          SELECT A VENUE IN THE LEFT PANEL TO MANAGE GIFT CARDS
        </p>
      )}
    </div>
  )
}
