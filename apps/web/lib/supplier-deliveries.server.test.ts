import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    supplierDeliveryException: {
      create: vi.fn(),
      update: vi.fn(),
    },
  }
  const prisma = {
    venue: { findUnique: vi.fn() },
    supplier: { findMany: vi.fn(), findFirst: vi.fn() },
    supplierDeliveryException: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    publicHoliday: { findMany: vi.fn() },
    $transaction: vi.fn(async (cb: (client: typeof tx) => unknown) => cb(tx)),
  }
  return { prisma, tx }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import {
  createSupplierDeliveryExceptions,
  defaultDeliveryRange,
  deleteSupplierDeliveryException,
  deliverySupplierContext,
  deliveryTodayForVenue,
  listSupplierDeliveryContext,
  listSupplierDeliveryHolidays,
  updateSupplierDeliveryException,
} from './supplier-deliveries.server'

const SUN = '2026-11-15'
const MON = '2026-11-16'
const WED = '2026-11-18'
const THU = '2026-11-19'
const SAT = '2026-11-21'

const d = (key: string) => new Date(`${key}T00:00:00.000Z`)

function exceptionRow(over: Record<string, unknown> = {}) {
  return {
    id: 'e1',
    venueId: 'v1',
    supplierId: 's1',
    date: d(MON),
    kind: 'NO_DELIVERY',
    timeFrom: null,
    timeTo: null,
    replacementDate: null,
    note: null,
    source: 'MANUAL',
    createdAt: new Date('2026-11-01T00:00:00.000Z'),
    updatedAt: new Date('2026-11-01T00:00:00.000Z'),
    deletedAt: null,
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1' })
  prisma.supplierDeliveryException.findMany.mockResolvedValue([])
  prisma.supplierDeliveryException.updateMany.mockResolvedValue({ count: 1 })
  tx.supplierDeliveryException.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
    id: 'e-new',
    createdAt: new Date('2026-11-02T00:00:00.000Z'),
    updatedAt: new Date('2026-11-02T00:00:00.000Z'),
    deletedAt: null,
    ...data,
  }))
  tx.supplierDeliveryException.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => ({
      id: where.id,
      createdAt: new Date('2026-11-01T00:00:00.000Z'),
      updatedAt: new Date('2026-11-02T00:00:00.000Z'),
      ...data,
    }),
  )
})

