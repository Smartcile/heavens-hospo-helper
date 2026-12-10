import { describe, expect, it, vi } from 'vitest'
import {
  createBookingAreaStore,
  runBookingAreaMigration,
  type BookingAreaCandidate,
  type BookingAreaMigrationStore,
} from '../../../packages/db/prisma/booking-area-migration'

function memoryStore(candidates: BookingAreaCandidate[]) {
  const assigned: Array<{ bookingId: string; areaId: string }> = []
  const store: BookingAreaMigrationStore = {
    listCandidates: async () => candidates,
    assign: async (updates) => {
      assigned.push(...updates)
      return updates.length
    },
  }
  return { store, assigned }
}

describe('booking area backfill (#305)', () => {
  it('stamps the live seating setup’s room onto bookings with no area', async () => {
    const { store, assigned } = memoryStore([
      { bookingId: 'b1', seatingSetupId: 's1', seatingSetup: { areaId: 'a1', deletedAt: null } },
      { bookingId: 'b2', seatingSetupId: 's2', seatingSetup: { areaId: 'a2', deletedAt: null } },
    ])

    const result = await runBookingAreaMigration(store)

    expect(result).toEqual({
      scanned: 2,
      assigned: 2,
      skippedNoSetup: 0,
      skippedDeletedSetup: 0,
      skippedNoArea: 0,
    })
    expect(assigned).toEqual([
      { bookingId: 'b1', areaId: 'a1' },
      { bookingId: 'b2', areaId: 'a2' },
    ])
  })

  it('skips bookings with no setup, a deleted/missing setup, or a setup with no room', async () => {
    const { store, assigned } = memoryStore([
      { bookingId: 'b1', seatingSetupId: null, seatingSetup: null },
      { bookingId: 'b2', seatingSetupId: 's2', seatingSetup: null },
      {
        bookingId: 'b3',
        seatingSetupId: 's3',
        seatingSetup: { areaId: 'a3', deletedAt: new Date('2026-01-01T00:00:00Z') },
      },
      { bookingId: 'b4', seatingSetupId: 's4', seatingSetup: { areaId: null, deletedAt: null } },
      { bookingId: 'b5', seatingSetupId: 's5', seatingSetup: { areaId: 'a5', deletedAt: null } },
    ])

    const result = await runBookingAreaMigration(store)

    expect(result).toEqual({
      scanned: 5,
      assigned: 1,
      skippedNoSetup: 1,
      skippedDeletedSetup: 2,
      skippedNoArea: 1,
    })
    expect(assigned).toEqual([{ bookingId: 'b5', areaId: 'a5' }])
  })

  it('is idempotent: a venue with nothing left to stamp writes nothing', async () => {
    const listCandidates = vi.fn().mockResolvedValue([])
    const assign = vi.fn()
    const result = await runBookingAreaMigration({ listCandidates, assign })

    expect(result).toEqual({
      scanned: 0,
      assigned: 0,
      skippedNoSetup: 0,
      skippedDeletedSetup: 0,
      skippedNoArea: 0,
    })
    expect(assign).not.toHaveBeenCalled()
  })

  it('never overwrites a non-null area because the store only lists NULL rows and assigns conditionally', async () => {
    // The planner can only choose from the store's NULL-area candidates; this
    // asserts it passes exactly those ids to the conditional write.
    const { store, assigned } = memoryStore([
      { bookingId: 'legacy', seatingSetupId: 's1', seatingSetup: { areaId: 'a1', deletedAt: null } },
    ])
    await runBookingAreaMigration(store)
    expect(assigned).toEqual([{ bookingId: 'legacy', areaId: 'a1' }])
  })
})

describe('createBookingAreaStore (Prisma-backed)', () => {
  type StorePrisma = Parameters<typeof createBookingAreaStore>[0]

  function fakePrisma(updateCount = 1) {
    const bookingFindMany = vi.fn().mockResolvedValue([
      { id: 'b1', seatingSetupId: 's1' },
      { id: 'b2', seatingSetupId: 's2' },
      { id: 'b3', seatingSetupId: null },
      { id: 'b4', seatingSetupId: 's4' },
      { id: 'b5', seatingSetupId: 's5' },
    ])
    const setupFindMany = vi.fn().mockResolvedValue([
      { id: 's1', areaId: 'a1', deletedAt: null },
      { id: 's2', areaId: 'a2', deletedAt: new Date('2026-01-01T00:00:00Z') },
      { id: 's5', areaId: null, deletedAt: null },
    ])
    const updateMany = vi.fn().mockResolvedValue({ count: updateCount })
    const $transaction = vi.fn(async (ops: Array<Promise<unknown>>) => Promise.all(ops))
    const prisma = {
      booking: { findMany: bookingFindMany, updateMany },
      floorPlanSetup: { findMany: setupFindMany },
      $transaction,
    } as unknown as StorePrisma
    return { prisma, bookingFindMany, setupFindMany, updateMany, $transaction }
  }

  it('reads only NULL-area bookings, batches the setups, and updates only stampable rows', async () => {
    const { prisma, bookingFindMany, setupFindMany, updateMany, $transaction } = fakePrisma()

    const result = await runBookingAreaMigration(createBookingAreaStore(prisma))

    // Only legacy rows can be candidates; a non-null area is never read.
    expect(bookingFindMany).toHaveBeenCalledWith({
      where: { areaId: null },
      select: { id: true, seatingSetupId: true },
    })
    // One batched setup query with deduped ids.
    expect(setupFindMany).toHaveBeenCalledTimes(1)
    expect(setupFindMany).toHaveBeenCalledWith({
      where: { id: { in: ['s1', 's2', 's4', 's5'] } },
      select: { id: true, areaId: true, deletedAt: true },
    })

    expect(result).toEqual({
      scanned: 5,
      assigned: 1,
      skippedNoSetup: 1,
      skippedDeletedSetup: 2,
      skippedNoArea: 1,
    })
    expect($transaction).toHaveBeenCalledTimes(1)
    expect(updateMany).toHaveBeenCalledTimes(1)
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', areaId: null },
      data: { areaId: 'a1' },
    })
  })

  it('reports zero assigned when the conditional write loses a race to a staff save', async () => {
    const { prisma, updateMany } = fakePrisma(0)
    const store = createBookingAreaStore(prisma)

    const assigned = await store.assign([{ bookingId: 'b1', areaId: 'a1' }])

    expect(assigned).toBe(0)
    // The NULL guard is what protects a concurrent staff re-save.
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'b1', areaId: null },
      data: { areaId: 'a1' },
    })
  })
})
