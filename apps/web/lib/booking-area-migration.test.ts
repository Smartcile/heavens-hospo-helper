import { describe, expect, it, vi } from 'vitest'
import {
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
