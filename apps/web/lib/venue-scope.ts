import { NextRequest } from 'next/server'
import { ALL_VENUES } from '@/lib/active-venue'

type SessionLike = {
  user: {
    role: string
    venueId: string
    availableVenueIds: string[]
  }
} | null

/** Read the active-venue cookie from a request, tolerating test doubles. */
function activeVenueCookie(req: NextRequest | null | undefined): string | null {
  const value = req?.cookies?.get?.('admin-active-venue')?.value
  return typeof value === 'string' ? value : null
}

/**
 * Resolve the venue a session is effectively acting on. A MANAGER uses the
 * active-venue cookie only when it is one of their available venues; otherwise
 * their home venue. ADMIN (and any other role) returns their home venue.
 * Pure so server pages and route guards share the same rule.
 */
export function resolveEffectiveVenueId(
  session: SessionLike,
  cookieVenueId?: string | null,
): string | null {
  if (!session) return null
  if (session.user.role === 'MANAGER') {
    if (cookieVenueId && session.user.availableVenueIds?.includes(cookieVenueId)) {
      return cookieVenueId
    }
    return session.user.venueId
  }
  return session.user.venueId
}

/**
 * Returns the effective venue ID for MANAGER scoping.
 * Reads the `admin-active-venue` cookie; falls back to the session's home venue.
 * Returns null for ADMIN (no venue filter) or unauthenticated sessions.
 */
export function getManagerVenueId(session: SessionLike, req: NextRequest): string | null {
  if (!session || !req) return null
  if (session.user.role !== 'MANAGER') return null

  return resolveEffectiveVenueId(session, activeVenueCookie(req))
}

/**
 * Returns the venue IDs that this session can access.
 * ADMIN sees all from availableVenueIds; MANAGER sees their home + assigned venues.
 */
export function getAccessibleVenueIds(session: SessionLike): string[] {
  if (!session) return []
  return session.user.availableVenueIds ?? [session.user.venueId]
}

/** True when the session may read or write the given venue. */
export function sessionCanAccessVenue(session: SessionLike, venueId: string | null | undefined): boolean {
  if (!session || !venueId) return false
  return getAccessibleVenueIds(session).includes(venueId)
}

/**
 * Resolve the venue a route should operate on. A MANAGER is always bound to the
 * effective venue from the `admin-active-venue` cookie; their `requested` venue
 * is ignored. An ADMIN must name a venue they can access (falling back to the
 * active-venue cookie, then their home venue), otherwise the request is refused.
 */
export function resolveScopedVenueId(
  session: SessionLike,
  req: NextRequest,
  requested?: string | null,
): { venueId: string } | { error: 'FORBIDDEN' } {
  if (!session) return { error: 'FORBIDDEN' }

  if (session.user.role === 'MANAGER') {
    const venueId = getManagerVenueId(session, req)
    return venueId ? { venueId } : { error: 'FORBIDDEN' }
  }

  const cookieVenueId = activeVenueCookie(req)
  const activeVenueId =
    cookieVenueId && cookieVenueId !== ALL_VENUES && getAccessibleVenueIds(session).includes(cookieVenueId)
      ? cookieVenueId
      : null
  const rawRequested = String(
    requested || req.nextUrl.searchParams.get('venueId') || '',
  ).trim()
  const wanted = rawRequested && rawRequested !== ALL_VENUES ? rawRequested : activeVenueId || session.user.venueId

  if (!wanted) return { error: 'FORBIDDEN' }
  if (!getAccessibleVenueIds(session).includes(wanted)) return { error: 'FORBIDDEN' }

  return { venueId: wanted }
}

export type RequiredVenueResult =
  | { venueId: string }
  | { error: 'FORBIDDEN' }
  | { error: 'VENUE_REQUIRED' }

/**
 * The strict venue gate for every mutating route (#324).
 *
 * - MANAGER: resolves their validated active venue and REFUSES a request that
 *   names a different venue, so a manager can never write another venue.
 * - ADMIN: the requested venue (else the active-venue cookie) must be one they
 *   can access. **ALL VENUES is a read-only aggregate**: when the left panel is
 *   on ALL and the request names no venue, the write is refused with
 *   `VENUE_REQUIRED` instead of silently landing on the home venue. No cookie
 *   at all keeps the legacy home-venue fallback for API callers.
 */
export function requireScopedVenueId(
  session: SessionLike,
  req: NextRequest,
  requested?: string | null,
): RequiredVenueResult {
  if (!session) return { error: 'FORBIDDEN' }

  const rawRequested = typeof requested === 'string' ? requested.trim() : ''
  const wanted = rawRequested && rawRequested !== ALL_VENUES ? rawRequested : null

  if (session.user.role === 'MANAGER') {
    const effective = getManagerVenueId(session, req)
    if (!effective) return { error: 'FORBIDDEN' }
    if (wanted && wanted !== effective) return { error: 'FORBIDDEN' }
    return { venueId: effective }
  }

  const accessible = getAccessibleVenueIds(session)
  const cookieVenueId = activeVenueCookie(req)

  // The user deliberately chose the aggregate scope: never guess a venue.
  if (!wanted && (cookieVenueId === ALL_VENUES || cookieVenueId === '')) {
    return { error: 'VENUE_REQUIRED' }
  }

  const fallback =
    cookieVenueId && cookieVenueId !== ALL_VENUES && accessible.includes(cookieVenueId)
      ? cookieVenueId
      : null
  const venueId = wanted ?? fallback ?? session.user.venueId
  if (!venueId) return { error: 'VENUE_REQUIRED' }
  if (!accessible.includes(venueId)) return { error: 'FORBIDDEN' }
  return { venueId }
}