describe('supplier-deliveries server - createSupplierDeliveryExceptions', () => {
  it('revives a soft-deleted supplier+date row in place', async () => {
    prisma.supplierDeliveryException.findMany.mockResolvedValue([
      exceptionRow({
        id: 'e-old',
        kind: 'SPECIAL_DELIVERY',
        deletedAt: new Date('2026-11-05T00:00:00.000Z'),
      }),
    ])

    const result = await createSupplierDeliveryExceptions({
      venueId: 'v1',
      raw: {
        supplierId: 's1',
        dates: [MON],
        kind: 'NO_DELIVERY',
        note: '  HOLIDAY  ',
        source: 'PUBLIC_HOLIDAY',
      },
    })

    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 's1', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.supplierDeliveryException.findMany).toHaveBeenCalledWith({
      where: { supplierId: 's1', date: { in: [d(MON)] } },
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(tx.supplierDeliveryException.create).not.toHaveBeenCalled()
    expect(tx.supplierDeliveryException.update).toHaveBeenCalledWith({
      where: { id: 'e-old' },
      data: {
        venueId: 'v1',
        supplierId: 's1',
        date: d(MON),
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: null,
        note: 'HOLIDAY',
        source: 'PUBLIC_HOLIDAY',
        deletedAt: null,
      },
    })
    expect(result).toEqual({
      ok: true,
      exceptions: [
        {
          id: 'e-old',
          venueId: 'v1',
          supplierId: 's1',
          date: MON,
          kind: 'NO_DELIVERY',
          timeFrom: null,
          timeTo: null,
          replacementDate: null,
          note: 'HOLIDAY',
          source: 'PUBLIC_HOLIDAY',
          createdAt: '2026-11-01T00:00:00.000Z',
          updatedAt: '2026-11-02T00:00:00.000Z',
        },
      ],
    })
  })

  it('creates a new row and revives a soft-deleted one in a single transaction', async () => {
    prisma.supplierDeliveryException.findMany.mockResolvedValue([
      exceptionRow({
        id: 'e-old',
        date: d(MON),
        deletedAt: new Date('2026-11-05T00:00:00.000Z'),
      }),
    ])

    const result = await createSupplierDeliveryExceptions({
      venueId: 'v1',
      raw: {
        supplierId: 's1',
        dates: [MON, THU],
        kind: 'SPECIAL_DELIVERY',
        timeFrom: '08:00',
        timeTo: '09:30',
      },
    })

    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(tx.supplierDeliveryException.update).toHaveBeenCalledTimes(1)
    expect(tx.supplierDeliveryException.update.mock.calls[0][0]).toMatchObject({
      where: { id: 'e-old' },
    })
    expect(tx.supplierDeliveryException.create).toHaveBeenCalledTimes(1)
    expect(tx.supplierDeliveryException.create).toHaveBeenCalledWith({
      data: {
        venueId: 'v1',
        supplierId: 's1',
        date: d(THU),
        kind: 'SPECIAL_DELIVERY',
        timeFrom: '08:00',
        timeTo: '09:30',
        replacementDate: null,
        note: null,
        source: 'MANUAL',
        deletedAt: null,
      },
    })
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error('expected ok')
    expect(result.exceptions.map((e) => e.id)).toEqual(['e-old', 'e-new'])
    expect(result.exceptions.map((e) => e.date)).toEqual([MON, THU])
  })

  it('stores a single-date replacementDate as a UTC day', async () => {
    const result = await createSupplierDeliveryExceptions({
      venueId: 'v1',
      raw: { supplierId: 's1', dates: [MON], kind: 'NO_DELIVERY', replacementDate: WED },
    })
    expect(result.ok).toBe(true)
    expect(tx.supplierDeliveryException.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ date: d(MON), replacementDate: d(WED) }),
    })
  })

  it('409s with the live conflict dates and writes nothing (no partial bulk)', async () => {
    prisma.supplierDeliveryException.findMany.mockResolvedValue([
      exceptionRow({ id: 'e-live', date: d(MON), deletedAt: null }),
    ])

    const result = await createSupplierDeliveryExceptions({
      venueId: 'v1',
      raw: { supplierId: 's1', dates: [MON, THU], kind: 'NO_DELIVERY' },
    })

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: `EXCEPTION ALREADY EXISTS FOR ${MON}`,
      conflicts: [MON],
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(tx.supplierDeliveryException.create).not.toHaveBeenCalled()
    expect(tx.supplierDeliveryException.update).not.toHaveBeenCalled()
  })

  it('lists every conflicting date when several are already live', async () => {
    prisma.supplierDeliveryException.findMany.mockResolvedValue([
      exceptionRow({ id: 'e-live-1', date: d(MON), deletedAt: null }),
      exceptionRow({ id: 'e-live-2', date: d(THU), deletedAt: null }),
    ])

    const result = await createSupplierDeliveryExceptions({
      venueId: 'v1',
      raw: { supplierId: 's1', dates: [MON, THU], kind: 'NO_DELIVERY' },
    })

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: `EXCEPTION ALREADY EXISTS FOR ${MON}, ${THU}`,
      conflicts: [MON, THU],
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('maps a P2002 unique race to a 409 and rethrows other errors', async () => {
    tx.supplierDeliveryException.create.mockRejectedValue(
      Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }),
    )
    const raced = await createSupplierDeliveryExceptions({
      venueId: 'v1',
      raw: { supplierId: 's1', dates: [MON], kind: 'NO_DELIVERY' },
    })
    expect(raced).toEqual({
      ok: false,
      status: 409,
      error: 'EXCEPTION ALREADY EXISTS FOR ONE OF THE DATES',
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)

    tx.supplierDeliveryException.create.mockRejectedValue(new Error('DB DOWN'))
    await expect(
      createSupplierDeliveryExceptions({
        venueId: 'v1',
        raw: { supplierId: 's1', dates: [MON], kind: 'NO_DELIVERY' },
      }),
    ).rejects.toThrow('DB DOWN')
  })

  it('requires a supplier that belongs to the venue before any exception read/write', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)

    const result = await createSupplierDeliveryExceptions({
      venueId: 'v1',
      raw: { supplierId: 's-other', dates: [MON], kind: 'NO_DELIVERY' },
    })

    expect(result).toEqual({
      ok: false,
      status: 400,
      error: 'SUPPLIER NOT FOUND IN THIS VENUE',
    })
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 's-other', venueId: 'v1', deletedAt: null },
      select: { id: true },
    })
    expect(prisma.supplierDeliveryException.findMany).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('validates missing supplierId, bad dates and bulk replacementDate before the database', async () => {
    expect(
      await createSupplierDeliveryExceptions({
        venueId: 'v1',
        raw: { dates: [MON], kind: 'NO_DELIVERY' },
      }),
    ).toEqual({ ok: false, status: 400, error: 'SUPPLIER IS REQUIRED' })

    expect(
      await createSupplierDeliveryExceptions({
        venueId: 'v1',
        raw: { supplierId: 's1', dates: [], kind: 'NO_DELIVERY' },
      }),
    ).toEqual({ ok: false, status: 422, error: 'AT LEAST ONE DATE IS REQUIRED' })

    expect(
      await createSupplierDeliveryExceptions({
        venueId: 'v1',
        raw: {
          supplierId: 's1',
          dates: [MON, THU],
          kind: 'NO_DELIVERY',
          replacementDate: WED,
        },
      }),
    ).toEqual({
      ok: false,
      status: 422,
      error: 'REPLACEMENT DATE CAN ONLY BE SET FOR A SINGLE DATE',
    })

    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
    expect(prisma.supplierDeliveryException.findMany).not.toHaveBeenCalled()
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('supplier-deliveries server - listSupplierDeliveryContext', () => {
  it('scopes to the venue, includes replacement dates in the range and resolves moved-in days', async () => {
    prisma.supplier.findMany.mockResolvedValue([
      {
        id: 's1',
        name: 'BIDFOOD',
        isActive: true,
        deliveryDays: [1, 4],
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
      },
      {
        id: 's2',
        name: 'OLD CO',
        isActive: false,
        deliveryDays: [1],
        deliveryWindowFrom: null,
        deliveryWindowTo: null,
      },
    ])
    prisma.supplierDeliveryException.findMany.mockResolvedValue([
      exceptionRow({
        id: 'e-move',
        date: d('2026-11-09'),
        kind: 'NO_DELIVERY',
        replacementDate: d(WED),
        note: 'MOVED',
      }),
    ])

    const context = await listSupplierDeliveryContext({ venueId: 'v1', from: SUN, to: SAT })

    expect(prisma.supplier.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null },
      select: {
        id: true,
        name: true,
        isActive: true,
        deliveryDays: true,
        deliveryWindowFrom: true,
        deliveryWindowTo: true,
      },
      orderBy: { name: 'asc' },
      take: 1000,
    })
    expect(prisma.supplierDeliveryException.findMany).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        deletedAt: null,
        supplier: { deletedAt: null },
        OR: [
          { date: { gte: d(SUN), lte: d(SAT) } },
          { replacementDate: { gte: d(SUN), lte: d(SAT) } },
        ],
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      take: 5000,
    })

    expect(context.suppliers).toEqual([
      {
        id: 's1',
        name: 'BIDFOOD',
        isActive: true,
        deliveryDays: [1, 4],
        deliveryWindowFrom: '06:00',
        deliveryWindowTo: '12:00',
      },
      {
        id: 's2',
        name: 'OLD CO',
        isActive: false,
        deliveryDays: [1],
        deliveryWindowFrom: null,
        deliveryWindowTo: null,
      },
    ])
    expect(context.exceptions).toEqual([
      {
        id: 'e-move',
        venueId: 'v1',
        supplierId: 's1',
        date: '2026-11-09',
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: WED,
        note: 'MOVED',
        source: 'MANUAL',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-01T00:00:00.000Z',
      },
    ])

    // Mon (regular) + Wed (moved-in from the out-of-range 2026-11-09 row) + Thu (regular).
    expect(Object.keys(context.deliveriesByDay).sort()).toEqual([MON, WED, THU])
    expect(context.deliveriesByDay[MON]).toEqual([
      expect.objectContaining({ supplierId: 's1', status: 'REGULAR' }),
    ])
    expect(context.deliveriesByDay[WED]).toEqual([
      expect.objectContaining({
        supplierId: 's1',
        status: 'MOVED_IN',
        exceptionId: 'e-move',
        movedFrom: '2026-11-09',
        note: 'MOVED',
      }),
    ])
    expect(context.deliveriesByDay[THU]).toEqual([
      expect.objectContaining({ supplierId: 's1', status: 'REGULAR' }),
    ])
    // The inactive supplier's weekly pattern is skipped.
    expect(context.deliveriesByDay[MON]!.some((entry) => entry.supplierId === 's2')).toBe(false)
  })

  it('narrows both queries to one supplier when supplierId is given', async () => {
    prisma.supplier.findMany.mockResolvedValue([])
    prisma.supplierDeliveryException.findMany.mockResolvedValue([])

    const context = await listSupplierDeliveryContext({
      venueId: 'v1',
      from: SUN,
      to: SAT,
      supplierId: 's1',
    })

    expect(prisma.supplier.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', deletedAt: null, id: 's1' } }),
    )
    expect(prisma.supplierDeliveryException.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: 'v1',
          deletedAt: null,
          supplier: { deletedAt: null },
          supplierId: 's1',
        }),
      }),
    )
    expect(context).toEqual({ suppliers: [], exceptions: [], deliveriesByDay: {} })
  })
})

