import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
    menuItemVenue: { findMany: vi.fn(), updateMany: vi.fn() },
    areaVenue: { findMany: vi.fn(), updateMany: vi.fn() },
    staffVenue: { updateMany: vi.fn() },
    venueShareEvent: { create: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  applyVenueShareAction,
  areaScopeWhereForVenue,
  loadPricedMenuItemsForVenue,
  resolveSharedIntegrationSource,
  validateProductShareTargets,
} from './venue-sharing.server'

const session = {
  user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] },
}

function venueRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'v1',
    name: 'ONE',
    isActive: true,
    deletedAt: null,
    sharingEnabled: true,
    sharingScopes: null,
    sharedWooVenueId: null,
    sharedIvvyVenueId: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findFirst.mockResolvedValue(venueRow())
  prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }, { id: 'v3' }])
  prisma.menuItem.findMany.mockResolvedValue([])
  prisma.menuItemVenue.findMany.mockResolvedValue([])
  prisma.menuItemVenue.updateMany.mockResolvedValue({ count: 2 })
  prisma.areaVenue.findMany.mockResolvedValue([])
  prisma.areaVenue.updateMany.mockResolvedValue({ count: 1 })
  prisma.staffVenue.updateMany.mockResolvedValue({ count: 1 })
  prisma.venue.updateMany.mockResolvedValue({ count: 1 })
  prisma.venueShareEvent.create.mockResolvedValue({})
})

describe('validateProductShareTargets', () => {
  it('collapses duplicates, drops the source and accepts accessible live targets', async () => {
    await expect(
      validateProductShareTargets({
        session,
        sourceVenueId: 'v1',
        targetVenueIds: [' v2 ', 'v2', 'v1', 'v3'],
      }),
    ).resolves.toEqual({ ok: true, targetIds: ['v2', 'v3'] })
  })

  it('refuses a target the session cannot access', async () => {
    const manager = { user: { role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
    await expect(
      validateProductShareTargets({ session: manager, sourceVenueId: 'v1', targetVenueIds: ['v2'] }),
    ).resolves.toEqual({ ok: false, status: 403, error: 'VENUE NOT AVAILABLE TO THIS SESSION' })
  })

  it('refuses when the source venue has sharing disabled', async () => {
    prisma.venue.findFirst.mockResolvedValue(venueRow({ sharingEnabled: false }))
    await expect(
      validateProductShareTargets({ session, sourceVenueId: 'v1', targetVenueIds: ['v2'] }),
    ).resolves.toEqual({
      ok: false,
      status: 422,
      error: 'VENUE SHARING IS DISABLED FOR ONE — ENABLE IT IN SETTINGS → SHARING',
    })
  })

  it('refuses when the PRODUCTS scope is off', async () => {
    prisma.venue.findFirst.mockResolvedValue(venueRow({ sharingScopes: { products: false } }))
    await expect(
      validateProductShareTargets({ session, sourceVenueId: 'v1', targetVenueIds: ['v2'] }),
    ).resolves.toEqual({
      ok: false,
      status: 422,
      error: 'PRODUCTS SHARING IS OFF FOR ONE — ENABLE IT IN SETTINGS → SHARING',
    })
  })

  it('refuses unknown/inactive targets', async () => {
    prisma.venue.findMany.mockResolvedValue([{ id: 'v2' }])
    await expect(
      validateProductShareTargets({ session, sourceVenueId: 'v1', targetVenueIds: ['v2', 'v3'] }),
    ).resolves.toEqual({
      ok: false,
      status: 422,
      error: 'ONE OR MORE VENUES ARE UNKNOWN OR INACTIVE',
    })
  })
})

describe('loadPricedMenuItemsForVenue', () => {
  it('merges own + shared products and applies the override (#320)', async () => {
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'own', name: 'OWN', price: 10, pricingMode: null, servesMin: null, servesMax: null, minQty: null, leadTimeDays: null },
    ])
    prisma.menuItemVenue.findMany.mockResolvedValue([
      {
        priceOverride: 15,
        menuItem: {
          id: 'shared',
          name: 'SHARED',
          price: 12,
          pricingMode: null,
          servesMin: null,
          servesMax: null,
          minQty: null,
          leadTimeDays: null,
          venue: venueRow({ id: 'v2', name: 'TWO' }),
        },
      },
      {
        priceOverride: null,
        menuItem: {
          id: 'disabled',
          name: 'DISABLED',
          price: 9,
          pricingMode: null,
          servesMin: null,
          servesMax: null,
          minQty: null,
          leadTimeDays: null,
          venue: venueRow({ id: 'v3', name: 'THREE', sharingEnabled: false }),
        },
      },
    ])

    const items = await loadPricedMenuItemsForVenue('v1')
    expect(items.map((i) => [i.id, i.price])).toEqual([
      ['own', 10],
      ['shared', 15],
    ])
  })
})

