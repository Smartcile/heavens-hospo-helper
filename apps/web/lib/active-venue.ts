/**
 * The `admin-active-venue` cookie is the one place the left-panel venue
 * selector stores its scope. It is written by `/api/admin/active-venue` with
 * `Path=/` (so `/api/admin/*` receives it) and read by pages, route guards and
 * the admin components.
 *
 * Storage contract (#323): an ADMIN "ALL VENUES" selection is stored as the
 * `all` sentinel, never `''` — an empty cookie was indistinguishable from
 * "no selection" and silently reverted to the default venue on reload. Every
 * other value is a venue id validated against the session's available venues.
 */
export const ACTIVE_VENUE_COOKIE = 'admin-active-venue'

/** Stored cookie value for an ADMIN "ALL VENUES" (aggregate read) scope. */
export const ALL_VENUES = 'all'

export type ActiveVenueScope =
  | { mode: 'ALL'; venueId: null }
  | { mode: 'VENUE'; venueId: string }

export interface ActiveVenueSession {
  user: {
    role: string
    venueId: string
    defaultVenueId?: string | null
    availableVenueIds?: string[] | null
  }
}

function availableVenueIds(session: ActiveVenueSession): string[] {
  const ids = [session.user.venueId, ...(session.user.availableVenueIds ?? [])]
  return [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.trim() !== ''))]
}

/** The concrete venue used when the scope has no single venue (ALL). */
function fallbackVenueId(session: ActiveVenueSession): string {
  const available = availableVenueIds(session)
  const preferred = session.user.defaultVenueId
  if (preferred && available.includes(preferred)) return preferred
  if (session.user.venueId) return session.user.venueId
  return available[0] ?? ''
}

/**
 * Resolve the active-venue scope from the raw cookie value.
 *
 * - MANAGER (any non-ADMIN): a validated venue from their available venues,
 *   otherwise their home venue. ALL VENUES is ADMIN-only.
 * - ADMIN: `all` (or the legacy empty value) = aggregate scope; a venue they
 *   can access = that venue; anything else falls back to the default/home venue.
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

  if (session.user.role !== 'ADMIN') {
    if (cookie && available.includes(cookie)) return { mode: 'VENUE', venueId: cookie }
    return { mode: 'VENUE', venueId: session.user.venueId }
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

function readActiveVenueCookie(): string | null {
  if (typeof document === 'undefined') return null
  // Browsers order same-name cookies longest path first, so a legacy
  // `admin-active-venue` written with `Path=/admin` precedes the new
  // `Path=/` cookie. Prefer the LAST match (the root-path cookie the API
  // actually receives) — a dual cookie must never shadow the current value.
  const values = document.cookie
    .split('; ')
    .filter((row) => row.startsWith(`${ACTIVE_VENUE_COOKIE}=`))
    .map((row) => {
      const raw = row.substring(ACTIVE_VENUE_COOKIE.length + 1)
      try {
        return decodeURIComponent(raw)
      } catch {
        return raw
      }
    })
  return values.length > 0 ? values[values.length - 1] : null
}

/**
 * Client-side convenience. Matches the server's active venue (the page passes
 * the resolved venue as `defaultVenueId`) and never returns the `all` sentinel.
 */
export function getActiveVenueId(
  role: string,
  sessionVenueId: string,
  defaultVenueId?: string | null,
): string {
  const cookie = readActiveVenueCookie()
  const fallback = defaultVenueId || ''

  // A MANAGER's cookie is validated server-side when written; the page-rendered
  // `defaultVenueId` is already the resolved active venue.
  if (role !== 'ADMIN') return defaultVenueId || cookie || sessionVenueId || ''

  // ADMIN: an explicit venue wins; ALL (or the legacy empty value) resolves to
  // the page's default. With no cookie this keeps the historical "unspecified"
  // behaviour (the server falls back to the home venue).
  if (cookie === ALL_VENUES || cookie === '') return fallback
  return cookie || fallback
}
