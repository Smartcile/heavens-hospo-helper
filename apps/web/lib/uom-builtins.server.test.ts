import { describe, it, expect, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import {
  BUILT_IN_UOMS,
  BUILT_IN_UOM_NAMES,
  ensureBuiltInUoms,
  resolveYieldUnit,
} from '@/lib/uom-builtins.server'

vi.mock('@hospo-ops/db', () => ({ prisma: {} }))

function uomClient(overrides: {
  findMany?: ReturnType<typeof vi.fn>
  findFirst?: ReturnType<typeof vi.fn>
  create?: ReturnType<typeof vi.fn>
}) {
  return {
    unitOfMeasure: {
      findMany: overrides.findMany ?? vi.fn(),
      findFirst: overrides.findFirst ?? vi.fn(),
      create: overrides.create ?? vi.fn(),
    },
  } as unknown as Pick<Prisma.TransactionClient, 'unitOfMeasure'>
}

describe('ensureBuiltInUoms', () => {
  it('creates only the missing global built-ins', async () => {
    const client = uomClient({
      findMany: vi.fn().mockResolvedValue([{ name: 'EACH' }]),
      create: vi.fn().mockResolvedValue({}),
    })
    await ensureBuiltInUoms(client)
    const create = (client.unitOfMeasure.create as unknown as ReturnType<typeof vi.fn>)
    expect(create).toHaveBeenCalledTimes(BUILT_IN_UOMS.length - 1)
    const names = create.mock.calls.map(
      (call) => (call[0] as { data: { name: string } }).data.name,
    )
    expect(names).not.toContain('EACH')
    expect(client.unitOfMeasure.findMany).toHaveBeenCalledWith({
      where: { name: { in: BUILT_IN_UOM_NAMES }, deletedAt: null, venueId: null },
    })
  })

  it('creates every built-in when none exist', async () => {
    const client = uomClient({
      findMany: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({}),
    })
    await ensureBuiltInUoms(client)
    expect(client.unitOfMeasure.create).toHaveBeenCalledTimes(BUILT_IN_UOMS.length)
    expect(client.unitOfMeasure.create).toHaveBeenCalledWith({
      data: {
        name: 'EACH',
        baseUnit: 'ea',
        conversionRatio: 1,
        kind: 'COUNT',
        isBuiltIn: true,
        venueId: null,
      },
    })
  })
})

describe('resolveYieldUnit', () => {
  it('prefers a venue-scoped EACH', async () => {
    const findFirst = vi.fn().mockResolvedValueOnce({ id: 'venue-each' })
    const client = uomClient({ findFirst, findMany: vi.fn(), create: vi.fn() })
    await expect(resolveYieldUnit(client, 'v1')).resolves.toEqual({ id: 'venue-each' })
    expect(findFirst).toHaveBeenCalledTimes(1)
    expect(client.unitOfMeasure.findMany).not.toHaveBeenCalled()
  })

  it('falls back to the global built-in EACH', async () => {
    const findFirst = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'global-each' })
    const client = uomClient({ findFirst, findMany: vi.fn(), create: vi.fn() })
    await expect(resolveYieldUnit(client, 'v1')).resolves.toEqual({ id: 'global-each' })
    expect(client.unitOfMeasure.findMany).not.toHaveBeenCalled()
  })

  it('ensures the built-in EACH when neither exists', async () => {
    const findFirst = vi
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: 'new-each' })
    const create = vi.fn().mockResolvedValue({})
    const client = uomClient({
      findFirst,
      findMany: vi.fn().mockResolvedValue([]),
      create,
    })
    await expect(resolveYieldUnit(client, 'v1')).resolves.toEqual({ id: 'new-each' })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: 'EACH', kind: 'COUNT', baseUnit: 'ea' }),
      }),
    )
  })
})
