// Boot backfill for legacy Booking.areaId (#305) — the decision logic, split
// from the executable script so it is testable.
//
// Before #305 a booking could carry a `seatingSetupId` but no `areaId`. Such a
// booking could never block the room it seats in, and restoring it would skip
// the occupancy check. Stamp the room from the setup once:
//   • only `areaId IS NULL` rows are touched — a staff edit or re-save wins;
//   • a soft-deleted (or missing) setup is skipped;
//   • a setup with no room is skipped;
//   • writes are conditional on `areaId` still being NULL, so a concurrent
//     save cannot be overwritten.
//
// Must run AFTER `prisma db push` (the override columns are created by it).

import type { PrismaClient } from '@prisma/client'

export interface BookingAreaCandidate {
  bookingId: string
  seatingSetupId: string | null
  /** The linked setup, including `deletedAt` so the planner can skip purged layouts. */
  seatingSetup: { areaId: string | null; deletedAt: Date | string | null } | null
}

export interface BookingAreaMigrationStore {
  /** Bookings with a NULL areaId (live and soft-deleted — a restore must block). */
  listCandidates(): Promise<BookingAreaCandidate[]>
  /** Stamp only rows still NULL; returns how many actually changed. */
  assign(updates: Array<{ bookingId: string; areaId: string }>): Promise<number>
}

export interface BookingAreaMigrationResult {
  scanned: number
  assigned: number
  skippedNoSetup: number
  skippedDeletedSetup: number
  skippedNoArea: number
}

export async function runBookingAreaMigration(
  store: BookingAreaMigrationStore,
): Promise<BookingAreaMigrationResult> {
  const result: BookingAreaMigrationResult = {
    scanned: 0,
    assigned: 0,
    skippedNoSetup: 0,
    skippedDeletedSetup: 0,
    skippedNoArea: 0,
  }

  const candidates = await store.listCandidates()
  const updates: Array<{ bookingId: string; areaId: string }> = []

  for (const candidate of candidates) {
    result.scanned++
    if (!candidate.seatingSetupId) {
      result.skippedNoSetup++
      continue
    }
    if (!candidate.seatingSetup) {
      result.skippedDeletedSetup++
      continue
    }
    if (candidate.seatingSetup.deletedAt) {
      result.skippedDeletedSetup++
      continue
    }
    if (!candidate.seatingSetup.areaId) {
      result.skippedNoArea++
      continue
    }
    updates.push({ bookingId: candidate.bookingId, areaId: candidate.seatingSetup.areaId })
  }

  if (updates.length > 0) result.assigned = await store.assign(updates)
  return result
}

/** Prisma-backed store used by the boot runner. */
export function createBookingAreaStore(prisma: PrismaClient): BookingAreaMigrationStore {
  return {
    listCandidates: async () => {
      const rows = await prisma.booking.findMany({
        where: { areaId: null },
        select: { id: true, seatingSetupId: true },
      })
      const setupIds = Array.from(
        new Set(rows.map((row) => row.seatingSetupId).filter((id): id is string => !!id)),
      )
      const setups = setupIds.length
        ? await prisma.floorPlanSetup.findMany({
            where: { id: { in: setupIds } },
            select: { id: true, areaId: true, deletedAt: true },
          })
        : []
      const setupById = new Map(setups.map((setup) => [setup.id, setup] as const))
      return rows.map((row) => ({
        bookingId: row.id,
        seatingSetupId: row.seatingSetupId,
        seatingSetup: row.seatingSetupId
          ? setupById.get(row.seatingSetupId) ?? null
          : null,
      }))
    },
    assign: async (updates) => {
      const results = await prisma.$transaction(
        updates.map((update) =>
          prisma.booking.updateMany({
            where: { id: update.bookingId, areaId: null },
            data: { areaId: update.areaId },
          }),
        ),
      )
      let assigned = 0
      for (const result of results) assigned += result.count
      return assigned
    },
  }
}
