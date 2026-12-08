import { describe, expect, it, vi } from 'vitest'
import type { PrismaClient } from '@prisma/client'
import {
  createStaffParkingAreaStore,
  defaultStaffAreaName,
  runStaffParkingAreaMigration,
  type StaffParkingAreaMigrationStore,
  type StaffParkingAreaRow,
} from '../../../packages/db/prisma/staff-parking-areas-migration'

interface AreaSeed extends StaffParkingAreaRow {
  venueId: string
  name: string
  isActive: boolean
  sortOrder: number
}

interface PlateSeed {
  id: string
  venueId: string
  areaId: string | null
}

function memoryStore(seed: {
  venues: { venueId: string; staffCarparkName: string | null }[]
  areas: AreaSeed[]
  plates: PlateSeed[]
  requests: PlateSeed[]
}) {
  const areas = seed.areas.map((row) => ({ ...row }))
  const plates = seed.plates.map((row) => ({ ...row }))
  const requests = seed.requests.map((row) => ({ ...row }))
  let seq = areas.length

  const store: StaffParkingAreaMigrationStore = {
    listVenues: async () => seed.venues.map((venue) => ({ ...venue })),
    countUnassigned: async (venueId) => ({
      plates: plates.filter((row) => row.venueId === venueId && !row.areaId).length,
      requests: requests.filter((row) => row.venueId === venueId && !row.areaId).length,
    }),
    findAreaByName: async (venueId, name) =>
      areas.find((row) => row.venueId === venueId && row.name === name) ?? null,
    findFirstLiveArea: async (venueId) =>
      areas
        .filter((row) => row.venueId === venueId && !row.deletedAt)
        .sort((a, b) => a.sortOrder - b.sortOrder)[0] ?? null,
    createArea: async (venueId, name) => {
      seq += 1
      const row: AreaSeed = {
        id: `a${seq}`,
        venueId,
        name,
        isActive: true,
        sortOrder: 0,
        deletedAt: null,
      }
      areas.push(row)
      return row
    },
    reviveArea: async (areaId) => {
      const area = areas.find((row) => row.id === areaId)
      if (area) {
        area.deletedAt = null
        area.isActive = true
      }
    },
    assignUnassigned: async (venueId, areaId) => {
      let plateCount = 0
      let requestCount = 0
      for (const plate of plates) {
        if (plate.venueId === venueId && !plate.areaId) {
          plate.areaId = areaId
          plateCount++
        }
      }
      for (const request of requests) {
        if (request.venueId === venueId && !request.areaId) {
          request.areaId = areaId
          requestCount++
        }
      }
      return { plates: plateCount, requests: requestCount }
    },
  }

  return { store, areas, plates, requests }
}

describe('defaultStaffAreaName', () => {
  it('uppercases and falls back to STAFF CARPARK', () => {
    expect(defaultStaffAreaName(' back lot ')).toBe('BACK LOT')
    expect(defaultStaffAreaName(null)).toBe('STAFF CARPARK')
    expect(defaultStaffAreaName('   ')).toBe('STAFF CARPARK')
  })
})

