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

/** `{ authConfigured, authHint }` — the ONLY token state a GET may return. */
export function swiftPosAuthStatus(venue: SwiftPosAuthVenue): {
  authConfigured: boolean
  authHint: string | null
} {
  const token = swiftPosAuthTokenFromVenue(venue)
  return { authConfigured: token !== null, authHint: maskSwiftPosToken(token) }
}

/**
 * Serialise a venue row for a client response: the encrypted token column is
 * removed and replaced with the derived `authConfigured` / `authHint` pair.
 * Use this for every venue GET/PUT/POST response.
 */
export function publicSwiftPosVenue<T extends { swiftPosAuthToken?: string | null }>(
  venue: T,
): Omit<T, 'swiftPosAuthToken'> & { authConfigured: boolean; authHint: string | null } {
  const { swiftPosAuthToken, ...rest } = venue
  const status = swiftPosAuthStatus({ swiftPosAuthToken })
  return {
    ...rest,
    authConfigured: status.authConfigured,
    authHint: status.authHint,
  }
}
