// Server half of the SwiftDOSnet auth configuration (#221 PR 5).
//
// Reads `Venue.swiftPosAuthMode` / `swiftPosAuthToken` (the token is stored
// AES-256-GCM encrypted) and builds the one `SwiftPosConnection` every HTTP
// call uses. A token that cannot be decrypted — a legacy row, a rotated
// PARKING_SECRET_KEY/NEXTAUTH_SECRET, tampered ciphertext — is treated as
// "not configured". It is never thrown, logged or shown.
//
// Never import this from a client component: it holds the plaintext token in
// server memory and must never serialise it.

import { createHash } from 'node:crypto'
import { decryptSecret } from './secret-encryption.server'
import {
  asSwiftPosConnection,
  maskSwiftPosToken,
  normaliseSwiftPosAuthMode,
  type SwiftPosConnection,
} from './swiftpos-connection'

/** The venue columns the connection/auth view needs (a partial row is fine). */
export interface SwiftPosAuthVenue {
  swiftPosBaseUrl?: string | null
  swiftPosAuthMode?: string | null
  swiftPosAuthToken?: string | null
  swiftPosTokenUpdatedAt?: Date | string | null
}

export interface SwiftPosVenueConnection {
  baseUrl: string
  connection: SwiftPosConnection
  /** A token decrypts successfully — it will be sent on every call. */
  authConfigured: boolean
  /** Masked display hint (`****1234`); null when no token resolves. */
  authHint: string | null
}

/** The decrypted token, or null when absent / undecryptable. Never logged. */
export function swiftPosAuthTokenFromVenue(venue: SwiftPosAuthVenue): string | null {
  return decryptSecret(venue.swiftPosAuthToken) ?? null
}

/**
 * Build the connection for a venue. Returns null when the venue has no base URL
 * — every caller already treats that as "not connected".
 */
export function swiftPosConnectionFromVenue(
  venue: SwiftPosAuthVenue,
): SwiftPosVenueConnection | null {
  const baseUrl = venue.swiftPosBaseUrl?.trim()
  if (!baseUrl) return null
  const authToken = swiftPosAuthTokenFromVenue(venue)
  const authMode = normaliseSwiftPosAuthMode(venue.swiftPosAuthMode) ?? 'NONE'
  return {
    baseUrl,
    connection: asSwiftPosConnection({ baseUrl, authMode, authToken }),
    authConfigured: authToken !== null,
    authHint: maskSwiftPosToken(authToken),
  }
}

function isoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date.toISOString()
}

/** `{ authConfigured, authHint, tokenUpdatedAt }` — the ONLY token state a GET may return. */
export function swiftPosAuthStatus(venue: SwiftPosAuthVenue): {
  authConfigured: boolean
  authHint: string | null
  tokenUpdatedAt: string | null
} {
  const token = swiftPosAuthTokenFromVenue(venue)
  return {
    authConfigured: token !== null,
    authHint: maskSwiftPosToken(token),
    tokenUpdatedAt: isoOrNull(venue.swiftPosTokenUpdatedAt),
  }
}

/**
 * Non-secret connection fingerprint for vendor caches (#374): normalised base
 * URL + auth mode + a truncated SHA-256 of the decrypted token **whenever a
 * token resolves** (including a token saved while the mode is still `NONE`).
 * Mirrors the identity-cache fingerprint, so a saved mode/token change misses
 * any vendor response cache. The raw token never appears in a cache key.
 */
export function swiftPosConnectionFingerprint(venue: SwiftPosAuthVenue): string {
  const linked = swiftPosConnectionFromVenue(venue)
  if (!linked) return 'unlinked'
  const { authMode, authToken } = linked.connection
  const auth = authToken
    ? `${authMode}:${createHash('sha256').update(authToken).digest('hex').slice(0, 16)}`
    : authMode
  return `${linked.baseUrl.trim().replace(/\/+$/, '')}|${auth}`
}

/**
 * Serialise a venue row for a client response: the encrypted token column is
 * removed and replaced with the derived `authConfigured` / `authHint` pair plus
 * `tokenUpdatedAt` (ISO string or null — never the token). Use this for every
 * venue GET/PUT/POST response.
 */
export function publicSwiftPosVenue<
  T extends { swiftPosAuthToken?: string | null; swiftPosTokenUpdatedAt?: Date | string | null },
>(
  venue: T,
): Omit<T, 'swiftPosAuthToken' | 'swiftPosTokenUpdatedAt'> & {
  authConfigured: boolean
  authHint: string | null
  tokenUpdatedAt: string | null
} {
  const { swiftPosAuthToken, swiftPosTokenUpdatedAt, ...rest } = venue
  const status = swiftPosAuthStatus({ swiftPosAuthToken, swiftPosTokenUpdatedAt })
  return {
    ...rest,
    authConfigured: status.authConfigured,
    authHint: status.authHint,
    tokenUpdatedAt: status.tokenUpdatedAt,
  }
}
