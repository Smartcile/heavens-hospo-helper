import { describe, expect, it } from 'vitest'
import type { NextRequest } from 'next/server'
import {
  getAccessibleVenueIds,
  getManagerVenueId,
  requireScopedVenueId,
  resolveActiveVenueId,
  resolveEffectiveVenueId,
  resolveScopedVenueId,
  resolveVenueScopeIds,
  sessionCanAccessVenue,
  venueIdFilter,
} from './venue-scope'
import { ALL_VENUES } from './active-venue'

type Session = Parameters<typeof resolveEffectiveVenueId>[0]

function session(venueId: string, availableVenueIds: string[]): Session {
  return { user: { venueId, availableVenueIds } }
}

function request(cookie?: string, url = 'http://localhost/api/admin/thing'): NextRequest {
  return {
    nextUrl: new URL(url),
    cookies: {
      get: (name: string) =>
        name === 'admin-active-venue' && cookie !== undefined ? { value: cookie } : undefined,
    },
  } as unknown as NextRequest
}

describe('resolveEffectiveVenueId', () => {
  it('uses the active-venue cookie when it is an accessible venue', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveEffectiveVenueId(s, 'other')).toBe('other')
  })

  it('falls back to the home venue when the cookie is not an accessible venue', () => {
    const s = session('home', ['home'])
    expect(resolveEffectiveVenueId(s, 'other')).toBe('home')
  })

  it('falls back to the first accessible venue when the home venue is not accessible', () => {
    const s = session('home', ['other'])
    expect(resolveEffectiveVenueId(s, null)).toBe('other')
  })

  it('returns null without a session', () => {
    expect(resolveEffectiveVenueId(null, 'other')).toBeNull()
  })

  it('fails closed when the session has no accessible venues', () => {
    const s = session('home', [])
    expect(getAccessibleVenueIds(s)).toEqual([])
    expect(resolveEffectiveVenueId(s, null)).toBeNull()
    expect(resolveScopedVenueId(s, request())).toEqual({ error: 'FORBIDDEN' })
    expect(requireScopedVenueId(s, request())).toEqual({ error: 'FORBIDDEN' })
  })
})

describe('getManagerVenueId', () => {
  it('returns the effective venue for a single-venue session only', () => {
    expect(getManagerVenueId(session('home', ['home']), request('home'))).toBe('home')
    expect(getManagerVenueId(session('home', ['home', 'other']), request('other'))).toBeNull()
  })
})

describe('getAccessibleVenueIds / sessionCanAccessVenue', () => {
  it('lists the accessible venues and checks them', () => {
    const s = session('home', ['home', 'other'])
    expect(getAccessibleVenueIds(s)).toEqual(['home', 'other'])
    expect(sessionCanAccessVenue(s, 'other')).toBe(true)
    expect(sessionCanAccessVenue(s, 'elsewhere')).toBe(false)
    expect(sessionCanAccessVenue(s, null)).toBe(false)
    expect(sessionCanAccessVenue(null, 'home')).toBe(false)
  })
})

describe('resolveScopedVenueId', () => {
  it('binds a single-venue session to its active venue and ignores a requested venue', () => {
    const s = session('home', ['home'])
    expect(resolveScopedVenueId(s, request('home'), 'other')).toEqual({ venueId: 'home' })
  })

  it('uses the active-venue cookie for a multi-venue session when no venue is requested', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveScopedVenueId(s, request('other'))).toEqual({ venueId: 'other' })
  })

  it('refuses a venue outside the accessible venues', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveScopedVenueId(s, request(), 'elsewhere')).toEqual({ error: 'FORBIDDEN' })
  })

  it('treats the all sentinel as "not a venue request"', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveScopedVenueId(s, request(ALL_VENUES), ALL_VENUES)).toEqual({ venueId: 'home' })
  })
})

describe('requireScopedVenueId', () => {
  it('refuses without a session', () => {
    expect(requireScopedVenueId(null, request())).toEqual({ error: 'FORBIDDEN' })
  })

  it('refuses a single-venue session naming a different venue', () => {
    const s = session('home', ['home'])
    expect(requireScopedVenueId(s, request(), 'other')).toEqual({ error: 'FORBIDDEN' })
  })

  it('accepts a single-venue session naming its venue and falls back to home', () => {
    const s = session('home', ['home'])
    expect(requireScopedVenueId(s, request(), 'home')).toEqual({ venueId: 'home' })
    expect(requireScopedVenueId(s, request())).toEqual({ venueId: 'home' })
  })

  it('refuses a venue outside the accessible venues', () => {
    const s = session('home', ['home', 'other'])
    expect(requireScopedVenueId(s, request(), 'elsewhere')).toEqual({ error: 'FORBIDDEN' })
  })

  it('accepts an accessible venue for a multi-venue session', () => {
    const s = session('home', ['home', 'other'])
    expect(requireScopedVenueId(s, request(), 'other')).toEqual({ venueId: 'other' })
  })

  it('uses the active-venue cookie when no venue is requested', () => {
    const s = session('home', ['home', 'other'])
    expect(requireScopedVenueId(s, request('other'))).toEqual({ venueId: 'other' })
  })

  it('refuses a write under ALL VENUES unless an explicit accessible venue is named', () => {
    const s = session('home', ['home', 'other'])
    expect(requireScopedVenueId(s, request(ALL_VENUES))).toEqual({ error: 'VENUE_REQUIRED' })
    expect(requireScopedVenueId(s, request(''))).toEqual({ error: 'VENUE_REQUIRED' })
    expect(requireScopedVenueId(s, request(ALL_VENUES), 'other')).toEqual({ venueId: 'other' })
  })

  it('keeps the home-venue fallback when no cookie is present', () => {
    const s = session('home', ['home', 'other'])
    expect(requireScopedVenueId(s, request())).toEqual({ venueId: 'home' })
  })
})

describe('resolveVenueScopeIds / venueIdFilter', () => {
  it('scopes a single-venue session to its own accessible venue', () => {
    expect(resolveVenueScopeIds(session('home', ['home']), 'other')).toEqual({ venueIds: ['home'] })
    expect(venueIdFilter(['home'])).toBe('home')
  })

  it('returns every accessible venue for a multi-venue session with no request', () => {
    expect(resolveVenueScopeIds(session('home', ['home', 'other']), null)).toEqual({
      venueIds: ['home', 'other'],
    })
    expect(resolveVenueScopeIds(session('home', ['home', 'other']), ALL_VENUES)).toEqual({
      venueIds: ['home', 'other'],
    })
    expect(venueIdFilter(['home', 'other'])).toEqual({ in: ['home', 'other'] })
  })

  it('accepts one accessible request and refuses inaccessible ones', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveVenueScopeIds(s, 'other')).toEqual({ venueIds: ['other'] })
    expect(resolveVenueScopeIds(s, 'elsewhere')).toEqual({ error: 'FORBIDDEN' })
  })

  it('fails closed without accessible venues or a session', () => {
    expect(resolveVenueScopeIds(session('home', []), null)).toEqual({ error: 'FORBIDDEN' })
    expect(resolveVenueScopeIds(null, null)).toEqual({ error: 'FORBIDDEN' })
  })
})

describe('resolveActiveVenueId', () => {
  it('honours an accessible cookie and falls back to the home venue', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveActiveVenueId(s, request('other'))).toBe('other')
    expect(resolveActiveVenueId(s, request('elsewhere'))).toBe('home')
    expect(resolveActiveVenueId(s, request())).toBe('home')
    expect(resolveActiveVenueId(null, request('other'))).toBeNull()
  })
})
