import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    foodSafetyRecord: { findFirst: vi.fn(), findMany: vi.fn(), create: vi.fn(), update: vi.fn() },
    menuItem: { findFirst: vi.fn(), findMany: vi.fn() },
    supplier: { findMany: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    inventoryItem: { findMany: vi.fn() },
    foodSafetyMethod: { findMany: vi.fn() },
    hsAlert: { create: vi.fn() },
    notice: { create: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  createFoodSafetyRecord,
  findVisibleMenuItem,
  listFoodSafetyRecords,
  loadFoodSafetyRecordOptions,
  raiseRecordFailEscalation,
  updateFoodSafetyRecord,
  workerActorName,
  workerFoodSafetyAccessForVenue,
  type FoodSafetyRecordRow,
} from './food-safety-records.server'
import { WORKER_FOOD_SAFETY_RECORD_TYPES } from './food-safety-records'
import { DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER } from './food-safety-temperature'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'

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

const recordRow = (overrides: Partial<FoodSafetyRecordRow> = {}): FoodSafetyRecordRow => ({
  id: 'r1',
  venueId: 'v1',
  type: 'FRIDGE_TEMP',
  recordDate: '2026-12-01',
  recordTime: null,
  title: 'FRIDGE / CHILLER TEMPERATURE CHECK',
  summary: 'F1 · 8°C',
  result: 'FAIL',
  isProof: false,
  notes: null,
  data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 8 },
  recordedById: 'u1',
  recordedByName: 'ADMIN USER',
  methodId: null,
  methodName: null,
  supplierId: null,
  supplierName: null,
  deliveryId: null,
  staffId: null,
  staffName: null,
  menuItemId: null,
  inventoryItemId: null,
  temperatureC: 8,
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  ...overrides,
})

const failedRecord = (overrides: Partial<FoodSafetyRecordRow> = {}) => recordRow(overrides)