describe('supplier-deliveries server - listSupplierDeliveryHolidays', () => {
  it('reads live national OR venue PublicHoliday rows in the range', async () => {
    prisma.publicHoliday.findMany.mockResolvedValue([
      { date: d('2026-12-25'), name: 'CHRISTMAS DAY', isRegional: false },
      { date: d('2026-12-26'), name: 'BOXING DAY', isRegional: true },
    ])

    const holidays = await listSupplierDeliveryHolidays({
      venueId: 'v1',
      from: '2026-01-01',
      to: '2026-12-31',
    })

    expect(prisma.publicHoliday.findMany).toHaveBeenCalledWith({
      where: {
        deletedAt: null,
        OR: [{ venueId: null }, { venueId: 'v1' }],
        date: { gte: d('2026-01-01'), lte: d('2026-12-31') },
      },
      orderBy: { date: 'asc' },
      take: 500,
    })
    expect(holidays).toEqual([
      { date: '2026-12-25', name: 'CHRISTMAS DAY', isRegional: false },
      { date: '2026-12-26', name: 'BOXING DAY', isRegional: true },
    ])
  })
})

describe('supplier-deliveries server - update/delete', () => {
  it('updates within the venue scope using the merged-value patch', async () => {
    prisma.supplierDeliveryException.findFirst.mockResolvedValue(
      exceptionRow({ id: 'e1', kind: 'NO_DELIVERY' }),
    )
    prisma.supplierDeliveryException.update.mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) => ({
        ...exceptionRow({ id: 'e1' }),
        ...data,
        updatedAt: new Date('2026-11-03T00:00:00.000Z'),
      }),
    )

    const result = await updateSupplierDeliveryException({
      id: 'e1',
      venueId: 'v1',
      raw: { kind: 'NO_DELIVERY', replacementDate: WED, note: '  CLOSED  ' },
    })

    expect(prisma.supplierDeliveryException.findFirst).toHaveBeenCalledWith({
      where: { id: 'e1', venueId: 'v1', deletedAt: null, supplier: { deletedAt: null } },
    })
    expect(prisma.supplierDeliveryException.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: {
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: d(WED),
        note: 'CLOSED',
      },
    })
    expect(result).toEqual({
      ok: true,
      exception: {
        id: 'e1',
        venueId: 'v1',
        supplierId: 's1',
        date: MON,
        kind: 'NO_DELIVERY',
        timeFrom: null,
        timeTo: null,
        replacementDate: WED,
        note: 'CLOSED',
        source: 'MANUAL',
        createdAt: '2026-11-01T00:00:00.000Z',
        updatedAt: '2026-11-03T00:00:00.000Z',
      },
    })
  })

  it('404s a missing/out-of-venue row and 422s an invalid merged patch', async () => {
    prisma.supplierDeliveryException.findFirst.mockResolvedValue(null)
    expect(
      await updateSupplierDeliveryException({
        id: 'gone',
        venueId: 'v1',
        raw: { note: 'X' },
      }),
    ).toEqual({ ok: false, status: 404, error: 'EXCEPTION NOT FOUND' })
    expect(prisma.supplierDeliveryException.update).not.toHaveBeenCalled()

    prisma.supplierDeliveryException.findFirst.mockResolvedValue(exceptionRow({ id: 'e1' }))
    expect(
      await updateSupplierDeliveryException({
        id: 'e1',
        venueId: 'v1',
        raw: { kind: 'CHANGED_TIME' },
      }),
    ).toEqual({
      ok: false,
      status: 422,
      error: 'CHANGED TIME NEEDS A START AND AN END TIME',
    })
    expect(prisma.supplierDeliveryException.update).not.toHaveBeenCalled()
  })

  it('soft-deletes within the venue scope and 404s when nothing matches', async () => {
    expect(await deleteSupplierDeliveryException({ id: 'e1', venueId: 'v1' })).toEqual({
      ok: true,
    })
    expect(prisma.supplierDeliveryException.updateMany).toHaveBeenCalledWith({
      where: { id: 'e1', venueId: 'v1', deletedAt: null, supplier: { deletedAt: null } },
      data: { deletedAt: expect.any(Date) },
    })

    prisma.supplierDeliveryException.updateMany.mockResolvedValue({ count: 0 })
    expect(await deleteSupplierDeliveryException({ id: 'gone', venueId: 'v1' })).toEqual({
      ok: false,
      status: 404,
      error: 'EXCEPTION NOT FOUND',
    })
  })
})

