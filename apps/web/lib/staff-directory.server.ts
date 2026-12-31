// Server half of the staff directory + per-person summary — Prisma-backed,
// never imported by a client component. One builder feeds both the manager-only
// worker page (/w/team) and the admin Team → Staff SUMMARY drawer, so the phone
// and web surfaces show identical information.
//
// Every summary box is permission-stripped server-side using the viewer's
// effective grants at the session venue: a denied box's query is not even run
// and its data is omitted from the payload (rendered as NO ACCESS).
// Query shape is fixed/batched: one directory query, or one parallel batch per
// allowed box — never a per-box N+1.

import { prisma, type Prisma } from '@hospo-ops/db'
import { staffShareSourceVenueIds, staffVenueAccessWhere, liveSharedVenueIdsForStaff } from '@/lib/staff-venues.server'
import { operationalStaffWhere, normaliseWorkProfile } from '@/lib/staff-profile'
import { effectiveGrants } from '@/lib/permissions'
import { resolveFtpContext, type FtpContext } from '@/lib/ftp-source.server'
import { trainingStatusForVenue } from '@/lib/training-status.server'
import { guideWarningsForVenue } from '@/lib/guide-warnings.server'
import { mapAvailabilityEntry } from '@/lib/availability.server'
import { availabilityState } from '@/lib/availability'
import { listStaffBreaches } from '@/lib/staff-breach.server'
import { listLicences } from '@/lib/licences.server'
import { listStaffCallsForVenue } from '@/lib/staff-calls.server'
import { completionReportWheres } from '@/lib/report-filters'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import {
  ACTIVITY_SUMMARY_WINDOW_DAYS,
  AVAILABILITY_SUMMARY_WINDOW_DAYS,
  SHIFT_SUMMARY_WINDOW_DAYS,
  STAFF_DIRECTORY_MAX_STAFF,
  buildStaffSummary,
  summaryBoxPermissions,
  summariseStaffAccess,
  type AccessSummaryData,
  type ActivitySummaryData,
  type AvailabilitySummaryData,
  type AvailabilitySummaryDay,
  type BreachesSummaryData,
  type ContactSummaryData,
  type LicencesSummaryData,
  type ParkingSummaryData,
  type ShiftsSummaryData,
  type StaffAccessVenueInput,
  type StaffDirectoryPayload,
  type StaffDirectoryTile,
  type StaffSummary,
  type StaffSummaryPerson,
  type TrainingSummaryData,
  type SummaryAvailabilityState,
} from '@/lib/staff-directory'
import type { WarningKind } from '@/lib/guide-warnings'

export interface StaffDirectoryVenueRow {
  id: string
  name: string
  timezone?: string | null
}

