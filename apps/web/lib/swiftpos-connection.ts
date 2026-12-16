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

/** HHH's configured auth mode — mirrors the `SwiftPosAuthMode` Prisma enum. */
export type SwiftPosAuthConfig = 'NONE' | 'TOKEN'

/**
 * One SwiftDOSnet connection: the base URL plus the auth HHH presents. Every
 * HTTP call to the vendor goes through this shape so a token can never be
 * attached to one surface and forgotten on another. `authToken` is a decrypted
 * secret held in server memory only — it must never be serialised to a client,
 * a log line or a URL.
 */
export interface SwiftPosConnection {
  baseUrl: string
  authMode: SwiftPosAuthConfig
  authToken: string | null
}

/** Accept a bare base URL (AUTH NONE) or a full connection. */
export function asSwiftPosConnection(value: SwiftPosConnection | string): SwiftPosConnection {
  if (typeof value === 'string') {
    return { baseUrl: value, authMode: 'NONE', authToken: null }
  }
  return value
}

/** Parse a saved auth mode. `NONE`/`TOKEN` are the only supported values. */
export function normaliseSwiftPosAuthMode(raw: unknown): SwiftPosAuthConfig | null {
  const text = typeof raw === 'string' ? raw.trim().toUpperCase() : ''
  if (text === 'NONE') return 'NONE'
  if (text === 'TOKEN') return 'TOKEN'
  return null
}

/** A token above this is almost certainly a paste mistake, not a POS token. */
export const SWIFTPOS_TOKEN_MAX_LENGTH = 512

export type SwiftPosTokenResult =
  | { ok: true; token: string | null }
  | { ok: false; error: string }

/**
 * Validate a token typed into Settings. Blank means "leave the stored token
 * alone" (`token: null`); a token may not contain spaces or line breaks (a
 * wrapped paste would otherwise be sent as an invalid header) and is capped.
 */
export function normaliseSwiftPosToken(raw: unknown): SwiftPosTokenResult {
  if (raw === null || raw === undefined) return { ok: true, token: null }
  if (typeof raw !== 'string') return { ok: false, error: 'SWIFTPOS TOKEN MUST BE TEXT' }
  const token = raw.trim()
  if (!token) return { ok: true, token: null }
  if (/\s/.test(token)) {
    return { ok: false, error: 'SWIFTPOS TOKEN MUST NOT CONTAIN SPACES OR LINE BREAKS' }
  }
  // A token is a header value: non-ASCII (an emoji, a smart quote) would make
  // `fetch` throw and surface as a misleading reachability error.
  if (!/^[\x21-\x7E]+$/.test(token)) {
    return { ok: false, error: 'SWIFTPOS TOKEN MUST USE PRINTABLE ASCII CHARACTERS ONLY' }
  }
  if (token.length > SWIFTPOS_TOKEN_MAX_LENGTH) {
    return {
      ok: false,
      error: `SWIFTPOS TOKEN MUST BE ${SWIFTPOS_TOKEN_MAX_LENGTH} CHARACTERS OR FEWER`,
    }
  }
  return { ok: true, token }
}

/**
 * The masked hint shown in Settings: `****1234`. Never the full token — a token
 * too short to mask safely is shown as `****`.
 */
export function maskSwiftPosToken(token: string | null | undefined): string | null {
  if (!token) return null
  return token.length > 4 ? `****${token.slice(-4)}` : '****'
}

/** The auth header for one call. `NONE`, or a TOKEN mode with no token, sends none. */
export function swiftPosAuthHeaders(
  connection: Pick<SwiftPosConnection, 'authMode' | 'authToken'>,
): Record<string, string> {
  if (connection.authMode !== 'TOKEN' || !connection.authToken) return {}
  return { Authorization: `Bearer ${connection.authToken}` }
}

/** The all-caps message every admin surface shows on a vendor auth failure. */
export const SWIFTPOS_AUTH_FAILED_MESSAGE = 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'

export type SwiftPosVendorAuthCode = 'AUTH_REQUIRED' | 'AUTH_INVALID' | 'SCOPE_DENIED'

/**
 * Map the v1 auth error envelope to its vendor code. `401` carries
 * `AUTH_REQUIRED` / `AUTH_INVALID`; `403` carries `SCOPE_DENIED`. The body is
 * read for the code only — it is never echoed to a client or a log.
 */
