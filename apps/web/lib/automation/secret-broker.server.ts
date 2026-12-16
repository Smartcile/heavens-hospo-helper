// Server-side selection of the automation secret broker (#231 Phase B).
//
// One flag (`AUTOMATION_SECRET_BROKER`) chooses the implementation. Anything
// other than `vaultwarden` leaves the broker disabled and every lookup fails
// closed — there is no cached credential and no fallback value. The last error
// is kept in memory only (never persisted) so an ADMIN status route can show
// why the last lookup failed after secrets have been redacted.

import {
  credentialFields,
  normaliseVaultwardenUrl,
  parseSecretBrokerMode,
  toSecretBrokerError,
  SecretBrokerError,
  type CredentialFields,
  type SecretBroker,
  type SecretBrokerErrorCode,
  type SecretBrokerModeParse,
  type VaultCredential,
} from './secret-broker'
import { createVaultwardenBroker, type BwRunner } from './vaultwarden.server'

export type SecretBrokerEnv = {
  AUTOMATION_SECRET_BROKER?: string | undefined
  VAULTWARDEN_URL?: string | undefined
  BW_CLIENTID?: string | undefined
  BW_CLIENTSECRET?: string | undefined
  BW_PASSWORD?: string | undefined
}

/** Read the allow-listed variables from `process.env` (never a whole env dump). */
function defaultEnv(): SecretBrokerEnv {
  return {
    AUTOMATION_SECRET_BROKER: process.env.AUTOMATION_SECRET_BROKER,
    VAULTWARDEN_URL: process.env.VAULTWARDEN_URL,
    BW_CLIENTID: process.env.BW_CLIENTID,
    BW_CLIENTSECRET: process.env.BW_CLIENTSECRET,
    BW_PASSWORD: process.env.BW_PASSWORD,
  }
}

export interface BrokerErrorSummary {
  code: SecretBrokerErrorCode
  message: string
  at: string
}

export interface SecretBrokerStatus {
  mode: SecretBrokerModeParse
  configured: boolean
  missing: string[]
  serverUrl: string | null
  lastError: BrokerErrorSummary | null
}

export interface SecretBrokerTestSuccess {
  ok: true
  broker: 'vaultwarden'
  fields: CredentialFields
  durationMs: number
}

export interface SecretBrokerTestFailure {
  ok: false
  broker: SecretBrokerModeParse
  error: SecretBrokerErrorCode
  message: string
  durationMs: number
}

export type SecretBrokerTestResult = SecretBrokerTestSuccess | SecretBrokerTestFailure

let lastError: BrokerErrorSummary | null = null

// ADMIN test route throttle. A test is a full login + unlock, and the vault
// rate-limits machine accounts; 5 s is enough to stop a double-click storm.
const TEST_COOLDOWN_MS = 5_000
let lastTestStartedAt = 0

/** Remaining cooldown in ms (0 = allowed). Process-local, in memory. */
export function secretBrokerTestCooldown(now: number = Date.now()): number {
  if (lastTestStartedAt === 0) return 0
  const remaining = lastTestStartedAt + TEST_COOLDOWN_MS - now
  return remaining > 0 ? remaining : 0
}

/** Start the cooldown before a test runs so concurrent requests cannot both pass. */
export function markSecretBrokerTest(now: number = Date.now()): void {
  lastTestStartedAt = now
}

/** Test seam. */
export function resetSecretBrokerTestCooldown(): void {
  lastTestStartedAt = 0
}

/** Test seam — the status route reads the in-memory summary. */
export function clearSecretBrokerLastError(): void {
  lastError = null
}

export function missingVaultwardenEnv(env: SecretBrokerEnv): string[] {
  const missing: string[] = []
  if (!normaliseVaultwardenUrl(env.VAULTWARDEN_URL)) missing.push('VAULTWARDEN_URL')
  if (!env.BW_CLIENTID?.trim()) missing.push('BW_CLIENTID')
  if (!env.BW_CLIENTSECRET?.trim()) missing.push('BW_CLIENTSECRET')
  if (!env.BW_PASSWORD) missing.push('BW_PASSWORD')
  return missing
}