describe('supplier-deliveries server - ics context + day helpers', () => {
  it('deliverySupplierContext verifies the supplier is in the venue and lists its live exception dates', async () => {
    prisma.supplier.findFirst.mockResolvedValue({
      id: 's1',
      name: 'BIDFOOD',
      deliveryDays: [1, 4],
    })
    prisma.supplierDeliveryException.findMany.mockResolvedValue([
      { date: d(MON) },
      { date: d(THU) },
    ])

    const context = await deliverySupplierContext({ venueId: 'v1', supplierId: 's1' })

    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 's1', venueId: 'v1', deletedAt: null },
      select: { id: true, name: true, deliveryDays: true },
    })
    expect(prisma.supplierDeliveryException.findMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', supplierId: 's1', deletedAt: null },
      select: { date: true },
      take: 2000,
    })
    expect(context).toEqual({
      supplier: { id: 's1', name: 'BIDFOOD', deliveryDays: [1, 4] },
      existingDates: [MON, THU],
    })

    prisma.supplier.findFirst.mockResolvedValue(null)
    expect(await deliverySupplierContext({ venueId: 'v1', supplierId: 's-other' })).toBeNull()
    expect(prisma.supplierDeliveryException.findMany).toHaveBeenCalledTimes(1)
  })

  it('deliveryTodayForVenue uses the venue timezone and falls back to Pacific/Auckland', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
    try {
      prisma.venue.findUnique.mockResolvedValue({ timezone: 'America/New_York' })
      expect(await deliveryTodayForVenue('v1')).toBe('2026-11-15')
      expect(prisma.venue.findUnique).toHaveBeenCalledWith({
        where: { id: 'v1' },
        select: { timezone: true },
      })

      prisma.venue.findUnique.mockResolvedValue(null)
      expect(await deliveryTodayForVenue('v1')).toBe('2026-11-16')

      prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
      expect(await deliveryTodayForVenue('v1')).toBe('2026-11-16')
    } finally {
      vi.useRealTimers()
    }
  })

  it('defaultDeliveryRange adds whole days to the start key', () => {
    expect(defaultDeliveryRange(SUN, 89)).toEqual({ from: SUN, to: '2027-02-12' })
  })
})
