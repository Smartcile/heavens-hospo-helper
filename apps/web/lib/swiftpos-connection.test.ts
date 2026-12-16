import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_AUTH_FAILED_MESSAGE,
  SWIFTPOS_HEALTH_UNAVAILABLE,
  SWIFTPOS_IDENTITY_MISSING,
  SWIFTPOS_TOKEN_MAX_LENGTH,
  SWIFTPOS_TOKEN_ROTATION_DAYS,
  buildSwiftPosHealthSnapshot,
  describeLookupCounts,
  describeSwiftPosAge,
  extractLastSyncAt,
  maskSwiftPosToken,
  normaliseSwiftPosAuthMode,
  normaliseSwiftPosBaseUrl,
  normaliseSwiftPosBuild,
  normaliseSwiftPosToken,
  parseHealthCheckedAt,
  parseHealthSources,
  parseLookupOptions,
  parseSwiftPosAuthError,
  parseSwiftPosAuthProbe,
  parseSwiftPosVersion,
  probeAvailable,
  summariseHealthProbe,
  summariseLookupCounts,
  swiftPosAuthHeaders,
  swiftPosHealthState,
  swiftPosHealthTone,
  swiftPosTokenRotationState,
  unreachableSwiftPosIdentity,
} from './swiftpos-connection'

describe('normaliseSwiftPosBaseUrl', () => {
  it('accepts http/https base URLs and strips trailing slashes', () => {
    expect(normaliseSwiftPosBaseUrl('http://10.88.0.2:5080')).toEqual({
      ok: true,
      url: 'http://10.88.0.2:5080',
    })
    expect(normaliseSwiftPosBaseUrl('  https://swift.example.com/  ')).toEqual({
      ok: true,
      url: 'https://swift.example.com',
    })
    expect(normaliseSwiftPosBaseUrl('http://swift:5080/')).toEqual({
      ok: true,
      url: 'http://swift:5080',
    })
  })

  it('keeps a reverse-proxy path prefix', () => {
    expect(normaliseSwiftPosBaseUrl('http://host:5080/api-only/')).toEqual({
      ok: true,
      url: 'http://host:5080/api-only',
    })
  })

  it('accepts uppercase schemes, localhost, Docker hostnames and multi-slash paths', () => {
    expect(normaliseSwiftPosBaseUrl('HTTP://LOCALHOST:5080')).toEqual({
      ok: true,
      url: 'http://localhost:5080',
    })
    expect(normaliseSwiftPosBaseUrl('http://host.docker.internal:5080')).toEqual({
      ok: true,
      url: 'http://host.docker.internal:5080',
    })
    expect(normaliseSwiftPosBaseUrl('http://host:5080/api//')).toEqual({
      ok: true,
      url: 'http://host:5080/api',
    })
  })

  it('requires a value and a scheme', () => {
    expect(normaliseSwiftPosBaseUrl('')).toMatchObject({ ok: false, error: /REQUIRED/ })
    expect(normaliseSwiftPosBaseUrl(null)).toMatchObject({ ok: false, error: /REQUIRED/ })
    // `host:port` parses as an unknown scheme, so it is not a usable URL.
    expect(normaliseSwiftPosBaseUrl('10.88.0.2:5080')).toMatchObject({ ok: false })
    expect(normaliseSwiftPosBaseUrl('ftp://swift:5080')).toMatchObject({
      ok: false,
      error: /http:\/\/ OR https:\/\//,
    })
  })

  it('rejects SQL Server schemes and ports (HHH never talks to SQL)', () => {
    for (const raw of [
      'sqlserver://sa:pass@sql:1433',
      'mssql://sql:1433',
      'tcp://sql:1433',
      'file:///etc/passwd',
    ]) {
      expect(normaliseSwiftPosBaseUrl(raw)).toMatchObject({
        ok: false,
        error: /SQL SERVER SCHEMES/,
      })
    }

    expect(normaliseSwiftPosBaseUrl('http://sql:1433')).toMatchObject({
      ok: false,
      error: /1433\/1434/,
    })
    expect(normaliseSwiftPosBaseUrl('http://sql:1434')).toMatchObject({
      ok: false,
      error: /1433\/1434/,
    })
  })

  it('rejects userinfo, query strings and fragments', () => {
    expect(normaliseSwiftPosBaseUrl('http://user:pass@swift:5080')).toMatchObject({
      ok: false,
      error: /USERNAME OR PASSWORD/,
    })
    expect(normaliseSwiftPosBaseUrl('http://swift:5080?debug=1')).toMatchObject({
      ok: false,
      error: /QUERY STRING/,
    })
    expect(normaliseSwiftPosBaseUrl('http://swift:5080#top')).toMatchObject({
      ok: false,
      error: /FRAGMENT/,
    })
  })
})