describe('runStaffParkingAreaMigration', () => {
  it('puts every null plate and request into one default area', async () => {
    const { store, areas, plates, requests } = memoryStore({
      venues: [{ venueId: 'v1', staffCarparkName: 'back lot' }],
      areas: [],
      plates: [
        { id: 'p1', venueId: 'v1', areaId: null },
        { id: 'p2', venueId: 'v1', areaId: null },
      ],
      requests: [{ id: 'r1', venueId: 'v1', areaId: null }],
    })

    const result = await runStaffParkingAreaMigration(store)

    expect(result).toMatchObject({
      venuesProcessed: 1,
      areasCreated: 1,
      platesAssigned: 2,
      requestsAssigned: 1,
    })
    expect(areas).toHaveLength(1)
    expect(areas[0].name).toBe('BACK LOT')
    expect(plates.every((row) => row.areaId === areas[0].id)).toBe(true)
    expect(requests[0].areaId).toBe(areas[0].id)
  })

  it('is idempotent on a second boot', async () => {
    const { store, areas, plates } = memoryStore({
      venues: [{ venueId: 'v1', staffCarparkName: null }],
      areas: [],
      plates: [{ id: 'p1', venueId: 'v1', areaId: null }],
      requests: [],
    })

    await runStaffParkingAreaMigration(store)
    const second = await runStaffParkingAreaMigration(store)

    expect(second).toMatchObject({
      venuesProcessed: 0,
      areasCreated: 0,
      platesAssigned: 0,
    })
    expect(areas).toHaveLength(1)
    expect(areas[0].name).toBe('STAFF CARPARK')
    expect(plates[0].areaId).toBe(areas[0].id)
  })

  it('never resets a plate a manager moved', async () => {
    const { store, areas, plates } = memoryStore({
      venues: [{ venueId: 'v1', staffCarparkName: null }],
      areas: [
        {
          id: 'a9',
          venueId: 'v1',
          name: 'BACK LOT',
          isActive: true,
          sortOrder: 5,
          deletedAt: null,
        },
      ],
      plates: [
        { id: 'p1', venueId: 'v1', areaId: null },
        { id: 'p2', venueId: 'v1', areaId: 'a9' },
      ],
      requests: [],
    })

    await runStaffParkingAreaMigration(store)

    // p1 fills the existing area (default name was renamed), p2 keeps its home.
    expect(plates.find((row) => row.id === 'p1')?.areaId).toBe('a9')
    expect(plates.find((row) => row.id === 'p2')?.areaId).toBe('a9')
    expect(areas).toHaveLength(1)
  })

  it('does not create a second default after the area was renamed', async () => {
    const { store, areas } = memoryStore({
      venues: [{ venueId: 'v1', staffCarparkName: null }],
      areas: [],
      plates: [{ id: 'p1', venueId: 'v1', areaId: null }],
      requests: [],
    })

    await runStaffParkingAreaMigration(store)
    areas[0].name = 'BACK LOT'

    const second = await runStaffParkingAreaMigration(store)

    expect(second.areasCreated).toBe(0)
    expect(areas).toHaveLength(1)
    expect(areas[0].name).toBe('BACK LOT')
  })

  it('still uses the renamed area when a new null row appears', async () => {
    const { store, areas, plates } = memoryStore({
      venues: [{ venueId: 'v1', staffCarparkName: null }],
      areas: [],
      plates: [{ id: 'p1', venueId: 'v1', areaId: null }],
      requests: [],
    })

    await runStaffParkingAreaMigration(store)
    areas[0].name = 'BACK LOT'
    plates.push({ id: 'p2', venueId: 'v1', areaId: null })

    const second = await runStaffParkingAreaMigration(store)

    expect(second.areasCreated).toBe(0)
    expect(second.platesAssigned).toBe(1)
    expect(areas).toHaveLength(1)
    expect(plates.find((row) => row.id === 'p2')?.areaId).toBe(areas[0].id)
  })

  it('revives a soft-deleted area by name instead of duplicating it', async () => {
    const { store, areas, plates } = memoryStore({
      venues: [{ venueId: 'v1', staffCarparkName: null }],
      areas: [
        {
          id: 'a1',
          venueId: 'v1',
          name: 'STAFF CARPARK',
          isActive: false,
          sortOrder: 0,
          deletedAt: '2026-11-01T00:00:00.000Z',
        },
      ],
      plates: [{ id: 'p1', venueId: 'v1', areaId: null }],
      requests: [],
    })

    const result = await runStaffParkingAreaMigration(store)

    expect(result).toMatchObject({ areasCreated: 0, areasRevived: 1, platesAssigned: 1 })
    expect(areas).toHaveLength(1)
    expect(areas[0].deletedAt).toBeNull()
    expect(areas[0].isActive).toBe(true)
    expect(plates[0].areaId).toBe('a1')
  })

  it('skips venues with no staff parking data', async () => {
    const { store, areas } = memoryStore({
      venues: [{ venueId: 'v1', staffCarparkName: 'STAFF CARPARK' }],
      areas: [],
      plates: [],
      requests: [],
    })

    const result = await runStaffParkingAreaMigration(store)

    expect(result).toMatchObject({ venuesProcessed: 0, areasCreated: 0 })
    expect(areas).toHaveLength(0)
  })
})