function addDaysKey(key: string, days: number): string {
  const d = new Date(`${key}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

function addDaysDate(key: string, days: number): Date {
  return new Date(`${addDaysKey(key, days)}T00:00:00.000Z`)
}

function personName(firstName: string, lastName: string): string {
  return `${firstName} ${lastName}`.trim()
}

function mapTile(row: {
  id: string
  firstName: string
  lastName: string
  workProfile: string
  isActive: boolean
  venueId: string
  venue: { name: string } | null
  positions: { position: { id: string; name: string; colour: string | null } }[]
}, viewingVenueId: string): StaffDirectoryTile {
  return {
    id: row.id,
    firstName: row.firstName,
    lastName: row.lastName,
    name: personName(row.firstName, row.lastName),
    workProfile: normaliseWorkProfile(row.workProfile),
    isActive: row.isActive,
    venueId: row.venueId,
    venueName: row.venue?.name ?? null,
    shared: row.venueId !== viewingVenueId,
    positions: row.positions.map((p) => ({
      id: p.position.id,
      name: p.position.name,
      colour: p.position.colour ?? null,
    })),
  }
}

/**
 * The directory tiles for a venue: operational staff (home + live shared-in),
 * ADMIN_ONLY excluded, grouped later by derived Position. One staff query.
 */
export async function staffDirectoryForVenue(venueId: string): Promise<StaffDirectoryPayload | null> {
  const [venue, sourceVenueIds] = await Promise.all([
    prisma.venue.findFirst({
      where: { id: venueId, deletedAt: null },
      select: { id: true, name: true },
    }),
    staffShareSourceVenueIds(),
  ])
  if (!venue) return null

  const [staff, positions] = await Promise.all([
    prisma.staff.findMany({
      where: {
        deletedAt: null,
        ...operationalStaffWhere(),
        ...staffVenueAccessWhere([venueId], sourceVenueIds),
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        workProfile: true,
        isActive: true,
        venueId: true,
        venue: { select: { name: true } },
        positions: {
          select: { position: { select: { id: true, name: true, colour: true } } },
        },
      },
      orderBy: [
        { sortOrder: { sort: 'asc', nulls: 'last' } },
        { firstName: 'asc' },
        { lastName: 'asc' },
      ],
      take: STAFF_DIRECTORY_MAX_STAFF,
    }),
    prisma.position.findMany({
      where: { venueId, deletedAt: null, isActive: true },
      select: { id: true, name: true, colour: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
  ])

  return {
    venueId: venue.id,
    venueName: venue.name,
    count: staff.length,
    staff: staff.map((row) => mapTile(row, venueId)),
    positions: positions.map((p) => ({ id: p.id, name: p.name, colour: p.colour ?? null })),
  }
}

export interface StaffSummaryViewer {
  staffId: string
  /**
   * Resolved worker-profile keys at the venue (worker route only). Grants the
   * worker-side contact box and LOG CALL; the admin summary route omits it so
   * admin contact access rides on `team.staff.contacts`.
   */
  viewerWorkerKeys?: string[]
  /**
   * Admin summary path only: allow ADMIN_ONLY people in the target lookup.
   * Worker directory/summary stays operational-only.
   */
  includeAdminOnly?: boolean
}

const TARGET_STAFF_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  workProfile: true,
  isActive: true,
  venueId: true,
  venue: { select: { name: true } },
  positions: { select: { position: { select: { id: true, name: true, colour: true } } } },
} as const

// ── Per-box loaders (only called when the viewer is allowed that box) ──────

async function loadTraining(venueId: string, staffId: string): Promise<TrainingSummaryData> {
  const [status, warnings] = await Promise.all([
    trainingStatusForVenue(venueId),
    guideWarningsForVenue(venueId, { staffId }),
  ])
  const row = status?.staff.find((s) => s.id === staffId) ?? null
  const mine = (warnings?.warnings ?? []).filter((w) => w.staffId === staffId)
  const countKind = (kind: WarningKind) => mine.filter((w) => w.kind === kind).length
  return {
    requiredCount: row?.requiredCount ?? 0,
    completedCount: row?.completedCount ?? 0,
    missingCount: row?.missingCount ?? 0,
    staleCount: row?.staleCount ?? 0,
    openFollowUps: row?.openFollowUps ?? countKind('FOLLOW_UP'),
    signOffPending: countKind('SIGN_OFF_PENDING'),
    overdue: countKind('OVERDUE'),
    retrainRequests: countKind('RETRAIN_REQUESTED'),
    level:
      row?.level ??
      (mine.some((w) => w.severity === 'CRITICAL')
        ? 'RED'
        : mine.length > 0
          ? 'YELLOW'
          : 'GREEN'),
    missingGuides: row?.missingGuides ?? [],
    staleGuides: row?.staleGuides ?? [],
  }
}

async function loadShifts(venueId: string, staffId: string, today: string): Promise<ShiftsSummaryData> {
  const from = addDaysDate(today, 0)
  const to = addDaysDate(today, SHIFT_SUMMARY_WINDOW_DAYS)
  const [shifts, claims] = await Promise.all([
    prisma.shift.findMany({
      where: {
        venueId,
        staffId,
        deletedAt: null,
        status: 'PUBLISHED',
        date: { gte: from, lte: to },
      },
      select: {
        id: true,
        date: true,
        startTime: true,
        endTime: true,
        tag: true,
        note: true,
        position: { select: { name: true } },
      },
      orderBy: [{ date: 'asc' }, { startTime: 'asc' }],
      take: 60,
    }),
    prisma.openShiftClaim.findMany({
      where: {
        venueId,
        staffId,
        deletedAt: null,
        status: { in: ['PENDING', 'APPROVED'] },
      },
      select: { status: true },
      take: 200,
    }),
  ])
  return {
    items: shifts.map((s) => ({
      id: s.id,
      date: formatDateKey(s.date),
      startTime: s.startTime,
      endTime: s.endTime,
      positionName: s.position?.name ?? null,
      tag: s.tag ?? null,
      note: s.note ?? null,
    })),
    pendingClaims: claims.filter((c) => c.status === 'PENDING').length,
    approvedClaims: claims.filter((c) => c.status === 'APPROVED').length,
  }
}

async function loadAvailability(
  venueId: string,
  staffId: string,
  today: string,
): Promise<AvailabilitySummaryData> {
  const from = addDaysDate(today, 0)
  const to = new Date(`${addDaysKey(today, AVAILABILITY_SUMMARY_WINDOW_DAYS)}T23:59:59.999Z`)
  const [rows, pendingRequests] = await Promise.all([
    prisma.staffAvailability.findMany({
      where: { staffId, venueId, deletedAt: null, date: { gte: from, lte: to } },
      orderBy: { date: 'asc' },
    }),
    prisma.availabilityEditRequest.count({
      where: { staffId, venueId, status: 'PENDING', deletedAt: null },
    }),
  ])
  const byDate = new Map(rows.map((row) => [formatDateKey(row.date), mapAvailabilityEntry(row)]))
  const days: AvailabilitySummaryDay[] = []
  for (let i = 0; i <= AVAILABILITY_SUMMARY_WINDOW_DAYS; i += 1) {
    const date = addDaysKey(today, i)
    const entry = byDate.get(date)
    const state = availabilityState(entry) as SummaryAvailabilityState
    days.push({
      date,
      state,
      // PARTIAL (free part of the day) counts as available.
      available: state === 'AVAILABLE' || state === 'PARTIAL',
      timeOff: entry?.timeOff === true,
      status: entry?.status ?? null,
    })
  }
  return { today: days[0], days, pendingRequests }
}

async function loadActivity(
  venueId: string,
  staffId: string,
  today: string,
): Promise<ActivitySummaryData> {
  const since = addDaysKey(today, -ACTIVITY_SUMMARY_WINDOW_DAYS)
  const { done } = completionReportWheres({ venueId, staffId, from: since, to: today })
  const sinceDate = addDaysDate(since, 0)
  const [tasksDone, guideCompletions, noticeAcks, clocks] = await Promise.all([
    prisma.taskCompletion.count({ where: done as Prisma.TaskCompletionWhereInput }),
    prisma.guideCompletion.count({
      where: { staffId, completedAt: { gte: sinceDate }, guide: { venueId } },
    }),
    prisma.noticeAck.count({
      where: { staffId, ackedAt: { gte: sinceDate }, notice: { venueId } },
    }),
    prisma.timeClock.findMany({
      where: {
        staffId,
        venueId,
        approvalStatus: 'APPROVED',
        deletedAt: null,
        clockIn: { gte: sinceDate },
        clockOut: { not: null },
      },
      select: { clockIn: true, clockOut: true, breaksMinutes: true },
      take: 500,
    }),
  ])
  let minutes = 0
  for (const clock of clocks) {
    if (!clock.clockOut) continue
    const raw = clock.clockOut.getTime() - clock.clockIn.getTime() - (clock.breaksMinutes ?? 0) * 60_000
    if (raw > 0) minutes += raw / 60_000
  }
  return {
    since,
    tasksDone,
    guideCompletions,
    noticeAcks,
    approvedClockHours: Math.round((minutes / 60) * 10) / 10,
    approvedClockSessions: clocks.length,
  }
}

async function loadBreaches(venueId: string, staffId: string): Promise<BreachesSummaryData> {
  const rows = await listStaffBreaches(venueId, { staffId })
  return {
    total: rows.length,
    open: rows.filter((row) => row.status === 'OPEN').length,
    items: rows.slice(0, 20).map((row) => ({
      id: row.id,
      kind: row.kind,
      severity: row.severity,
      status: row.status,
      occurredOn: row.occurredOn,
      summary: row.summary,
      acknowledged: !!row.acknowledgedAt,
    })),
  }
}

async function loadParking(staffId: string, context: FtpContext): Promise<ParkingSummaryData> {
  const effectiveVenueId = context.effectiveVenueId
  const [plates, pendingRequests] = await Promise.all([
    prisma.staffParkingPlate.findMany({
      where: { venueId: effectiveVenueId, staffId, deletedAt: null },
      select: { id: true, plate: true, status: true, area: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
    prisma.staffParkingPlateRequest.findMany({
      where: { venueId: effectiveVenueId, staffId, status: 'PENDING', deletedAt: null },
      select: { id: true, plate: true, area: { select: { name: true } } },
      orderBy: { createdAt: 'desc' },
      take: 20,
    }),
  ])
  return {
    plates: plates.map((plate) => ({
      id: plate.id,
      plate: plate.plate,
      status: plate.status,
      areaName: plate.area?.name ?? null,
    })),
    pendingRequests: pendingRequests.map((request) => ({
      id: request.id,
      plate: request.plate,
      areaName: request.area?.name ?? null,
    })),
    sharedFrom: context.sharedFrom,
    staffParkingEnabled: true,
  }
}

async function loadLicences(
  venueId: string,
  staffId: string,
  today: string,
): Promise<LicencesSummaryData> {
  const { items } = await listLicences({ venueId, today, filters: { staffId } })
  return {
    total: items.length,
    expiring: items.filter((item) => item.status === 'EXPIRING' || item.status === 'EXPIRES_TODAY').length,
    expired: items.filter((item) => item.status === 'EXPIRED').length,
    items: items.slice(0, 20).map((item) => ({
      id: item.id,
      typeName: item.typeName,
      licenceNumber: item.licenceNumber,
      expiresOn: item.expiresOn,
      status: item.status,
    })),
  }
}

async function loadContact(venueId: string, staffId: string): Promise<ContactSummaryData> {
  const [person, calls] = await Promise.all([
    prisma.staff.findUnique({
      where: { id: staffId },
      select: {
        phone: true,
        contactEmail: true,
        address: true,
        emergencyContactName: true,
        emergencyContactPhone: true,
        emergencyContactRelationship: true,
      },
    }),
    listStaffCallsForVenue(venueId, staffId),
  ])
  return {
    phone: person?.phone ?? null,
    contactEmail: person?.contactEmail ?? null,
    address: person?.address ?? null,
    emergencyContactName: person?.emergencyContactName ?? null,
    emergencyContactPhone: person?.emergencyContactPhone ?? null,
    emergencyContactRelationship: person?.emergencyContactRelationship ?? null,
    calls,
  }
}

async function loadAccess(
  staffId: string,
  viewingVenueId: string,
  canEdit: boolean,
): Promise<AccessSummaryData | undefined> {
  const detail = await prisma.staff.findUnique({
    where: { id: staffId },
    select: {
      workProfile: true,
      venueId: true,
      staffVenues: { where: { deletedAt: null }, select: { venueId: true } },
      accessRoles: {
        where: { deletedAt: null },
        select: {
          venueId: true,
          role: {
            select: {
              id: true,
              name: true,
              deletedAt: true,
              isActive: true,
              permissions: { select: { permissionKey: true } },
            },
          },
        },
      },
      workerProfileAssignments: {
        where: { deletedAt: null },
        select: {
          venueId: true,
          profile: {
            select: {
              id: true,
              name: true,
              isActive: true,
              deletedAt: true,
              permissions: {
                where: { deletedAt: null },
                select: { permissionKey: true },
              },
            },
          },
        },
      },
    },
  })
  if (!detail) return undefined

  const workProfile = normaliseWorkProfile(detail.workProfile)
  const sharedIds = await liveSharedVenueIdsForStaff(staffId)
  // Include the person's home venue, live shared links, and the viewing venue
  // when the person is in scope there (so a manager sees the venue they share
  // into). Sorted home first then by venue name below.
  const venueIdSet = new Set<string>([detail.venueId, ...sharedIds])
  if (detail.venueId === viewingVenueId) venueIdSet.add(viewingVenueId)
  for (const row of detail.staffVenues) {
    if (sharedIds.includes(row.venueId)) venueIdSet.add(row.venueId)
  }
  const venueIds = [...venueIdSet]
  const venues = venueIds.length
    ? await prisma.venue.findMany({
        where: { id: { in: venueIds } },
        select: { id: true, name: true },
      })
    : []
  const venueNameById = new Map(venues.map((v) => [v.id, v.name]))

  const liveRoles = detail.accessRoles.filter(
    (assignment) =>
      assignment.role &&
      assignment.role.deletedAt === null &&
      assignment.role.isActive,
  )
  const inputs: StaffAccessVenueInput[] = venueIds
    .map((venueId) => {
      const assignment = liveRoles.find((row) => row.venueId === venueId) ?? null
      const customRole = assignment?.role
        ? {
            id: assignment.role.id,
            name: assignment.role.name,
            permissionKeys: assignment.role.permissions.map((p) => p.permissionKey),
          }
        : null
      const workerAssignment =
        detail.workerProfileAssignments.find((row) => row.venueId === venueId) ?? null
      const workerProfileRow = workerAssignment?.profile ?? null
      const workerLive =
        !!workerProfileRow && workerProfileRow.deletedAt === null && workerProfileRow.isActive
      const isHome = venueId === detail.venueId
      return {
        venueId,
        venueName: venueNameById.get(venueId) ?? venueId,
        isHome,
        operationalShare: !isHome && workProfile !== 'ADMIN_ONLY' && sharedIds.includes(venueId),
        adminAccessLink:
          isHome || (workProfile === 'ADMIN_ONLY' && sharedIds.includes(venueId)),
        customRole,
        workerProfile: workerLive && workerProfileRow
          ? {
              id: workerProfileRow.id,
              name: workerProfileRow.name,
              permissionKeys: workerProfileRow.permissions.map((p) => p.permissionKey),
            }
          : null,
        workerProfileDead: !!workerAssignment && !workerLive,
      }
    })
    .sort((a, b) => {
      if (a.isHome !== b.isHome) return a.isHome ? -1 : 1
      return a.venueName.localeCompare(b.venueName)
    })

  return summariseStaffAccess({
    workProfile: detail.workProfile,
    canEdit,
    venues: inputs,
  })
}

/**
 * The per-person summary for a staff member at a venue. Returns null when the
 * venue or target is missing / out of scope (directory scope = operational
 * staff at the venue, home + live shared-in, ADMIN_ONLY excluded).
 */
export async function staffSummaryForVenue(
  venueId: string,
  staffId: string,
  viewer: StaffSummaryViewer,
): Promise<StaffSummary | null> {
  const [venue, sourceVenueIds] = await Promise.all([
    prisma.venue.findFirst({
      where: { id: venueId, deletedAt: null },
      select: { id: true, name: true, timezone: true },
    }),
    staffShareSourceVenueIds(),
  ])
  if (!venue) return null
  const today = formatDateKey(getTodayDate(venue.timezone ?? 'Pacific/Auckland'))

  const target = await prisma.staff.findFirst({
    where: {
      id: staffId,
      deletedAt: null,
      ...(viewer.includeAdminOnly ? {} : operationalStaffWhere()),
      ...staffVenueAccessWhere([venueId], sourceVenueIds),
    },
    select: TARGET_STAFF_SELECT,
  })
  if (!target) return null

  // Viewer's effective grants at the session venue (#631: access-role keys only).
  const viewerGrants = (await effectiveGrants(viewer.staffId, venueId)).grants
  const viewerWorkerKeys = viewer.viewerWorkerKeys ?? []
  const canLogCall = viewerWorkerKeys.includes('worker.team.call')

  // Staff parking resolves through the FTP source venue; a broken share fails
  // closed so consumer-side leftovers never show.
  let staffParkingEnabled = false
  let ftpShareBroken = false
  let ftpContext: FtpContext | null = null
  try {
    const resolved = await resolveFtpContext(venueId)
    if (!resolved.ok) {
      ftpShareBroken = true
    } else {
      ftpContext = resolved.context
      const settings = await prisma.ftpSettings.findUnique({
        where: { venueId: resolved.context.effectiveVenueId },
        select: { staffParkingEnabled: true, deletedAt: true },
      })
      staffParkingEnabled = Boolean(settings && !settings.deletedAt && settings.staffParkingEnabled)
    }
  } catch {
    ftpShareBroken = true
  }

  const permissions = summaryBoxPermissions({
    viewerGrants,
    viewerWorkerKeys,
    staffParkingEnabled,
    ftpShareBroken,
  })

  const [
    training,
    shifts,
    availability,
    activity,
    breaches,
    parking,
    licences,
    access,
    contact,
  ] = await Promise.all([
      permissions.training.allowed ? loadTraining(venueId, staffId) : Promise.resolve(undefined),
      permissions.shifts.allowed
        ? loadShifts(venueId, staffId, today)
        : Promise.resolve(undefined),
      permissions.availability.allowed
        ? loadAvailability(venueId, staffId, today)
        : Promise.resolve(undefined),
      permissions.activity.allowed
        ? loadActivity(venueId, staffId, today)
        : Promise.resolve(undefined),
      permissions.breaches.allowed
        ? loadBreaches(venueId, staffId)
        : Promise.resolve(undefined),
      permissions.parking.allowed && ftpContext
        ? loadParking(staffId, ftpContext)
        : Promise.resolve(undefined),
      permissions.licences.allowed
        ? loadLicences(venueId, staffId, today)
        : Promise.resolve(undefined),
      permissions.access.allowed
        ? loadAccess(staffId, venueId, viewerGrants.includes('team.staff.access'))
        : Promise.resolve(undefined),
      permissions.contact.allowed
        ? loadContact(venueId, staffId)
        : Promise.resolve(undefined),
    ])

  const person: StaffSummaryPerson = {
    id: target.id,
    firstName: target.firstName,
    lastName: target.lastName,
    name: personName(target.firstName, target.lastName),
    workProfile: normaliseWorkProfile(target.workProfile),
    isActive: target.isActive,
    venueId: target.venueId,
    venueName: target.venue?.name ?? null,
    shared: target.venueId !== venueId,
    positions: target.positions.map((p) => ({
      id: p.position.id,
      name: p.position.name,
      colour: p.position.colour ?? null,
    })),
  }

  return buildStaffSummary({
    venueId: venue.id,
    venueName: venue.name,
    today,
    generatedAt: new Date().toISOString(),
    person,
    permissions,
    canLogCall,
    training,
    shifts,
    availability,
    activity,
    breaches,
    parking,
    licences,
    access,
    contact,
  })
}