export function parseSwiftPosAuthError(
  status: number,
  body: unknown,
): SwiftPosVendorAuthCode | null {
  if (status !== 401 && status !== 403) return null
  const code =
    body && typeof body === 'object' && !Array.isArray(body)
      ? (body as Record<string, unknown>).error
      : null
  const text = typeof code === 'string' ? code.trim().toUpperCase() : ''
  if (status === 403) return text === 'SCOPE_DENIED' ? 'SCOPE_DENIED' : null
  if (text === 'AUTH_REQUIRED') return 'AUTH_REQUIRED'
  if (text === 'AUTH_INVALID') return 'AUTH_INVALID'
  return null
}

export type SwiftPosIdentityStatus = 'OK' | 'MISSING' | 'MISMATCH' | 'AUTH_REQUIRED' | 'UNREACHABLE'

/** Vendor build text is display-only metadata — bound it so a bad payload cannot bloat the UI. */
export const SWIFTPOS_BUILD_MAX_LENGTH = 80

export interface SwiftPosIdentity {
  status: SwiftPosIdentityStatus
  service: string | null
  apiVersion: string | null
  authMode: string | null
  /**
   * Additive SwiftDOSnet v2.2.1+ diagnostics from `/api/version` (#435).
   * Absent on older payloads — never used to gate data routes.
   */
  build?: string | null
  loginRequired?: boolean | null
  apiTokensConfigured?: boolean | null
  readTokens?: number | null
  adminTokens?: number | null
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

/**
 * Sanitise a vendor build for display: trim, collapse whitespace/control
 * characters, uppercase and bound to {@link SWIFTPOS_BUILD_MAX_LENGTH}. Empty
 * or missing returns null.
 */
export function normaliseSwiftPosBuild(raw: unknown): string | null {
  const text = str(raw)
    .replace(/[\u0000-\u001F\u007F]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
    .slice(0, SWIFTPOS_BUILD_MAX_LENGTH)
    .trim()
  return text || null
}

function optionalBool(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase()
    if (text === 'true') return true
    if (text === 'false') return false
  }
  return null
}

function optionalCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.max(0, Math.trunc(value))
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value.trim())
    if (Number.isFinite(parsed)) return Math.max(0, Math.trunc(parsed))
  }
  return null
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

interface SwiftPosIdentityFields {
  service: string | null
  apiVersion: string | null
  authMode: string | null
  build?: string | null
  loginRequired?: boolean | null
  apiTokensConfigured?: boolean | null
  readTokens?: number | null
  adminTokens?: number | null
}

function identity(
  status: SwiftPosIdentityStatus,
  message: string,
  canProceed: boolean,
  fields: SwiftPosIdentityFields,
): SwiftPosIdentity {
  const out: SwiftPosIdentity = {
    status,
    service: fields.service,
    apiVersion: fields.apiVersion,
    authMode: fields.authMode,
    message,
    canProceed,
  }
  // Keep the additive diagnostic keys only when the vendor supplied them, so
  // an older `/api/version` payload keeps its exact legacy shape.
  if (fields.build !== undefined && fields.build !== null) out.build = fields.build
  if (fields.loginRequired !== undefined && fields.loginRequired !== null) {
    out.loginRequired = fields.loginRequired
  }
  if (fields.apiTokensConfigured !== undefined && fields.apiTokensConfigured !== null) {
    out.apiTokensConfigured = fields.apiTokensConfigured
  }
  if (fields.readTokens !== undefined && fields.readTokens !== null) out.readTokens = fields.readTokens
  if (fields.adminTokens !== undefined && fields.adminTokens !== null) out.adminTokens = fields.adminTokens
  return out
}

/**
 * Parse the `GET /api/version` body:
 * `{ service: "SwiftDOSNet", apiVersion: "1", authMode: "none" | "token" }`.
 *
 * - `MISSING` — not an object (older build / non-JSON), data routes proceed.
 * - `MISMATCH` — wrong service, wrong `apiVersion`, or an unsupported
 *   `authMode`; data routes fail closed.
 * - `AUTH_REQUIRED` — the vendor reports `authMode: "token"` while no HHH token
 *   resolves; fail closed rather than firing a doomed 401.
 *
 * A vendor `authMode: "none"` stays OK even when HHH has a token saved — the
 * header is simply sent and ignored. A vendor `authMode: "token"` with a
 * configured HHH token is OK (rotations never change the vendor's mode).
 */