describe('parseSwiftPosVersion', () => {
  it('accepts the v1 envelope (service compared case-insensitively)', () => {
    const identity = parseSwiftPosVersion({
      service: 'swiftdosnet',
      apiVersion: '1',
      authMode: 'none',
    })
    expect(identity.status).toBe('OK')
    expect(identity.canProceed).toBe(true)
    expect(identity.message).toBe('SWIFTDOSNET — API 1 — AUTH NONE')
  })

  it('treats a missing endpoint / non-JSON body as MISSING (amber, data proceeds)', () => {
    expect(parseSwiftPosVersion(null)).toEqual(SWIFTPOS_IDENTITY_MISSING)
    expect(parseSwiftPosVersion('not json')).toEqual(SWIFTPOS_IDENTITY_MISSING)
    expect(parseSwiftPosVersion([])).toEqual(SWIFTPOS_IDENTITY_MISSING)
    expect(SWIFTPOS_IDENTITY_MISSING.canProceed).toBe(true)
  })

  it('fails closed on a non-SwiftDOSnet target', () => {
    const identity = parseSwiftPosVersion({ service: 'OtherPOS', apiVersion: '1', authMode: 'none' })
    expect(identity.status).toBe('MISMATCH')
    expect(identity.canProceed).toBe(false)
    expect(identity.message).toBe('NOT A SWIFTDOSNET ENDPOINT')
  })

  it('fails closed on an apiVersion mismatch', () => {
    const identity = parseSwiftPosVersion({ service: 'SwiftDOSNet', apiVersion: '2', authMode: 'none' })
    expect(identity.status).toBe('MISMATCH')
    expect(identity.canProceed).toBe(false)
    expect(identity.message).toMatch(/API VERSION MISMATCH — EXPECTED 1, GOT 2/)
  })

  it('fails closed on an unsupported auth mode', () => {
    const identity = parseSwiftPosVersion({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'basic' })
    expect(identity.status).toBe('MISMATCH')
    expect(identity.canProceed).toBe(false)
    expect(identity.message).toMatch(/UNSUPPORTED AUTH MODE "BASIC"/)

    const missing = parseSwiftPosVersion({ service: 'SwiftDOSNet', apiVersion: '1' })
    expect(missing.status).toBe('MISMATCH')
  })

  it('short-circuits AUTH NONE when the vendor reports token auth', () => {
    const identity = parseSwiftPosVersion({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' })
    expect(identity.status).toBe('AUTH_REQUIRED')
    expect(identity.canProceed).toBe(false)
    expect(identity.message).toBe('AUTH REQUIRED — TOKEN NOT CONFIGURED')
  })

  it('accepts vendor token mode when HHH has a configured token', () => {
    const identity = parseSwiftPosVersion(
      { service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' },
      { tokenConfigured: true },
    )
    expect(identity.status).toBe('OK')
    expect(identity.canProceed).toBe(true)
    expect(identity.message).toBe('SWIFTDOSNET — API 1 — AUTH TOKEN')
    expect(identity.authMode).toBe('token')
  })

  it('stays OK in vendor AUTH NONE mode even when HHH has a token saved', () => {
    const identity = parseSwiftPosVersion(
      { service: 'SwiftDOSNet', apiVersion: '1', authMode: 'none' },
      { tokenConfigured: true },
    )
    expect(identity.status).toBe('OK')
    expect(identity.canProceed).toBe(true)
    expect(identity.message).toBe('SWIFTDOSNET — API 1 — AUTH NONE')
  })

  it('reports unreachable hosts without blocking the data call', () => {
    const identity = unreachableSwiftPosIdentity('fetch failed')
    expect(identity.status).toBe('UNREACHABLE')
    expect(identity.canProceed).toBe(true)
    expect(identity.message).toBe('COULD NOT REACH SWIFTDOSNET — fetch failed')
  })

  it('preserves additive v2.2.1 diagnostics (camel/Pascal) and appends BUILD only when present', () => {
    const camel = parseSwiftPosVersion(
      {
        service: 'SwiftDOSNet',
        apiVersion: '1',
        authMode: 'token',
        build: '  v2.2.1  ',
        loginRequired: true,
        apiTokensConfigured: true,
        readTokens: 1,
        adminTokens: 2,
      },
      { tokenConfigured: true },
    )
    expect(camel.status).toBe('OK')
    expect(camel.canProceed).toBe(true)
    expect(camel.message).toBe('SWIFTDOSNET — API 1 — AUTH TOKEN — BUILD V2.2.1')
    expect(camel).toMatchObject({
      build: 'V2.2.1',
      loginRequired: true,
      apiTokensConfigured: true,
      readTokens: 1,
      adminTokens: 2,
    })

    const pascal = parseSwiftPosVersion({
      Service: 'SwiftDOSNet',
      ApiVersion: '1',
      AuthMode: 'none',
      Build: 'v2.2.2\n beta',
      LoginRequired: false,
      ApiTokensConfigured: false,
      ReadTokens: '3',
      AdminTokens: 4,
    })
    expect(pascal.message).toBe('SWIFTDOSNET — API 1 — AUTH NONE — BUILD V2.2.2 BETA')
    expect(pascal).toMatchObject({
      build: 'V2.2.2 BETA',
      loginRequired: false,
      apiTokensConfigured: false,
      readTokens: 3,
      adminTokens: 4,
    })
  })

  it('keeps the legacy payload shape and message unchanged when additive fields are absent', () => {
    const identity = parseSwiftPosVersion({
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'none',
    })
    expect(identity).toEqual({
      status: 'OK',
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'none',
      message: 'SWIFTDOSNET — API 1 — AUTH NONE',
      canProceed: true,
    })
  })

  it('sanitises, uppercases and bounds the vendor build for display', () => {
    const long = parseSwiftPosVersion({
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'none',
      build: `  ${'x'.repeat(200)}  `,
    })
    expect(long.build).toBe('X'.repeat(80))
    expect(normaliseSwiftPosBuild('  v2.2.1\t build  ')).toBe('V2.2.1 BUILD')
    expect(normaliseSwiftPosBuild(null)).toBeNull()
  })
})

describe('parseSwiftPosAuthProbe (#435)', () => {
  it('parses the path decision tolerantly (camel/Pascal)', () => {
    expect(parseSwiftPosAuthProbe({ path: '/api/timeclock', pathDecision: 'Pass' })).toEqual({
      path: '/api/timeclock',
      pathDecision: 'PASS',
    })
    expect(
      parseSwiftPosAuthProbe({ Path: '/api/timeclock', PathDecision: 'ScopeDenied' }),
    ).toEqual({ path: '/api/timeclock', pathDecision: 'SCOPE_DENIED' })
    expect(parseSwiftPosAuthProbe({ pathDecision: 'AUTH_REQUIRED' })?.pathDecision).toBe(
      'AUTH_REQUIRED',
    )
    expect(parseSwiftPosAuthProbe({ pathDecision: 'AuthInvalid' })?.pathDecision).toBe(
      'AUTH_INVALID',
    )
  })

  it('treats an unknown decision or non-object body as absent', () => {
    expect(
      parseSwiftPosAuthProbe({ path: '/api/timeclock', pathDecision: 'SOMETHING_ELSE' }),
    ).toBeNull()
    expect(parseSwiftPosAuthProbe({ path: '/api/timeclock' })).toBeNull()
    expect(parseSwiftPosAuthProbe(null)).toBeNull()
    expect(parseSwiftPosAuthProbe([])).toBeNull()
    expect(parseSwiftPosAuthProbe('<html></html>')).toBeNull()
  })
})

describe('SwiftDOSnet auth helpers', () => {
  it('normalises the auth mode (NONE / TOKEN only)', () => {
    expect(normaliseSwiftPosAuthMode('NONE')).toBe('NONE')
    expect(normaliseSwiftPosAuthMode('token')).toBe('TOKEN')
    expect(normaliseSwiftPosAuthMode('  Token  ')).toBe('TOKEN')
    expect(normaliseSwiftPosAuthMode('bearer')).toBeNull()
    expect(normaliseSwiftPosAuthMode(null)).toBeNull()
    expect(normaliseSwiftPosAuthMode(42)).toBeNull()
  })

  it('treats a blank token as "keep the stored one"', () => {
    expect(normaliseSwiftPosToken(undefined)).toEqual({ ok: true, token: null })
    expect(normaliseSwiftPosToken(null)).toEqual({ ok: true, token: null })
    expect(normaliseSwiftPosToken('   ')).toEqual({ ok: true, token: null })
    expect(normaliseSwiftPosToken('  sdos_abc123  ')).toEqual({ ok: true, token: 'sdos_abc123' })
  })

  it('rejects whitespace, line breaks, non-ASCII and over-long tokens', () => {
    expect(normaliseSwiftPosToken('sdos_abc 123')).toMatchObject({ ok: false, error: /SPACES/ })
    expect(normaliseSwiftPosToken('sdos_abc\n123')).toMatchObject({ ok: false, error: /SPACES/ })
    expect(normaliseSwiftPosToken('sdos_abc😀123')).toMatchObject({
      ok: false,
      error: /PRINTABLE ASCII/,
    })
    expect(normaliseSwiftPosToken('x'.repeat(SWIFTPOS_TOKEN_MAX_LENGTH + 1))).toMatchObject({
      ok: false,
      error: /512 CHARACTERS OR FEWER/,
    })
    expect(normaliseSwiftPosToken('x'.repeat(SWIFTPOS_TOKEN_MAX_LENGTH))).toMatchObject({ ok: true })
    expect(normaliseSwiftPosToken(123)).toMatchObject({ ok: false, error: /MUST BE TEXT/ })
  })

  it('accepts the printable-ASCII range SwiftDOSnet tokens use', () => {
    expect(normaliseSwiftPosToken('sdos_AbC123-_=!~')).toEqual({
      ok: true,
      token: 'sdos_AbC123-_=!~',
    })
  })

  it('masks a token to its last four characters and never returns it whole', () => {
    expect(maskSwiftPosToken('sdos_SecretToken1234')).toBe('****1234')
    expect(maskSwiftPosToken('abcd')).toBe('****')
    expect(maskSwiftPosToken('abc')).toBe('****')
    expect(maskSwiftPosToken(null)).toBeNull()
    expect(maskSwiftPosToken(undefined)).toBeNull()
  })

  it('builds the Bearer header only for TOKEN mode with a token', () => {
    expect(swiftPosAuthHeaders({ authMode: 'TOKEN', authToken: 'sdos_x' })).toEqual({
      Authorization: 'Bearer sdos_x',
    })
    expect(swiftPosAuthHeaders({ authMode: 'NONE', authToken: 'sdos_x' })).toEqual({})
    expect(swiftPosAuthHeaders({ authMode: 'TOKEN', authToken: null })).toEqual({})
  })

  it('maps the v1 auth error envelope (401 AUTH_REQUIRED / AUTH_INVALID, 403 SCOPE_DENIED)', () => {
    expect(parseSwiftPosAuthError(401, { error: 'AUTH_REQUIRED' })).toBe('AUTH_REQUIRED')
    expect(parseSwiftPosAuthError(401, { error: 'AUTH_INVALID' })).toBe('AUTH_INVALID')
    expect(parseSwiftPosAuthError(403, { error: 'SCOPE_DENIED' })).toBe('SCOPE_DENIED')
    expect(parseSwiftPosAuthError(401, { error: 'SOMETHING_ELSE' })).toBeNull()
    expect(parseSwiftPosAuthError(403, { error: 'AUTH_INVALID' })).toBeNull()
    expect(parseSwiftPosAuthError(500, { error: 'AUTH_INVALID' })).toBeNull()
    expect(parseSwiftPosAuthError(401, null)).toBeNull()
    expect(parseSwiftPosAuthError(401, 'AUTH_INVALID')).toBeNull()
  })

  it('uses one exact all-caps message for an auth failure', () => {
    expect(SWIFTPOS_AUTH_FAILED_MESSAGE).toBe('AUTH FAILED — CHECK THE SWIFTPOS TOKEN')
  })
})

describe('lookup counts + health snapshot', () => {
  it('counts lookups tolerantly (camel/Pascal) and defaults to zero', () => {
    expect(
      summariseLookupCounts({
        locations: [{}, {}],
        Terminals: [{}],
        clerks: [],
      }),
    ).toEqual({ locations: 2, terminals: 1, clerks: 0 })
    expect(summariseLookupCounts(null)).toEqual({ locations: 0, terminals: 0, clerks: 0 })
  })

  it('labels counts with singular/plural', () => {
    expect(describeLookupCounts({ locations: 1, terminals: 2, clerks: 0 })).toBe(
      '1 LOCATION — 2 TERMINALS — 0 CLERKS',
    )
  })

  it('caches location/terminal options on the snapshot for the report picker', () => {
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt: '2026-11-30T00:00:00.000Z',
      baseUrl: 'http://swift:5080',
      identity: SWIFTPOS_IDENTITY_MISSING,
      counts: { locations: 1, terminals: 1, clerks: 0 },
      latencyMs: 5,
      options: { locations: [{ id: '1', name: 'MAIN BAR' }], terminals: [{ id: '2', name: 'BAR TILL' }] },
    })
    expect(snapshot.options).toEqual({
      locations: [{ id: '1', name: 'MAIN BAR' }],
      terminals: [{ id: '2', name: 'BAR TILL' }],
    })
  })

  it('defaults the cached options to empty (a pre-PR-3 snapshot has none)', () => {
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt: '2026-11-30T00:00:00.000Z',
      baseUrl: 'http://swift:5080',
      identity: SWIFTPOS_IDENTITY_MISSING,
      counts: { locations: 0, terminals: 0, clerks: 0 },
      latencyMs: 5,
    })
    expect(snapshot.options).toEqual({ locations: [], terminals: [] })
    expect(snapshot.timeclockPath).toBeNull()
  })

  it('stores the optional timeclock path diagnostic without affecting ok', () => {
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt: '2026-11-30T00:00:00.000Z',
      baseUrl: 'http://swift:5080',
      identity: SWIFTPOS_IDENTITY_MISSING,
      counts: { locations: 0, terminals: 0, clerks: 0 },
      latencyMs: 5,
      timeclockPath: { path: '/api/timeclock', pathDecision: 'SCOPE_DENIED' },
    })
    expect(snapshot.timeclockPath).toEqual({
      path: '/api/timeclock',
      pathDecision: 'SCOPE_DENIED',
    })
    expect(snapshot.ok).toBe(true)
  })

  it('parses location/terminal options tolerantly and in numeric order', () => {
    const options = parseLookupOptions({
      Locations: [
        { Value: '10', Text: 'Upstairs' },
        { value: '2', text: 'Main bar' },
        { value: '', text: 'no id' },
        { value: '2', text: 'duplicate' },
        '3',
      ],
      terminals: [{ id: 7, name: 'TILL 7' }, { Id: '5', Name: 'TILL 5' }],
    })
    expect(options.locations).toEqual([
      { id: '2', name: 'Main bar' },
      { id: '3', name: '' },
      { id: '10', name: 'Upstairs' },
    ])
    expect(options.terminals).toEqual([
      { id: '5', name: 'TILL 5' },
      { id: '7', name: 'TILL 7' },
    ])
    expect(parseLookupOptions(null)).toEqual({ locations: [], terminals: [] })
  })

  it('builds a connected snapshot from identity + lookup counts', () => {
    const identity = parseSwiftPosVersion({
      service: 'SwiftDOSNet',
      apiVersion: '1',
      authMode: 'none',
    })
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt: '2026-11-30T00:00:00.000Z',
      baseUrl: 'http://swift:5080',
      identity,
      counts: { locations: 3, terminals: 12, clerks: 63 },
      latencyMs: 120,
    })
    expect(snapshot.ok).toBe(true)
    expect(snapshot.message).toBe(
      'CONNECTED — SWIFTDOSNET — API 1 — AUTH NONE — 3 LOCATIONS — 12 TERMINALS — 63 CLERKS',
    )
  })

  it('builds a failed snapshot with the plain error text', () => {
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt: '2026-11-30T00:00:00.000Z',
      baseUrl: 'http://swift:5080',
      identity: SWIFTPOS_IDENTITY_MISSING,
      counts: { locations: 0, terminals: 0, clerks: 0 },
      latencyMs: null,
      error: 'connection refused',
    })
    expect(snapshot.ok).toBe(false)
    expect(snapshot.message).toBe('NOT CONNECTED — connection refused')
  })

  it('marks a mismatch snapshot as not connected even without a fetch error', () => {
    const identity = parseSwiftPosVersion({ service: 'OtherPOS', apiVersion: '1', authMode: 'none' })
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt: '2026-11-30T00:00:00.000Z',
      baseUrl: 'http://swift:5080',
      identity,
      counts: { locations: 0, terminals: 0, clerks: 0 },
      latencyMs: 12,
    })
    expect(snapshot.ok).toBe(false)
    expect(snapshot.message).toBe('NOT CONNECTED — NOT A SWIFTDOSNET ENDPOINT')
  })

  it('defaults the health detail to NOT AVAILABLE when the probe is omitted', () => {
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt: '2026-11-30T00:00:00.000Z',
      baseUrl: 'http://swift:5080',
      identity: SWIFTPOS_IDENTITY_MISSING,
      counts: { locations: 1, terminals: 1, clerks: 1 },
      latencyMs: 40,
    })
    expect(snapshot.health).toEqual(SWIFTPOS_HEALTH_UNAVAILABLE)
    expect(snapshot.health.message).toBe('HEALTH: NOT AVAILABLE')
  })
})

