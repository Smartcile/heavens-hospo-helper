// The SwiftDOSnet connection contract (v1) — URL rules + the `/api/version`
// identity handshake. Pure (no DB, no network) so it unit-tests without a live
// SwiftDOSnet.
//
// Contract split (see SOP-SWIFTPOS.md): SwiftDOSnet owns
// `docs/hhh-integration.md` and `GET /api/version`; HOSPO OPS owns the consumer
// and pins the contract version in one constant here.
//
// Hard rule: HHH is a pure HTTP consumer. It stores one http/https base URL and
// never a SQL Server driver, host, port 1433 or credential — the validators
// below enforce that at the edge.

/** The contract version HHH speaks. SwiftDOSnet owns `docs/hhh-integration.md`. */
export const SWIFTPOS_API_VERSION = '1'

/** Expected `/api/version` service name — compared case-insensitively. */
export const SWIFTPOS_SERVICE_NAME = 'SwiftDOSNet'

/** SQL Server ports must never appear in a SwiftDOSnet URL. */
const SQL_PORTS = new Set(['1433', '1434'])

/** Schemes that would mean HHH was talking to SQL Server (or a file) directly. */
const SQL_SCHEMES = new Set(['sqlserver', 'mssql', 'tcp', 'file'])

export type SwiftPosBaseUrlResult =
  | { ok: true; url: string }
  | { ok: false; error: string }

function error(message: string): SwiftPosBaseUrlResult {
  return { ok: false, error: message }
}

/**
 * Validate + normalise a `Venue.swiftPosBaseUrl` value.
 *
 * Accepts only `http` / `https` with a host, an optional path prefix for a
 * reverse proxy, and no userinfo/query/hash. Rejects SQL Server schemes
 * (`sqlserver:`, `mssql:`, `tcp:`, `file:`) and ports 1433/1434 so a typo can
 * never point HHH at the POS database. Trailing slashes are stripped.
 */
export function normaliseSwiftPosBaseUrl(raw: unknown): SwiftPosBaseUrlResult {
  const text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return error('SWIFTDOSNET URL IS REQUIRED')

  let parsed: URL
  try {
    parsed = new URL(text)
  } catch {
    return error('SWIFTDOSNET URL IS NOT VALID — INCLUDE http:// OR https://')
  }

  const scheme = parsed.protocol.replace(/:$/, '').toLowerCase()
  if (SQL_SCHEMES.has(scheme)) {
    return error('HHH ONLY CONNECTS TO SWIFTDOSNET OVER HTTP — SQL SERVER SCHEMES ARE NOT ALLOWED')
  }
  if (scheme !== 'http' && scheme !== 'https') {
    return error('SWIFTDOSNET URL MUST START WITH http:// OR https://')
  }
  if (!parsed.hostname) return error('SWIFTDOSNET URL MUST INCLUDE A HOST')
  if (parsed.username || parsed.password) {
    return error('SWIFTDOSNET URL MUST NOT INCLUDE A USERNAME OR PASSWORD')
  }
  if (parsed.search) return error('SWIFTDOSNET URL MUST NOT INCLUDE A QUERY STRING')
  if (parsed.hash) return error('SWIFTDOSNET URL MUST NOT INCLUDE A FRAGMENT')
  if (SQL_PORTS.has(parsed.port)) {
    return error('SQL SERVER PORTS 1433/1434 ARE NOT ALLOWED — THIS IS A SWIFTDOSNET HTTP URL')
  }

  const path = parsed.pathname.replace(/\/+$/, '')
  return { ok: true, url: `${parsed.origin}${path}` }
}

export type SwiftPosAuthMode = 'none' | 'token'

export type SwiftPosIdentityStatus = 'OK' | 'MISSING' | 'MISMATCH' | 'AUTH_REQUIRED' | 'UNREACHABLE'

export interface SwiftPosIdentity {
  status: SwiftPosIdentityStatus
  service: string | null
  apiVersion: string | null
  authMode: string | null
  /** Plain-English, all-caps explanation shown by the UI / returned by routes. */
  message: string
  /**
   * Whether data routes may call SwiftDOSnet. `MISSING` stays backward
   * compatible (older builds have no endpoint); `MISMATCH` and `AUTH_REQUIRED`
   * fail closed. `UNREACHABLE` proceeds so the data call fails with its normal
   * 502 instead of masking the real problem.
   */
  canProceed: boolean
}

function str(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
}

function pick(o: Record<string, unknown>, ...keys: string[]): unknown {
  for (const k of keys) if (o[k] !== undefined && o[k] !== null) return o[k]
  return undefined
}

/** A build that predates the `/api/version` endpoint — amber, but allowed. */
export const SWIFTPOS_IDENTITY_MISSING: SwiftPosIdentity = {
  status: 'MISSING',
  service: null,
  apiVersion: null,
  authMode: null,
  message: 'IDENTITY UNVERIFIED — SWIFTDOSNET BUILD HAS NO /api/version',
  canProceed: true,
}

