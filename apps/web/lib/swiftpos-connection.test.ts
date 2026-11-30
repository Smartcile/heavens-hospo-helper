import { describe, expect, it } from 'vitest'
import {
  SWIFTPOS_IDENTITY_MISSING,
  buildSwiftPosHealthSnapshot,
  describeLookupCounts,
  normaliseSwiftPosBaseUrl,
  parseSwiftPosVersion,
  summariseLookupCounts,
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

  it('reports unreachable hosts without blocking the data call', () => {
    const identity = unreachableSwiftPosIdentity('fetch failed')
    expect(identity.status).toBe('UNREACHABLE')
    expect(identity.canProceed).toBe(true)
    expect(identity.message).toBe('COULD NOT REACH SWIFTDOSNET — fetch failed')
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
})
