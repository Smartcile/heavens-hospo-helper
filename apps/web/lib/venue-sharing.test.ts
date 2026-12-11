import { describe, expect, it } from 'vitest'
import {
  effectiveMenuPrice,
  normaliseSharingScopes,
  resolveSharingScopes,
  sharingVenueStatus,
  sourceShareStatus,
  venueSharesScope,
} from './venue-sharing'

const ON = { staff: true, products: true, rooms: true, woo: true, ivvy: true }

describe('resolveSharingScopes', () => {
  it('treats null/legacy JSON as every scope on', () => {
    expect(resolveSharingScopes(null)).toEqual(ON)
    expect(resolveSharingScopes(undefined)).toEqual(ON)
    expect(resolveSharingScopes('nonsense')).toEqual(ON)
    expect(resolveSharingScopes([])).toEqual(ON)
  })

  it('reads explicit switches and accepts the nested settings shape', () => {
    expect(resolveSharingScopes({ products: false, rooms: true })).toMatchObject({
      products: false,
      rooms: true,
      staff: true,
    })
    expect(resolveSharingScopes({ scopes: { staff: false } })).toMatchObject({ staff: false, products: true })
    expect(resolveSharingScopes({ PRODUCTS: false })).toMatchObject({ products: false })
  })

  it('normalises a write payload to a complete object', () => {
    expect(normaliseSharingScopes({ woo: false })).toEqual({ ...ON, woo: false })
  })
})

describe('venueSharesScope', () => {
  const venue = {
    sharingEnabled: true,
    isActive: true,
    deletedAt: null,
    sharingScopes: { products: false },
  }

  it('requires the master gate plus the scope switch', () => {
    expect(venueSharesScope(venue, 'STAFF')).toBe(true)
    expect(venueSharesScope(venue, 'PRODUCTS')).toBe(false)
    expect(venueSharesScope({ ...venue, sharingEnabled: false }, 'STAFF')).toBe(false)
    expect(venueSharesScope({ ...venue, isActive: false }, 'STAFF')).toBe(false)
    expect(venueSharesScope({ ...venue, deletedAt: new Date() }, 'STAFF')).toBe(false)
    expect(venueSharesScope(null, 'STAFF')).toBe(false)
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