export function parseSwiftPosVersion(
  raw: unknown,
  options: { tokenConfigured?: boolean } = {},
): SwiftPosIdentity {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return SWIFTPOS_IDENTITY_MISSING

  const o = raw as Record<string, unknown>
  const service = str(pick(o, 'service', 'Service'))
  const apiVersion = str(pick(o, 'apiVersion', 'ApiVersion'))
  const authModeRaw = str(pick(o, 'authMode', 'AuthMode'))
  const build = normaliseSwiftPosBuild(pick(o, 'build', 'Build'))
  const loginRequired = optionalBool(pick(o, 'loginRequired', 'LoginRequired'))
  const apiTokensConfigured = optionalBool(
    pick(o, 'apiTokensConfigured', 'ApiTokensConfigured'),
  )
  const readTokens = optionalCount(pick(o, 'readTokens', 'ReadTokens'))
  const adminTokens = optionalCount(pick(o, 'adminTokens', 'AdminTokens'))
  const fields: SwiftPosIdentityFields = {
    service: service || null,
    apiVersion: apiVersion || null,
    authMode: authModeRaw || null,
    ...(build ? { build } : {}),
    ...(loginRequired !== null ? { loginRequired } : {}),
    ...(apiTokensConfigured !== null ? { apiTokensConfigured } : {}),
    ...(readTokens !== null ? { readTokens } : {}),
    ...(adminTokens !== null ? { adminTokens } : {}),
  }
  const buildSuffix = build ? ` — BUILD ${build}` : ''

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
    if (!options.tokenConfigured) {
      return identity('AUTH_REQUIRED', 'AUTH REQUIRED — TOKEN NOT CONFIGURED', false, fields)
    }
    return identity(
      'OK',
      `SWIFTDOSNET — API ${apiVersion} — AUTH TOKEN${buildSuffix}`,
      true,
      fields,
    )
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
    `SWIFTDOSNET — API ${apiVersion} — AUTH ${authMode.toUpperCase()}${buildSuffix}`,
    true,
    fields,
  )
}

// ── Health detail (`/api/health`, falling back to `/api/status`) ──────
// `/api/diagnostics` is NOT part of the contract and is never called. The v1
// `/api/health` shape carries the vendor's own verdict (`ok`, per-source
// `state` / `watermarkAt` / `lastError`), which is read below; older builds do
// not answer it, so the check degrades to `/api/status` (`lastSyncAt`) and then
// to an explicit `HEALTH: NOT AVAILABLE`. The health detail never decides whether
// the connection works — `/api/lookups` does that.

/** Health check age before the dashboard warns, in hours (mirrors parking). */
export const SWIFTPOS_HEALTH_STALE_HOURS = 36

/** Rotation reminder threshold for the stored bearer token (#313). */
export const SWIFTPOS_TOKEN_ROTATION_DAYS = 90

export interface SwiftPosTokenRotationState {
  /** Whole days since the token was written; null for a legacy/invalid stamp. */
  ageDays: number | null
  /** True when the token is older than the threshold (strictly > days). */
  stale: boolean
  message: string
}

/**
 * Pure token-rotation age helper (#313). A null/invalid stamp is a legacy row
 * (or no token) — never "0 days ago". Staleness is strictly greater than the
 * threshold, so exactly 90 days stays fresh.
 */
export function swiftPosTokenRotationState(
  tokenUpdatedAt: string | Date | null | undefined,
  now: Date,
  thresholdDays: number = SWIFTPOS_TOKEN_ROTATION_DAYS,
): SwiftPosTokenRotationState {
  const unknown: SwiftPosTokenRotationState = {
    ageDays: null,
    stale: false,
    message: 'UNKNOWN — RE-SAVE THE TOKEN TO START TRACKING',
  }
  if (tokenUpdatedAt === null || tokenUpdatedAt === undefined) return unknown
  const at = tokenUpdatedAt instanceof Date ? tokenUpdatedAt : new Date(tokenUpdatedAt)
  if (Number.isNaN(at.getTime())) return unknown

  const ageMs = now.getTime() - at.getTime()
  const ageDays = Math.floor(Math.max(0, ageMs) / 86_400_000)
  const stale = ageMs > thresholdDays * 86_400_000
  const age = describeSwiftPosAge(at, now)
  return {
    ageDays,
    stale,
    message: stale
      ? `TOKEN IS ${ageDays} DAYS OLD — ROTATE IT (hhh-a → hhh-b)`
      : `UPDATED ${age ?? 'NOW'}`,
  }
}

