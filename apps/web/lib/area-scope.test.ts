import { describe, expect, it } from 'vitest'
import { areaWhereForSharing, areaWhereForVenues, isAreaOwner } from './area-scope'

describe('areaWhereForVenues', () => {
  it('matches owned rooms and rooms shared into the venue, failing closed on the source', () => {
    const where = areaWhereForVenues(['v1'])
    expect(where).toEqual({
      OR: [
        {
          venueId: { in: ['v1'] },
          venue: { deletedAt: null, isActive: true },
        },
        {
          venueId: { in: ['v1'] },
          venue: { deletedAt: null, isActive: true, sharingEnabled: true },
          venueLinks: { some: { venueId: { in: ['v1'] }, deletedAt: null, isActive: true } },
        },
      ],
    })
  })

  it('unions across every accessible venue and de-duplicates them', () => {
    const where = areaWhereForVenues(['v1', 'v2', 'v1', null, undefined])
    expect(where.OR[0]).toMatchObject({ venueId: { in: ['v1', 'v2'] } })
    expect(where.OR[1]).toMatchObject({
      venueId: { in: ['v1', 'v2'] },
      venueLinks: { some: { venueId: { in: ['v1', 'v2'] }, deletedAt: null, isActive: true } },
    })
  })

  it('matches nothing when no venue is scoped', () => {
    expect(areaWhereForVenues([])).toEqual({ OR: [] })
    expect(areaWhereForVenues([null, ''])).toEqual({ OR: [] })
  })
})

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