describe('areaScopeWhereForVenue', () => {
  it('only includes rooms from sources whose ROOMS scope is live', async () => {
    prisma.areaVenue.findMany.mockResolvedValue([
      { area: { venueId: 'v2' } },
      { area: { venueId: 'v2' } },
      { area: { venueId: 'v3' } },
    ])
    prisma.venue.findMany.mockResolvedValue([
      venueRow({ id: 'v2', name: 'TWO', sharingScopes: { rooms: true } }),
      venueRow({ id: 'v3', name: 'THREE', sharingScopes: { rooms: false } }),
    ])

    const where = await areaScopeWhereForVenue('v1')
    expect(where.OR).toEqual([
      { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
      {
        venueId: { in: ['v2'] },
        venue: { deletedAt: null, isActive: true, sharingEnabled: true },
        venueLinks: { some: { venueId: { in: ['v1'] }, deletedAt: null, isActive: true } },
      },
    ])
  })
})

describe('applyVenueShareAction', () => {
  function venueFindById(rows: Record<string, Record<string, unknown>>) {
    prisma.venue.findFirst.mockImplementation(async ({ where }: { where: { id: string } }) =>
      rows[where.id] ?? null,
    )
  }

  it('soft-revokes every live product share and audits it even when sharing is now off', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1', name: 'ONE', sharingEnabled: false }),
      v2: venueRow({ id: 'v2', name: 'TWO' }),
    })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: true, itemCount: 2 })
    expect(prisma.menuItemVenue.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v2' }),
        data: expect.objectContaining({ deletedAt: expect.any(Date), isActive: false }),
      }),
    )
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v1',
        targetVenueId: 'v2',
        scope: 'PRODUCTS',
        action: 'REVOKE',
        itemCount: 2,
      }),
    })
  })

  it('mutes an incoming room share without deleting the owner link', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'ROOMS',
      otherVenueId: 'v2',
      action: 'MUTE',
    })
    expect(result.ok).toBe(true)
    expect(prisma.areaVenue.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1', isOwner: false }),
        data: { isActive: false },
      }),
    )
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ scope: 'ROOMS', action: 'MUTE', sourceVenueId: 'v2', targetVenueId: 'v1' }),
    })
  })

  it('refuses to revoke when there is no live share', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    prisma.menuItemVenue.updateMany.mockResolvedValue({ count: 0 })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: false, status: 409 })
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
  })

  it('refuses a venue the session cannot access', async () => {
    const manager = { user: { role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
    const result = await applyVenueShareAction({
      session: manager,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'STAFF',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: false, status: 403 })
  })
}) 

describe('resolveSharedIntegrationSource', () => {
  it('follows the link while the source shares the scope', async () => {
    prisma.venue.findFirst
      .mockResolvedValueOnce(venueRow({ id: 'v2', sharedWooVenueId: 'v1' }))
      .mockResolvedValueOnce(venueRow({ id: 'v1' }))
    const resolved = await resolveSharedIntegrationSource({
      consumerVenueId: 'v2',
      field: 'sharedWooVenueId',
      scope: 'WOO',
    })
    expect(resolved.sourceVenueId).toBe('v1')
    expect(resolved.shared).toBe(true)
  })

  it('fails closed when the source disabled the scope', async () => {
    prisma.venue.findFirst
      .mockResolvedValueOnce(venueRow({ id: 'v2', sharedWooVenueId: 'v1' }))
      .mockResolvedValueOnce(venueRow({ id: 'v1', sharingScopes: { woo: false } }))
    const resolved = await resolveSharedIntegrationSource({
      consumerVenueId: 'v2',
      field: 'sharedWooVenueId',
      scope: 'WOO',
    })
    expect(resolved.sourceVenueId).toBeNull()
    expect(resolved.shared).toBe(false)
  })
})