export const SWIFTPOS_HEALTH_PATH = '/api/health'
/** `/api/status` is warehouse state (`lastSyncAt`); `limit=1` keeps it cheap. */
export const SWIFTPOS_STATUS_PATH = '/api/status?limit=1'

/** The raw result of one best-effort endpoint probe. */
export interface SwiftPosProbeResponse {
  /** HTTP status, or null when the request itself failed (timeout / refused). */
  httpStatus: number | null
  /** Parsed JSON, or null when the body was empty / not JSON. */
  body: unknown
}

/**
 * Read-only vendor diagnostic from `GET /api/auth?path=/api/timeclock` (#435).
 * Explicitly outside the HHH contract: the connection check calls it
 * best-effort and only stores the decision — it never gates a data route.
 */
export const SWIFTPOS_AUTH_PROBE_PATH = '/api/auth?path=%2Fapi%2Ftimeclock'

export type SwiftPosAuthPathDecision =
  | 'PASS'
  | 'SCOPE_DENIED'
  | 'AUTH_REQUIRED'
  | 'AUTH_INVALID'

export interface SwiftPosAuthProbe {
  /** The normalised path echoed by the vendor (e.g. `/api/timeclock`). */
  path: string | null
  pathDecision: SwiftPosAuthPathDecision
}

/**
 * Parse the `/api/auth?path=...` diagnostic body (`{ path, pathDecision }`,
 * camel/Pascal tolerant). Any unknown shape or decision is absent (`null`).
 */
export function parseSwiftPosAuthProbe(raw: unknown): SwiftPosAuthProbe | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const o = raw as Record<string, unknown>
  const decisionRaw = str(pick(o, 'pathDecision', 'PathDecision')).toUpperCase().replace(/[^A-Z]/g, '')
  const pathDecision: SwiftPosAuthPathDecision | null =
    decisionRaw === 'PASS'
      ? 'PASS'
      : decisionRaw === 'SCOPEDENIED'
        ? 'SCOPE_DENIED'
        : decisionRaw === 'AUTHREQUIRED'
          ? 'AUTH_REQUIRED'
          : decisionRaw === 'AUTHINVALID'
            ? 'AUTH_INVALID'
            : null
  if (!pathDecision) return null
  const path = str(pick(o, 'path', 'Path'))
  return { path: path || null, pathDecision }
}

export type SwiftPosHealthSource = 'HEALTH' | 'STATUS' | 'NONE'

/** A sanitised per-source summary for the cached health snapshot (#312/#373). */
export interface SwiftPosHealthSourceSummary {
  name: string
  state: string
  expected: boolean
  watermarkAt: string | null
  finishedAt: string | null
  /**
   * Sanitised `lastSuccess` mirror (only `finishedAt`) so #373's defensive
   * `lib/data-health.ts` parser reads the failure/fallback timestamps without
   * needing the raw vendor row.
   */
  lastSuccess?: { finishedAt: string | null } | null
  /** Derived from a vendor `lastError` — the raw vendor error text is never stored. */
  hasError: boolean
}

export interface SwiftPosHealthDetail {
  /** Which vendor endpoint answered — none when both are absent. */
  source: SwiftPosHealthSource
  available: boolean
  lastSyncAt: string | null
  /** Plain-English, all caps: `HEALTH: …`. */
  message: string
  /**
   * The vendor's top-level `/api/health` verdict. Absent on a cached snapshot /
   * `/api/status` fallback written before the verdict parser — reads must keep
   * the old behaviour when it is `null`/missing.
   */
  ok?: boolean | null
  /** `ok: false`, a stale source, or a never-run/unknown source — never green. */
  degraded?: boolean
  /** Every expected source is `unknown` with a `hasError` (warehouse down). */
  unreadable?: boolean
  /**
   * Sanitised per-source rows from `/api/health` `sources[]` (#312/#373).
   * Absent when the health body was unavailable — legacy cached snapshots and
   * the `/api/status` fallback stay unchanged. Raw vendor error text is never
   * included; `hasError` is the only error signal.
   */
  sources?: SwiftPosHealthSourceSummary[]
}

export const SWIFTPOS_HEALTH_UNAVAILABLE: SwiftPosHealthDetail = {
  source: 'NONE',
  available: false,
  lastSyncAt: null,
  message: 'HEALTH: NOT AVAILABLE',
}