describe('summariseHealthProbe — /api/health with the /api/status fallback', () => {
  const NOW = new Date('2026-11-30T04:00:00Z')
  const ok = (body: unknown) => ({ httpStatus: 200, body })
  const missing = { httpStatus: 404, body: null }

  it('reads the pinned verdict: ok:true with fresh sources is green', () => {
    const detail = summariseHealthProbe({
      health: ok({
        checkedAt: '2026-11-30T03:59:00Z',
        ok: true,
        sources: [
          {
            name: 'warehouse',
            label: 'Warehouse',
            state: 'fresh',
            expected: true,
            watermarkAt: '2026-11-30T03:56:00Z',
            lastSuccess: { finishedAt: '2026-11-30T03:55:00Z' },
            lastError: null,
          },
        ],
      }),
      status: null,
      now: NOW,
    })
    expect(detail).toMatchObject({
      source: 'HEALTH',
      available: true,
      lastSyncAt: '2026-11-30T03:56:00Z',
      ok: true,
      degraded: false,
      unreadable: false,
      message: 'HEALTH: OK — WAREHOUSE SYNCED 4 MIN AGO',
    })
  })

  it('flags a stale source (ok:false) and names the source + newest watermark age', () => {
    const detail = summariseHealthProbe({
      health: ok({
        ok: false,
        sources: [
          { name: 'SwiftPOS', state: 'stale', watermarkAt: '2026-11-10T04:00:00Z' },
        ],
      }),
      status: null,
      now: NOW,
    })
    expect(detail).toMatchObject({ source: 'HEALTH', available: true, ok: false, degraded: true })
    expect(detail.unreadable).toBe(false)
    expect(detail.message).toBe(
      'HEALTH: ATTENTION — SWIFTPOS STALE — WAREHOUSE SYNCED 20 DAYS AGO',
    )
  })

  it('flags an unknown source carrying a lastError as unavailable/degraded', () => {
    const detail = summariseHealthProbe({
      health: ok({
        ok: false,
        sources: [
          {
            name: 'warehouse',
            state: 'unknown',
            lastError: 'SQL Server unreachable — connection refused',
            watermarkAt: '2026-11-09T04:00:00Z',
          },
        ],
      }),
      status: null,
      now: NOW,
    })
    expect(detail).toMatchObject({
      source: 'HEALTH',
      available: true,
      ok: false,
      degraded: true,
      unreadable: true,
    })
    expect(detail.message).toBe(
      'HEALTH: UNAVAILABLE — WAREHOUSE UNREADABLE — WAREHOUSE SYNCED 21 DAYS AGO',
    )
    expect(detail.message).not.toContain('connection refused')
  })

  it('exposes a sanitised per-source summary and never the raw lastError text (#312/#373)', () => {
    const detail = summariseHealthProbe({
      health: ok({
        ok: false,
        sources: [
          {
            name: 'warehouse',
            state: 'fresh',
            watermarkAt: '2026-11-30T03:56:00Z',
            lastSuccess: { finishedAt: '2026-11-30T03:55:00Z' },
          },
          {
            name: 'SwiftPOS',
            state: 'unknown',
            lastError: 'SECRET vendor connection string',
            expected: true,
          },
        ],
      }),
      status: null,
      now: NOW,
    })

    expect(detail.sources).toEqual([
      {
        name: 'warehouse',
        state: 'fresh',
        expected: true,
        watermarkAt: '2026-11-30T03:56:00Z',
        finishedAt: '2026-11-30T03:55:00Z',
        lastSuccess: { finishedAt: '2026-11-30T03:55:00Z' },
        hasError: false,
      },
      {
        name: 'SwiftPOS',
        state: 'unknown',
        expected: true,
        watermarkAt: null,
        finishedAt: null,
        lastSuccess: null,
        hasError: true,
      },
    ])
    expect(JSON.stringify(detail)).not.toContain('SECRET')
    expect(JSON.stringify(detail)).not.toContain('lastError')
  })

  it('names only a partially unreadable source as ATTENTION, never UNAVAILABLE', () => {
    const detail = summariseHealthProbe({
      health: ok({
        ok: false,
        sources: [
          { name: 'warehouse', state: 'fresh' },
          {
            name: 'SwiftPOS',
            state: 'unknown',
            lastError: 'ledger unavailable',
            watermarkAt: '2026-11-10T04:00:00Z',
          },
        ],
      }),
      status: null,
      now: NOW,
    })
    expect(detail).toMatchObject({ ok: false, degraded: true, unreadable: false })
    expect(detail.message).toBe(
      'HEALTH: ATTENTION — SWIFTPOS UNREADABLE — WAREHOUSE SYNCED 20 DAYS AGO',
    )
    expect(detail.message).not.toContain('UNAVAILABLE')
  })

  it('treats a bare unknown (never run) as degraded but a running source as healthy', () => {
    const unknown = summariseHealthProbe({
      health: ok({ ok: true, sources: [{ name: 'warehouse', state: 'unknown' }] }),
      status: null,
      now: NOW,
    })
    expect(unknown).toMatchObject({ ok: true, degraded: true, unreadable: false })
    expect(unknown.message).toBe('HEALTH: ATTENTION — WAREHOUSE UNKNOWN')
    // An identity-OK snapshot with a never-run source is amber, not green.
    expect(
      swiftPosHealthTone({ ok: true, identity: { status: 'OK' }, health: unknown }),
    ).toBe('WARN')

    // A live sync in progress is not a failure.
    const running = summariseHealthProbe({
      health: ok({ ok: true, sources: [{ name: 'warehouse', state: 'running' }] }),
      status: null,
      now: NOW,
    })
    expect(running).toMatchObject({ ok: true, degraded: false })
    expect(running.message).toBe('HEALTH: OK')
  })

  it('prefers the newest watermarkAt, then lastSuccess.finishedAt, then legacy lastSyncAt', () => {
    const viaFinished = summariseHealthProbe({
      health: ok({
        ok: true,
        sources: [
          {
            name: 'warehouse',
            state: 'fresh',
            lastSuccess: { finishedAt: '2026-11-30T03:50:00Z' },
          },
        ],
      }),
      status: null,
      now: NOW,
    })
    expect(viaFinished.lastSyncAt).toBe('2026-11-30T03:50:00Z')
    expect(viaFinished.message).toBe('HEALTH: OK — WAREHOUSE SYNCED 10 MIN AGO')

    // A legacy /api/health body with only a lastSyncAt still works.
    const legacy = summariseHealthProbe({
      health: ok({ sources: [{ name: 'warehouse', lastSyncAt: '2026-11-30T03:56:00Z' }] }),
      status: null,
      now: NOW,
    })
    expect(legacy.lastSyncAt).toBe('2026-11-30T03:56:00Z')
    expect(legacy.message).toBe('HEALTH: OK — WAREHOUSE SYNCED 4 MIN AGO')
  })

  it('tolerates PascalCase sources/verdict and ignores disabled sources', () => {
    const detail = summariseHealthProbe({
      health: ok({
        Ok: true,
        Sources: [
          { Name: 'Warehouse', State: 'Fresh', WatermarkAt: '2026-11-30T03:56:00Z' },
          { Name: 'Off', State: 'Disabled', LastError: 'not used' },
        ],
      }),
      status: null,
      now: NOW,
    })
    expect(detail.degraded).toBe(false)
    expect(detail.message).toBe('HEALTH: OK — WAREHOUSE SYNCED 4 MIN AGO')
  })

  it('falls back to /api/status and labels the fallback', () => {
    const detail = summariseHealthProbe({
      health: missing,
      status: ok({ lastSyncAt: '2026-11-30T03:56:00Z' }),
      now: NOW,
    })
    expect(detail).toMatchObject({ source: 'STATUS', available: true })
    expect(detail.message).toBe(
      'HEALTH ENDPOINT NOT AVAILABLE — STATUS FALLBACK — WAREHOUSE SYNCED 4 MIN AGO',
    )
    // The fallback has no vendor verdict — reads keep the old behaviour.
    expect(detail.ok).toBeUndefined()
    expect(detail.degraded).toBeUndefined()
    expect(detail.sources).toBeUndefined()
  })

  it('reports HEALTH: NOT AVAILABLE when both endpoints are absent', () => {
    const detail = summariseHealthProbe({ health: missing, status: missing, now: NOW })
    expect(detail).toEqual(SWIFTPOS_HEALTH_UNAVAILABLE)
    expect(detail.message).toBe('HEALTH: NOT AVAILABLE')
  })

  it('treats a 200 with a non-JSON body or a dead socket as unavailable', () => {
    expect(probeAvailable({ httpStatus: 200, body: null })).toBe(false)
    expect(probeAvailable({ httpStatus: null, body: null })).toBe(false)
    expect(probeAvailable({ httpStatus: 500, body: { ok: true } })).toBe(false)
    expect(probeAvailable({ httpStatus: 200, body: {} })).toBe(true)
  })

  it('extracts lastSyncAt tolerantly (camel/Pascal, nested, arrays)', () => {
    expect(extractLastSyncAt({ lastSyncAt: '2026-11-30T03:00:00Z' })).toBe('2026-11-30T03:00:00Z')
    expect(extractLastSyncAt({ warehouse: { LastSyncAt: '2026-11-30T03:00:00Z' } })).toBe(
      '2026-11-30T03:00:00Z',
    )
    expect(extractLastSyncAt({ sources: [{ lastSyncAt: '2026-11-30T02:00:00Z' }] })).toBe(
      '2026-11-30T02:00:00Z',
    )
    expect(extractLastSyncAt({ status: 'ok' })).toBeNull()
    expect(extractLastSyncAt(null)).toBeNull()
  })
})

