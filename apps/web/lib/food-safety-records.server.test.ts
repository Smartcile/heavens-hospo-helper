import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    foodSafetyRecord: { findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
    menuItem: { findFirst: vi.fn(), findMany: vi.fn() },
    supplier: { findMany: vi.fn() },
    staff: { findMany: vi.fn(), findFirst: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    foodSafetyMethod: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  createFoodSafetyRecord,
  findVisibleMenuItem,
  loadFoodSafetyRecordOptions,
  updateFoodSafetyRecord,
} from './food-safety-records.server'

const baseRow = (overrides: Record<string, unknown> = {}) => ({
  id: 'r1',
  venueId: 'v1',
  type: 'FRIDGE_TEMP',
  recordDate: new Date('2026-12-01T00:00:00.000Z'),
  recordTime: null,
  title: 'FRIDGE / CHILLER TEMPERATURE CHECK',
  summary: 'F1 · 3°C',
  result: 'PASS',
  isProof: false,
  notes: null,
  data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 },
  recordedById: 'u1',
  recordedByName: 'ADMIN USER',
  methodId: null,
  supplierId: null,
  deliveryId: null,
  staffId: null,
  menuItemId: null,
  inventoryItemId: null,
  temperatureC: 3,
  createdAt: new Date('2026-12-01T00:00:00.000Z'),
  updatedAt: new Date('2026-12-01T00:00:00.000Z'),
  method: null,
  supplier: null,
  staff: null,
  ...overrides,
})

beforeEach(() => {
  vi.clearAllMocks()
})

describe('updateFoodSafetyRecord', () => {
  it('keeps the existing record date when the input omits recordDate, and forces the session actor', async () => {
    prisma.foodSafetyRecord.findFirst.mockResolvedValue({
      id: 'r1',
      result: 'PASS',
      type: 'FRIDGE_TEMP',
      recordDate: new Date('2026-12-01T00:00:00.000Z'),
    })
    prisma.foodSafetyRecord.update.mockResolvedValue(baseRow())

    const result = await updateFoodSafetyRecord({
      id: 'r1',
      venueId: 'v1',
      input: {
        type: 'FRIDGE_TEMP',
        recordedById: 'spoofed-user',
        recordedByName: 'SPOOFED NAME',
        data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 },
      },
      actorId: 'u2',
      actorName: 'Manager User',
    })

    expect(result.ok).toBe(true)
    const data = prisma.foodSafetyRecord.update.mock.calls[0][0].data
    expect(data.recordDate).toEqual(new Date('2026-12-01T00:00:00.000Z'))
    expect(data.recordedById).toBe('u2')
    expect(data.recordedByName).toBe('MANAGER USER')
  })

  it('uses an explicit recordDate when supplied', async () => {
    prisma.foodSafetyRecord.findFirst.mockResolvedValue({
      id: 'r1',
      result: 'PASS',
      type: 'FRIDGE_TEMP',
      recordDate: new Date('2026-12-01T00:00:00.000Z'),
    })
    prisma.foodSafetyRecord.update.mockResolvedValue(baseRow({ recordDate: new Date('2026-12-09T00:00:00.000Z') }))

    const result = await updateFoodSafetyRecord({
      id: 'r1',
      venueId: 'v1',
      input: {
        type: 'FRIDGE_TEMP',
        recordDate: '2026-12-09',
        data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 },
      },
      actorId: 'u2',
      actorName: 'Manager User',
    })

    expect(result.ok).toBe(true)
    expect(prisma.foodSafetyRecord.update.mock.calls[0][0].data.recordDate).toEqual(
      new Date('2026-12-09T00:00:00.000Z'),
    )
  })
})

