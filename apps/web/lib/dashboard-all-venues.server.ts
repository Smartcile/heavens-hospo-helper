// Server scaffolding for the ALL VENUES dashboard breakdown (#494).
//
// Prisma/network — never import from a client component. Pure helpers live in
// `lib/dashboard-all-venues.ts`.

import type { Session } from 'next-auth'
import type { NextRequest } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { ALL_VENUES, canUseAllVenues } from '@/lib/active-venue'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import {
  SWIFTPOS_CONSUMER_SELECT,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { SWIFTPOS_REPORT_CONCURRENCY, mapWithConcurrency } from '@/lib/swiftpos-multi'

/**
 * True when a multi-venue session has deliberately selected ALL VENUES in the
 * left panel: the session can use ALL (2+ accessible venues), no explicit
 * non-ALL `?venueId=` was requested and the `admin-active-venue` cookie is
 * `all` (or the legacy empty value). Single-venue sessions and explicit venue
 * requests always keep the single-venue path.
 */
export function isAllVenuesScope(session: Session | null, req: NextRequest): boolean {
  if (!session?.user || !canUseAllVenues(session)) return false
  const requested = req.nextUrl?.searchParams?.get('venueId')
  const trimmed = typeof requested === 'string' ? requested.trim() : ''
  if (trimmed && trimmed !== ALL_VENUES) return false
  const cookie = req.cookies?.get?.('admin-active-venue')?.value
  return cookie === ALL_VENUES || cookie === ''
}

/** Venue row shape the ALL VENUES fan-out loads once and passes to each venue loader. */
export interface DashboardAccessibleVenueRow extends SwiftPosConsumerVenueRow {
  id: string
  name: string
  timezone: string | null
  swiftPosLastCheck?: unknown
  swiftPosLocationIds?: unknown
  swiftPosMasterGroupLocationMap?: unknown
  swiftPosExcludedTableNumbers?: unknown
  swiftPosClerkGroupMap?: unknown
}

/**
 * Every live venue this session can access, in the same order as the left-panel
 * venue switcher: soft-deleted and disabled-demo venues are excluded.
 */
export async function loadAccessibleVenues(
  session: Session | null,
): Promise<DashboardAccessibleVenueRow[]> {
  if (!session) return []
  const accessibleIds = getAccessibleVenueIds(session)
  if (accessibleIds.length === 0) return []
  const venues = await prisma.venue.findMany({
    where: {
      deletedAt: null,
      NOT: { isDemo: true, isActive: false },
      id: { in: accessibleIds },
    },
    orderBy: { createdAt: 'asc' },
    select: {
      ...SWIFTPOS_CONSUMER_SELECT,
      swiftPosLastCheck: true,
      swiftPosLocationIds: true,
      swiftPosMasterGroupLocationMap: true,
      swiftPosExcludedTableNumbers: true,
      swiftPosClerkGroupMap: true,
    },
  })
  return venues as unknown as DashboardAccessibleVenueRow[]
}

/**
 * Run a per-venue loader with bounded concurrency, isolating failures: a venue
 * that throws becomes its caller-supplied error row instead of failing the
 * whole ALL VENUES response.
 */
export async function runPerVenue<V, T>(
  venues: readonly V[],
  fn: (venue: V) => Promise<T>,
  onError: (venue: V, error: unknown) => T,
): Promise<T[]> {
  return mapWithConcurrency(venues, SWIFTPOS_REPORT_CONCURRENCY, async (venue) => {
    try {
      return await fn(venue)
    } catch (error) {
      return onError(venue, error)
    }
  })
}

export function perVenueErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim()
  return fallback
}
