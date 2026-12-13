import { describe, expect, it } from 'vitest'
import { areaWhereForSharing, isAreaOwner } from './area-scope'

describe('areaWhereForSharing', () => {
  it('only matches rooms shared from the sources whose ROOMS scope is on', () => {
    const where = areaWhereForSharing({ ownVenueIds: ['v1'], sharedFromVenueIds: ['v2'] })
    expect(where.OR).toEqual([
      { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
      {
        venueId: { in: ['v2'] },
        venue: { deletedAt: null, isActive: true, sharingEnabled: true },
        venueLinks: { some: { venueId: { in: ['v1'] }, deletedAt: null, isActive: true } },
      },
    ])
  })

  it('fails closed when the shared source list is empty', () => {
    expect(areaWhereForSharing({ ownVenueIds: ['v1'], sharedFromVenueIds: [] }).OR).toHaveLength(1)
    expect(areaWhereForSharing({ ownVenueIds: [], sharedFromVenueIds: ['v2'] })).toEqual({ OR: [] })
  })
})

describe('isAreaOwner', () => {
  it('is true only for the owning venue', () => {
    expect(isAreaOwner('v1', 'v1')).toBe(true)
    expect(isAreaOwner('v1', 'v2')).toBe(false)
    expect(isAreaOwner('v1', null)).toBe(false)
  })
})
