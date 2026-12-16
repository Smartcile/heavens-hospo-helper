import { describe, expect, it } from 'vitest'
import {
  SHARE_SCOPES,
  effectiveMenuPrice,
  normaliseSharingScopes,
  resolveSharingScopes,
  sharingVenueStatus,
  sourceShareStatus,
  venueSharesScope,
} from './venue-sharing'

const LEGACY_ON = { staff: true, products: true, rooms: true, woo: true, ivvy: true }
const ON = { ...LEGACY_ON, swiftpos: false, location: false, ftp: false }

describe('resolveSharingScopes', () => {
  it('treats null/legacy JSON as every legacy scope on but keeps the new scopes OFF (#423/#424)', () => {
    for (const raw of [null, undefined, 'nonsense', [], {}]) {
      expect(resolveSharingScopes(raw)).toEqual(ON)
    }
  })

  it('defaults swiftpos, location and ftp OFF when absent or null on a partial object (#423/#424)', () => {
    expect(resolveSharingScopes({ products: false })).toMatchObject({
      products: false,
      staff: true,
      swiftpos: false,
      location: false,
      ftp: false,
    })
    expect(
      resolveSharingScopes({ swiftpos: null, location: undefined, ftp: null }),
    ).toMatchObject({
      swiftpos: false,
      location: false,
      ftp: false,
    })
    // An explicit non-true value never enables the new scopes either.
    expect(resolveSharingScopes({ swiftpos: 'yes', location: 1, ftp: 'yes' })).toMatchObject({
      swiftpos: false,
      location: false,
      ftp: false,
    })
  })

  it('only enables the new scopes on an explicit true', () => {
    expect(resolveSharingScopes({ swiftpos: true, location: true, ftp: true })).toEqual({
      ...ON,
      swiftpos: true,
      location: true,
      ftp: true,
    })
    expect(
      resolveSharingScopes({ SWIFTPOS: true, LOCATION: true, FTP: true }),
    ).toMatchObject({
      swiftpos: true,
      location: true,
      ftp: true,
    })
    expect(
      resolveSharingScopes({ swiftpos: false, location: false, ftp: false }),
    ).toMatchObject({
      swiftpos: false,
      location: false,
      ftp: false,
    })
  })

  it('reads explicit switches and accepts the nested settings shape', () => {
    expect(resolveSharingScopes({ products: false, rooms: true })).toMatchObject({
      products: false,
      rooms: true,
      staff: true,
    })
    expect(resolveSharingScopes({ scopes: { staff: false, swiftpos: true } })).toMatchObject({
      staff: false,
      products: true,
      swiftpos: true,
      location: false,
    })
    expect(resolveSharingScopes({ PRODUCTS: false })).toMatchObject({ products: false })
  })

  it('normalises a write payload to a complete object including both new keys', () => {
    expect(normaliseSharingScopes({ woo: false })).toEqual({ ...ON, woo: false })
    expect(normaliseSharingScopes(null)).toEqual(ON)
    expect(normaliseSharingScopes({ swiftpos: true })).toEqual({ ...ON, swiftpos: true })
  })
})

describe('venueSharesScope', () => {
  const venue = {
    sharingEnabled: true,
    isActive: true,
    deletedAt: null,
    sharingScopes: { products: false, swiftpos: true, location: true },
  }

  it('requires the master gate plus the scope switch', () => {
    expect(venueSharesScope(venue, 'STAFF')).toBe(true)
    expect(venueSharesScope(venue, 'PRODUCTS')).toBe(false)
    expect(venueSharesScope(venue, 'SWIFTPOS')).toBe(true)
    expect(venueSharesScope(venue, 'LOCATION')).toBe(true)
    expect(venueSharesScope({ ...venue, sharingEnabled: false }, 'STAFF')).toBe(false)
    expect(venueSharesScope({ ...venue, isActive: false }, 'STAFF')).toBe(false)
    expect(venueSharesScope({ ...venue, deletedAt: new Date() }, 'STAFF')).toBe(false)
    expect(venueSharesScope(null, 'STAFF')).toBe(false)
  })

  it('keeps legacy all-on venues from sharing SwiftPOS, location or FTP', () => {
    const legacy = { sharingEnabled: true, isActive: true, deletedAt: null, sharingScopes: null }
    expect(venueSharesScope(legacy, 'STAFF')).toBe(true)
    expect(venueSharesScope(legacy, 'WOO')).toBe(true)
    expect(venueSharesScope(legacy, 'SWIFTPOS')).toBe(false)
    expect(venueSharesScope(legacy, 'LOCATION')).toBe(false)
    // #424: a legacy all-null venue can never pass canShareFromVenue(..., 'FTP').
    expect(venueSharesScope(legacy, 'FTP')).toBe(false)
    expect(venueSharesScope({ ...legacy, sharingScopes: {} }, 'FTP')).toBe(false)
    expect(venueSharesScope({ ...legacy, sharingScopes: { ftp: 'yes' } }, 'FTP')).toBe(false)
    expect(venueSharesScope({ ...legacy, sharingScopes: { ftp: true } }, 'FTP')).toBe(true)
  })
})

describe('sharingVenueStatus', () => {
  it('reports why a source is unusable', () => {
    expect(sharingVenueStatus({ sharingEnabled: true, isActive: true, deletedAt: null })).toBe('ACTIVE')
    expect(sharingVenueStatus({ sharingEnabled: false, isActive: true, deletedAt: null })).toBe('DISABLED')
    expect(sharingVenueStatus({ sharingEnabled: true, isActive: false, deletedAt: null })).toBe('INACTIVE')
    expect(sharingVenueStatus({ sharingEnabled: true, isActive: true, deletedAt: new Date() })).toBe('DELETED')
    expect(sharingVenueStatus(null)).toBe('DELETED')
  })
})

describe('sourceShareStatus', () => {
  it('marks a muted link before the source state', () => {
    expect(sourceShareStatus({ sourceVenue: { sharingEnabled: true, isActive: true }, linkActive: false })).toBe('MUTED')
    expect(sourceShareStatus({ sourceVenue: { sharingEnabled: false } })).toBe('SOURCE_DISABLED')
    expect(sourceShareStatus({ sourceVenue: { sharingEnabled: true, isActive: false } })).toBe('SOURCE_INACTIVE')
    expect(sourceShareStatus({ sourceVenue: { sharingEnabled: true } })).toBe('ACTIVE')
  })
})

describe('effectiveMenuPrice', () => {
  it('uses the receiving venue override, else the source price', () => {
    expect(effectiveMenuPrice(12, 15)).toBe(15)
    expect(effectiveMenuPrice(12, 0)).toBe(0)
    expect(effectiveMenuPrice(12, null)).toBe(12)
    expect(effectiveMenuPrice(12, undefined)).toBe(12)
    expect(effectiveMenuPrice(null, null)).toBe(0)
  })
})

describe('SHARE_SCOPES', () => {
  it('includes SWIFTPOS and LOCATION (#423) and FTP (#424)', () => {
    expect(SHARE_SCOPES).toContain('SWIFTPOS')
    expect(SHARE_SCOPES).toContain('LOCATION')
    expect(SHARE_SCOPES).toContain('FTP')
  })
})