describe('describeSwiftPosAge', () => {
  const NOW = new Date('2026-11-30T12:00:00Z')

  it('renders deterministic ages', () => {
    expect(describeSwiftPosAge('2026-11-30T11:59:30Z', NOW)).toBe('JUST NOW')
    expect(describeSwiftPosAge('2026-11-30T11:56:00Z', NOW)).toBe('4 MIN AGO')
    expect(describeSwiftPosAge('2026-11-30T09:00:00Z', NOW)).toBe('3H AGO')
    expect(describeSwiftPosAge('2026-11-28T12:00:00Z', NOW)).toBe('2 DAYS AGO')
    expect(describeSwiftPosAge('2026-11-27T12:00:00Z', NOW)).toBe('3 DAYS AGO')
  })

  it('returns null for missing/invalid timestamps', () => {
    expect(describeSwiftPosAge(null, NOW)).toBeNull()
    expect(describeSwiftPosAge('not a date', NOW)).toBeNull()
  })
})

describe('swiftPosTokenRotationState (#313)', () => {
  const NOW = new Date('2026-12-15T12:00:00Z')
  const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000)

  it('defaults the reminder threshold to 90 days', () => {
    expect(SWIFTPOS_TOKEN_ROTATION_DAYS).toBe(90)
  })

  it('reports a fresh token age without a stale flag', () => {
    const state = swiftPosTokenRotationState(daysAgo(5), NOW)
    expect(state.ageDays).toBe(5)
    expect(state.stale).toBe(false)
    expect(state.message).toBe('UPDATED 5 DAYS AGO')
  })

  it('treats exactly 90 days as not stale (stale is strictly > 90)', () => {
    const state = swiftPosTokenRotationState(daysAgo(90), NOW)
    expect(state.ageDays).toBe(90)
    expect(state.stale).toBe(false)
  })

  it('flags a token older than 90 days with a rotation message', () => {
    const state = swiftPosTokenRotationState(daysAgo(91), NOW)
    expect(state.ageDays).toBe(91)
    expect(state.stale).toBe(true)
    expect(state.message).toContain('91 DAYS OLD')
    expect(state.message).toContain('ROTATE')
  })

  it('returns UNKNOWN (never 0 days) for a null or invalid timestamp', () => {
    for (const value of [null, undefined, '', 'not a date']) {
      expect(swiftPosTokenRotationState(value, NOW)).toEqual({
        ageDays: null,
        stale: false,
        message: 'UNKNOWN — RE-SAVE THE TOKEN TO START TRACKING',
      })
    }
  })

  it('honours a custom threshold', () => {
    expect(swiftPosTokenRotationState(daysAgo(20), NOW, 30).ageDays).toBe(20)
    expect(swiftPosTokenRotationState(daysAgo(20), NOW, 30).stale).toBe(false)
    expect(swiftPosTokenRotationState(daysAgo(31), NOW, 30).stale).toBe(true)
  })
})

