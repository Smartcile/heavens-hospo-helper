import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, areaScopeWhereForVenue } = vi.hoisted(() => ({
  prisma: {
    floorPlan: { findFirst: vi.fn() },
    floorPlanSetup: { findFirst: vi.fn() },
    setupItem: { count: vi.fn() },
  },
  areaScopeWhereForVenue: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/venue-sharing.server', () => ({ areaScopeWhereForVenue }))

import {
  findAccessiblePlan,
  findAccessiblePlanSetup,
  findSetupForVenue,
  floorPlanSetupWhereForVenue,
  setupItemsUsableByVenue,
} from './floorplan-scope.server'

const AREA_SCOPE = {
  OR: [
    { venueId: { in: ['v1'] }, venue: { deletedAt: null, isActive: true } },
    {
      venueId: { in: ['v2'] },
      venue: { deletedAt: null, isActive: true, sharingEnabled: true },
      venueLinks: { some: { venueId: { in: ['v1'] }, deletedAt: null, isActive: true } },
    },
  ],
}

const SETUP = {
  id: 's1',
  name: 'WEDDING',
  areaId: 'a1',
  floorPlanId: 'p1',
  floorPlan: { slug: 'main', name: 'MAIN' },
}

beforeEach(() => {
  vi.clearAllMocks()
  areaScopeWhereForVenue.mockResolvedValue(AREA_SCOPE)
  prisma.floorPlan.findFirst.mockResolvedValue({ id: 'p1', venueId: 'v1' })
  prisma.floorPlanSetup.findFirst.mockResolvedValue(SETUP)
  prisma.setupItem.count.mockResolvedValue(2)
})

describe('floorPlanSetupWhereForVenue (#318)', () => {
  it('accepts the venue’s own plans and layouts on a room shared into it', async () => {
    const where = await floorPlanSetupWhereForVenue('v1')

    expect(areaScopeWhereForVenue).toHaveBeenCalledWith('v1')
    expect(where).toEqual({
      deletedAt: null,
      // A layout on a soft-deleted plan is dead for every venue.
      floorPlan: { deletedAt: null },
      OR: [
        { floorPlan: { venueId: 'v1' } },
        { area: { deletedAt: null, ...AREA_SCOPE } },
      ],
    })
  })

  it('fails closed without a venue', async () => {
    expect(await floorPlanSetupWhereForVenue('')).toEqual({
      deletedAt: null,
      floorPlan: { deletedAt: null },
      OR: [],
    })
    expect(await floorPlanSetupWhereForVenue('   ')).toEqual({
      deletedAt: null,
      floorPlan: { deletedAt: null },
      OR: [],
    })
    expect(areaScopeWhereForVenue).not.toHaveBeenCalled()
  })
})

describe('findSetupForVenue (#318)', () => {
  it('returns the layout when the scoped lookup finds it', async () => {
    await expect(findSetupForVenue('s1', 'v1')).resolves.toEqual(SETUP)
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: {
        id: 's1',
        deletedAt: null,
        floorPlan: { deletedAt: null },
        OR: [
          { floorPlan: { venueId: 'v1' } },
          { area: { deletedAt: null, ...AREA_SCOPE } },
        ],
      },
      select: {
        id: true,
        name: true,
        areaId: true,
        floorPlanId: true,
        floorPlan: { select: { slug: true, name: true } },
      },
    })
  })

  it('reuses a precomputed scope instead of re-resolving the sharing graph', async () => {
    const scope = {
      deletedAt: null,
      floorPlan: { deletedAt: null },
      OR: [{ floorPlan: { venueId: 'v1' } }],
    }

    await findSetupForVenue('s1', 'v1', scope)

    expect(areaScopeWhereForVenue).not.toHaveBeenCalled()
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: { id: 's1', ...scope },
      select: expect.anything(),
    })
  })

  it('returns null for an unknown or foreign layout', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)
    await expect(findSetupForVenue('foreign', 'v1')).resolves.toBeNull()
  })

  it('short-circuits an empty id without querying', async () => {
    await expect(findSetupForVenue('', 'v1')).resolves.toBeNull()
    expect(prisma.floorPlanSetup.findFirst).not.toHaveBeenCalled()
  })
})