/**
 * Resolve the configured broker. Disabled / partially configured is a typed
 * disabled error, never an empty credential. `run` is an optional test seam for
 * the `bw` CLI.
 */
export function createConfiguredBroker(
  env: SecretBrokerEnv = defaultEnv(),
  run?: BwRunner,
): SecretBroker {
  const mode = parseSecretBrokerMode(env.AUTOMATION_SECRET_BROKER)
  if (mode === 'invalid') {
    throw new SecretBrokerError(
      'BROKER_DISABLED',
      "AUTOMATION_SECRET_BROKER MUST BE 'none' OR 'vaultwarden'",
    )
  }
  if (mode === 'none') {
    throw new SecretBrokerError(
      'BROKER_DISABLED',
      'SECRET BROKER IS DISABLED (AUTOMATION_SECRET_BROKER=none)',
    )
  }

  // A URL that is present but unusable deserves its own message; "set
  // VAULTWARDEN_URL" would send the operator looking in the wrong place.
  const rawUrl = env.VAULTWARDEN_URL?.trim()
  const url = normaliseVaultwardenUrl(env.VAULTWARDEN_URL)
  if (rawUrl && !url) {
    throw new SecretBrokerError('BROKER_DISABLED', 'VAULTWARDEN_URL MUST BE A VALID http(s) URL')
  }

  const missing = missingVaultwardenEnv(env)
  if (missing.length > 0) {
    throw new SecretBrokerError(
      'BROKER_DISABLED',
      `VAULTWARDEN IS NOT FULLY CONFIGURED — SET ${missing.join(', ')}`,
    )
  }
  if (!url) {
    throw new SecretBrokerError('BROKER_DISABLED', 'VAULTWARDEN_URL MUST BE A VALID http(s) URL')
  }

  return createVaultwardenBroker({
    url,
    clientId: env.BW_CLIENTID?.trim() ?? '',
    clientSecret: env.BW_CLIENTSECRET?.trim() ?? '',
    password: env.BW_PASSWORD ?? '',
    ...(run ? { run } : {}),
  })
}

/**
 * The one credential entry point for automation runs. Fails closed and records
 * a redacted last-error summary for the ADMIN status route.
 */
export async function getCredential(
  secretRef: string,
  env: SecretBrokerEnv = defaultEnv(),
  run?: BwRunner,
): Promise<VaultCredential> {
  try {
    const broker = createConfiguredBroker(env, run)
    const credential = await broker.getCredential(secretRef)
    lastError = null
    return credential
  } catch (error) {
    const failure = toSecretBrokerError(error)
    lastError = { code: failure.code, message: failure.message, at: new Date().toISOString() }
    throw failure
  }
}

/**
 * ADMIN-only diagnostic: resolve one reference and return metadata only.
 * Values never leave the broker; a failure returns the typed code and the
 * already-redacted message.
 */
export async function testSecretBroker(
  secretRef: string,
  env: SecretBrokerEnv = defaultEnv(),
  run?: BwRunner,
): Promise<SecretBrokerTestResult> {
  const started = Date.now()
  const mode = parseSecretBrokerMode(env.AUTOMATION_SECRET_BROKER)
  try {
    const credential = await getCredential(secretRef, env, run)
    return {
      ok: true,
      broker: 'vaultwarden',
      fields: credentialFields(credential),
      durationMs: Date.now() - started,
    }
  } catch (error) {
    const failure = toSecretBrokerError(error)
    return {
      ok: false,
      broker: mode,
      error: failure.code,
      message: failure.message,
      durationMs: Date.now() - started,
    }
  }
}

/** Configuration + last in-memory error. Never contacts the vault. */
export function brokerStatus(env: SecretBrokerEnv = defaultEnv()): SecretBrokerStatus {
  const mode = parseSecretBrokerMode(env.AUTOMATION_SECRET_BROKER)
  const missing = mode === 'vaultwarden' ? missingVaultwardenEnv(env) : []
  return {
    mode,
    configured: mode === 'vaultwarden' && missing.length === 0,
    missing,
    serverUrl: normaliseVaultwardenUrl(env.VAULTWARDEN_URL),
    lastError,
  }
}