describe('raiseRecordFailEscalation (#409)', () => {
  beforeEach(() => {
    prisma.hsAlert.create.mockResolvedValue({ id: 'a1' })
    prisma.notice.create.mockResolvedValue({ id: 'n1' })
  })

  it('does nothing for a non-FAIL record', async () => {
    await raiseRecordFailEscalation({
      record: recordRow({ result: 'PASS', data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 3 }, temperatureC: 3 }),
      actorId: 'u1',
      actorName: 'ADMIN USER',
    })
    expect(prisma.hsAlert.create).not.toHaveBeenCalled()
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('creates the RECORD_FAIL alert at WARNING severity and no notice for a FAIL inside the band', async () => {
    await raiseRecordFailEscalation({
      record: failedRecord(),
      actorId: 'u1',
      actorName: 'ADMIN USER',
    })
    expect(prisma.hsAlert.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        recordId: 'r1',
        severity: 'WARNING',
        kind: 'RECORD_FAIL',
        message: 'FRIDGE / CHILLER TEMPERATURE CHECK - F1 · 8°C',
        value: 8,
      },
    })
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('creates a CRITICAL alert and a venue-wide pinned URGENT notice past the danger limit', async () => {
    const record = failedRecord({
      data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 14 },
      summary: 'F1 · 14°C',
      temperatureC: 14,
    })
    await raiseRecordFailEscalation({
      record,
      actorId: 'u1',
      actorName: 'Admin User',
    })
    expect(prisma.hsAlert.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        recordId: 'r1',
        severity: 'CRITICAL',
        kind: 'RECORD_FAIL',
        message: 'FRIDGE / CHILLER TEMPERATURE CHECK - F1 · 14°C',
        value: 14,
      },
    })
    expect(prisma.notice.create).toHaveBeenCalledTimes(1)
    const data = prisma.notice.create.mock.calls[0][0].data
    expect(data).toMatchObject({
      venueId: 'v1',
      departmentId: null,
      priority: 'URGENT',
      requiresAck: false,
      pinned: true,
      isActive: true,
      createdById: 'u1',
    })
    expect(data.startsAt).toBeInstanceOf(Date)
    expect(data.title).toContain('FRIDGE / CHILLER TEMPERATURE CHECK')
    expect(data.title).toContain('CRITICAL FOOD SAFETY FAILURE')
    expect(data.body).toContain('FRIDGE / CHILLER TEMPERATURE CHECK - F1 · 14°C')
    expect(data.body).toContain('Logged by Admin User')
  })

  it('falls back to a generic actor label and WARNING for unknown types or missing data', async () => {
    await raiseRecordFailEscalation({
      record: failedRecord({ type: 'SOMETHING_UNKNOWN', data: null }),
      actorId: 'u1',
      actorName: null,
    })
    expect(prisma.hsAlert.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ severity: 'WARNING' }) }),
    )
    expect(prisma.notice.create).not.toHaveBeenCalled()

    prisma.hsAlert.create.mockClear()
    await raiseRecordFailEscalation({
      record: failedRecord({ type: 'THERMOMETER_CALIBRATION', data: null }),
      actorId: 'u1',
      actorName: null,
    })
    expect(prisma.hsAlert.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ severity: 'WARNING' }) }),
    )
    expect(prisma.notice.create).not.toHaveBeenCalled()
  })

  it('swallows a rejecting insert (resolves, never throws)', async () => {
    prisma.hsAlert.create.mockRejectedValue(new Error('db down'))
    await expect(
      raiseRecordFailEscalation({ record: failedRecord(), actorId: 'u1', actorName: 'ADMIN USER' }),
    ).resolves.toBeUndefined()
    expect(prisma.notice.create).not.toHaveBeenCalled()

    prisma.hsAlert.create.mockResolvedValue({ id: 'a1' })
    prisma.notice.create.mockRejectedValue(new Error('db down'))
    const record = failedRecord({
      data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 14 },
      temperatureC: 14,
    })
    await expect(
      raiseRecordFailEscalation({ record, actorId: 'u1', actorName: 'Admin User' }),
    ).resolves.toBeUndefined()
  })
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

  it('keeps the fridge verdict unchanged: 4.5 stores PASS and 8 stores FAIL (#498)', async () => {
    prisma.foodSafetyRecord.create.mockResolvedValue(baseRow())

    const pass = await createFoodSafetyRecord({
      venueId: 'v1',
      input: {
        type: 'FRIDGE_TEMP',
        recordDate: '2026-12-10',
        data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 4.5 },
      },
      actorId: 'u9',
      defaultDate: '2026-12-15',
    })
    expect(pass.ok).toBe(true)
    const passData = prisma.foodSafetyRecord.create.mock.calls[0][0].data
    expect(passData.result).toBe('PASS')
    expect(passData.temperatureC).toBe(4.5)
    expect(passData.data).toEqual({ fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 4.5 })

    await createFoodSafetyRecord({
      venueId: 'v1',
      input: {
        type: 'FRIDGE_TEMP',
        recordDate: '2026-12-10',
        data: { fridgeName: 'F1', storageKind: 'CHILLED', temperatureC: 8 },
      },
      actorId: 'u9',
      defaultDate: '2026-12-15',
    })
    const failData = prisma.foodSafetyRecord.create.mock.calls[1][0].data
    expect(failData.result).toBe('FAIL')
    expect(failData.temperatureC).toBe(8)

    // A freezer check seeded with -18 is a PASS, never the 4.5 instant FAIL.
    await createFoodSafetyRecord({
      venueId: 'v1',
      input: {
        type: 'FRIDGE_TEMP',
        recordDate: '2026-12-10',
        data: { fridgeName: 'FREEZER 1', storageKind: 'FREEZER', temperatureC: -18 },
      },
      actorId: 'u9',
      defaultDate: '2026-12-15',
    })
    expect(prisma.foodSafetyRecord.create.mock.calls[2][0].data.result).toBe('PASS')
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

describe('listFoodSafetyRecords type restriction (#406)', () => {
  beforeEach(() => {
    prisma.foodSafetyRecord.findMany.mockResolvedValue([])
  })

  it('restricts to the passed types and keeps the worker take cap', async () => {
    await listFoodSafetyRecords({
      venueId: 'v1',
      types: WORKER_FOOD_SAFETY_RECORD_TYPES,
      take: 100,
    })
    const args = prisma.foodSafetyRecord.findMany.mock.calls[0][0]
    expect(args.where).toEqual({
      venueId: 'v1',
      deletedAt: null,
      type: { in: [...WORKER_FOOD_SAFETY_RECORD_TYPES] },
    })
    expect(args.take).toBe(100)
  })

  it('intersects filters with the allow-list and fails closed for an admin-only type', async () => {
    await listFoodSafetyRecords({
      venueId: 'v1',
      filters: { category: 'TEMPERATURES' },
      types: ['FRIDGE_TEMP'],
    })
    expect(prisma.foodSafetyRecord.findMany.mock.calls[0][0].where.type).toBe('FRIDGE_TEMP')

    await listFoodSafetyRecords({
      venueId: 'v1',
      filters: { type: 'COOK_CHECK' },
      types: WORKER_FOOD_SAFETY_RECORD_TYPES,
    })
    expect(prisma.foodSafetyRecord.findMany.mock.calls[1][0].where.type).toEqual({ in: [] })

    await listFoodSafetyRecords({
      venueId: 'v1',
      filters: { type: 'FRIDGE_TEMP' },
      types: ['NOT_A_REAL_TYPE'],
    })
    expect(prisma.foodSafetyRecord.findMany.mock.calls[2][0].where.type).toEqual({ in: [] })
  })

  it('keeps the admin behaviour when no types restriction is passed', async () => {
    await listFoodSafetyRecords({ venueId: 'v1', filters: { type: 'COOK_CHECK' } })
    expect(prisma.foodSafetyRecord.findMany.mock.calls[0][0].where.type).toBe('COOK_CHECK')
    await listFoodSafetyRecords({ venueId: 'v1', filters: { category: 'TEMPERATURES' } })
    expect(prisma.foodSafetyRecord.findMany.mock.calls[1][0].where.type).toEqual({
      in: ['FRIDGE_TEMP', 'TRANSPORT_TEMP_CHECK'],
    })
  })
})

describe('workerFoodSafetyAccessForVenue / workerActorName (#406, #498)', () => {
  it('is disabled by default and enabled only when the venue setting is on', async () => {
    prisma.venue.findUnique.mockResolvedValue({
      workerFoodSafetyEnabled: false,
      timezone: 'Pacific/Auckland',
      deletedAt: null,
      foodSafetyTemperaturePicker: null,
    })
    expect(await workerFoodSafetyAccessForVenue('v1')).toEqual({
      enabled: false,
      today: formatDateKey(getTodayDate('Pacific/Auckland')),
      temperaturePicker: DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER,
    })

    prisma.venue.findUnique.mockResolvedValue({
      workerFoodSafetyEnabled: true,
      timezone: 'Australia/Sydney',
      deletedAt: null,
      foodSafetyTemperaturePicker: null,
    })
    expect(await workerFoodSafetyAccessForVenue('v1')).toEqual({
      enabled: true,
      today: formatDateKey(getTodayDate('Australia/Sydney')),
      temperaturePicker: DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER,
    })

    prisma.venue.findUnique.mockResolvedValue(null)
    expect((await workerFoodSafetyAccessForVenue('v1')).enabled).toBe(false)

    prisma.venue.findUnique.mockResolvedValue({
      workerFoodSafetyEnabled: true,
      timezone: 'Pacific/Auckland',
      deletedAt: new Date(),
    })
    expect((await workerFoodSafetyAccessForVenue('v1')).enabled).toBe(false)
  })

  it('returns the venue temperature picker setting, falling back to the defaults when null/garbage (#498)', async () => {
    prisma.venue.findUnique.mockResolvedValue({
      workerFoodSafetyEnabled: true,
      timezone: 'Pacific/Auckland',
      deletedAt: null,
      foodSafetyTemperaturePicker: { defaultC: 2.5, minC: 1, maxC: 6, stepC: 0.25 },
    })
    expect((await workerFoodSafetyAccessForVenue('v1')).temperaturePicker).toEqual({
      defaultC: 2.5,
      minC: 1,
      maxC: 6,
      stepC: 0.25,
    })
    expect(prisma.venue.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({ foodSafetyTemperaturePicker: true }),
      }),
    )

    prisma.venue.findUnique.mockResolvedValue({
      workerFoodSafetyEnabled: true,
      timezone: 'Pacific/Auckland',
      deletedAt: null,
      foodSafetyTemperaturePicker: { defaultC: 'junk' },
    })
    expect((await workerFoodSafetyAccessForVenue('v1')).temperaturePicker).toEqual(
      DEFAULT_FOOD_SAFETY_TEMPERATURE_PICKER,
    )
  })

  it('resolves the actor full name and falls back to the session first name', async () => {
    prisma.staff.findFirst.mockResolvedValue({ firstName: 'ALEX', lastName: 'CHEN' })
    expect(await workerActorName('st1', 'ALEX')).toBe('ALEX CHEN')
    expect(prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'st1', deletedAt: null } }),
    )

    prisma.staff.findFirst.mockResolvedValue(null)
    expect(await workerActorName('st1', 'Alex')).toBe('Alex')

    prisma.staff.findFirst.mockRejectedValue(new Error('db down'))
    expect(await workerActorName('st1', 'Alex')).toBe('Alex')

    prisma.staff.findFirst.mockResolvedValue(null)
    expect(await workerActorName('st1', null)).toBeNull()
  })
})
