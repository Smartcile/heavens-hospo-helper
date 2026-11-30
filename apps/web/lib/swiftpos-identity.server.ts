// Server half of the SwiftDOSnet `/api/version` identity handshake: one HTTP
// GET plus a short-lived in-memory cache, so the four data routes and the
// health check do not re-fetch on every request. `/api/version` is
// unauthenticated and never touches the DB (v1 contract), so no token is sent.
//
// Network — never import from a client component.

import {
  SWIFTPOS_IDENTITY_MISSING,
  parseSwiftPosVersion,
  unreachableSwiftPosIdentity,
  type SwiftPosIdentity,
} from '@/lib/swiftpos-connection'

const IDENTITY_TIMEOUT_MS = 5000

/** Short TTL — a vendor build change is picked up within minutes, not per page. */
export const SWIFTPOS_IDENTITY_TTL_MS = 5 * 60 * 1000

interface CacheEntry {
  at: number
  identity: SwiftPosIdentity
}

const cache = new Map<string, CacheEntry>()

function cacheKey(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '')
}

/** Test helper — module-level state would otherwise leak between cases. */
export function resetSwiftPosIdentityCache(): void {
  cache.clear()
}

/**
 * Fetch and parse `GET {base}/api/version` (no cache).
 *
 * A 404, a non-JSON body or an unparseable envelope is `MISSING` (older
 * build); a network/timeout error is `UNREACHABLE`; the parsed envelope is
 * `OK` / `MISMATCH` / `AUTH_REQUIRED` from `parseSwiftPosVersion`.
 */
export async function fetchSwiftPosIdentity(baseUrl: string): Promise<SwiftPosIdentity> {
  const base = cacheKey(baseUrl)

  let res: Response
  try {
    res = await fetch(`${base}/api/version`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(IDENTITY_TIMEOUT_MS),
      cache: 'no-store',
    })
  } catch (e) {
    return unreachableSwiftPosIdentity((e as Error).message)
  }

  if (res.status === 404) return SWIFTPOS_IDENTITY_MISSING
  if (!res.ok) {
    return unreachableSwiftPosIdentity(`SWIFTDOSNET RETURNED ${res.status} ${res.statusText}`.trim())
  }

  let raw: unknown = null
  try {
    raw = await res.json()
  } catch {
    // A 200 with HTML (an old SPA/index fallback) is a build without the endpoint.
    raw = null
  }
  if (raw === null) return SWIFTPOS_IDENTITY_MISSING
  return parseSwiftPosVersion(raw)
}

export interface ResolveSwiftPosIdentityOptions {
  /** Bypass the TTL cache (TEST CONNECTION / the daily check). */
  force?: boolean
  /** Injectable clock for tests. */
  now?: number
}

/**
 * The identity check data routes use: cached for `SWIFTPOS_IDENTITY_TTL_MS`,
 * refreshed lazily. A `MISMATCH` / `AUTH_REQUIRED` result has
 * `canProceed: false` and must block the request with a 409.
 */
export async function resolveSwiftPosIdentity(
  baseUrl: string,
  options: ResolveSwiftPosIdentityOptions = {},
): Promise<SwiftPosIdentity> {
  const key = cacheKey(baseUrl)
  const now = options.now ?? Date.now()
  const hit = cache.get(key)
  if (!options.force && hit && now - hit.at < SWIFTPOS_IDENTITY_TTL_MS) return hit.identity

  const identity = await fetchSwiftPosIdentity(key)
  cache.set(key, { at: now, identity })
  return identity
}
