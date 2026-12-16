import { describe, expect, it } from 'vitest'
import {
  ALL_VENUES,
  resolveActiveVenueId,
  resolveActiveVenueScope,
  type ActiveVenueSession,
} from './active-venue'

function session(
  role: string,
  venueId: string,
  availableVenueIds: string[],
  defaultVenueId: string | null = null,
): ActiveVenueSession {
  return { user: { role, venueId, availableVenueIds, defaultVenueId } }
}

describe('resolveActiveVenueScope', () => {
  it("lets a manager use the active-venue cookie when it is one of their venues", () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(resolveActiveVenueScope(s, 'other')).toEqual({ mode: 'VENUE', venueId: 'other' })
  })

  it('falls back to the home venue for a manager when the cookie is not available', () => {
    const s = session('MANAGER', 'home', ['home'])
    expect(resolveActiveVenueScope(s, 'other')).toEqual({ mode: 'VENUE', venueId: 'home' })
    expect(resolveActiveVenueScope(s, null)).toEqual({ mode: 'VENUE', venueId: 'home' })
  })

  it('never grants a manager the ALL scope', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(resolveActiveVenueScope(s, ALL_VENUES)).toEqual({ mode: 'VENUE', venueId: 'home' })
    expect(resolveActiveVenueScope(s, '')).toEqual({ mode: 'VENUE', venueId: 'home' })
  })

  it("treats the stored 'all' sentinel (and the legacy empty value) as ALL for an admin", () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(resolveActiveVenueScope(s, ALL_VENUES)).toEqual({ mode: 'ALL', venueId: null })
    expect(resolveActiveVenueScope(s, '')).toEqual({ mode: 'ALL', venueId: null })
  })

  it('honours a specific accessible venue for an admin', () => {
    const s = session('ADMIN', 'home', ['home', 'other'])
    expect(resolveActiveVenueScope(s, 'other')).toEqual({ mode: 'VENUE', venueId: 'other' })
  })

  it('falls back to the default (then home) venue when the cookie names an inaccessible venue', () => {
    const s = session('ADMIN', 'home', ['home', 'other'], 'other')
    expect(resolveActiveVenueScope(s, 'gone')).toEqual({ mode: 'VENUE', venueId: 'other' })

    const noDefault = session('ADMIN', 'home', ['home', 'other'])
    expect(resolveActiveVenueScope(noDefault, 'gone')).toEqual({ mode: 'VENUE', venueId: 'home' })
  })

  it('defaults a first visit (no cookie) to the default/home venue, not ALL', () => {
    const s = session('ADMIN', 'home', ['home', 'other'], 'other')
    expect(resolveActiveVenueScope(s, undefined)).toEqual({ mode: 'VENUE', venueId: 'other' })
    expect(resolveActiveVenueScope(s, null)).toEqual({ mode: 'VENUE', venueId: 'other' })
  })

  it('returns ALL without a session', () => {
    expect(resolveActiveVenueScope(null, 'home')).toEqual({ mode: 'ALL', venueId: null })
  })
})

describe('resolveActiveVenueId', () => {
  it('resolves the ALL scope to a concrete fallback venue', () => {
    const s = session('ADMIN', 'home', ['home', 'other'], 'other')
    expect(resolveActiveVenueId(s, ALL_VENUES)).toBe('other')
  })

  it('returns the resolved venue for a manager', () => {
    const s = session('MANAGER', 'home', ['home', 'other'])
    expect(resolveActiveVenueId(s, 'other')).toBe('other')
  })

  it('returns an empty string without a session', () => {
    expect(resolveActiveVenueId(null, 'home')).toBe('')
  })
})
