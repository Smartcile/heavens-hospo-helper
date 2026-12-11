import { BudgetPageClient } from '@/components/admin/BudgetPageClient'
import { getServerSession } from 'next-auth'
import { cookies } from 'next/headers'
import { authOptions } from '@/lib/auth'
import { ACTIVE_VENUE_COOKIE, resolveActiveVenueId } from '@/lib/active-venue'
import { notFound } from 'next/navigation'

export default async function BudgetMonthPage({
  params,
}: {
  params: { year: string; month: string }
}) {
  const session = await getServerSession(authOptions)
  if (!session) return null

  const year = Number(params.year)
  const month = Number(params.month)

  if (isNaN(year) || isNaN(month) || month < 1 || month > 12) {
    notFound()
  }

  const activeVenueId = resolveActiveVenueId(
    session,
    cookies().get(ACTIVE_VENUE_COOKIE)?.value ?? null,
  )

  return (
    <BudgetPageClient
      role={session.user.role}
      sessionVenueId={session.user.venueId} defaultVenueId={activeVenueId || undefined}
      year={year}
      month={month}
    />
  )
}
