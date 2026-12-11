import { describe, expect, it } from 'vitest'
import { activeVenuePageId, getActiveVenueId, resolveActiveVenuePageId } from './active-venue'

describe('getActiveVenueId', () => {
  it('uses the page-resolved active venue (the layout is the single resolver)', () => {
    expect(getActiveVenueId('ADMIN', 'home', 'chosen')).toBe('chosen')
    expect(getActiveVenueId('MANAGER', 'home', 'chosen')).toBe('chosen')
  })

  it('keeps ALL VENUES as an empty venue, never the home venue', () => {
    expect(getActiveVenueId('ADMIN', 'home', '')).toBe('')
    expect(getActiveVenueId('ADMIN', 'home', undefined)).toBe('home')
  })

  it('never reads the browser cookie', () => {
    // A stale selection cookie must not override the server-resolved prop.
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => 'admin-active-venue=stale',
    })
    expect(getActiveVenueId('ADMIN', 'home', 'chosen')).toBe('chosen')
    expect(getActiveVenueId('ADMIN', 'home', '')).toBe('')
    delete (document as unknown as Record<string, unknown>).cookie
  })
})

describe('activeVenuePageId', () => {
  it('returns the venue for a specific scope and empty for ALL', () => {
    expect(activeVenuePageId({ mode: 'VENUE', venueId: 'v1' })).toBe('v1')
    expect(activeVenuePageId({ mode: 'ALL', venueId: null })).toBe('')
  })

  it('resolves the cookie through the shared scope contract', () => {
    const session = {
      user: { role: 'ADMIN', venueId: 'home', availableVenueIds: ['home', 'other'] },
    }
    expect(resolveActiveVenuePageId(session, 'all')).toBe('')
    expect(resolveActiveVenuePageId(session, 'other')).toBe('other')
  })
})
