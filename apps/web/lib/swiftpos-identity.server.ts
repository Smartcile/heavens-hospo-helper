// Server half of the SwiftDOSnet `/api/version` identity handshake: one HTTP
// GET plus a short-lived in-memory cache, so the four data routes and the
// health check do not re-fetch on every request. `/api/version` is
// unauthenticated and never touches the DB (v1 contract); when a token is
// configured it is still sent, but a token is never required.
//
// The cache stays keyed by base URL. The auth fingerprint (mode + a hash of the
// token) is part of each entry, so saving a new mode/token misses the cache and
// re-runs the handshake — a rotated token can never be judged by the old
// verdict. `POST /api/admin/swiftpos/health` also forces a refresh.
//
// Network — never import from a client component.

import { createHash } from 'node:crypto'
import {
  SWIFTPOS_IDENTITY_MISSING,
  asSwiftPosConnection,
  parseSwiftPosVersion,
  swiftPosAuthHeaders,
  unreachableSwiftPosIdentity,
  type SwiftPosConnection,
  type SwiftPosIdentity,
} from '@/lib/swiftpos-connection'

const IDENTITY_TIMEOUT_MS = 5000

/** Short TTL — a vendor build change is picked up within minutes, not per page. */
export const SWIFTPOS_IDENTITY_TTL_MS = 5 * 60 * 1000

/** TOKEN mode only counts when a token actually resolved (decrypted). */
function tokenConfigured(connection: SwiftPosConnection): boolean {
  return connection.authMode === 'TOKEN' && Boolean(connection.authToken)
}

/**
 * Cache fingerprint: the mode plus a truncated SHA-256 of the token **whenever
 * a token exists** — including a token saved while the mode is still `NONE`.
 * That way a token-only save always misses the cache; a cached `AUTH_REQUIRED`
 * cannot survive it. Without a token the mode alone is the fingerprint. The raw
 * token never lives in a cache key or a log line.
 */
function authFingerprint(connection: SwiftPosConnection): string {
  if (!connection.authToken) return connection.authMode
  const digest = createHash('sha256').update(connection.authToken).digest('hex')
  return `${connection.authMode}:${digest.slice(0, 16)}`
}

interface CacheEntry {
  at: number
  fingerprint: string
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
 * `OK` / `MISMATCH` / `AUTH_REQUIRED` from `parseSwiftPosVersion`. A vendor
 * `authMode: token` is OK only when HHH has a token that resolved.
 */
export async function fetchSwiftPosIdentity(
  value: SwiftPosConnection | string,
): Promise<SwiftPosIdentity> {
  const connection = asSwiftPosConnection(value)
  const base = cacheKey(connection.baseUrl)

  let res: Response
  try {
    res = await fetch(`${base}/api/version`, {
      headers: { Accept: 'application/json', ...swiftPosAuthHeaders(connection) },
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
  return parseSwiftPosVersion(raw, { tokenConfigured: tokenConfigured(connection) })
}

export interface ResolveSwiftPosIdentityOptions {
  /** Bypass the TTL cache (TEST CONNECTION / the daily check). */
  force?: boolean
  /** Injectable clock for tests. */
  now?: number
}

/**
 * The identity check data routes use: cached for `SWIFTPOS_IDENTITY_TTL_MS`,
 * refreshed lazily. Keyed by base URL with the auth fingerprint inside the
 * entry, so a saved token/mode change bypasses the cache. A `MISMATCH` /
 * `AUTH_REQUIRED` result has `canProceed: false` and must block the request
 * with a 409.
 */
export async function resolveSwiftPosIdentity(
  value: SwiftPosConnection | string,
  options: ResolveSwiftPosIdentityOptions = {},
): Promise<SwiftPosIdentity> {
  const connection = asSwiftPosConnection(value)
  const key = cacheKey(connection.baseUrl)
  const fingerprint = authFingerprint(connection)
  const now = options.now ?? Date.now()
  const hit = cache.get(key)
  if (
    !options.force &&
    hit &&
    hit.fingerprint === fingerprint &&
    now - hit.at < SWIFTPOS_IDENTITY_TTL_MS
  ) {
    return hit.identity
  }

  const identity = await fetchSwiftPosIdentity(connection)
  cache.set(key, { at: now, fingerprint, identity })
  return identity
}