describe('parseHealthSources / parseHealthCheckedAt (#312)', () => {
  it('normalises the /api/health sources rows and top-level checkedAt', () => {
    const raw = {
      checkedAt: '2026-12-15T00:00:00Z',
      sources: [
        {
          name: 'tabletracking',
          state: 'Fresh',
          lastError: null,
          watermarkAt: '2026-12-14T23:58:00Z',
          lastSuccess: { finishedAt: '2026-12-14T23:59:00Z' },
        },
        { Name: 'raw', State: 'stale', LastError: 'ledger down', Expected: false },
      ],
    }
    expect(parseHealthSources(raw)).toEqual([
      {
        name: 'tabletracking',
        state: 'fresh',
        expected: true,
        hasError: false,
        watermarkAt: '2026-12-14T23:58:00Z',
        finishedAt: '2026-12-14T23:59:00Z',
      },
      {
        name: 'raw',
        state: 'stale',
        expected: false,
        hasError: true,
        watermarkAt: null,
        finishedAt: null,
      },
    ])
    expect(parseHealthCheckedAt(raw)).toBe('2026-12-15T00:00:00Z')
    expect(parseHealthCheckedAt({ CheckedAt: '2026-12-15T00:00:00Z' })).toBe(
      '2026-12-15T00:00:00Z',
    )
  })

  it('tolerates missing/invalid health payloads', () => {
    expect(parseHealthSources(null)).toEqual([])
    expect(parseHealthSources({ sources: 'nope' })).toEqual([])
    expect(parseHealthCheckedAt(null)).toBeNull()
    expect(parseHealthCheckedAt({ checkedAt: 'not a date' })).toBeNull()
    expect(parseHealthCheckedAt({ checkedAt: 42 })).toBeNull()
  })
})

