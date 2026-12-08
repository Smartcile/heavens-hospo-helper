// Secret broker contract for supplier-document automation (#231 Phase B).
//
// A job stores only a reference (`vaultwarden://item/<id|name>`); the broker
// resolves it to a credential at run time. Nothing in this module touches the
// network, the filesystem or a vault client — it is pure so ref parsing, the
// error taxonomy, item parsing and redaction are testable without a vault.
//
// Fail closed: every consumer must treat any SecretBrokerError as "no
// credential" and abort the run. There is no cache and no fallback value, so a
// credential rotated in the vault takes effect on the next run.

export const SECRET_REF_PREFIX = 'vaultwarden://item/'

const MAX_REF_LENGTH = 512
const MAX_TARGET_LENGTH = 256
const MIN_REDACT_LENGTH = 3

export type SecretBrokerMode = 'none' | 'vaultwarden'
export type SecretBrokerModeParse = SecretBrokerMode | 'invalid'

export type SecretBrokerErrorCode =
  | 'BROKER_DISABLED'
  | 'INVALID_SECRET_REF'
  | 'SECRET_NOT_FOUND'
  | 'SECRET_AMBIGUOUS'
  | 'VAULT_UNAVAILABLE'
  | 'VAULT_UNLOCK_FAILED'
  | 'TOTP_REQUIRED'

/**
 * Every message on this error must be safe to return to an ADMIN and to write
 * to a log. Callers must never attach raw CLI output: redact it first.
 */
export class SecretBrokerError extends Error {
  readonly code: SecretBrokerErrorCode

  constructor(code: SecretBrokerErrorCode, message: string) {
    super(message)
    this.name = 'SecretBrokerError'
    this.code = code
  }
}

export interface ParsedSecretRef {
  /** The trimmed reference exactly as stored, e.g. `vaultwarden://item/<id>`. */
  raw: string
  /** The vault item id (UUID) or the item name to search for. */
  target: string
}

export interface VaultCredential {
  username: string
  password: string
  /** A stored TOTP secret/otpauth URI, when the vault item carries one. */
  totp: string | null
  /** Free-form item notes, when present. Callers must not log these either. */
  notes: string | null
}

/** Presence flags only — never the values. Safe for a test route response. */
export interface CredentialFields {
  username: boolean
  password: boolean
  totp: boolean
  notes: boolean
}

export interface SecretBroker {
  readonly mode: Exclude<SecretBrokerMode, 'none'>
  getCredential(secretRef: string): Promise<VaultCredential>
}

function invalidRef(message: string): SecretBrokerError {
  return new SecretBrokerError('INVALID_SECRET_REF', message)
}

/** `none` (default) or `vaultwarden`; anything else is reported, never guessed. */
export function parseSecretBrokerMode(value: unknown): SecretBrokerModeParse {
  if (value === undefined || value === null) return 'none'
  const mode = String(value).trim().toLowerCase()
  if (!mode || mode === 'none') return 'none'
  return mode === 'vaultwarden' ? 'vaultwarden' : 'invalid'
}

/** Only `vaultwarden://item/<id|name>` is supported in Phase B. */
export function parseSecretRef(value: unknown): ParsedSecretRef {
  if (typeof value !== 'string') throw invalidRef('SECRET REFERENCE MUST BE A STRING')
  const raw = value.trim()
  if (!raw) throw invalidRef(`SECRET REFERENCE MUST LOOK LIKE ${SECRET_REF_PREFIX}<id|name>`)
  if (raw.length > MAX_REF_LENGTH) throw invalidRef('SECRET REFERENCE IS TOO LONG')
  if (!/^vaultwarden:\/\//i.test(raw)) {
    throw invalidRef(`SECRET REFERENCE MUST START WITH ${SECRET_REF_PREFIX}`)
  }

  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw invalidRef('SECRET REFERENCE IS NOT A VALID URL')
  }
  if (parsed.username || parsed.password) {
    throw invalidRef('SECRET REFERENCE MUST NOT CONTAIN CREDENTIALS')
  }
  if (parsed.hostname.toLowerCase() !== 'item') {
    throw invalidRef(`ONLY ${SECRET_REF_PREFIX}<id|name> IS SUPPORTED`)
  }
  if (parsed.search || parsed.hash) {
    throw invalidRef('SECRET REFERENCE MUST NOT CONTAIN A QUERY OR FRAGMENT')
  }

  let target: string
  try {
    target = decodeURIComponent(parsed.pathname.replace(/^\/+/, ''))
  } catch {
    throw invalidRef('SECRET REFERENCE ITEM IS NOT VALIDLY ENCODED')
  }
  target = target.trim()
  if (!target) throw invalidRef('SECRET REFERENCE NEEDS AN ITEM ID OR NAME')
  if (target.length > MAX_TARGET_LENGTH) throw invalidRef('SECRET REFERENCE ITEM IS TOO LONG')
  if (/[\u0000-\u001f]/.test(target)) {
    throw invalidRef('SECRET REFERENCE ITEM CONTAINS CONTROL CHARACTERS')
  }

  return { raw, target }
}

