import { describe, expect, it } from 'vitest'
import { encryptSecret } from './secret-encryption.server'
import {
  publicSwiftPosVenue,
  swiftPosAuthStatus,
  swiftPosAuthTokenFromVenue,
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

describe('swiftPosAuthStatus / publicSwiftPosVenue', () => {
  it('derives the configured flag + masked hint from the decrypted token', () => {
    const venue = { swiftPosAuthToken: encryptSecret(TOKEN) }
    expect(swiftPosAuthStatus(venue)).toEqual({ authConfigured: true, authHint: '****1234' })
    expect(swiftPosAuthTokenFromVenue(venue)).toBe(TOKEN)
  })

  it('reports not configured for a legacy or undecryptable value', () => {
    expect(swiftPosAuthStatus({ swiftPosAuthToken: 'garbage' })).toEqual({
      authConfigured: false,
      authHint: null,
    })
    expect(swiftPosAuthStatus({})).toEqual({ authConfigured: false, authHint: null })
  })

  it('removes the encrypted token column from a client-bound venue row', () => {
    const ciphertext = encryptSecret(TOKEN)
    const row = publicSwiftPosVenue({
      id: 'v1',
      name: 'VENUE',
      swiftPosAuthMode: 'TOKEN',
      swiftPosAuthToken: ciphertext,
    })

    expect(Object.prototype.hasOwnProperty.call(row, 'swiftPosAuthToken')).toBe(false)
    expect(row).toMatchObject({
      id: 'v1',
      swiftPosAuthMode: 'TOKEN',
      authConfigured: true,
      authHint: '****1234',
    })
    const serialised = JSON.stringify(row)
    expect(serialised).not.toContain(TOKEN)
    expect(serialised).not.toContain(ciphertext)
  })
})
