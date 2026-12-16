import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: { venue: { findFirst: vi.fn() } },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  resolveVenueLocationSource,
  type LocationSourceVenueRow,
} from './location-source.server'

const SOURCE = {
  id: 'v2',
  name: 'SOURCE VENUE',
  isActive: true,
  deletedAt: null,
  sharingEnabled: true,
  sharingScopes: { location: true },
  sharedLocationVenueId: null,
  latitude: -36.827,
  longitude: 174.795,
  locationLabel: 'DEVONPORT · AUCKLAND',
}

function consumer(overrides: Partial<LocationSourceVenueRow> = {}): LocationSourceVenueRow {
  return {
    id: 'v1',
    name: 'CONSUMER VENUE',
    timezone: 'Pacific/Auckland',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: { location: true },
    sharedLocationVenueId: null,
    latitude: -45.03,
    longitude: 168.66,
    locationLabel: 'QUEENSTOWN',
    sharedLocationVenue: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findFirst.mockResolvedValue(null)
})

describe('resolveVenueLocationSource', () => {
  it('returns the venue own coords/label when no link is set', async () => {
    const result = await resolveVenueLocationSource('v1', {
      venue: consumer({ sharedLocationVenue: undefined }),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.context).toEqual({
      consumerVenueId: 'v1',
      consumerVenueName: 'CONSUMER VENUE',
      sourceVenueId: 'v1',
      sourceVenueName: 'CONSUMER VENUE',
      shared: false,
      latitude: -45.03,
      longitude: 168.66,
      locationLabel: 'QUEENSTOWN',
    })
  })

  it('uses the source coordinates and label, keeping consumer identity', async () => {
    const result = await resolveVenueLocationSource('v1', {
      venue: consumer({ sharedLocationVenueId: 'v2', sharedLocationVenue: SOURCE }),
    })
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.context).toMatchObject({
      consumerVenueId: 'v1',
      consumerVenueName: 'CONSUMER VENUE',
      sourceVenueId: 'v2',
      sourceVenueName: 'SOURCE VENUE',
      shared: true,
      latitude: -36.827,
      longitude: 174.795,
      locationLabel: 'DEVONPORT · AUCKLAND',
    })
  })

  it('loads the consumer/source through prisma when not preloaded', async () => {
    prisma.venue.findFirst
      .mockResolvedValueOnce(consumer({ sharedLocationVenueId: 'v2', sharedLocationVenue: undefined }))
      .mockResolvedValueOnce(SOURCE)
    const result = await resolveVenueLocationSource('v1')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.context.sourceVenueId).toBe('v2')
    expect(prisma.venue.findFirst).toHaveBeenCalledTimes(2)
  })

  it('fails closed for the full matrix', async () => {
    const masterOff = await resolveVenueLocationSource('v1', {
      venue: consumer({ sharedLocationVenueId: 'v2', sharingEnabled: false, sharedLocationVenue: SOURCE }),
    })
    expect(masterOff).toMatchObject({ ok: false, status: 409 })
    if (!masterOff.ok) expect(masterOff.error).toContain('SHARING IS OFF')

    const missing = await resolveVenueLocationSource('v1', {
      venue: consumer({ sharedLocationVenueId: 'v2', sharedLocationVenue: null }),
    })
    expect(missing).toMatchObject({ ok: false, status: 409 })
    if (!missing.ok) expect(missing.error).toContain('NO LONGER EXISTS')

    const deleted = await resolveVenueLocationSource('v1', {
      venue: consumer({
        sharedLocationVenueId: 'v2',
        sharedLocationVenue: { ...SOURCE, deletedAt: new Date() },
      }),
    })
    expect(deleted).toMatchObject({ ok: false, status: 409 })

    const inactive = await resolveVenueLocationSource('v1', {
      venue: consumer({
        sharedLocationVenueId: 'v2',
        sharedLocationVenue: { ...SOURCE, isActive: false },
      }),
    })
    expect(inactive).toMatchObject({ ok: false, status: 409 })
    if (!inactive.ok) expect(inactive.error).toContain('INACTIVE')

    const sourceGateOff = await resolveVenueLocationSource('v1', {
      venue: consumer({
        sharedLocationVenueId: 'v2',
        sharedLocationVenue: { ...SOURCE, sharingEnabled: false },
      }),
    })
    expect(sourceGateOff).toMatchObject({ ok: false, status: 409 })
    if (!sourceGateOff.ok) expect(sourceGateOff.error).toContain('HAS SHARING DISABLED')

    // LOCATION defaults OFF on legacy null scopes.
    const legacyNull = await resolveVenueLocationSource('v1', {
      venue: consumer({
        sharedLocationVenueId: 'v2',
        sharedLocationVenue: { ...SOURCE, sharingScopes: null },
      }),
    })
    expect(legacyNull).toMatchObject({ ok: false, status: 409 })
    if (!legacyNull.ok) expect(legacyNull.error).toContain('NOT SHARING LOCATION')

    const scopeOff = await resolveVenueLocationSource('v1', {
      venue: consumer({
        sharedLocationVenueId: 'v2',
        sharedLocationVenue: { ...SOURCE, sharingScopes: { location: false } },
      }),
    })
    expect(scopeOff).toMatchObject({ ok: false, status: 409 })

    const self = await resolveVenueLocationSource('v1', {
      venue: consumer({
        sharedLocationVenueId: 'v1',
        sharedLocationVenue: { ...SOURCE, id: 'v1' },
      }),
    })
    expect(self).toMatchObject({ ok: false, status: 409 })

    const chain = await resolveVenueLocationSource('v1', {
      venue: consumer({
        sharedLocationVenueId: 'v2',
        sharedLocationVenue: { ...SOURCE, sharedLocationVenueId: 'v3' },
      }),
    })
    expect(chain).toMatchObject({ ok: false, status: 409 })
    if (!chain.ok) expect(chain.error).toContain('SINGLE-HOP')
  })
})
