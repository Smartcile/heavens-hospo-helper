// Boot backfill for per-area staff plates (#240 PR 2) — the decision logic,
// split from the executable script so it is testable.
//
// Every existing venue-wide plate/request lands in ONE default StaffParkingArea
// named from the venue's `staffCarparkName` (fallback STAFF CARPARK). The rules
// that make it safe to run on every boot:
//   • only rows with a NULL area are touched, so a manager's later MOVE
//     survives every reboot;
//   • the default area is only created while null rows still exist — a venue
//     whose area a manager renamed (and that has no null rows) never gets a
//     second "STAFF CARPARK";
//   • an area found by name (even soft-deleted) is revived, never duplicated;
//   • a venue with no live staff parking data is skipped.
//
// Must run AFTER `prisma db push` (the StaffParkingArea table + nullable FK
// columns are created by it).

import type { PrismaClient } from '@prisma/client'

export const DEFAULT_STAFF_PARKING_AREA_NAME = 'STAFF CARPARK'
export const STAFF_PARKING_AREA_NAME_MAX = 60

/** UPPERCASE area name, falling back to STAFF CARPARK when blank. */
export function defaultStaffAreaName(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim()
  return (trimmed || DEFAULT_STAFF_PARKING_AREA_NAME)
    .toUpperCase()
    .slice(0, STAFF_PARKING_AREA_NAME_MAX)
}

export interface StaffParkingMigrationVenue {
  venueId: string
  staffCarparkName: string | null
}

export interface StaffParkingAreaRow {
  id: string
  deletedAt: Date | string | null
}

export interface StaffParkingAreaMigrationStore {
  /** Venues with staff parking enabled or any live plate/request. */
  listVenues(): Promise<StaffParkingMigrationVenue[]>
  /** Rows (live or historical) still missing an area. */
  countUnassigned(venueId: string): Promise<{ plates: number; requests: number }>
  /** Find an area by name, including soft-deleted rows (unique key spans them). */
  findAreaByName(venueId: string, name: string): Promise<StaffParkingAreaRow | null>
  /** The oldest live area, used when the default name was renamed. */
  findFirstLiveArea(venueId: string): Promise<StaffParkingAreaRow | null>
  createArea(venueId: string, name: string): Promise<StaffParkingAreaRow>
  reviveArea(areaId: string): Promise<void>
  /** Assign only rows whose area is still NULL. */
  assignUnassigned(
    venueId: string,
    areaId: string,
  ): Promise<{ plates: number; requests: number }>
}

export interface StaffParkingAreaMigrationResult {
  venuesProcessed: number
  areasCreated: number
  areasRevived: number
  platesAssigned: number
  requestsAssigned: number
}

export async function runStaffParkingAreaMigration(
  store: StaffParkingAreaMigrationStore,
): Promise<StaffParkingAreaMigrationResult> {
  const result: StaffParkingAreaMigrationResult = {
    venuesProcessed: 0,
    areasCreated: 0,
    areasRevived: 0,
    platesAssigned: 0,
    requestsAssigned: 0,
  }

  for (const venue of await store.listVenues()) {
    const unassigned = await store.countUnassigned(venue.venueId)
    const pendingRows = unassigned.plates + unassigned.requests
    // No null rows means there is nothing to backfill and no reason to create
    // an area (a renamed area must never spawn a second default).
    if (pendingRows === 0) continue

    result.venuesProcessed++

    const name = defaultStaffAreaName(venue.staffCarparkName)
    let area = await store.findAreaByName(venue.venueId, name)

    if (area) {
      if (area.deletedAt) {
        await store.reviveArea(area.id)
        result.areasRevived++
      }
    } else {
      // The default name was renamed: use the venue's existing area instead of
      // creating a duplicate default.
      area = await store.findFirstLiveArea(venue.venueId)
      if (!area) {
        area = await store.createArea(venue.venueId, name)
        result.areasCreated++
      }
    }

    const assigned = await store.assignUnassigned(venue.venueId, area.id)
    result.platesAssigned += assigned.plates
    result.requestsAssigned += assigned.requests
  }

  return result
}

/** Prisma-backed store used by the boot runner. */
export function createStaffParkingAreaStore(prisma: PrismaClient): StaffParkingAreaMigrationStore {
  return {
    listVenues: async () => {
      const venues = await prisma.venue.findMany({
        where: {
          deletedAt: null,
          OR: [
            { ftpSettings: { staffParkingEnabled: true } },
            { staffParkingPlates: { some: { deletedAt: null } } },
            { staffParkingPlateRequests: { some: { deletedAt: null } } },
          ],
        },
        select: {
          id: true,
          ftpSettings: { select: { staffCarparkName: true } },
        },
      })
      return venues.map((venue) => ({
        venueId: venue.id,
        staffCarparkName: venue.ftpSettings?.staffCarparkName ?? null,
      }))
    },
    countUnassigned: async (venueId) => {
      const [plates, requests] = await Promise.all([
        prisma.staffParkingPlate.count({ where: { venueId, staffParkingAreaId: null } }),
        prisma.staffParkingPlateRequest.count({
          where: { venueId, staffParkingAreaId: null },
        }),
      ])
      return { plates, requests }
    },
    findAreaByName: async (venueId, name) =>
      prisma.staffParkingArea.findFirst({
        where: { venueId, name },
        select: { id: true, deletedAt: true },
      }),
    findFirstLiveArea: async (venueId) =>
      prisma.staffParkingArea.findFirst({
        where: { venueId, deletedAt: null },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
        select: { id: true, deletedAt: true },
      }),
    createArea: async (venueId, name) =>
      prisma.staffParkingArea.create({
        data: { venueId, name },
        select: { id: true, deletedAt: true },
      }),
    reviveArea: async (areaId) => {
      await prisma.staffParkingArea.update({
        where: { id: areaId },
        data: { deletedAt: null, isActive: true },
      })
    },
    assignUnassigned: async (venueId, areaId) => {
      const [plates, requests] = await Promise.all([
        prisma.staffParkingPlate.updateMany({
          where: { venueId, staffParkingAreaId: null },
          data: { staffParkingAreaId: areaId },
        }),
        prisma.staffParkingPlateRequest.updateMany({
          where: { venueId, staffParkingAreaId: null },
          data: { staffParkingAreaId: areaId },
        }),
      ])
      return { plates: plates.count, requests: requests.count }
    },
  }
}
