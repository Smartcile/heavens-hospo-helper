import { describe, expect, it } from 'vitest'
import type { NextRequest } from 'next/server'
import {
  getAccessibleVenueIds,
  requireScopedVenueId,
  resolveEffectiveVenueId,
  resolveScopedVenueId,
  sessionCanAccessVenue,
} from './venue-scope'
import { ALL_VENUES } from './active-venue'

type Session = Parameters<typeof resolveEffectiveVenueId>[0]

function session(role: string, venueId: string, availableVenueIds: string[]): Session {
  return { user: { role, venueId, availableVenueIds } }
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
  it('uses the active-venue cookie for a manager when it is an available venue', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(resolveEffectiveVenueId(s, 'other')).toBe('other')
  })

  it('falls back to the home venue when the cookie is not an available venue', () => {
    const s = session('MANAGER', 'home', ['home'])
    expect(resolveEffectiveVenueId(s, 'other')).toBe('home')
  })

  it('falls back to the home venue when there is no cookie', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(resolveEffectiveVenueId(s, null)).toBe('home')
  })

  it('returns the home venue for an admin', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(resolveEffectiveVenueId(s, 'other')).toBe('home')
  })

  it('returns null without a session', () => {
    expect(resolveEffectiveVenueId(null, 'other')).toBeNull()
  })
})

describe('getAccessibleVenueIds / sessionCanAccessVenue', () => {
  it('lists the home + shared venues and checks them', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(getAccessibleVenueIds(s)).toEqual(['home', 'other'])
    expect(sessionCanAccessVenue(s, 'other')).toBe(true)
    expect(sessionCanAccessVenue(s, 'elsewhere')).toBe(false)
    expect(sessionCanAccessVenue(s, null)).toBe(false)
    expect(sessionCanAccessVenue(null, 'home')).toBe(false)
  })
})

describe('resolveScopedVenueId', () => {
  it('binds a manager to the active-venue cookie and ignores a requested venue', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(resolveScopedVenueId(s, request('other'), 'home')).toEqual({ venueId: 'other' })
  })

  it('uses the active-venue cookie for an admin when no venue is requested', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(resolveScopedVenueId(s, request('other'))).toEqual({ venueId: 'other' })
  })

  it('refuses an admin venue outside their accessible venues', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(resolveScopedVenueId(s, request(), 'elsewhere')).toEqual({ error: 'FORBIDDEN' })
  })

  it('treats the all sentinel as "not a venue request"', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(resolveScopedVenueId(s, request(ALL_VENUES), ALL_VENUES)).toEqual({ venueId: 'home' })
  })
})

describe('requireScopedVenueId', () => {
  it('refuses without a session', () => {
    expect(requireScopedVenueId(null, request())).toEqual({ error: 'FORBIDDEN' })
  })

  it('refuses a manager naming a different venue than their validated active venue', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request('other'), 'home')).toEqual({ error: 'FORBIDDEN' })
  })

  it('accepts a manager naming their validated active venue', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request('other'), 'other')).toEqual({ venueId: 'other' })
  })

  it('falls back to the manager active venue when none is requested', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request('other'))).toEqual({ venueId: 'other' })
    expect(requireScopedVenueId(s, request())).toEqual({ venueId: 'home' })
  })

  it('refuses an admin venue outside their accessible venues', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request(), 'elsewhere')).toEqual({ error: 'FORBIDDEN' })
  })

  it('accepts an admin venue they can access', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request(), 'other')).toEqual({ venueId: 'other' })
  })

  it('uses the admin active-venue cookie when no venue is requested', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request('other'))).toEqual({ venueId: 'other' })
  })

  it('refuses a write under ALL VENUES unless an explicit accessible venue is named', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request(ALL_VENUES))).toEqual({ error: 'VENUE_REQUIRED' })
    expect(requireScopedVenueId(s, request(''))).toEqual({ error: 'VENUE_REQUIRED' })
    expect(requireScopedVenueId(s, request(ALL_VENUES), 'other')).toEqual({ venueId: 'other' })
  })

  it('keeps the home-venue fallback when no cookie is present', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(requireScopedVenueId(s, request())).toEqual({ venueId: 'home' })
  })
})
