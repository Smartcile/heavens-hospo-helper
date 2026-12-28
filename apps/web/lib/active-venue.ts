/**
 * The `admin-active-venue` cookie is the one place the left-panel venue
 * selector stores its scope. It is written by `/api/admin/active-venue` with
 * `Path=/` (so `/api/admin/*` receives it) and read by pages, route guards and
 * the admin components.
 *
 * Storage contract (#323): an "ALL VENUES" selection is stored as the `all`
 * sentinel, never `''` — an empty cookie was indistinguishable from "no
 * selection" and silently reverted to the default venue on reload. Every other
 * value is a venue id validated against the session's available venues.
 *
 * #631: there is no role label. A session with 2+ accessible venues
 * (`availableVenueIds` from live Access Roles) may use ALL VENUES; a
 * single-venue session stays locked to that venue.
 */
export const ACTIVE_VENUE_COOKIE = 'admin-active-venue'

/** Stored cookie value for an "ALL VENUES" (aggregate read) scope. */
export const ALL_VENUES = 'all'

export type ActiveVenueScope =
  | { mode: 'ALL'; venueId: null }
  | { mode: 'VENUE'; venueId: string }

export interface ActiveVenueSession {
  user: {
    venueId: string
    defaultVenueId?: string | null
    availableVenueIds?: string[] | null
  }
}

function availableVenueIds(session: ActiveVenueSession): string[] {
  const explicit = session.user.availableVenueIds
  const ids = Array.isArray(explicit)
    ? [...explicit]
    : [session.user.venueId]
  if (Array.isArray(explicit) && explicit.length === 0 && session.user.venueId) {
    ids.push(session.user.venueId)
  }
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim() !== ''))]
}

/** True when the session can act across multiple venues (ALL allowed). */
export function canUseAllVenues(session: ActiveVenueSession | null | undefined): boolean {
  if (!session) return false
  return availableVenueIds(session).length > 1
}

/** The concrete venue used when the scope has no single venue (ALL). */
function fallbackVenueId(session: ActiveVenueSession): string {
  const available = availableVenueIds(session)
  const preferred = session.user.defaultVenueId
  if (preferred && available.includes(preferred)) return preferred
  if (session.user.venueId && available.includes(session.user.venueId)) return session.user.venueId
  return available[0] ?? session.user.venueId ?? ''
}

/**
 * Resolve the active-venue scope from the raw cookie value.
 *
 * - Single-venue session: a validated venue from their available venues,
 *   otherwise their home venue. ALL VENUES is ignored.
 * - Multi-venue session (2+ accessible venues): `all` (or the legacy empty
 *   value) = aggregate scope; an accessible venue = that venue; anything else
 *   falls back to the default/home venue.
 * - No cookie yet: the default (else home) venue, so a first visit agrees with
 *   the server-rendered page instead of defaulting to ALL.
 */
export function resolveActiveVenueScope(
  session: ActiveVenueSession | null | undefined,
  cookieValue: string | null | undefined,
): ActiveVenueScope {
  if (!session) return { mode: 'ALL', venueId: null }

  const available = availableVenueIds(session)
  const hasCookie = typeof cookieValue === 'string'
  const cookie = hasCookie ? cookieValue.trim() : ''

  if (available.length <= 1) {
    if (cookie && available.includes(cookie)) return { mode: 'VENUE', venueId: cookie }
    return { mode: 'VENUE', venueId: available[0] ?? session.user.venueId ?? '' }
  }

  if (cookie === ALL_VENUES || (hasCookie && cookie === '')) {
    return { mode: 'ALL', venueId: null }
  }
  if (!hasCookie) {
    return { mode: 'VENUE', venueId: fallbackVenueId(session) }
  }
  if (available.includes(cookie)) return { mode: 'VENUE', venueId: cookie }
  return { mode: 'VENUE', venueId: fallbackVenueId(session) }
}

/**
 * Always returns a concrete venue for surfaces that need one (pages and the
 * admin components). An ALL scope resolves to the default/home venue.
 */
export function resolveActiveVenueId(
  session: ActiveVenueSession | null | undefined,
  cookieValue: string | null | undefined,
): string {
  const scope = resolveActiveVenueScope(session, cookieValue)
  if (scope.mode === 'VENUE') return scope.venueId
  return session ? fallbackVenueId(session) : ''
}

/**
 * The venue a client page acts on. The admin layout is the single resolver
 * (#327): pages pass the server-resolved active venue as `defaultVenueId`, or
 * `''` when the left panel is on ALL VENUES. This helper deliberately does
 * NOT read the cookie — a client-side read was how many components drifted
 * from the server-rendered page. With no prop at all the home venue remains
 * the legacy fallback.
 */
export function getActiveVenueId(
  _role: string,
  sessionVenueId: string,
  defaultVenueId?: string | null,
): string {
  if (defaultVenueId === undefined || defaultVenueId === null) return sessionVenueId
  return defaultVenueId
}

/** Page prop value for the active scope: the venue id, or '' under ALL VENUES. */
export function activeVenuePageId(scope: ActiveVenueScope): string {
  return scope.mode === 'VENUE' ? scope.venueId : ''
}

/** Server-page shortcut: the resolved active venue, or '' under ALL VENUES. */
export function resolveActiveVenuePageId(
  session: ActiveVenueSession | null | undefined,
  cookieValue: string | null | undefined,
): string {
  return activeVenuePageId(resolveActiveVenueScope(session, cookieValue))
}
