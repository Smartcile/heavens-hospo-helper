import { describe, expect, it } from 'vitest'
import { encryptSecret } from './secret-encryption.server'
import {
  publicSwiftPosVenue,
  swiftPosAuthStatus,
  swiftPosAuthTokenFromVenue,
  swiftPosConnectionFingerprint,
  swiftPosConnectionFromVenue,
} from './swiftpos-auth.server'

const TOKEN = 'sdos_AuthTokenForTests1234'

describe('swiftPosConnectionFromVenue', () => {
  it('decrypts the stored token and builds the TOKEN connection', () => {
    const linked = swiftPosConnectionFromVenue({
      swiftPosBaseUrl: 'http://swift:5080 ',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret(TOKEN),
    })

    expect(linked).not.toBeNull()
    expect(linked?.baseUrl).toBe('http://swift:5080')
    expect(linked?.connection).toEqual({
      baseUrl: 'http://swift:5080',
      authMode: 'TOKEN',
      authToken: TOKEN,
    })
    expect(linked?.authConfigured).toBe(true)
    // The hint never contains the raw token.
    expect(linked?.authHint).toBe('****1234')
  })

  it('treats an undecryptable token as "not configured" — never throws', () => {
    for (const stored of ['legacy-plaintext-token', 'v1:bad:bad:bad', '']) {
      const linked = swiftPosConnectionFromVenue({
        swiftPosBaseUrl: 'http://swift:5080',
        swiftPosAuthMode: 'TOKEN',
        swiftPosAuthToken: stored,
      })
      expect(linked?.connection.authToken).toBeNull()
      expect(linked?.authConfigured).toBe(false)
      expect(linked?.authHint).toBeNull()
    }
  })

  it('defaults a missing/unknown auth mode to NONE', () => {
    expect(
      swiftPosConnectionFromVenue({ swiftPosBaseUrl: 'http://swift:5080' })?.connection.authMode,
    ).toBe('NONE')
    expect(
      swiftPosConnectionFromVenue({
        swiftPosBaseUrl: 'http://swift:5080',
        swiftPosAuthMode: 'NOT_A_MODE',
      })?.connection.authMode,
    ).toBe('NONE')
  })

  it('is null when the venue has no base URL', () => {
    expect(swiftPosConnectionFromVenue({ swiftPosBaseUrl: null })).toBeNull()
    expect(swiftPosConnectionFromVenue({ swiftPosBaseUrl: '   ' })).toBeNull()
  })
})

describe('swiftPosConnectionFingerprint', () => {
  it('hashes the token into mode:16-hex and never leaks the raw token', () => {
    const fp = swiftPosConnectionFingerprint({
      swiftPosBaseUrl: 'https://swift.example.com',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret(TOKEN),
    })
    expect(fp).toMatch(/^https:\/\/swift\.example\.com\|TOKEN:[0-9a-f]{16}$/)
    expect(fp).not.toContain(TOKEN)
    expect(fp).not.toContain('sdos_')
  })

  it('normalises trailing slashes on the base URL', () => {
    const noSlash = swiftPosConnectionFingerprint({
      swiftPosBaseUrl: 'http://swift:5080',
      swiftPosAuthMode: 'NONE',
    })
    expect(
      swiftPosConnectionFingerprint({
        swiftPosBaseUrl: 'http://swift:5080/',
        swiftPosAuthMode: 'NONE',
      }),
    ).toBe(noSlash)
    expect(swiftPosConnectionFingerprint({ swiftPosBaseUrl: 'http://swift:5080///' })).toBe(
      'http://swift:5080|NONE',
    )
  })

  it('changes when the URL, auth mode or token changes', () => {
    const base = { swiftPosBaseUrl: 'http://swift:5080', swiftPosAuthMode: 'NONE' }
    const none = swiftPosConnectionFingerprint(base)
    const tokenA = swiftPosConnectionFingerprint({
      ...base,
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret(TOKEN),
    })
    const tokenB = swiftPosConnectionFingerprint({
      ...base,
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret('sdos_OtherToken9999'),
    })
    const otherUrl = swiftPosConnectionFingerprint({ ...base, swiftPosBaseUrl: 'http://swift-b:5080' })
    expect(new Set([none, tokenA, tokenB, otherUrl]).size).toBe(4)

    // The identity-cache pattern: a token saved while mode is still NONE
    // still changes the fingerprint.
    const noneWithToken = swiftPosConnectionFingerprint({
      ...base,
      swiftPosAuthToken: encryptSecret(TOKEN),
    })
    expect(noneWithToken).not.toBe(none)
    expect(noneWithToken).toMatch(/\|NONE:[0-9a-f]{16}$/)
  })

  it("returns 'unlinked' when the venue has no base URL", () => {
    expect(swiftPosConnectionFingerprint({})).toBe('unlinked')
    expect(swiftPosConnectionFingerprint({ swiftPosBaseUrl: null })).toBe('unlinked')
    expect(swiftPosConnectionFingerprint({ swiftPosBaseUrl: '   ' })).toBe('unlinked')
  })
})