describe('setupItemsUsableByVenue (#318)', () => {
  it('accepts an empty selection without querying', async () => {
    await expect(setupItemsUsableByVenue([], 'v1')).resolves.toBe(true)
    expect(prisma.setupItem.count).not.toHaveBeenCalled()
  })

  it('accepts every placement of a layout the venue may use', async () => {
    await expect(setupItemsUsableByVenue(['i1', 'i2'], 'v1')).resolves.toBe(true)
    expect(prisma.setupItem.count).toHaveBeenCalledWith({
      where: {
        id: { in: ['i1', 'i2'] },
        deletedAt: null,
        setup: {
          deletedAt: null,
          floorPlan: { deletedAt: null },
          OR: [
            { floorPlan: { venueId: 'v1' } },
            { area: { deletedAt: null, ...AREA_SCOPE } },
          ],
        },
      },
    })
  })

  it('refuses when any table is missing, deleted or on a foreign layout', async () => {
    prisma.setupItem.count.mockResolvedValue(1)
    await expect(setupItemsUsableByVenue(['i1', 'foreign-table'], 'v1')).resolves.toBe(false)
  })

  it('pins the selection to the chosen layout and reuses a computed scope', async () => {
    const scope = { deletedAt: null, floorPlan: { deletedAt: null }, OR: [] }
    await setupItemsUsableByVenue(['i1'], 'v1', 's1', scope)
    expect(areaScopeWhereForVenue).not.toHaveBeenCalled()
    expect(prisma.setupItem.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ setupId: 's1', setup: scope }),
    })
  })
})

describe('findAccessiblePlan (#318)', () => {
  it('404s a missing or deleted plan', async () => {
    prisma.floorPlan.findFirst.mockResolvedValue(null)
    await expect(findAccessiblePlan('p1', ['v1'])).resolves.toEqual({
      status: 404,
      error: 'Floor plan not found',
    })
  })

  it('403s a plan in a venue the session cannot access', async () => {
    await expect(findAccessiblePlan('p1', ['v2'])).resolves.toEqual({
      status: 403,
      error: 'Forbidden',
    })
  })

  it('returns the plan when its venue is accessible', async () => {
    await expect(findAccessiblePlan('p1', ['v2', 'v1'])).resolves.toEqual({
      plan: { id: 'p1', venueId: 'v1' },
    })
  })
})

describe('findAccessiblePlanSetup (#318)', () => {
  const ROW = { id: 's1', floorPlanId: 'p1', floorPlan: { venueId: 'v1', deletedAt: null } }

  it('404s a setup that is not part of the named plan', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(null)
    await expect(findAccessiblePlanSetup('p-other', 's1', ['v1'])).resolves.toEqual({
      status: 404,
      error: 'Setup not found',
    })
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 's1', floorPlanId: 'p-other', deletedAt: null },
      }),
    )
  })

  it('404s a layout whose plan is soft-deleted', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue({
      ...ROW,
      floorPlan: { venueId: 'v1', deletedAt: new Date() },
    })
    await expect(findAccessiblePlanSetup('p1', 's1', ['v1'])).resolves.toEqual({
      status: 404,
      error: 'Setup not found',
    })
  })

  it('403s a setup whose plan belongs to another venue (shared room geometry)', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(ROW)
    await expect(findAccessiblePlanSetup('p1', 's1', ['v2'])).resolves.toEqual({
      status: 403,
      error: 'Forbidden',
    })
  })

  it('returns the setup for its own venue', async () => {
    prisma.floorPlanSetup.findFirst.mockResolvedValue(ROW)
    await expect(findAccessiblePlanSetup('p1', 's1', ['v2', 'v1'])).resolves.toEqual({
      setup: { id: 's1', floorPlanId: 'p1', venueId: 'v1' },
    })
  })
})