// The runner store is what the boot script actually calls. These tests use a
// small Prisma-shaped fake so the "only null rows are updated" guarantee is
// exercised against real query args, not just the planner interface.
function fakePrisma(seed: {
  venues?: { id: string; staffCarparkName: string | null }[]
  areas?: AreaSeed[]
  plates?: PlateSeed[]
  requests?: PlateSeed[]
}) {
  const venues = seed.venues ?? []
  const areas = (seed.areas ?? []).map((row) => ({ ...row }))
  const plates = (seed.plates ?? []).map((row) => ({ ...row }))
  const requests = (seed.requests ?? []).map((row) => ({ ...row }))
  let seq = areas.length

  const prisma = {
    venue: {
      findMany: vi.fn(async () =>
        venues.map((venue) => ({
          id: venue.id,
          ftpSettings: venue.staffCarparkName
            ? { staffCarparkName: venue.staffCarparkName }
            : null,
        })),
      ),
    },
    staffParkingPlate: {
      count: vi.fn(
        async ({ where }: { where: { venueId: string; staffParkingAreaId: null } }) =>
          plates.filter(
            (row) => row.venueId === where.venueId && row.areaId === where.staffParkingAreaId,
          ).length,
      ),
      updateMany: vi.fn(
        async ({
          where,
          data,
        }: {
          where: { venueId: string; staffParkingAreaId: null }
          data: { staffParkingAreaId: string }
        }) => {
          let count = 0
          for (const row of plates) {
            if (row.venueId === where.venueId && row.areaId === where.staffParkingAreaId) {
              row.areaId = data.staffParkingAreaId
              count++
            }
          }
          return { count }
        },
      ),
    },
    staffParkingPlateRequest: {
      count: vi.fn(async () => 0),
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
    staffParkingArea: {
      findFirst: vi.fn(
        async (args: {
          where: { venueId: string; name?: string; deletedAt?: null }
          orderBy?: unknown
        }) => {
          const matches = areas.filter(
            (row) =>
              row.venueId === args.where.venueId &&
              (args.where.name ? row.name === args.where.name : row.deletedAt === null),
          )
          if (args.where.name) return matches[0] ?? null
          return matches.sort((a, b) => a.sortOrder - b.sortOrder)[0] ?? null
        },
      ),
      create: vi.fn(async ({ data }: { data: { venueId: string; name: string } }) => {
        seq += 1
        const row: AreaSeed = {
          id: `a${seq}`,
          venueId: data.venueId,
          name: data.name,
          isActive: true,
          sortOrder: 0,
          deletedAt: null,
        }
        areas.push(row)
        return row
      }),
      update: vi.fn(async () => ({})),
    },
  }

  return { prisma: prisma as unknown as PrismaClient, areas, plates, requests }
}

describe('createStaffParkingAreaStore (boot runner)', () => {
  it('creates the default area and only fills null rows', async () => {
    const fake = fakePrisma({
      venues: [{ id: 'v1', staffCarparkName: ' back lot ' }],
      plates: [
        { id: 'p1', venueId: 'v1', areaId: null },
        { id: 'p2', venueId: 'v1', areaId: 'other' },
      ],
    })

    const result = await runStaffParkingAreaMigration(createStaffParkingAreaStore(fake.prisma))

    expect(result).toMatchObject({ areasCreated: 1, platesAssigned: 1 })
    expect(fake.areas[0].name).toBe('BACK LOT')
    expect(fake.plates.find((row) => row.id === 'p1')?.areaId).toBe(fake.areas[0].id)
    // A plate already in another area is never moved back.
    expect(fake.plates.find((row) => row.id === 'p2')?.areaId).toBe('other')
  })

  it('a manager MOVE survives the next boot', async () => {
    const fake = fakePrisma({
      venues: [{ id: 'v1', staffCarparkName: null }],
      plates: [{ id: 'p1', venueId: 'v1', areaId: null }],
    })

    await runStaffParkingAreaMigration(createStaffParkingAreaStore(fake.prisma))
    // Simulate a manager moving it to another area between boots.
    fake.plates[0].areaId = 'moved-area'

    const second = await runStaffParkingAreaMigration(createStaffParkingAreaStore(fake.prisma))

    expect(second.platesAssigned).toBe(0)
    expect(fake.plates[0].areaId).toBe('moved-area')
    expect(fake.areas).toHaveLength(1)
  })
})