/** A probe "answered" when it returned a 2xx with a JSON body. */
export function probeAvailable(probe: SwiftPosProbeResponse | null | undefined): boolean {
  if (!probe) return false
  const status = probe.httpStatus
  return status !== null && status >= 200 && status < 300 && probe.body !== null && probe.body !== undefined
}

/**
 * Tolerant `lastSyncAt` extraction. `/api/health` reports per-source freshness
 * and the exact envelope is not pinned yet, so scan a few levels for a
 * `lastSyncAt` (or PascalCase `LastSyncAt`) rather than assuming one shape.
 */
export function extractLastSyncAt(raw: unknown, depth = 3): string | null {
  if (depth < 0 || raw === null || raw === undefined) return null
  if (Array.isArray(raw)) {
    for (const row of raw) {
      const found = extractLastSyncAt(row, depth - 1)
      if (found) return found
    }
    return null
  }
  if (typeof raw !== 'object') return null

  const o = raw as Record<string, unknown>
  const direct = pick(o, 'lastSyncAt', 'LastSyncAt')
  if (typeof direct === 'string' && direct.trim()) return direct.trim()
  if (direct instanceof Date) return direct.toISOString()

  for (const value of Object.values(o)) {
    const found = extractLastSyncAt(value, depth - 1)
    if (found) return found
  }
  return null
}

/**
 * Plain-English age of a timestamp (`4 MIN AGO`, `2H AGO`, `3 DAYS AGO`).
 * Deterministic — the clock is always injected.
 */
export function describeSwiftPosAge(
  value: string | Date | null | undefined,
  now: Date,
): string | null {
  if (!value) return null
  const at = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(at.getTime())) return null

  const ageMs = now.getTime() - at.getTime()
  if (ageMs < 60_000) return 'JUST NOW'
  const minutes = Math.floor(ageMs / 60_000)
  if (minutes < 60) return `${minutes} MIN AGO`
  const hours = Math.floor(ageMs / 3_600_000)
  if (hours < 24) return `${hours}H AGO`
  const days = Math.floor(ageMs / 86_400_000)
  return `${days} ${days === 1 ? 'DAY' : 'DAYS'} AGO`
}

export interface SummariseHealthProbeInput {
  /** `GET /api/health` result — preferred. */
  health: SwiftPosProbeResponse | null
  /** `GET /api/status?limit=1` result — the fallback while /api/health is absent. */
  status: SwiftPosProbeResponse | null
  now: Date
}

/** One `/api/health` source row, normalised (camel/Pascal tolerant). */
export interface SwiftPosHealthSourceRow {
  name: string
  state: string
  expected: boolean
  /** Vendor `lastError` was present — the raw text is never exported or cached. */
  hasError: boolean
  watermarkAt: string | null
  finishedAt: string | null
}

function isoText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (value instanceof Date) return value.toISOString()
  return null
}

/**
 * The `/api/health` `sources` array with each row's verdict + watermark.
 * Exported for the dockets freshness marker (#312); raw vendor error text is
 * carried for state interpretation only and is never echoed to a client.
 */
export function parseHealthSources(raw: unknown): SwiftPosHealthSourceRow[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return []
  const list = pick(raw as Record<string, unknown>, 'sources', 'Sources')
  if (!Array.isArray(list)) return []
  const out: SwiftPosHealthSourceRow[] = []
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue
    const o = entry as Record<string, unknown>
    const name = str(pick(o, 'name', 'Name', 'label', 'Label'))
    if (!name) continue
    const state = str(pick(o, 'state', 'State')).toLowerCase()
    const lastSuccess = pick(o, 'lastSuccess', 'LastSuccess')
    out.push({
      name,
      state,
      // `disabled` sources are configured off, so they are never "expected";
      // an omitted flag means the source should run.
      expected: pick(o, 'expected', 'Expected') !== false && state !== 'disabled',
      hasError: str(pick(o, 'lastError', 'LastError')) !== '',
      watermarkAt: isoText(pick(o, 'watermarkAt', 'WatermarkAt')),
      finishedAt:
        lastSuccess && typeof lastSuccess === 'object'
          ? isoText(pick(lastSuccess as Record<string, unknown>, 'finishedAt', 'FinishedAt'))
          : null,
    })
  }
  return out
}

/**
 * Top-level `/api/health` `checkedAt` (camel/Pascal), normalised to a string.
 * Null when absent or invalid.
 */
