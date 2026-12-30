// Server-only encryption for revealable secrets: parking kiosk codes, parking
// type PINs, the staff floor PIN (#242), the venue's SwiftDOSnet Bearer token
// (#221 PR 5) and supplier ordering-portal account passwords (#679).
//
// AES-256-GCM with a versioned envelope:
//   v1:<iv base64>:<tag base64>:<ciphertext base64>
//
// The key comes from the optional PARKING_SECRET_KEY, falling back to a
// documented derivation from NEXTAUTH_SECRET + a context string. Rotating
// PARKING_SECRET_KEY — or rotating NEXTAUTH_SECRET while PARKING_SECRET_KEY is
// blank — makes existing encrypted copies unrevealable. The bcrypt/sha256
// hashes still verify logins and claims, and an admin sets a new value.
//
// Never log a plaintext secret. The encrypted copy is display-only; the hash
// remains the verification source.

import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

const VERSION = 'v1'
const IV_BYTES = 12
const TAG_BYTES = 16
const KEY_CONTEXT = 'hospo-ops:secret-encryption:v1'
const DEV_FALLBACK_KEY = 'fallback-dev-secret-change-in-prod'

let warnedMissingKey = false

/** Base material for the key: the explicit env first, then NEXTAUTH_SECRET. */
function keyMaterial(): string {
  const explicit = process.env.PARKING_SECRET_KEY?.trim()
  if (explicit) return explicit
  const nextauth = process.env.NEXTAUTH_SECRET?.trim()
  if (nextauth) return nextauth
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'PARKING_SECRET_KEY or NEXTAUTH_SECRET is required to encrypt revealable secrets',
    )
  }
  if (!warnedMissingKey) {
    warnedMissingKey = true
    // Loud but one-time, and never includes a secret value.
    console.warn(
      '[secret-encryption] PARKING_SECRET_KEY and NEXTAUTH_SECRET are unset — using an INSECURE development key. Set one before deploying.',
    )
  }
  return DEV_FALLBACK_KEY
}

/** 32-byte AES key derived from the key material + a fixed context string. */
function encryptionKey(): Buffer {
  return createHash('sha256').update(`${KEY_CONTEXT}:${keyMaterial()}`).digest()
}

/** Encrypt a plaintext secret into the versioned AES-256-GCM envelope. */
export function encryptSecret(plaintext: string): string {
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return [
    VERSION,
    iv.toString('base64'),
    tag.toString('base64'),
    ciphertext.toString('base64'),
  ].join(':')
}

/**
 * Decrypt an envelope. Returns null for a missing, legacy (hash-only), garbage,
 * tampered or wrong-key value — callers treat that as "not revealable".
 */
export function decryptSecret(value: string | null | undefined): string | null {
  if (!value) return null
  const parts = value.split(':')
  if (parts.length !== 4 || parts[0] !== VERSION) return null
  try {
    const iv = Buffer.from(parts[1], 'base64')
    const tag = Buffer.from(parts[2], 'base64')
    const ciphertext = Buffer.from(parts[3], 'base64')
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) return null
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), iv)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

/**
 * True when the stored value has the encrypted envelope shape (a legacy hash or
 * a blank column is false). Does not decrypt, so a wrong-key copy still reports
 * true; reveal routes must use `decryptSecret` for the final answer.
 */
export function isEncryptedSecret(value: string | null | undefined): boolean {
  if (!value || !value.startsWith(`${VERSION}:`)) return false
  const parts = value.split(':')
  if (parts.length !== 4) return false
  try {
    const iv = Buffer.from(parts[1], 'base64')
    const tag = Buffer.from(parts[2], 'base64')
    Buffer.from(parts[3], 'base64')
    return iv.length === IV_BYTES && tag.length === TAG_BYTES
  } catch {
    return false
  }
}
