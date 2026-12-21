// Batched roster-warning enrichment for the Clocks list (#542).
//
// One staff read, one StaffVenue read, one family lookup and one Shift read
// per request — never one query per clock row. The result is advisory: the
// caller tolerates a null/missing warning and never blocks any clock action.

import { prisma } from '@hospo-ops/db'
import {
  classifyClockRoster,
  type ClockRosterWarning,
  type RosterShiftInput,
} from '@/lib/clock-roster'
import { shiftDay } from '@/lib/date-nav'
import { staffShareLinkedVenueIds } from '@/lib/clock-transfer'
import { liveSharedSwiftPosFamilyVenueIds } from '@/lib/clock-transfer.server'
import { isAdminOnlyWorkProfile } from '@/lib/staff-profile'
import { venueSharesScope, type SharingVenueLike } from '@/lib/venue-sharing'
import { localTimeParts } from '@/lib/weather'

export interface ClockRosterSessionRow {
  id: string
  staffId: string
  clockIn: Date
  clockOut: Date | null
}

export interface LoadClockRosterWarningsInput {
  venueId: string
  sessions: readonly ClockRosterSessionRow[]
}

interface StaffShareRow {
  id: string
  venueId: string
  workProfile?: string | null
  deletedAt?: Date | string | null
  venue?: {
    id?: string
    isActive?: boolean | null
    deletedAt?: Date | string | null
    sharingEnabled?: boolean | null
    sharingScopes?: unknown
  } | null
}

interface ShiftRow {
  staffId: string
  venueId: string
  date: Date
  startTime: string
  endTime: string
  status?: string | null
  position?: { name?: string | null } | null
  venue?: { name?: string | null; timezone?: string | null } | null
}

export async function loadClockRosterWarnings(
  input: LoadClockRosterWarningsInput,
): Promise<Map<string, ClockRosterWarning | null>> {
  const warnings = new Map<string, ClockRosterWarning | null>()
  if (input.sessions.length === 0) return warnings

  const staffIds = [...new Set(input.sessions.map((row) => row.staffId).filter(Boolean))]
  const venue = await prisma.venue.findUnique({
    where: { id: input.venueId },
    select: { name: true, timezone: true },
  })
  const defaultTimezone = process.env.DEFAULT_TIMEZONE?.trim() || 'Pacific/Auckland'
  const clockTimezone = venue?.timezone?.trim() || defaultTimezone

  if (staffIds.length === 0) {
    for (const row of input.sessions) warnings.set(row.id, null)
    return warnings
  }

  const [staffRows, linkRows, familyIds] = await Promise.all([
    prisma.staff.findMany({
      where: { id: { in: staffIds } },
      select: {
        id: true,
        venueId: true,
        workProfile: true,
        deletedAt: true,
        venue: {
          select: {
            id: true,
            isActive: true,
            deletedAt: true,
            sharingEnabled: true,
            sharingScopes: true,
          },
        },
      },
    }) as Promise<StaffShareRow[]>,
    prisma.staffVenue.findMany({
      where: {
        staffId: { in: staffIds },
        deletedAt: null,
        venue: { deletedAt: null, isActive: true },
      },
      select: { staffId: true, venueId: true },
    }) as Promise<{ staffId: string; venueId: string }[]>,
    liveSharedSwiftPosFamilyVenueIds(input.venueId),
  ])

  const linksByStaff = new Map<string, string[]>()
  for (const link of Array.isArray(linkRows) ? linkRows : []) {
    const list = linksByStaff.get(link.staffId) ?? []
    list.push(link.venueId)
    linksByStaff.set(link.staffId, list)
  }
  const staffById = new Map(
    (Array.isArray(staffRows) ? staffRows : []).map((staff) => [staff.id, staff]),
  )
  const familyOthers = (Array.isArray(familyIds) ? familyIds : []).filter(
    (id) => id !== input.venueId,
  )

  const linkedByStaff = new Map<string, string[]>()
  const linkedVenueUnion = new Set<string>()
  const shiftStaffIds = new Set<string>()

  for (const staffId of staffIds) {
    const staff = staffById.get(staffId)
    if (!staff || staff.deletedAt || isAdminOnlyWorkProfile(staff.workProfile)) continue
    const links = linksByStaff.get(staffId) ?? []
    const homeSharesStaff = venueSharesScope(staff.venue as SharingVenueLike, 'STAFF')
    const sharedVenueIds = homeSharesStaff ? links : []
    const staffShareIds = staffShareLinkedVenueIds({
      homeVenueId: staff.venueId,
      sharedVenueIds,
      sourceVenueId: input.venueId,
    })
    const linked = [...new Set([...familyOthers, ...staffShareIds])].filter(
      (id) => id !== input.venueId,
    )
    linkedByStaff.set(staffId, linked)
    shiftStaffIds.add(staffId)
    for (const venueId of linked) linkedVenueUnion.add(venueId)
  }

  for (const row of input.sessions) {
    if (!linkedByStaff.has(row.staffId)) warnings.set(row.id, null)
  }
  if (shiftStaffIds.size === 0) return warnings

  const dateKeys = [
    ...new Set(
      input.sessions
        .filter((row) => shiftStaffIds.has(row.staffId))
        .map((row) => localTimeParts(row.clockIn, clockTimezone).dateKey),
    ),
  ]
  // Previous local day too: an overnight shift dated yesterday can still cover
  // an after-midnight clock-in.
  const shiftDateKeys = [
    ...new Set(dateKeys.flatMap((key) => [shiftDay(key, -1), key])),
  ].sort()
  const shiftVenueIds = [input.venueId, ...[...linkedVenueUnion].sort()]
  const rawShifts = (await prisma.shift.findMany({
    where: {
      staffId: { in: [...shiftStaffIds] },
      status: 'PUBLISHED',
      deletedAt: null,
      date: { in: shiftDateKeys.map((key) => new Date(`${key}T00:00:00.000Z`)) },
      venueId: { in: shiftVenueIds },
    },
    select: {
      staffId: true,
      venueId: true,
      date: true,
      startTime: true,
      endTime: true,
      status: true,
      position: { select: { name: true } },
      venue: { select: { name: true, timezone: true } },
    },
  })) as ShiftRow[] | null

  const shiftsByStaff = new Map<string, RosterShiftInput[]>()
  for (const row of Array.isArray(rawShifts) ? rawShifts : []) {
    const mapped: RosterShiftInput = {
      staffId: row.staffId,
      venueId: row.venueId,
      venueName: row.venue?.name ?? row.venueId,
      venueTimezone: row.venue?.timezone ?? null,
      date: row.date,
      startTime: row.startTime,
      endTime: row.endTime,
      status: row.status ?? null,
      positionName: row.position?.name ?? null,
    }
    const list = shiftsByStaff.get(row.staffId) ?? []
    list.push(mapped)
    shiftsByStaff.set(row.staffId, list)
  }

  for (const row of input.sessions) {
    if (!linkedByStaff.has(row.staffId)) continue
    const staff = staffById.get(row.staffId)
    const warning = classifyClockRoster({
      clockVenueId: input.venueId,
      clockVenueTimezone: clockTimezone,
      defaultTimezone,
      clockIn: row.clockIn,
      clockOut: row.clockOut,
      staffWorkProfile: staff?.workProfile ?? null,
      staffDeletedAt: staff?.deletedAt ?? null,
      linkedVenueIds: linkedByStaff.get(row.staffId) ?? [],
      shifts: shiftsByStaff.get(row.staffId) ?? [],
    })
    warnings.set(row.id, warning)
  }
  return warnings
}
