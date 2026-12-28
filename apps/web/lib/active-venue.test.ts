import { describe, expect, it } from 'vitest'
import {
  ALL_VENUES,
  canUseAllVenues,
  resolveActiveVenueId,
  resolveActiveVenueScope,
  type ActiveVenueSession,
} from './active-venue'

function session(
  venueId: string,
  availableVenueIds: string[],
  defaultVenueId: string | null = null,
): ActiveVenueSession {
  return { user: { venueId, availableVenueIds, defaultVenueId } }
}

describe('resolveActiveVenueScope', () => {
  it('uses the active-venue cookie when it is one of the accessible venues', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveActiveVenueScope(s, 'other')).toEqual({ mode: 'VENUE', venueId: 'other' })
  })

  it('falls back to the home venue for a single-venue session when the cookie is not available', () => {
    const s = session('home', ['home'])
    expect(resolveActiveVenueScope(s, 'other')).toEqual({ mode: 'VENUE', venueId: 'home' })
    expect(resolveActiveVenueScope(s, null)).toEqual({ mode: 'VENUE', venueId: 'home' })
  })

  it('never grants a single-venue session the ALL scope', () => {
    const s = session('home', ['home'])
    expect(resolveActiveVenueScope(s, ALL_VENUES)).toEqual({ mode: 'VENUE', venueId: 'home' })
    expect(resolveActiveVenueScope(s, '')).toEqual({ mode: 'VENUE', venueId: 'home' })
  })

  it('grants ALL VENUES to a multi-venue session', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveActiveVenueScope(s, ALL_VENUES)).toEqual({ mode: 'ALL', venueId: null })
    expect(resolveActiveVenueScope(s, '')).toEqual({ mode: 'ALL', venueId: null })
    expect(canUseAllVenues(s)).toBe(true)
    expect(canUseAllVenues(session('home', ['home']))).toBe(false)
  })

  it('honours a specific accessible venue', () => {
    const s = session('home', ['home', 'other'])
    expect(resolveActiveVenueScope(s, 'other')).toEqual({ mode: 'VENUE', venueId: 'other' })
  })

  it('falls back to the default (then home) venue when the cookie names an inaccessible venue', () => {
    const s = session('home', ['home', 'other'], 'other')
    expect(resolveActiveVenueScope(s, 'gone')).toEqual({ mode: 'VENUE', venueId: 'other' })

    const noDefault = session('home', ['home', 'other'])
    expect(resolveActiveVenueScope(noDefault, 'gone')).toEqual({ mode: 'VENUE', venueId: 'home' })
  })

  it('defaults a first visit (no cookie) to the default/home venue, not ALL', () => {
    const s = session('home', ['home', 'other'], 'other')
    expect(resolveActiveVenueScope(s, undefined)).toEqual({ mode: 'VENUE', venueId: 'other' })
    expect(resolveActiveVenueScope(s, null)).toEqual({ mode: 'VENUE', venueId: 'other' })
  })

  it('returns ALL without a session', () => {
    expect(resolveActiveVenueScope(null, 'home')).toEqual({ mode: 'ALL', venueId: null })
  })
})

describe('resolveActiveVenueId', () => {
  it('resolves the ALL scope to a concrete fallback venue', () => {
    const s = session('home', ['home', 'other'], 'other')
    expect(resolveActiveVenueId(s, ALL_VENUES)).toBe('other')
  })

  it('returns the resolved venue for a single-venue session', () => {
    const s = session('home', ['home'])
    expect(resolveActiveVenueId(s, 'home')).toBe('home')
  })

  it('returns an empty string without a session', () => {
    expect(resolveActiveVenueId(null, 'home')).toBe('')
  })
})