describe('swiftPosHealthTone — MISSING is amber, never green', () => {
  const identity = (status: 'OK' | 'MISSING' | 'MISMATCH' | 'AUTH_REQUIRED' | 'UNREACHABLE') => ({
    status,
  })
  const health = (overrides: Record<string, unknown> = {}) => ({
    available: true,
    ok: true,
    degraded: false,
    unreadable: false,
    ...overrides,
  })

  it('is green only for an OK identity with a successful check', () => {
    expect(swiftPosHealthTone({ ok: true, identity: identity('OK') })).toBe('OK')
    expect(swiftPosHealthTone({ ok: true, identity: identity('OK'), health: health() })).toBe('OK')
    expect(swiftPosHealthTone({ ok: false, identity: identity('OK') })).toBe('DANGER')
  })

  it('keys amber off MISSING only while the link itself works', () => {
    expect(swiftPosHealthTone({ ok: true, identity: identity('MISSING') })).toBe('WARN')
    // An older build with a failed lookup is an outage, not "unverified".
    expect(swiftPosHealthTone({ ok: false, identity: identity('MISSING') })).toBe('DANGER')
  })

  it('is red for MISMATCH / AUTH_REQUIRED / UNREACHABLE', () => {
    for (const status of ['MISMATCH', 'AUTH_REQUIRED', 'UNREACHABLE'] as const) {
      expect(swiftPosHealthTone({ ok: true, identity: identity(status), health: health() })).toBe(
        'DANGER',
      )
    }
  })

  it('warns when the identity is fine but the vendor health verdict is degraded', () => {
    expect(
      swiftPosHealthTone({ ok: true, identity: identity('OK'), health: health({ ok: false, degraded: true }) }),
    ).toBe('WARN')
    // An older cached health detail has no ok/degraded — old behaviour.
    expect(
      swiftPosHealthTone({ ok: true, identity: identity('OK'), health: { available: true } }),
    ).toBe('OK')
  })

  it('is red when every expected health source is unreadable', () => {
    expect(
      swiftPosHealthTone({
        ok: true,
        identity: identity('OK'),
        health: health({ ok: false, degraded: true, unreadable: true }),
      }),
    ).toBe('DANGER')
  })

  it('is idle before any check has run', () => {
    expect(swiftPosHealthTone(null)).toBe('IDLE')
  })
})