export function parseHealthCheckedAt(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = isoText(pick(raw as Record<string, unknown>, 'checkedAt', 'CheckedAt'))
  if (!value) return null
  const ms = new Date(value).getTime()
  return Number.isNaN(ms) ? null : value
}

/** Newest parseable timestamp — waterfall age never picks a stale source. */
function newestStamp(values: (string | null)[]): string | null {
  let best: string | null = null
  let bestMs = Number.NEGATIVE_INFINITY
  for (const value of values) {
    if (!value) continue
    const ms = new Date(value).getTime()
    if (Number.isNaN(ms) || ms <= bestMs) continue
    best = value
    bestMs = ms
  }
  return best
}

/** Top-level `ok` (camel/Pascal, boolean or `"true"`/`"false"`). */
function parseHealthVerdict(raw: unknown): boolean | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const value = pick(raw as Record<string, unknown>, 'ok', 'Ok', 'OK')
  if (typeof value === 'boolean') return value
  const text = str(value).toLowerCase()
  if (text === 'true') return true
  if (text === 'false') return false
  return null
}

function healthSourceName(name: string): string {
  return name.trim().toUpperCase() || 'WAREHOUSE'
}

/**
 * Build the health detail from the two best-effort probes:
 * - `/api/health` answers → read the pinned verdict (`ok` + per-source `state`)
 *   and name the first stale/unknown/unreadable source; raw ledger messages are
 *   never echoed.
 * - it does not → `/api/status` answers → `HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK`.
 * - neither answers → `HEALTH: NOT AVAILABLE`.
 */
