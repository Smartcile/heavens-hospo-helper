import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  findSwiftPosLocationSaveConflict,
  loadVenueLocationScope,
} from './swiftpos-venue-locations.server'

const venue = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  name: id.toUpperCase(),
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: { swiftpos: true },
  sharedSwiftPosVenueId: null,
  swiftPosLocationIds: [],
  swiftPosLastCheck: null,
  ...over,
})

function eateryAndEvents() {
  const root = venue('eatery', {
    name: 'EATERY',
    swiftPosLocationIds: ['1'],
  })
  const receiver = venue('events', {
    name: 'EVENTS',
    sharedSwiftPosVenueId: 'eatery',
    sharingScopes: { staff: true, rooms: true, swiftpos: false },
    swiftPosLocationIds: ['2'],
  })
  return { root, receiver }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('loadVenueLocationScope (#577)', () => {
  it('includes a linked receiver whose own SWIFTPOS scope is off from both directions', async () => {
    const { root, receiver } = eateryAndEvents()

    prisma.venue.findMany
      .mockResolvedValueOnce([root])
      .mockResolvedValueOnce([root, receiver])
    const rootScope = await loadVenueLocationScope('eatery')
    expect(rootScope.mode).toBe('SHARED')
    expect(rootScope.ownership.venueIds).toEqual(['eatery', 'events'])
    expect(rootScope.ownership.byLocation.get('2')).toEqual({
      venueId: 'events',
      venueName: 'EVENTS',
    })

    prisma.venue.findMany
      .mockResolvedValueOnce([receiver])
      .mockResolvedValueOnce([root, receiver])
    const receiverScope = await loadVenueLocationScope('events')
    expect(receiverScope.mode).toBe('SHARED')
    expect(receiverScope.ownership.venueIds).toEqual(['eatery', 'events'])
    expect(receiverScope.ownership.byLocation.get('1')).toEqual({
      venueId: 'eatery',
      venueName: 'EATERY',
    })
  })

  it('keeps a root whose SWIFTPOS scope is off in SINGLE mode', async () => {
    const root = venue('eatery', { sharingScopes: { swiftpos: false } })
    const receiver = venue('events', { sharedSwiftPosVenueId: 'eatery' })
    prisma.venue.findMany
      .mockResolvedValueOnce([root])
      .mockResolvedValueOnce([root, receiver])
    const scope = await loadVenueLocationScope('eatery')
    expect(scope.mode).toBe('SINGLE')
  })

  it('excludes an inactive or master-gate-off receiver from the root family', async () => {
    const root = venue('eatery')
    const gateOff = venue('events', {
      sharedSwiftPosVenueId: 'eatery',
      sharingEnabled: false,
    })
    const inactive = venue('events2', {
      sharedSwiftPosVenueId: 'eatery',
      isActive: false,
    })
    prisma.venue.findMany
      .mockResolvedValueOnce([root])
      .mockResolvedValueOnce([root, gateOff, inactive])
    const scope = await loadVenueLocationScope('eatery')
    expect(scope.mode).toBe('SINGLE')
    expect(scope.ownership.venueIds).toEqual(['eatery'])
  })
})

describe('findSwiftPosLocationSaveConflict (#577)', () => {
  it('detects conflicts with a linked receiver whose own SWIFTPOS scope is off in both directions', async () => {
    const { root, receiver } = eateryAndEvents()

    prisma.venue.findMany
      .mockResolvedValueOnce([root])
      .mockResolvedValueOnce([receiver])
    await expect(findSwiftPosLocationSaveConflict('eatery', ['2'])).resolves.toEqual({
      inSharedFamily: true,
      conflicts: [{ locationKey: '2', venueId: 'events', venueName: 'EVENTS' }],
    })

    prisma.venue.findMany
      .mockResolvedValueOnce([receiver])
      .mockResolvedValueOnce([root, receiver])
    await expect(findSwiftPosLocationSaveConflict('events', ['1'])).resolves.toEqual({
      inSharedFamily: true,
      conflicts: [{ locationKey: '1', venueId: 'eatery', venueName: 'EATERY' }],
    })
  })

  it('still fails closed for a master-gate-off receiver', async () => {
    const receiver = venue('events', {
      name: 'EVENTS',
      sharedSwiftPosVenueId: 'eatery',
      sharingEnabled: false,
      swiftPosLocationIds: ['1'],
    })
    prisma.venue.findMany.mockResolvedValueOnce([receiver])
    await expect(findSwiftPosLocationSaveConflict('events', ['1'])).resolves.toEqual({
      inSharedFamily: false,
      conflicts: [],
    })
    expect(prisma.venue.findMany).toHaveBeenCalledTimes(1)
  })
})
