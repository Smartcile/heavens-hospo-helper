import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, areaScopeWhereForVenue } = vi.hoisted(() => ({
  prisma: {
    floorPlanSetup: { findFirst: vi.fn() },
    setupItem: { count: vi.fn() },
  },
  areaScopeWhereForVenue: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/venue-sharing.server', () => ({ areaScopeWhereForVenue }))

import {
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
  prisma.floorPlanSetup.findFirst.mockResolvedValue(SETUP)
  prisma.setupItem.count.mockResolvedValue(2)
})

describe('floorPlanSetupWhereForVenue (#318)', () => {
  it('accepts the venue’s own plans and layouts on a room shared into it', async () => {
    const where = await floorPlanSetupWhereForVenue('v1')

    expect(areaScopeWhereForVenue).toHaveBeenCalledWith('v1')
    expect(where).toEqual({
      deletedAt: null,
      OR: [
        { floorPlan: { venueId: 'v1', deletedAt: null } },
        { area: { deletedAt: null, ...AREA_SCOPE } },
      ],
    })
  })
})

describe('findSetupForVenue (#318)', () => {
  it('returns the layout when the scoped lookup finds it', async () => {
    await expect(findSetupForVenue('s1', 'v1')).resolves.toEqual(SETUP)
    expect(prisma.floorPlanSetup.findFirst).toHaveBeenCalledWith({
      where: {
        id: 's1',
        deletedAt: null,
        OR: [
          { floorPlan: { venueId: 'v1', deletedAt: null } },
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
          OR: [
            { floorPlan: { venueId: 'v1', deletedAt: null } },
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

  it('pins the selection to the chosen layout', async () => {
    await setupItemsUsableByVenue(['i1'], 'v1', 's1')
    expect(prisma.setupItem.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ setupId: 's1' }),
    })
  })
})