/** The host could not be reached at all — the data route's 502 carries the detail. */
export function unreachableSwiftPosIdentity(detail: string): SwiftPosIdentity {
  return {
    status: 'UNREACHABLE',
    service: null,
    apiVersion: null,
    authMode: null,
    message: `COULD NOT REACH SWIFTDOSNET — ${detail}`,
    canProceed: true,
  }
}

function identity(
  status: SwiftPosIdentityStatus,
  message: string,
  canProceed: boolean,
  fields: { service: string | null; apiVersion: string | null; authMode: string | null },
): SwiftPosIdentity {
  return { status, message, canProceed, ...fields }
}

/**
 * Parse the `GET /api/version` body:
 * `{ service: "SwiftDOSNet", apiVersion: "1", authMode: "none" | "token" }`.
 *
 * - `MISSING` — not an object (older build / non-JSON), data routes proceed.
 * - `MISMATCH` — wrong service, wrong `apiVersion`, or an unsupported
 *   `authMode`; data routes fail closed.
 * - `AUTH_REQUIRED` — the vendor reports `authMode: "token"` while HHH is
 *   AUTH NONE; fail closed rather than firing a doomed 401.
 */
export function parseSwiftPosVersion(raw: unknown): SwiftPosIdentity {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return SWIFTPOS_IDENTITY_MISSING

  const o = raw as Record<string, unknown>
  const service = str(pick(o, 'service', 'Service'))
  const apiVersion = str(pick(o, 'apiVersion', 'ApiVersion'))
  const authModeRaw = str(pick(o, 'authMode', 'AuthMode'))
  const fields = {
    service: service || null,
    apiVersion: apiVersion || null,
    authMode: authModeRaw || null,
  }

  if (service.toLowerCase() !== SWIFTPOS_SERVICE_NAME.toLowerCase()) {
    return identity('MISMATCH', 'NOT A SWIFTDOSNET ENDPOINT', false, fields)
  }
  if (apiVersion !== SWIFTPOS_API_VERSION) {
    return identity(
      'MISMATCH',
      `API VERSION MISMATCH — EXPECTED ${SWIFTPOS_API_VERSION}, GOT ${apiVersion || 'NONE'}`,
      false,
      fields,
    )
  }

  const authMode = authModeRaw.toLowerCase()
  if (authMode === 'token') {
    return identity('AUTH_REQUIRED', 'AUTH REQUIRED — TOKEN NOT CONFIGURED', false, fields)
  }
  if (authMode !== 'none') {
    return identity(
      'MISMATCH',
      `CONTRACT MISMATCH — UNSUPPORTED AUTH MODE ${authModeRaw ? `"${authModeRaw.toUpperCase()}"` : '(MISSING)'}`,
      false,
      fields,
    )
  }

  return identity(
    'OK',
    `SWIFTDOSNET — API ${apiVersion} — AUTH ${authMode.toUpperCase()}`,
    true,
    fields,
  )
}

export interface SwiftPosLookupCounts {
  locations: number
  terminals: number
  clerks: number
}

function countList(o: Record<string, unknown>, ...keys: string[]): number {
  const rows = pick(o, ...keys)
  return Array.isArray(rows) ? rows.length : 0
}

/** Counts from `GET /api/lookups` (tolerant of camelCase/PascalCase). */
export function summariseLookupCounts(raw: unknown): SwiftPosLookupCounts {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    locations: countList(o, 'locations', 'Locations'),
    terminals: countList(o, 'terminals', 'Terminals'),
    clerks: countList(o, 'clerks', 'Clerks'),
  }
}

export interface SwiftPosHealthSnapshot {
  checkedAt: string
  ok: boolean
  baseUrl: string
  message: string
  latencyMs: number | null
  identity: SwiftPosIdentity
  counts: SwiftPosLookupCounts
}

export interface SwiftPosHealthInput {
  checkedAt: string
  baseUrl: string
  identity: SwiftPosIdentity
  counts: SwiftPosLookupCounts
  latencyMs: number | null
  /** Lookup/fetch failure detail — makes the snapshot `ok: false`. */
  error?: string | null
}

function countLabel(n: number, singular: string, plural: string): string {
  return `${n} ${n === 1 ? singular : plural}`
}

export function describeLookupCounts(counts: SwiftPosLookupCounts): string {
  return [
    countLabel(counts.locations, 'LOCATION', 'LOCATIONS'),
    countLabel(counts.terminals, 'TERMINAL', 'TERMINALS'),
    countLabel(counts.clerks, 'CLERK', 'CLERKS'),
  ].join(' — ')
}

/** The one snapshot shape cached on `Venue.swiftPosLastCheck`. */
export function buildSwiftPosHealthSnapshot(input: SwiftPosHealthInput): SwiftPosHealthSnapshot {
  const failed = Boolean(input.error) || !input.identity.canProceed
  return {
    checkedAt: input.checkedAt,
    ok: !failed,
    baseUrl: input.baseUrl,
    message: failed
      ? `NOT CONNECTED — ${input.error || input.identity.message}`
      : `CONNECTED — ${input.identity.message} — ${describeLookupCounts(input.counts)}`,
    latencyMs: input.latencyMs,
    identity: input.identity,
    counts: input.counts,
  }
}
