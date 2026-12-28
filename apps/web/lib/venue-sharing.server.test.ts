import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findMany: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    menuItem: { findMany: vi.fn() },
    menuItemVenue: { findMany: vi.fn(), updateMany: vi.fn() },
    areaVenue: { findMany: vi.fn(), updateMany: vi.fn() },
    staffVenue: { updateMany: vi.fn(), findMany: vi.fn() },
    venueShareEvent: { create: vi.fn(), findMany: vi.fn() },
    weatherCache: { updateMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    notice: { create: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma, Prisma: { DbNull: 'DbNull' } }))

import {
  applyVenueShareAction,
  areaScopeWhereForVenue,
  buildVenueShareSummary,
  liveProductSharesForVenue,
  loadPricedMenuItemsForVenue,
  recordVenueShareEvent,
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
    sharedSwiftPosVenueId: null,
    sharedLocationVenueId: null,
    sharedFtpVenueId: null,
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
  prisma.staffVenue.findMany.mockResolvedValue([])
  prisma.staffVenue.updateMany.mockResolvedValue({ count: 1 })
  prisma.venue.updateMany.mockResolvedValue({ count: 1 })
  prisma.venueShareEvent.create.mockResolvedValue({})
  prisma.venueShareEvent.findMany.mockResolvedValue([])
  prisma.weatherCache.updateMany.mockResolvedValue({ count: 1 })
  prisma.staff.findMany.mockResolvedValue([])
  prisma.notice.create.mockResolvedValue({})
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

describe('liveProductSharesForVenue', () => {
  it('returns the live shared ids + overrides and filters a disabled source', async () => {
    prisma.menuItemVenue.findMany.mockResolvedValue([
      { menuItemId: 'm1', priceOverride: 15, menuItem: { venue: venueRow({ id: 'v2', name: 'TWO' }) } },
      {
        menuItemId: 'm2',
        priceOverride: null,
        menuItem: { venue: venueRow({ id: 'v3', name: 'THREE', sharingEnabled: false }) },
      },
    ])

    const { live, overrides } = await liveProductSharesForVenue('v1', ['m1', 'm2'])
    expect([...live]).toEqual(['m1'])
    expect(overrides.get('m1')).toBe(15)
    expect(overrides.has('m2')).toBe(false)
    // Source soft-delete AND disabled products fail closed on read (#319).
    expect(prisma.menuItemVenue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: 'v1',
          deletedAt: null,
          isActive: true,
          menuItem: { deletedAt: null, isActive: true },
        }),
      }),
    )
  })

  it('short-circuits with no ids', async () => {
    const result = await liveProductSharesForVenue('v1', [])
    expect(result.live.size).toBe(0)
    expect(result.overrides.size).toBe(0)
    expect(prisma.menuItemVenue.findMany).not.toHaveBeenCalled()
  })
})