describe('createFoodSafetyRecord', () => {
  it('ignores spoofed recordedById/recordedByName in the input and uses the passed actor', async () => {
    prisma.foodSafetyRecord.create.mockResolvedValue(baseRow({ recordedById: 'u9', recordedByName: 'ACTOR NAME' }))

    const result = await createFoodSafetyRecord({
      venueId: 'v1',
      input: {
        type: 'FRIDGE_TEMP',
        recordDate: '2026-12-10',
        recordedById: 'spoofed-user',
        recordedByName: 'SPOOFED NAME',
        data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 },
      },
      actorId: 'u9',
      actorName: 'Actor Name',
      defaultDate: '2026-12-15',
    })

    expect(result.ok).toBe(true)
    const data = prisma.foodSafetyRecord.create.mock.calls[0][0].data
    expect(data.recordedById).toBe('u9')
    expect(data.recordedByName).toBe('ACTOR NAME')
  })

  it('rejects linking an ADMIN_ONLY staff member (#421)', async () => {
    // Emulate the query filter: an ADMIN_ONLY row is excluded by the where.
    prisma.staff.findFirst.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
      const rows = [{ id: 'adm', workProfile: 'ADMIN_ONLY', firstName: 'ADMIN', lastName: 'ONLY' }]
      return rows.find((s) => s.id === where.id && (!where.workProfile || s.workProfile === where.workProfile)) ?? null
    })

    const result = await createFoodSafetyRecord({
      venueId: 'v1',
      input: {
        type: 'FRIDGE_TEMP',
        recordDate: '2026-12-10',
        staffId: 'adm',
        data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 },
      },
      actorId: 'u9',
      actorName: 'Actor Name',
      defaultDate: '2026-12-15',
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.status).toBe(400)
    expect(prisma.foodSafetyRecord.create).not.toHaveBeenCalled()
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: 'adm', workProfile: 'OPERATIONAL' }),
      }),
    )
  })
})

describe('shared-product visibility (fail closed)', () => {
  const sharedVenue = (overrides: Record<string, unknown> = {}) => ({
    sharingEnabled: true,
    sharingScopes: null,
    isActive: true,
    deletedAt: null,
    ...overrides,
  })

  it('allows an own product', async () => {
    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'm1',
      name: 'LOCAL DISH',
      venueId: 'v1',
      isActive: false,
      venue: sharedVenue({ sharingEnabled: false }),
      venueShares: [],
    })
    expect(await findVisibleMenuItem('m1', 'v1')).toEqual({ id: 'm1', name: 'LOCAL DISH' })
  })

  it('allows a live shared product from a source that shares PRODUCTS', async () => {
    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'm2',
      name: 'SHARED DISH',
      venueId: 'v2',
      isActive: true,
      venue: sharedVenue(),
      venueShares: [{ id: 'mv1' }],
    })
    expect(await findVisibleMenuItem('m2', 'v1')).toEqual({ id: 'm2', name: 'SHARED DISH' })
  })

  it('rejects shared products when the source venue disables sharing, turns PRODUCTS off, is muted or inactive, or the item is inactive', async () => {
    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'm2',
      name: 'SHARED DISH',
      venueId: 'v2',
      isActive: true,
      venue: sharedVenue({ sharingEnabled: false }),
      venueShares: [{ id: 'mv1' }],
    })
    expect(await findVisibleMenuItem('m2', 'v1')).toBeNull()

    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'm2',
      name: 'SHARED DISH',
      venueId: 'v2',
      isActive: true,
      venue: sharedVenue({ sharingScopes: { products: false } }),
      venueShares: [{ id: 'mv1' }],
    })
    expect(await findVisibleMenuItem('m2', 'v1')).toBeNull()

    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'm2',
      name: 'SHARED DISH',
      venueId: 'v2',
      isActive: true,
      venue: sharedVenue(),
      venueShares: [],
    })
    expect(await findVisibleMenuItem('m2', 'v1')).toBeNull()

    prisma.menuItem.findFirst.mockResolvedValue({
      id: 'm2',
      name: 'SHARED DISH',
      venueId: 'v2',
      isActive: false,
      venue: sharedVenue(),
      venueShares: [{ id: 'mv1' }],
    })
    expect(await findVisibleMenuItem('m2', 'v1')).toBeNull()
  })

  it('filters shared products out of the record picker options when their source stops sharing products', async () => {
    prisma.supplier.findMany.mockResolvedValue([])
    prisma.staff.findMany.mockResolvedValue([])
    prisma.inventoryItem.findMany.mockResolvedValue([])
    prisma.foodSafetyMethod.findMany.mockResolvedValue([])
    prisma.menuItem.findMany.mockResolvedValue([
      { id: 'local', name: 'LOCAL', venueId: 'v1', venue: sharedVenue({ sharingEnabled: false }) },
      { id: 'shared', name: 'SHARED', venueId: 'v2', venue: sharedVenue() },
      { id: 'off', name: 'OFF', venueId: 'v3', venue: sharedVenue({ sharingScopes: { products: false } }) },
    ])

    const options = await loadFoodSafetyRecordOptions('v1')
    expect(options.menuItems.map((m) => m.id)).toEqual(['local', 'shared'])
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ venueId: 'v1', workProfile: 'OPERATIONAL' }),
      }),
    )
  })
})
