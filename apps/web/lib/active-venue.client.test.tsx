import { afterEach, describe, expect, it, vi } from 'vitest'
import { ALL_VENUES, getActiveVenueId } from './active-venue'

function mockCookie(value: string) {
  vi.spyOn(document, 'cookie', 'get').mockReturnValue(value)
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('getActiveVenueId', () => {
  it('prefers the root-path cookie when a legacy /admin cookie shadows it', () => {
    // Browsers list same-name cookies longest path first, so the Path=/admin
    // value comes first and the Path=/ value last.
    mockCookie('admin-active-venue=legacy; admin-active-venue=fresh')
    expect(getActiveVenueId('ADMIN', 'home', 'default')).toBe('fresh')
  })

  it('reads a single cookie when there is no shadow', () => {
    mockCookie('admin-active-venue=chosen')
    expect(getActiveVenueId('ADMIN', 'home', 'default')).toBe('chosen')
  })

  it('resolves the ALL sentinel to the page default, never "all"', () => {
    mockCookie(`admin-active-venue=${ALL_VENUES}`)
    expect(getActiveVenueId('ADMIN', 'home', 'default')).toBe('default')
    expect(getActiveVenueId('ADMIN', 'home', undefined)).toBe('')
  })

  it('keeps the legacy "unspecified" behaviour when no cookie is set', () => {
    mockCookie('')
    expect(getActiveVenueId('ADMIN', 'home', 'default')).toBe('default')
    expect(getActiveVenueId('ADMIN', 'home', undefined)).toBe('')
  })

  it("honours a manager's selected venue cookie when the page has no default", () => {
    mockCookie('admin-active-venue=other')
    expect(getActiveVenueId('MANAGER', 'home', undefined)).toBe('other')
    expect(getActiveVenueId('MANAGER', 'home', 'default')).toBe('default')
  })
})
