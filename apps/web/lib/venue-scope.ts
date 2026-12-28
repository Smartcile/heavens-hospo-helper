import { NextRequest } from 'next/server'
import { ALL_VENUES } from '@/lib/active-venue'

type SessionLike = {
  user: {
    venueId: string
    availableVenueIds?: string[] | null
  }
} | null

/** Read the active-venue cookie from a request, tolerating test doubles. */
function activeVenueCookie(req: NextRequest | null | undefined): string | null {
  const value = req?.cookies?.get?.('admin-active-venue')?.value
  return typeof value === 'string' ? value : null
}

/**
 * Returns the venue IDs this session can access (#631): the venues where the
 * staff member holds a live Access Role. Falls back to the home venue only when
 * a legacy/test session omits `availableVenueIds` entirely.
 */
export function getAccessibleVenueIds(session: SessionLike): string[] {
  if (!session) return []
  const explicit = session.user.availableVenueIds
  if (Array.isArray(explicit)) {
    return [...new Set(explicit.filter((id): id is string => typeof id === 'string' && id.trim() !== ''))]
  }
  return session.user.venueId ? [session.user.venueId] : []
}

/** True when the session is bound to a single venue (old MANAGER-style lock). */
export function isVenueLocked(session: SessionLike): boolean {
  return getAccessibleVenueIds(session).length <= 1
}

function fallbackVenueId(session: SessionLike): string | null {
  if (!session) return null
  const accessible = getAccessibleVenueIds(session)
  if (accessible.length === 0) return null
  if (accessible.includes(session.user.venueId)) return session.user.venueId
  return accessible[0] ?? null
}

/**
 * Resolve the venue a session is effectively acting on: the active-venue cookie
 * when it names an accessible venue, otherwise the home/first accessible venue.
 */
export function resolveEffectiveVenueId(
  session: SessionLike,
  cookieVenueId?: string | null,
): string | null {
  if (!session) return null
  const accessible = getAccessibleVenueIds(session)
  if (cookieVenueId && accessible.includes(cookieVenueId)) return cookieVenueId
  return fallbackVenueId(session)
}

/**
 * Returns the effective venue ID for a single-venue session, or null for a
 * multi-venue session (which may act across venues like the old ADMIN role).
 */
export function getManagerVenueId(session: SessionLike, req: NextRequest): string | null {
  if (!session || !req) return null
  if (!isVenueLocked(session)) return null
  return resolveEffectiveVenueId(session, activeVenueCookie(req))
}

/**
 * The venue the session is currently acting in: the active-venue cookie when
 * it names an accessible venue, otherwise the home/first accessible venue.
 */
export function resolveActiveVenueId(
  session: SessionLike,
  req: NextRequest | null | undefined,
): string | null {
  if (!session) return null
  return resolveEffectiveVenueId(session, activeVenueCookie(req))
}

/** True when the session may read or write the given venue. */
export function sessionCanAccessVenue(session: SessionLike, venueId: string | null | undefined): boolean {
  if (!session || !venueId) return false
  return getAccessibleVenueIds(session).includes(venueId)
}

/**
 * Optional list-filter venue scope: a requested venue must be accessible for a
 * multi-venue session; single-venue sessions stay on their own venue. With no
 * request, every accessible venue is returned. Fails closed on empty access.
 */
export function resolveVenueScopeIds(
  session: SessionLike | null,
  requested?: string | null,
): { venueIds: string[] } | { error: 'FORBIDDEN' } {
  if (!session) return { error: 'FORBIDDEN' }
  const accessible = getAccessibleVenueIds(session)
  if (accessible.length === 0) return { error: 'FORBIDDEN' }
  if (isVenueLocked(session)) return { venueIds: accessible }
  const raw = typeof requested === 'string' ? requested.trim() : ''
  if (!raw || raw === ALL_VENUES) return { venueIds: accessible }
  if (!accessible.includes(raw)) return { error: 'FORBIDDEN' }
  return { venueIds: [raw] }
}

/** Keep the scalar venueId shape for one venue, `in` for several. */
export function venueIdFilter(venueIds: readonly string[]): string | { in: string[] } {
  return venueIds.length === 1 ? venueIds[0]! : { in: [...venueIds] }
}

/**
 * Resolve the venue a route should operate on. A single-venue session is bound
 * to its active-venue cookie (requested venue ignored). A multi-venue session
 * must name an accessible venue (falling back to the cookie, then home).
 */
export function resolveScopedVenueId(
  session: SessionLike,
  req: NextRequest,
  requested?: string | null,
): { venueId: string } | { error: 'FORBIDDEN' } {
  if (!session) return { error: 'FORBIDDEN' }

  if (isVenueLocked(session)) {
    const venueId = resolveEffectiveVenueId(session, activeVenueCookie(req))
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
  const wanted =
    rawRequested && rawRequested !== ALL_VENUES
      ? rawRequested
      : activeVenueId || fallbackVenueId(session)

  if (!wanted) return { error: 'FORBIDDEN' }
  if (!getAccessibleVenueIds(session).includes(wanted)) return { error: 'FORBIDDEN' }

  return { venueId: wanted }
}

export type RequiredVenueResult =
  | { venueId: string }
  | { error: 'FORBIDDEN' }
  | { error: 'VENUE_REQUIRED' }

/**
 * The strict venue gate for every mutating route (#324/#631).
 *
 * - Single-venue session: resolves the validated active venue and REFUSES a
 *   request that names a different venue.
 * - Multi-venue session: the requested venue (else the active-venue cookie)
 *   must be one they can access. **ALL VENUES is a read-only aggregate**: when
 *   the left panel is on ALL and the request names no venue, the write is
 *   refused with `VENUE_REQUIRED`.
 */
export function requireScopedVenueId(
  session: SessionLike,
  req: NextRequest,
  requested?: string | null,
): RequiredVenueResult {
  if (!session) return { error: 'FORBIDDEN' }

  const rawRequested = typeof requested === 'string' ? requested.trim() : ''
  const wanted = rawRequested && rawRequested !== ALL_VENUES ? rawRequested : null

  if (isVenueLocked(session)) {
    const effective = resolveEffectiveVenueId(session, activeVenueCookie(req))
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
  const venueId = wanted ?? fallback ?? fallbackVenueId(session)
  if (!venueId) return { error: 'VENUE_REQUIRED' }
  if (!accessible.includes(venueId)) return { error: 'FORBIDDEN' }
  return { venueId }
}