/** The vault server URL, or null when it is missing, not http(s), or carries
 * credentials/query/fragment (a proxy token in the URL must never surface in
 * the ADMIN status response). */
export function normaliseVaultwardenUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.username || parsed.password) return null
  if (parsed.search || parsed.hash) return null
  return trimmed
}

const ANSI_PATTERN = /\u001b\[[0-9;]*m/g

export function stripAnsi(value: string): string {
  return value.replace(ANSI_PATTERN, '')
}

export const REDACTED = '[REDACTED]'

/**
 * Replace every known secret in `value` with `[REDACTED]`. Longest values are
 * replaced first so a secret that contains another is removed whole. ANSI
 * escapes are stripped because the CLI colours its output, which would
 * otherwise break a match in the middle of a phrase.
 */
export function redactSecrets(
  value: string,
  secrets: readonly (string | null | undefined)[],
): string {
  let output = stripAnsi(value)
  const unique = Array.from(
    new Set(
      secrets.filter(
        (secret): secret is string =>
          typeof secret === 'string' && secret.trim().length >= MIN_REDACT_LENGTH,
      ),
    ),
  ).sort((a, b) => b.length - a.length)
  for (const secret of unique) output = output.split(secret).join(REDACTED)
  return output
}

/**
 * Turn a `bw get item` JSON payload into the credential the broker promises.
 * An item with no login username or password is not a usable credential, so it
 * fails as "not found" rather than returning blanks a caller could use.
 */
export function parseVaultItem(item: unknown): VaultCredential {
  if (!item || typeof item !== 'object' || Array.isArray(item)) {
    throw new SecretBrokerError('VAULT_UNAVAILABLE', 'VAULT ITEM RESPONSE WAS NOT AN OBJECT')
  }
  const record = item as Record<string, unknown>
  const login =
    record.login && typeof record.login === 'object' && !Array.isArray(record.login)
      ? (record.login as Record<string, unknown>)
      : {}
  const username = typeof login.username === 'string' ? login.username : ''
  const password = typeof login.password === 'string' ? login.password : ''
  if (!username.trim() && !password) {
    throw new SecretBrokerError('SECRET_NOT_FOUND', 'VAULT ITEM HAS NO LOGIN CREDENTIALS')
  }
  const totp = typeof login.totp === 'string' && login.totp.trim() ? login.totp.trim() : null
  const notes = typeof record.notes === 'string' && record.notes.trim() ? record.notes : null
  return { username, password, totp, notes }
}

/** Presence flags only — the one shape the test route may return. */
export function credentialFields(credential: VaultCredential): CredentialFields {
  return {
    username: Boolean(credential.username),
    password: Boolean(credential.password),
    totp: Boolean(credential.totp),
    notes: Boolean(credential.notes),
  }
}

/**
 * Normalise anything thrown by a broker into a typed, safe error. An unknown
 * error is deliberately replaced rather than wrapped: its message could carry
 * CLI output or a secret.
 */
export function toSecretBrokerError(error: unknown): SecretBrokerError {
  if (error instanceof SecretBrokerError) return error
  return new SecretBrokerError('VAULT_UNAVAILABLE', 'SECRET BROKER FAILED')
}
