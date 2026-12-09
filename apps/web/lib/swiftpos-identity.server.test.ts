import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SWIFTPOS_IDENTITY_TTL_MS,
  fetchSwiftPosIdentity,
  resetSwiftPosIdentityCache,
  resolveSwiftPosIdentity,
} from './swiftpos-identity.server'

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status < 400,
    status,
    statusText: status === 200 ? 'OK' : 'Error',
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response
}

const VERSION = { service: 'SwiftDOSNet', apiVersion: '1', authMode: 'none' }

beforeEach(() => {
  resetSwiftPosIdentityCache()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('fetchSwiftPosIdentity', () => {
  it('GETs /api/version without auth and parses the OK envelope', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(jsonResponse(VERSION))
    }) as unknown as typeof fetch

    const identity = await fetchSwiftPosIdentity('http://swift:5080/')
    expect(identity.status).toBe('OK')
    expect(calls[0].url).toBe('http://swift:5080/api/version')
    expect(calls[0].init?.headers).toEqual({ Accept: 'application/json' })
  })

  it('maps 404 to MISSING (backward compatible)', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve(jsonResponse({}, 404))) as unknown as typeof fetch

    const identity = await fetchSwiftPosIdentity('http://swift:5080')
    expect(identity.status).toBe('MISSING')
    expect(identity.canProceed).toBe(true)
  })

  it('maps a non-JSON 200 to MISSING', async () => {
    globalThis.fetch = vi.fn(
      () =>
        Promise.resolve({
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => {
            throw new Error('not json')
          },
        } as unknown as Response),
    ) as unknown as typeof fetch

    expect((await fetchSwiftPosIdentity('http://swift:5080')).status).toBe('MISSING')
  })

  it('maps network errors to UNREACHABLE (data routes still try)', async () => {
    globalThis.fetch = vi.fn(() => Promise.reject(new Error('ECONNREFUSED'))) as unknown as typeof fetch

    const identity = await fetchSwiftPosIdentity('http://swift:5080')
    expect(identity.status).toBe('UNREACHABLE')
    expect(identity.canProceed).toBe(true)
    expect(identity.message).toMatch(/ECONNREFUSED/)
  })

  it('maps a 5xx to UNREACHABLE with the status text', async () => {
    globalThis.fetch = vi.fn(() => Promise.resolve(jsonResponse({}, 502))) as unknown as typeof fetch

    const identity = await fetchSwiftPosIdentity('http://swift:5080')
    expect(identity.status).toBe('UNREACHABLE')
    expect(identity.message).toMatch(/502/)
  })

  it('reports a mismatched service', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ service: 'OtherPOS', apiVersion: '1', authMode: 'none' })),
    ) as unknown as typeof fetch

    expect((await fetchSwiftPosIdentity('http://swift:5080')).status).toBe('MISMATCH')
  })

  it('treats vendor token mode as OK when a HHH token resolves, sending the Bearer header', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    globalThis.fetch = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' }),
      )
    }) as unknown as typeof fetch

    const identity = await fetchSwiftPosIdentity({
      baseUrl: 'http://swift:5080',
      authMode: 'TOKEN',
      authToken: 'sdos_TokenForIdentity1234',
    })

    expect(identity.status).toBe('OK')
    expect(identity.message).toBe('SWIFTDOSNET — API 1 — AUTH TOKEN')
    expect((calls[0].init?.headers ?? {}) as Record<string, string>).toMatchObject({
      Accept: 'application/json',
      Authorization: 'Bearer sdos_TokenForIdentity1234',
    })
    expect(calls[0].url).not.toContain('sdos_TokenForIdentity1234')
  })

  it('keeps AUTH_REQUIRED for vendor token mode with no token', async () => {
    globalThis.fetch = vi.fn(() =>
      Promise.resolve(jsonResponse({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' })),
    ) as unknown as typeof fetch

    const identity = await fetchSwiftPosIdentity({
      baseUrl: 'http://swift:5080',
      authMode: 'TOKEN',
      authToken: null,
    })
    expect(identity.status).toBe('AUTH_REQUIRED')
    expect(identity.canProceed).toBe(false)
  })
})

describe('resolveSwiftPosIdentity cache', () => {
  it('reuses the cached identity inside the TTL', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(VERSION)))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const first = await resolveSwiftPosIdentity('http://swift:5080', { now: 1_000 })
    const second = await resolveSwiftPosIdentity('http://swift:5080/', {
      now: 1_000 + SWIFTPOS_IDENTITY_TTL_MS - 1,
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
  })

  it('refreshes after the TTL and supports force', async () => {
    const fetchMock = vi.fn(() => Promise.resolve(jsonResponse(VERSION)))
    globalThis.fetch = fetchMock as unknown as typeof fetch

    await resolveSwiftPosIdentity('http://swift:5080', { now: 1_000 })
    await resolveSwiftPosIdentity('http://swift:5080', {
      now: 1_000 + SWIFTPOS_IDENTITY_TTL_MS + 1,
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)

    await resolveSwiftPosIdentity('http://swift:5080', { now: 1_000 + SWIFTPOS_IDENTITY_TTL_MS + 2, force: true })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps separate entries per base URL', async () => {
    const fetchMock = vi.fn((url: string) => {
      const host = new URL(String(url)).host
      const authMode = host === 'a' ? 'none' : 'token'
      return Promise.resolve(jsonResponse({ service: 'SwiftDOSNet', apiVersion: '1', authMode }))
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const a = await resolveSwiftPosIdentity('http://a', { now: 1_000 })
    const b = await resolveSwiftPosIdentity('http://b', { now: 1_000 })

    expect(a.status).toBe('OK')
    expect(b.status).toBe('AUTH_REQUIRED')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('bypasses the cache when the configured token changes (rotation)', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonResponse({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' })),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const first = await resolveSwiftPosIdentity(
      { baseUrl: 'http://swift:5080', authMode: 'TOKEN', authToken: 'sdos_first' },
      { now: 1_000 },
    )
    const second = await resolveSwiftPosIdentity(
      { baseUrl: 'http://swift:5080', authMode: 'TOKEN', authToken: 'sdos_second' },
      { now: 1_000 + SWIFTPOS_IDENTITY_TTL_MS - 1 },
    )

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(first.status).toBe('OK')
    expect(second.status).toBe('OK')
  })

  it('bypasses the cache when the auth mode changes', async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve(jsonResponse({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' })),
    )
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const first = await resolveSwiftPosIdentity(
      { baseUrl: 'http://swift:5080', authMode: 'NONE', authToken: null },
      { now: 1_000 },
    )
    const second = await resolveSwiftPosIdentity(
      { baseUrl: 'http://swift:5080', authMode: 'TOKEN', authToken: 'sdos_second' },
      { now: 1_000 + SWIFTPOS_IDENTITY_TTL_MS - 1 },
    )

    expect(first.status).toBe('AUTH_REQUIRED')
    expect(second.status).toBe('OK')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('bypasses the cache when a token is saved while the mode is still NONE', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      calls.push({ url: String(url), init })
      return Promise.resolve(
        jsonResponse({ service: 'SwiftDOSNet', apiVersion: '1', authMode: 'token' }),
      )
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch

    const first = await resolveSwiftPosIdentity(
      { baseUrl: 'http://swift:5080', authMode: 'NONE', authToken: null },
      { now: 1_000 },
    )
    const second = await resolveSwiftPosIdentity(
      { baseUrl: 'http://swift:5080', authMode: 'NONE', authToken: 'sdos_saved_token' },
      { now: 1_000 + SWIFTPOS_IDENTITY_TTL_MS - 1 },
    )

    // The stale verdict cannot survive the token-only save: it re-fetches even
    // though the TTL has not expired (the mode is still NONE, so no header).
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(first.status).toBe('AUTH_REQUIRED')
    expect(second.status).toBe('AUTH_REQUIRED')
    expect((calls[1].init?.headers ?? {}) as Record<string, string>).not.toHaveProperty(
      'Authorization',
    )
  })
})