describe('buildVenueShareSummary', () => {
  it('reports SCOPE_OFF, MUTED and SOURCE_DISABLED from live rows (#322)', async () => {
    prisma.venue.findFirst.mockResolvedValue(
      venueRow({ id: 'v1', name: 'ONE', sharingScopes: { products: false } }),
    )
    prisma.venue.findMany.mockResolvedValue([
      venueRow({ id: 'v2', name: 'TWO' }),
      venueRow({ id: 'v3', name: 'THREE', sharingEnabled: false }),
      venueRow({ id: 'v4', name: 'FOUR' }),
    ])
    prisma.menuItemVenue.findMany
      .mockResolvedValueOnce([{ venueId: 'v2', isActive: true }])
      .mockResolvedValueOnce([{ isActive: false, menuItem: { venueId: 'v3' } }])
    prisma.areaVenue.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ isActive: false, area: { venueId: 'v4' } }])

    const summary = await buildVenueShareSummary('v1')
    expect(summary.outgoing.find((r) => r.scope === 'PRODUCTS')).toMatchObject({
      venueId: 'v2',
      status: 'SCOPE_OFF',
      itemCount: 1,
    })
    expect(summary.incoming.find((r) => r.scope === 'PRODUCTS')).toMatchObject({
      venueId: 'v3',
      status: 'SOURCE_DISABLED',
      itemCount: 1,
      activeCount: 0,
    })
    expect(summary.incoming.find((r) => r.scope === 'ROOMS')).toMatchObject({
      venueId: 'v4',
      status: 'MUTED',
      activeCount: 0,
    })
  })

  it('reports SWIFTPOS and LOCATION outgoing/incoming rows (#423)', async () => {
    prisma.venue.findFirst.mockResolvedValue(
      venueRow({
        id: 'v1',
        name: 'ONE',
        sharedSwiftPosVenueId: 'v3',
        sharedLocationVenueId: 'v4',
      }),
    )
    prisma.venue.findMany.mockImplementation(
      async ({ where }: { where?: Record<string, unknown> }) => {
        if (where?.sharedSwiftPosVenueId === 'v1') return [{ id: 'v2' }]
        if (where?.sharedLocationVenueId === 'v1') return [{ id: 'v2' }]
        if (where?.id && typeof where.id === 'object' && 'in' in where.id) {
          return [
            venueRow({ id: 'v2', name: 'TWO' }),
            venueRow({ id: 'v3', name: 'THREE' }),
            venueRow({ id: 'v4', name: 'FOUR' }),
          ]
        }
        return []
      },
    )
    // venue.findFirst is also used by loadSharingVenue/involved queries? Here
    // only the summary load uses findFirst; link queries use findMany.
    const summary = await buildVenueShareSummary('v1')
    expect(summary.outgoing.find((r) => r.scope === 'SWIFTPOS')).toMatchObject({
      venueId: 'v2',
      itemCount: 1,
      activeCount: 1,
    })
    expect(summary.outgoing.find((r) => r.scope === 'LOCATION')).toMatchObject({
      venueId: 'v2',
      itemCount: 1,
    })
    expect(summary.incoming.find((r) => r.scope === 'SWIFTPOS')).toMatchObject({
      venueId: 'v3',
      venueName: 'THREE',
      itemCount: 1,
    })
    expect(summary.incoming.find((r) => r.scope === 'LOCATION')).toMatchObject({
      venueId: 'v4',
      venueName: 'FOUR',
      itemCount: 1,
    })
  })

  it('reports FTP outgoing and incoming single-link rows (#424)', async () => {
    prisma.venue.findFirst.mockResolvedValue(
      venueRow({
        id: 'v1',
        name: 'ONE',
        sharedFtpVenueId: 'v3',
        sharingScopes: { ftp: true },
      }),
    )
    prisma.venue.findMany.mockImplementation(
      async ({ where }: { where?: Record<string, unknown> }) => {
        if (where?.sharedFtpVenueId === 'v1') return [{ id: 'v2' }]
        if (where?.id && typeof where.id === 'object' && 'in' in where.id) {
          return [
            venueRow({ id: 'v2', name: 'TWO' }),
            venueRow({ id: 'v3', name: 'THREE', sharingScopes: { ftp: true } }),
          ]
        }
        return []
      },
    )

    const summary = await buildVenueShareSummary('v1')
    expect(summary.outgoing.find((r) => r.scope === 'FTP')).toMatchObject({
      venueId: 'v2',
      venueName: 'TWO',
      itemCount: 1,
      activeCount: 1,
      status: 'ACTIVE',
    })
    expect(summary.incoming.find((r) => r.scope === 'FTP')).toMatchObject({
      venueId: 'v3',
      venueName: 'THREE',
      itemCount: 1,
      activeCount: 1,
      status: 'ACTIVE',
    })
    // New scopes sort after the legacy five + SwiftPOS/LOCATION.
    const scopes = summary.outgoing.map((r) => r.scope)
    expect(scopes.indexOf('FTP')).toBeGreaterThan(scopes.indexOf('LOCATION'))
  })

  it('includes recent incoming cross-venue GRANT events from their own query (#455)', async () => {
    prisma.venue.findMany.mockResolvedValue([venueRow({ id: 'v2', name: 'TWO' })])
    prisma.venueShareEvent.findMany.mockImplementation(
      async ({ where }: { where?: Record<string, unknown> }) => {
        if (where?.targetVenueId === 'v1') {
          return [
            {
              id: 'e2',
              sourceVenueId: 'v2',
              targetVenueId: 'v1',
              scope: 'PRODUCTS',
              action: 'GRANT',
              itemCount: 3,
              actorName: 'ADMIN',
              createdAt: new Date('2026-12-10T12:00:00.000Z'),
              sourceVenue: { name: 'TWO' },
            },
            {
              id: 'e1',
              sourceVenueId: 'v2',
              targetVenueId: 'v1',
              scope: 'PRODUCTS',
              action: 'GRANT',
              itemCount: 1,
              actorName: null,
              createdAt: new Date('2026-12-09T12:00:00.000Z'),
              sourceVenue: { name: 'TWO' },
            },
          ]
        }
        return [
          {
            id: 'a1',
            scope: 'PRODUCTS',
            action: 'MUTE',
            sourceVenueId: 'v2',
            targetVenueId: 'v1',
            itemCount: 1,
            reason: null,
            actorName: 'ADMIN',
            createdAt: new Date('2026-12-11T12:00:00.000Z'),
            sourceVenue: { name: 'TWO' },
            targetVenue: { name: 'ONE' },
          },
        ]
      },
    )

    const summary = await buildVenueShareSummary('v1')
    expect(summary.incomingGrants).toEqual([
      {
        id: 'e2',
        sourceVenueId: 'v2',
        sourceVenueName: 'TWO',
        scope: 'PRODUCTS',
        itemCount: 3,
        actorName: 'ADMIN',
        createdAt: '2026-12-10T12:00:00.000Z',
      },
      {
        id: 'e1',
        sourceVenueId: 'v2',
        sourceVenueName: 'TWO',
        scope: 'PRODUCTS',
        itemCount: 1,
        actorName: null,
        createdAt: '2026-12-09T12:00:00.000Z',
      },
    ])
    expect(summary.audit).toHaveLength(1)
    expect(prisma.venueShareEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          targetVenueId: 'v1',
          sourceVenueId: { not: 'v1' },
          action: 'GRANT',
          scope: { in: expect.arrayContaining(['STAFF', 'PRODUCTS', 'ROOMS', 'WOO', 'FTP']) },
        },
        orderBy: { createdAt: 'desc' },
        take: 10,
        include: { sourceVenue: { select: { name: true } } },
      }),
    )
  })

  it('reports deleted and inactive sources as SOURCE_DELETED / SOURCE_INACTIVE', async () => {
    prisma.venue.findFirst.mockResolvedValue(venueRow({ id: 'v1', name: 'ONE' }))
    prisma.venue.findMany.mockResolvedValue([
      venueRow({ id: 'v2', name: 'TWO', deletedAt: new Date() }),
      venueRow({ id: 'v3', name: 'THREE', isActive: false }),
    ])
    prisma.menuItemVenue.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ isActive: true, menuItem: { venueId: 'v2' } }])
    prisma.areaVenue.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ isActive: true, area: { venueId: 'v3' } }])

    const summary = await buildVenueShareSummary('v1')
    expect(summary.incoming.find((r) => r.scope === 'PRODUCTS')?.status).toBe('SOURCE_DELETED')
    expect(summary.incoming.find((r) => r.scope === 'ROOMS')?.status).toBe('SOURCE_INACTIVE')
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

  it('narrows a PRODUCTS revoke to the named products (#351)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      otherVenueId: 'v2',
      action: 'REVOKE',
      menuItemIds: ['m1'],
    })
    expect(result).toMatchObject({ ok: true, itemCount: 2 })
    expect(prisma.menuItemVenue.updateMany).toHaveBeenCalledWith({
      where: {
        venueId: 'v2',
        deletedAt: null,
        menuItem: { venueId: 'v1', deletedAt: null },
        menuItemId: { in: ['m1'] },
      },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ scope: 'PRODUCTS', action: 'REVOKE', itemCount: 2 }),
    })
  })

  it('keeps the whole-scope revoke when no products are named (#351)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    const where = prisma.menuItemVenue.updateMany.mock.calls[0][0].where
    expect(where).not.toHaveProperty('menuItemId')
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

  it('repeats a revoke idempotently without a second audit row', async () => {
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
    expect(result).toMatchObject({ ok: true, itemCount: 0 })
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
  })

  it('refuses to MUTE an outgoing share (outgoing actions are REVOKE only)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      otherVenueId: 'v2',
      action: 'MUTE',
    })
    expect(result).toMatchObject({ ok: false, status: 422 })
    expect(prisma.menuItemVenue.updateMany).not.toHaveBeenCalled()
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
  })

  it('refuses to MUTE an incoming STAFF share (it is removed, not muted)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'STAFF',
      otherVenueId: 'v2',
      action: 'MUTE',
    })
    expect(result).toMatchObject({ ok: false, status: 422 })
  })

  it('refuses when the ACTING venue is not one the session can access', async () => {
    const manager = { user: { role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
    const result = await applyVenueShareAction({
      session: manager,
      venueId: 'v3',
      direction: 'OUTGOING',
      scope: 'STAFF',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: false, status: 403 })
    expect(prisma.staffVenue.updateMany).not.toHaveBeenCalled()
    expect(prisma.venueShareEvent.create).not.toHaveBeenCalled()
  })

  it('lets a source-only manager revoke towards a target they cannot see (#350)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const manager = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
    const result = await applyVenueShareAction({
      session: manager,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'STAFF',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: true, itemCount: 1 })
    expect(prisma.staffVenue.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        venueId: 'v2',
        deletedAt: null,
        staff: { venueId: 'v1', deletedAt: null, workProfile: 'OPERATIONAL' },
      }),
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v1',
        targetVenueId: 'v2',
        scope: 'STAFF',
        action: 'REVOKE',
      }),
    })
  })

  it('scopes a STAFF share revoke to OPERATIONAL staff so ADMIN_ONLY links survive (#421)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'STAFF',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: true, itemCount: 1 })
    expect(prisma.staffVenue.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          staff: { venueId: 'v1', deletedAt: null, workProfile: 'OPERATIONAL' },
        }),
      }),
    )
  })

  it('counts only OPERATIONAL staff in the sharing summary (#421)', async () => {
    prisma.venue.findFirst.mockResolvedValue(venueRow({ id: 'v1', name: 'ONE' }))
    prisma.venue.findMany.mockResolvedValue([venueRow({ id: 'v2', name: 'TWO' })])
    prisma.staffVenue.findMany.mockResolvedValue([])
    await buildVenueShareSummary('v1')
    // Calls 0 and 1 in the Promise.all are outStaff and inStaff.
    expect(prisma.staffVenue.findMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          staff: expect.objectContaining({ workProfile: 'OPERATIONAL' }),
        }),
      }),
    )
    expect(prisma.staffVenue.findMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          staff: expect.objectContaining({ workProfile: 'OPERATIONAL' }),
        }),
      }),
    )
  })

  it('lets a receiver-only manager mute an incoming product share (#350)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const manager = { user: { id: 'm2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }
    const result = await applyVenueShareAction({
      session: manager,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'PRODUCTS',
      otherVenueId: 'v2',
      action: 'MUTE',
    })
    expect(result).toMatchObject({ ok: true, itemCount: 2 })
    expect(prisma.menuItemVenue.updateMany).toHaveBeenCalledWith({
      where: expect.objectContaining({
        venueId: 'v1',
        deletedAt: null,
        menuItem: { venueId: 'v2', deletedAt: null },
      }),
      data: { isActive: false },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v2',
        targetVenueId: 'v1',
        scope: 'PRODUCTS',
        action: 'MUTE',
      }),
    })
  })

  it('lets a receiver-only manager detach an incoming STAFF and WOO share (#350)', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1', sharedWooVenueId: 'v2' }),
      v2: venueRow({ id: 'v2' }),
    })
    const manager = { user: { id: 'm2', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] } }

    const staff = await applyVenueShareAction({
      session: manager,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'STAFF',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(staff).toMatchObject({ ok: true, itemCount: 1 })

    const woo = await applyVenueShareAction({
      session: manager,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'WOO',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(woo).toMatchObject({ ok: true, itemCount: 1 })
    expect(prisma.venue.updateMany).toHaveBeenCalledWith({
      where: { id: 'v1', sharedWooVenueId: 'v2' },
      data: { sharedWooVenueId: null },
    })
  })

  it('detaches an incoming SWIFTPOS share and clears the receiver pointer (#423)', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1', sharedSwiftPosVenueId: 'v2' }),
      v2: venueRow({ id: 'v2' }),
    })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'SWIFTPOS',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: true, action: 'REVOKE', scope: 'SWIFTPOS', itemCount: 1 })
    expect(prisma.venue.updateMany).toHaveBeenCalledWith({
      where: { id: 'v1', sharedSwiftPosVenueId: 'v2' },
      data: {
        sharedSwiftPosVenueId: null,
        swiftPosLastCheckAt: null,
        swiftPosLastCheckOk: null,
        swiftPosLastCheck: 'DbNull',
      },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v2',
        targetVenueId: 'v1',
        scope: 'SWIFTPOS',
        action: 'REVOKE',
      }),
    })
  })

  it('refuses to MUTE an incoming SWIFTPOS share — it is detached, not muted (#423)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'SWIFTPOS',
      otherVenueId: 'v2',
      action: 'MUTE',
    })
    expect(result).toMatchObject({ ok: false, status: 422 })
  })

  it('revokes a LOCATION share, clears the pointer and invalidates the cached forecast (#423)', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1' }),
      v2: venueRow({ id: 'v2', sharedLocationVenueId: 'v1' }),
    })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'LOCATION',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: true, scope: 'LOCATION', itemCount: 1 })
    expect(prisma.venue.updateMany).toHaveBeenCalledWith({
      where: { id: 'v2', sharedLocationVenueId: 'v1' },
      data: { sharedLocationVenueId: null, weatherLastFetchedAt: null },
    })
    expect(prisma.weatherCache.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v2', deletedAt: null },
      data: { deletedAt: expect.any(Date) },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v1',
        targetVenueId: 'v2',
        scope: 'LOCATION',
        action: 'REVOKE',
      }),
    })
  })

  it('detaches an incoming FTP share and clears only the pointer (#424)', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1', sharedFtpVenueId: 'v2' }),
      v2: venueRow({ id: 'v2' }),
    })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'FTP',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: true, action: 'REVOKE', scope: 'FTP', itemCount: 1 })
    expect(prisma.venue.updateMany).toHaveBeenCalledWith({
      where: { id: 'v1', sharedFtpVenueId: 'v2' },
      data: { sharedFtpVenueId: null },
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        sourceVenueId: 'v2',
        targetVenueId: 'v1',
        scope: 'FTP',
        action: 'REVOKE',
      }),
    })
  })

  it('revokes an outgoing FTP share and clears the receiver pointer (no legacy row deletes) (#424)', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1' }),
      v2: venueRow({ id: 'v2', sharedFtpVenueId: 'v1' }),
    })
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'FTP',
      otherVenueId: 'v2',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: true, scope: 'FTP', itemCount: 1 })
    expect(prisma.venue.updateMany).toHaveBeenCalledWith({
      where: { id: 'v2', sharedFtpVenueId: 'v1' },
      data: { sharedFtpVenueId: null },
    })
    // No FTP row tables are touched by a revoke/detach.
    expect((prisma as unknown as Record<string, unknown>).ftpSettings).toBeUndefined()
  })

  it('refuses to MUTE/UNMUTE an incoming FTP share (#424)', async () => {
    venueFindById({ v1: venueRow({ id: 'v1' }), v2: venueRow({ id: 'v2' }) })
    for (const action of ['MUTE', 'UNMUTE'] as const) {
      const result = await applyVenueShareAction({
        session,
        venueId: 'v1',
        direction: 'INCOMING',
        scope: 'FTP',
        otherVenueId: 'v2',
        action,
      })
      expect(result).toMatchObject({ ok: false, status: 422 })
    }
  })

  it('allows a revoke towards an INACTIVE target (revoke is cleanup) (#350)', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1' }),
      v2: venueRow({ id: 'v2', isActive: false }),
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
  })

  it('404s an unknown or soft-deleted other venue', async () => {
    venueFindById({
      v1: venueRow({ id: 'v1' }),
      v3: venueRow({ id: 'v3', deletedAt: new Date() }),
    })
    const unknown = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      otherVenueId: 'missing',
      action: 'REVOKE',
    })
    expect(unknown).toMatchObject({ ok: false, status: 404 })

    const deleted = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'INCOMING',
      scope: 'PRODUCTS',
      otherVenueId: 'v3',
      action: 'MUTE',
    })
    expect(deleted).toMatchObject({ ok: false, status: 404 })
    expect(prisma.menuItemVenue.updateMany).not.toHaveBeenCalled()
  })

  it('422s when the other venue is the acting venue', async () => {
    const result = await applyVenueShareAction({
      session,
      venueId: 'v1',
      direction: 'OUTGOING',
      scope: 'PRODUCTS',
      otherVenueId: 'v1',
      action: 'REVOKE',
    })
    expect(result).toMatchObject({ ok: false, status: 422 })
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

describe('recordVenueShareEvent grant notices (#455)', () => {
  const actor = {
    user: { id: 'u1', name: 'ADMIN', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  }

  it('creates a recipient-only INFO notice on the target venue for a cross-venue GRANT', async () => {
    prisma.venue.findFirst.mockResolvedValue(venueRow({ id: 'v2', name: 'TWO' }))
    prisma.staff.findMany.mockResolvedValue([{ id: 'a1' }, { id: 'a2' }, { id: 'u1' }])

    await recordVenueShareEvent({
      sourceVenueId: 'v2',
      targetVenueId: 'v1',
      scope: 'PRODUCTS',
      action: 'GRANT',
      itemCount: 3,
      session: actor,
    })

    expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(1)
    expect(prisma.staff.findMany).toHaveBeenCalledTimes(1)
    const staffWhere = prisma.staff.findMany.mock.calls[0][0].where
    expect(staffWhere).toMatchObject({
      venueId: 'v1',
      deletedAt: null,
      isActive: true,
    })
    expect(staffWhere.accessRoles).toEqual({
      some: {
        deletedAt: null,
        venueId: 'v1',
        role: {
          deletedAt: null,
          isActive: true,
          permissions: { some: { permissionKey: 'settings.sharing.manage' } },
        },
      },
    })
    expect(staffWhere.OR).toBeUndefined()
    expect(staffWhere.restricted).toBeUndefined()
    expect(prisma.notice.create).toHaveBeenCalledTimes(1)
    expect(prisma.notice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        venueId: 'v1',
        departmentId: null,
        title: 'TWO SHARED 3 PRODUCTS WITH YOU',
        priority: 'INFO',
        pinned: false,
        requiresAck: false,
        createdById: 'u1',
        recipients: { create: [{ staffId: 'a1' }, { staffId: 'a2' }] },
      }),
    })
  })

  it('does not notify on REVOKE, MUTE, UNMUTE, self-scoped or MASTER events', async () => {
    prisma.staff.findMany.mockResolvedValue([{ id: 'a1' }])
    const cases = [
      { sourceVenueId: 'v2', targetVenueId: 'v1', scope: 'PRODUCTS' as const, action: 'REVOKE' as const },
      { sourceVenueId: 'v2', targetVenueId: 'v1', scope: 'PRODUCTS' as const, action: 'MUTE' as const },
      { sourceVenueId: 'v2', targetVenueId: 'v1', scope: 'PRODUCTS' as const, action: 'UNMUTE' as const },
      { sourceVenueId: 'v2', targetVenueId: 'v1', scope: 'PRODUCTS' as const, action: 'SCOPE' as const },
      { sourceVenueId: 'v1', targetVenueId: 'v1', scope: 'PRODUCTS' as const, action: 'GRANT' as const },
      { sourceVenueId: 'v1', targetVenueId: 'v1', scope: 'MASTER' as const, action: 'GRANT' as const },
      { sourceVenueId: 'v2', targetVenueId: 'v1', scope: 'MASTER' as const, action: 'GRANT' as const },
    ]
    for (const c of cases) {
      await recordVenueShareEvent({ ...c, itemCount: 1, session: actor })
    }
    expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(cases.length)
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('skips the notice when there are no eligible recipients or only the actor', async () => {
    prisma.venue.findFirst.mockResolvedValue(venueRow({ id: 'v2', name: 'TWO' }))
    prisma.staff.findMany.mockResolvedValue([])
    await recordVenueShareEvent({
      sourceVenueId: 'v2',
      targetVenueId: 'v1',
      scope: 'ROOMS',
      action: 'GRANT',
      itemCount: 2,
      session: actor,
    })
    expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(1)
    expect(prisma.notice.create).not.toHaveBeenCalled()

    prisma.staff.findMany.mockResolvedValue([{ id: 'u1' }])
    await recordVenueShareEvent({
      sourceVenueId: 'v2',
      targetVenueId: 'v1',
      scope: 'ROOMS',
      action: 'GRANT',
      itemCount: 2,
      session: actor,
    })
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('swallows notice failures so the share write still succeeds', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      prisma.venue.findFirst.mockResolvedValue(venueRow({ id: 'v2', name: 'TWO' }))
      prisma.staff.findMany.mockResolvedValue([{ id: 'a1' }])
      prisma.notice.create.mockRejectedValueOnce(new Error('notice boom'))
      await expect(
        recordVenueShareEvent({
          sourceVenueId: 'v2',
          targetVenueId: 'v1',
          scope: 'STAFF',
          action: 'GRANT',
          itemCount: 1,
          session: actor,
        }),
      ).resolves.toBeUndefined()

      prisma.staff.findMany.mockRejectedValueOnce(new Error('staff lookup boom'))
      await expect(
        recordVenueShareEvent({
          sourceVenueId: 'v2',
          targetVenueId: 'v1',
          scope: 'STAFF',
          action: 'GRANT',
          itemCount: 1,
          session: actor,
        }),
      ).resolves.toBeUndefined()
      expect(prisma.venueShareEvent.create).toHaveBeenCalledTimes(2)
    } finally {
      spy.mockRestore()
    }
  })
})
