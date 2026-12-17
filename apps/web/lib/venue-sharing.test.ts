import { describe, expect, it } from 'vitest'
import {
  SHARE_SCOPES,
  describeShareGrant,
  effectiveMenuPrice,
  groupIncomingShares,
  incomingGrantEvents,
  normaliseSharingScopes,
  resolveSharingScopes,
  sharingVenueStatus,
  sourceShareStatus,
  venueSharesScope,
  type IncomingShareRowLike,
  type ShareGrantEventLike,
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

describe('groupIncomingShares (#455)', () => {
  const row = (overrides: Partial<IncomingShareRowLike> = {}): IncomingShareRowLike => ({
    scope: 'PRODUCTS',
    venueId: 'v2',
    venueName: 'TWO',
    itemCount: 3,
    activeCount: 3,
    status: 'ACTIVE',
    lastAction: null,
    lastActionAt: null,
    lastActorName: null,
    ...overrides,
  })

  it('groups by source venue with headline counts from ACTIVE rows only', () => {
    const groups = groupIncomingShares([
      row({
        venueId: 'v2',
        venueName: 'TWO',
        scope: 'PRODUCTS',
        itemCount: 3,
        activeCount: 3,
        lastAction: 'GRANT',
        lastActionAt: '2026-12-10T09:00:00.000Z',
        lastActorName: 'ADMIN',
      }),
      row({
        venueId: 'v2',
        venueName: 'TWO',
        scope: 'ROOMS',
        itemCount: 2,
        activeCount: 0,
        status: 'MUTED',
        lastAction: 'MUTE',
        lastActionAt: '2026-12-11T09:00:00.000Z',
        lastActorName: 'MANAGER',
      }),
      row({
        venueId: 'v3',
        venueName: 'THREE',
        scope: 'STAFF',
        itemCount: 1,
        activeCount: 1,
        lastAction: 'GRANT',
        lastActionAt: '2026-12-09T09:00:00.000Z',
        lastActorName: 'ADMIN',
      }),
      row({
        venueId: 'v4',
        venueName: 'FOUR',
        scope: 'WOO',
        itemCount: 1,
        activeCount: 1,
        status: 'SOURCE_DISABLED',
        lastAction: 'SCOPE',
        lastActionAt: '2026-12-08T09:00:00.000Z',
      }),
      row({
        venueId: 'v5',
        venueName: 'FIVE',
        scope: 'ROOMS',
        itemCount: 2,
        activeCount: 0,
        status: 'SCOPE_OFF',
        lastAction: 'SCOPE',
        lastActionAt: '2026-12-07T09:00:00.000Z',
      }),
    ])

    // ACTIVE groups first (by name), then MUTED, then DISABLED.
    expect(groups.map((g) => [g.venueId, g.status])).toEqual([
      ['v3', 'ACTIVE'],
      ['v2', 'ACTIVE'],
      ['v5', 'MUTED'],
      ['v4', 'DISABLED'],
    ])

    const two = groups.find((g) => g.venueId === 'v2')!
    expect(two.activeScopeCount).toBe(1)
    expect(two.activeItemCount).toBe(3)
    expect(two.activeScopes.map((r) => r.scope)).toEqual(['PRODUCTS'])
    expect(two.inactiveScopes.map((r) => r.scope)).toEqual(['ROOMS'])
    // Latest last-action across the group wins (the mute on 11-12).
    expect(two.lastAction).toBe('MUTE')
    expect(two.lastActionAt).toBe('2026-12-11T09:00:00.000Z')
    expect(two.lastActorName).toBe('MANAGER')

    const three = groups.find((g) => g.venueId === 'v3')!
    expect(three.activeScopeCount).toBe(1)
    expect(three.activeItemCount).toBe(1)

    const five = groups.find((g) => g.venueId === 'v5')!
    expect(five.status).toBe('MUTED')
    expect(five.activeScopeCount).toBe(0)
    expect(five.inactiveScopes.map((r) => r.status)).toEqual(['SCOPE_OFF'])

    const four = groups.find((g) => g.venueId === 'v4')!
    expect(four.status).toBe('DISABLED')
    expect(four.activeScopeCount).toBe(0)
    expect(four.activeItemCount).toBe(0)
    expect(four.inactiveScopes.map((r) => r.status)).toEqual(['SOURCE_DISABLED'])
  })

  it('treats SCOPE_OFF as muted and returns no groups for no rows', () => {
    const groups = groupIncomingShares([
      row({ venueId: 'v2', scope: 'PRODUCTS', status: 'SCOPE_OFF', activeCount: 0 }),
    ])
    expect(groups).toHaveLength(1)
    expect(groups[0].status).toBe('MUTED')
    expect(groupIncomingShares([])).toEqual([])
  })
})

describe('describeShareGrant (#455)', () => {
  it('uses singular and plural counted nouns and uppercases the source', () => {
    expect(describeShareGrant({ scope: 'PRODUCTS', itemCount: 3, sourceVenueName: 'two' })).toBe(
      'TWO SHARED 3 PRODUCTS WITH YOU',
    )
    expect(describeShareGrant({ scope: 'PRODUCTS', itemCount: 1, sourceVenueName: 'TWO' })).toBe(
      'TWO SHARED 1 PRODUCT WITH YOU',
    )
    expect(describeShareGrant({ scope: 'ROOMS', itemCount: 2, sourceVenueName: 'TWO' })).toBe(
      'TWO SHARED 2 ROOMS WITH YOU',
    )
    expect(describeShareGrant({ scope: 'STAFF', itemCount: 1, sourceVenueName: 'TWO' })).toBe(
      'TWO SHARED 1 STAFF MEMBER WITH YOU',
    )
    expect(describeShareGrant({ scope: 'STAFF', itemCount: 4, sourceVenueName: 'TWO' })).toBe(
      'TWO SHARED 4 STAFF MEMBERS WITH YOU',
    )
  })

  it('words integration scopes as connection/feature labels', () => {
    expect(describeShareGrant({ scope: 'WOO', itemCount: 1, sourceVenueName: 'TWO' })).toBe(
      'TWO SHARED WOOCOMMERCE CONNECTION WITH YOU',
    )
    expect(describeShareGrant({ scope: 'SWIFTPOS', itemCount: 1, sourceVenueName: 'TWO' })).toBe(
      'TWO SHARED SWIFTPOS CONNECTION WITH YOU',
    )
    expect(describeShareGrant({ scope: 'FTP', itemCount: 1, sourceVenueName: 'TWO' })).toBe(
      'TWO SHARED FREE THE PARKING WITH YOU',
    )
  })

  it('falls back to ANOTHER VENUE for a blank source name', () => {
    expect(describeShareGrant({ scope: 'ROOMS', itemCount: 1, sourceVenueName: '  ' })).toBe(
      'ANOTHER VENUE SHARED 1 ROOM WITH YOU',
    )
  })
})

describe('incomingGrantEvents (#455)', () => {
  const event = (overrides: Partial<ShareGrantEventLike> = {}): ShareGrantEventLike => ({
    id: 'e1',
    sourceVenueId: 'v2',
    targetVenueId: 'v1',
    scope: 'PRODUCTS',
    action: 'GRANT',
    itemCount: 3,
    actorName: 'ADMIN',
    createdAt: new Date('2026-12-10T09:00:00.000Z'),
    sourceVenue: { name: 'TWO' },
    ...overrides,
  })

  it('keeps only cross-venue GRANT events targeting this venue', () => {
    const rows = [
      event({ id: 'keep1' }),
      event({
        id: 'keep2',
        scope: 'ROOMS',
        itemCount: 2.9,
        createdAt: '2026-12-11T09:00:00.000Z',
        sourceVenue: null,
        sourceVenueName: 'THREE',
      }),
      // Outgoing (this venue is the source), not a target event.
      event({ id: 'outgoing', sourceVenueId: 'v1', targetVenueId: 'v2' }),
      // Self-scoped MASTER/SCOPE events.
      event({ id: 'self', sourceVenueId: 'v1', targetVenueId: 'v1' }),
      // Non-GRANT actions.
      event({ id: 'revoke', action: 'REVOKE' }),
      event({ id: 'mute', action: 'MUTE' }),
      event({ id: 'unmute', action: 'UNMUTE' }),
      event({ id: 'scope', action: 'SCOPE', scope: 'MASTER' }),
      // Non-share scope even with action GRANT.
      event({ id: 'master', scope: 'MASTER' }),
      // Another target venue.
      event({ id: 'otherTarget', targetVenueId: 'v9' }),
    ]
    const grants = incomingGrantEvents(rows, 'v1')
    expect(grants.map((g) => g.id)).toEqual(['keep2', 'keep1'])
    expect(grants[0]).toEqual({
      id: 'keep2',
      sourceVenueId: 'v2',
      sourceVenueName: 'THREE',
      scope: 'ROOMS',
      itemCount: 2,
      actorName: 'ADMIN',
      createdAt: '2026-12-11T09:00:00.000Z',
    })
    expect(grants[1]).toMatchObject({
      id: 'keep1',
      sourceVenueName: 'TWO',
      scope: 'PRODUCTS',
      itemCount: 3,
      actorName: 'ADMIN',
      createdAt: '2026-12-10T09:00:00.000Z',
    })
  })

  it('tolerates missing venues/actors and returns an empty list when nothing matches', () => {
    expect(incomingGrantEvents([], 'v1')).toEqual([])
    const grants = incomingGrantEvents(
      [event({ actorName: null, sourceVenue: null, sourceVenueName: undefined, itemCount: NaN })],
      'v1',
    )
    expect(grants[0]).toMatchObject({ sourceVenueName: '', actorName: null, itemCount: 0 })
  })
})