export function summariseHealthProbe(input: SummariseHealthProbeInput): SwiftPosHealthDetail {
  if (probeAvailable(input.health)) {
    const body = input.health?.body
    const ok = parseHealthVerdict(body)
    const sources = parseHealthSources(body)
    const expected = sources.filter((source) => source.expected)
    const stale = expected.find((source) => source.state === 'stale')
    const unknownSources = expected.filter((source) => source.state === 'unknown')
    const unreadableSources = unknownSources.filter((source) => source.hasError)
    const unreadable = expected.length > 0 && unreadableSources.length === expected.length
    // Sanitised per-source snapshot for the dashboard DATA_HEALTH widget (#373):
    // keep the fields the defensive parser reads; never include raw lastError.
    const sourceSummaries: SwiftPosHealthSourceSummary[] = sources.map((source) => ({
      name: source.name,
      state: source.state,
      expected: source.expected,
      watermarkAt: source.watermarkAt,
      finishedAt: source.finishedAt,
      lastSuccess: source.finishedAt ? { finishedAt: source.finishedAt } : null,
      hasError: source.hasError,
    }))
    // `running` is a live sync in progress, not a failure. A never-run source
    // (`unknown`, even with no lastError) is not fresh, so it degrades too.
    const degraded = ok === false || stale !== undefined || unknownSources.length > 0
    // Newest warehouse watermark: watermarkAt → lastSuccess.finishedAt → the
    // legacy top-level `lastSyncAt` scan.
    const lastSyncAt =
      newestStamp(sources.map((source) => source.watermarkAt)) ??
      newestStamp(sources.map((source) => source.finishedAt)) ??
      extractLastSyncAt(body)
    const age = describeSwiftPosAge(lastSyncAt, input.now)
    const ageSuffix = age ? ` — WAREHOUSE SYNCED ${age}` : ''

    let message: string
    if (unreadable) {
      message = `HEALTH: UNAVAILABLE — ${healthSourceName(unreadableSources[0].name)} UNREADABLE${ageSuffix}`
    } else if (unreadableSources.length > 0) {
      // Only some expected sources are unreadable — the link itself is up.
      message = `HEALTH: ATTENTION — ${healthSourceName(unreadableSources[0].name)} UNREADABLE${ageSuffix}`
    } else if (stale) {
      message = `HEALTH: ATTENTION — ${healthSourceName(stale.name)} STALE${ageSuffix}`
    } else if (unknownSources.length > 0) {
      message = `HEALTH: ATTENTION — ${healthSourceName(unknownSources[0].name)} UNKNOWN${ageSuffix}`
    } else if (degraded) {
      const flagged = expected.find(
        (source) =>
          source.state !== '' &&
          source.state !== 'fresh' &&
          source.state !== 'running' &&
          source.state !== 'disabled',
      )
      message = flagged
        ? `HEALTH: ATTENTION — ${healthSourceName(flagged.name)} ${flagged.state.toUpperCase()}${ageSuffix}`
        : `HEALTH: ATTENTION — WAREHOUSE NOT FRESH${ageSuffix}`
    } else {
      message = `HEALTH: OK${ageSuffix}`
    }

    return {
      source: 'HEALTH',
      available: true,
      lastSyncAt,
      message,
      ok,
      degraded,
      unreadable,
      sources: sourceSummaries,
    }
  }

  if (probeAvailable(input.status)) {
    const lastSyncAt = extractLastSyncAt(input.status?.body)
    const age = describeSwiftPosAge(lastSyncAt, input.now)
    return {
      source: 'STATUS',
      available: true,
      lastSyncAt,
      message: `HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK${age ? ` — WAREHOUSE SYNCED ${age}` : ''}`,
    }
  }

  return SWIFTPOS_HEALTH_UNAVAILABLE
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

// ── Location / terminal options (the multi-location picker, PR 3 of #221) ──
// SwiftDOSnet's `location` filter is a `Location_Number` (a short), never the
// location name, so the picker must carry the number and show the label.

export interface SwiftPosLookupOption {
  /** The numeric filter value as text — `Location_Number` / `Terminal_Number`. */
  id: string
  /** The label the POS gives it (may be empty on a bare list). */
  name: string
}

export interface SwiftPosLookupOptions {
  locations: readonly SwiftPosLookupOption[]
  terminals: readonly SwiftPosLookupOption[]
}

export const EMPTY_LOOKUP_OPTIONS: SwiftPosLookupOptions = { locations: [], terminals: [] }

function optionId(row: Record<string, unknown>): string {
  return str(
    pick(row, 'value', 'Value', 'id', 'Id', 'number', 'Number', 'code', 'Code', 'locationNumber', 'Location_Number'),
  )
}

function optionName(row: Record<string, unknown>): string {
  return str(
    pick(row, 'text', 'Text', 'name', 'Name', 'label', 'Label', 'description', 'Description', 'locationName', 'Location_Name'),
  )
}

function parseOptionList(value: unknown): SwiftPosLookupOption[] {
  if (!Array.isArray(value)) return []
  const seen = new Set<string>()
  const out: SwiftPosLookupOption[] = []
  for (const raw of value) {
    const option =
      typeof raw === 'string' || typeof raw === 'number'
        ? { id: String(raw).trim(), name: '' }
        : raw && typeof raw === 'object'
          ? { id: optionId(raw as Record<string, unknown>), name: optionName(raw as Record<string, unknown>) }
          : null
    if (!option || !option.id || seen.has(option.id)) continue
    seen.add(option.id)
    out.push(option)
  }
  // Numeric ids first in numeric order (loc 2 before loc 10), then the rest.
  const numeric = (id: string) => (/^\d+$/.test(id) ? Number(id) : Number.NaN)
  return out.sort((a, b) => {
    const na = numeric(a.id)
    const nb = numeric(b.id)
    if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
    if (!Number.isNaN(na)) return -1
    if (!Number.isNaN(nb)) return 1
    return a.id.localeCompare(b.id)
  })
}

/**
 * Locations + terminals from `GET /api/lookups`, tolerant of the option shape
 * (`{ value, text }`, `{ id, name }`, a bare list of strings) and of
 * camelCase/PascalCase. Empty rows are dropped; ids are de-duplicated.
 */
export function parseLookupOptions(raw: unknown): SwiftPosLookupOptions {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    locations: parseOptionList(pick(o, 'locations', 'Locations')),
    terminals: parseOptionList(pick(o, 'terminals', 'Terminals')),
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
  /**
   * `/api/health` detail with the `/api/status` fallback. Snapshots cached by
   * PR 1 have no `health` key — reads treat that as `HEALTH: NOT AVAILABLE`.
   */
  health: SwiftPosHealthDetail
  /**
   * Location/terminal labels from the same `/api/lookups` call — the multi-
   * location sales picker (PR 3). Additive: a snapshot cached before PR 3 has
   * no `options` key, and the picker says so instead of guessing.
   */
  options?: SwiftPosLookupOptions
  /**
   * Best-effort `/api/auth?path=/api/timeclock` diagnostic (#435). Additive:
   * old snapshots / builds without the probe have no key or `null`, and it
   * never affects `ok` or tone.
   */
  timeclockPath?: SwiftPosAuthProbe | null
}

export interface SwiftPosHealthInput {
  checkedAt: string
  baseUrl: string
  identity: SwiftPosIdentity
  counts: SwiftPosLookupCounts
  latencyMs: number | null
  /** Lookup/fetch failure detail — makes the snapshot `ok: false`. */
  error?: string | null
  /** Best-effort `/api/health` → `/api/status` detail. Never affects `ok`. */
  health?: SwiftPosHealthDetail | null
  /** Location/terminal labels cached beside the counts. */
  options?: SwiftPosLookupOptions | null
  /** Best-effort timeclock path diagnostic. Never affects `ok` or tone. */
  timeclockPath?: SwiftPosAuthProbe | null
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
    health: input.health ?? SWIFTPOS_HEALTH_UNAVAILABLE,
    options: input.options ?? EMPTY_LOOKUP_OPTIONS,
    timeclockPath: input.timeclockPath ?? null,
  }
}