describe('swiftPosHealthState — dashboard staleness', () => {
  const NOW = new Date('2026-11-30T12:00:00Z')

  it('is stale and not ok when no check has run', () => {
    expect(swiftPosHealthState(null, null, null, NOW)).toEqual({
      ok: false,
      stale: true,
      message: 'NO CHECK HAS RUN YET',
    })
  })

  it('is stale after 36 hours even when the last check passed', () => {
    const state = swiftPosHealthState(new Date('2026-11-28T12:00:00Z'), true, 'CONNECTED', NOW)
    expect(state).toEqual({ ok: false, stale: true, message: 'LAST CHECK WAS 48H AGO' })
  })

  it('keeps a check exactly 36 hours old current (threshold is >36h)', () => {
    expect(
      swiftPosHealthState(new Date('2026-11-29T00:00:00Z'), true, 'CONNECTED', NOW),
    ).toEqual({ ok: true, stale: false, message: 'CONNECTED' })
  })

  it('reports the cached verdict when the check is fresh', () => {
    expect(
      swiftPosHealthState(new Date('2026-11-30T04:00:00Z'), true, 'CONNECTED', NOW),
    ).toEqual({ ok: true, stale: false, message: 'CONNECTED' })
    expect(
      swiftPosHealthState(new Date('2026-11-30T04:00:00Z'), false, 'NOT CONNECTED', NOW),
    ).toEqual({ ok: false, stale: false, message: 'NOT CONNECTED' })
  })
})