describe('swiftPosAuthStatus / publicSwiftPosVenue', () => {
  it('derives the configured flag + masked hint + rotation stamp from the decrypted token', () => {
    const updatedAt = new Date('2026-12-01T08:30:00.000Z')
    const venue = { swiftPosAuthToken: encryptSecret(TOKEN), swiftPosTokenUpdatedAt: updatedAt }
    expect(swiftPosAuthStatus(venue)).toEqual({
      authConfigured: true,
      authHint: '****1234',
      tokenUpdatedAt: '2026-12-01T08:30:00.000Z',
    })
    expect(swiftPosAuthTokenFromVenue(venue)).toBe(TOKEN)
  })

  it('reports not configured for a legacy or undecryptable value, with a null stamp by default', () => {
    expect(swiftPosAuthStatus({ swiftPosAuthToken: 'garbage' })).toEqual({
      authConfigured: false,
      authHint: null,
      tokenUpdatedAt: null,
    })
    expect(swiftPosAuthStatus({})).toEqual({
      authConfigured: false,
      authHint: null,
      tokenUpdatedAt: null,
    })
    // An invalid stored stamp is never echoed as a bogus date.
    expect(
      swiftPosAuthStatus({
        swiftPosAuthToken: encryptSecret(TOKEN),
        swiftPosTokenUpdatedAt: 'not-a-date',
      }),
    ).toEqual({
      authConfigured: true,
      authHint: '****1234',
      tokenUpdatedAt: null,
    })
  })

  it('removes the encrypted token column from a client-bound venue row and exposes tokenUpdatedAt only', () => {
    const ciphertext = encryptSecret(TOKEN)
    const updatedAt = new Date('2026-12-01T08:30:00.000Z')
    const row = publicSwiftPosVenue({
      id: 'v1',
      name: 'VENUE',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: ciphertext,
      swiftPosTokenUpdatedAt: updatedAt,
    })

    expect(Object.prototype.hasOwnProperty.call(row, 'swiftPosAuthToken')).toBe(false)
    expect(Object.prototype.hasOwnProperty.call(row, 'swiftPosTokenUpdatedAt')).toBe(false)
    expect(row).toMatchObject({
      id: 'v1',
      swiftPosAuthMode: 'TOKEN',
      authConfigured: true,
      authHint: '****1234',
      tokenUpdatedAt: '2026-12-01T08:30:00.000Z',
    })
    const serialised = JSON.stringify(row)
    expect(serialised).not.toContain(TOKEN)
    expect(serialised).not.toContain(ciphertext)
  })

  it('exposes a null tokenUpdatedAt for a legacy row with no stamp', () => {
    const row = publicSwiftPosVenue({
      id: 'v1',
      name: 'VENUE',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: encryptSecret(TOKEN),
    })
    expect(row.tokenUpdatedAt).toBeNull()
  })
})