// ── Status strip + dashboard state ─────────────────────────────────────

/**
 * Visual tone for the Settings strip.
 *
 * The strip must NOT key its colour off `ok` alone: an older SwiftDOSNet build
 * answers `/api/lookups` (so `ok: true`) but has no `/api/version`, which is
 * `MISSING` — amber, because the identity is unverified. Only `OK` is green;
 * `MISMATCH` / `AUTH_REQUIRED` / `UNREACHABLE` are red.
 */
export type SwiftPosHealthTone = 'OK' | 'WARN' | 'DANGER' | 'IDLE'

export interface SwiftPosHealthToneInput {
  ok?: boolean | null
  identity?: { status?: SwiftPosIdentityStatus | string | null } | null
  /**
   * The cached `/api/health` detail. Older snapshots have no `ok`/`degraded`/
   * `unreadable`, so the tone keeps today's behaviour for them.
   */
  health?: {
    available?: boolean
    ok?: boolean | null
    degraded?: boolean
    unreadable?: boolean
  } | null
}

export function swiftPosHealthTone(
  snapshot: SwiftPosHealthToneInput | null | undefined,
): SwiftPosHealthTone {
  if (!snapshot) return 'IDLE'
  const status = snapshot.identity?.status ?? null
  // MISSING is only amber while the link itself works. A failed lookup on an
  // older build (no /api/version) must read red, not "identity unverified".
  if (status === 'MISSING') return snapshot.ok === true ? 'WARN' : 'DANGER'
  if (status === 'MISMATCH' || status === 'AUTH_REQUIRED' || status === 'UNREACHABLE') {
    return 'DANGER'
  }
  // The identity is fine, but a stale/unreadable warehouse source is never
  // green. Every expected source unreadable is an outage, not a warning.
  const health = snapshot.health
  if (health?.available === true) {
    if (health.unreadable === true) return 'DANGER'
    if (health.degraded === true || health.ok === false) return 'WARN'
  }
  // `OK`, or a legacy cached snapshot with no identity/health verdict: trust
  // the check result.
  return snapshot.ok === true ? 'OK' : 'DANGER'
}

export interface SwiftPosHealthState {
  ok: boolean
  stale: boolean
  message: string
}

/**
 * Dashboard / ATTENTION health: not configured is `null` (never a warning), a
 * check older than `SWIFTPOS_HEALTH_STALE_HOURS` is stale + not ok, otherwise
 * the cached verdict. Mirrors `parkingHealthState`.
 */
export function swiftPosHealthState(
  lastCheckAt: Date | string | null | undefined,
  lastCheckOk: boolean | null | undefined,
  lastCheckMessage: string | null | undefined,
  now: Date,
): SwiftPosHealthState {
  const at = lastCheckAt instanceof Date ? lastCheckAt : lastCheckAt ? new Date(lastCheckAt) : null
  if (!at || Number.isNaN(at.getTime())) {
    return { ok: false, stale: true, message: 'NO CHECK HAS RUN YET' }
  }

  const ageMs = now.getTime() - at.getTime()
  if (ageMs > SWIFTPOS_HEALTH_STALE_HOURS * 60 * 60 * 1000) {
    const hours = Math.max(1, Math.floor(ageMs / 3_600_000))
    return { ok: false, stale: true, message: `LAST CHECK WAS ${hours}H AGO` }
  }

  return {
    ok: lastCheckOk === true,
    stale: false,
    message: lastCheckMessage || (lastCheckOk === true ? 'OK' : 'FAILED'),
  }
}
