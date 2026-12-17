// Staff directory + per-person summary — pure, Prisma-free and client-safe.
// The same typings and builders feed the manager-only worker page (/w/team) and
// the admin Team → Staff SUMMARY drawer, so the phone and web surfaces cannot
// drift. All data is gathered server-side by `lib/staff-directory.server.ts`;
// the per-box permission matrix lives here so it is unit-tested in isolation
// and denied boxes are stripped (never CSS-hidden).

import {
  buildStaffGroups,
  collectPositions,
  type StaffGroup,
  type StaffGroupPosition,
} from '@/lib/staff-groups'
import { normaliseWorkProfile, type StaffWorkProfile } from '@/lib/staff-profile'
import { baselineWorkerKeys, intersectWorkerProfileKeys, resolveWorkerAccess } from '@/lib/worker-access'
import {
  WORKER_PERMISSION_TREE,
  normaliseWorkerPermissionKeys,
  workerAreaKeyOf,
  workerAreaLabel,
} from '@/lib/worker-permissions/registry'
import {
  completeGrantSet,
  PERMISSION_TREE,
  areaKeyOfPermissionKey,
} from '@/lib/permissions/registry'

export const STAFF_DIRECTORY_MAX_STAFF = 500
export const SHIFT_SUMMARY_WINDOW_DAYS = 14
export const AVAILABILITY_SUMMARY_WINDOW_DAYS = 7
export const ACTIVITY_SUMMARY_WINDOW_DAYS = 30

// ── Directory ──────────────────────────────────────────────────────────────

export interface StaffDirectoryPosition {
  id: string
  name: string
  colour: string | null
}

export interface StaffDirectoryTile {
  id: string
  firstName: string
  lastName: string
  name: string
  role: string
  workProfile: StaffWorkProfile
  isActive: boolean
  /** Home venue id. */
  venueId: string
  /** Home venue name (drives the SHARED badge). */
  venueName: string | null
  /** True when listed at the session venue via a live staff share. */
  shared: boolean
  positions: StaffDirectoryPosition[]
}

export interface StaffDirectoryPayload {
  venueId: string
  venueName: string
  count: number
  staff: StaffDirectoryTile[]
  /** Ordered venue positions (Position.sortOrder) — falls back to encounter order. */
  positions: StaffDirectoryPosition[]
}

/** Group directory tiles by their highest-ranked held Position. */
export function buildStaffDirectoryGroups(
  staff: StaffDirectoryTile[],
  positions: StaffDirectoryPosition[],
): StaffGroup<StaffDirectoryTile>[] {
  const ordered: StaffGroupPosition[] =
    positions.length > 0
      ? positions
      : collectPositions(staff, (s) => s.positions).map((p) => ({
          id: p.id,
          name: p.name,
          colour: p.colour ?? null,
        }))
  return buildStaffGroups(staff, ordered)
}

// ── Summary box keys / labels ──────────────────────────────────────────────

export const STAFF_SUMMARY_BOX_KEYS = [
  'training',
  'shifts',
  'availability',
  'activity',
  'breaches',
  'parking',
  'licences',
  'access',
] as const

export type StaffSummaryBoxKey = (typeof STAFF_SUMMARY_BOX_KEYS)[number]

export const STAFF_SUMMARY_BOX_LABELS: Record<StaffSummaryBoxKey, string> = {
  training: 'TRAINING',
  shifts: 'SHIFTS',
  availability: 'AVAILABILITY',
  activity: 'ACTIVITY',
  breaches: 'STAFF BREACHES',
  parking: 'PARKING',
  licences: 'LICENCES',
  access: 'PERMISSIONS & ACCESS',
}

export type StaffSummaryTone = 'neutral' | 'good' | 'warn' | 'bad'

export interface StaffSummaryBox {
  key: StaffSummaryBoxKey
  label: string
  /** False = the viewer may not see this section; data is stripped server-side. */
  allowed: boolean
  /** Plain reason shown instead of data (e.g. NO ACCESS). */
  reason: string | null
  headline: string
  lines: string[]
  tone: StaffSummaryTone
}

export const SUMMARY_NO_ACCESS = 'NO ACCESS'

// ── Per-box detail data ────────────────────────────────────────────────────

export interface TrainingSummaryData {
  requiredCount: number
  completedCount: number
  missingCount: number
  staleCount: number
  openFollowUps: number
  signOffPending: number
  overdue: number
  retrainRequests: number
  level: 'GREEN' | 'YELLOW' | 'RED'
  missingGuides: string[]
  staleGuides: string[]
}

export interface ShiftSummaryItem {
  id: string
  date: string
  startTime: string
  endTime: string
  positionName: string | null
  tag: string | null
  note: string | null
}

export interface ShiftsSummaryData {
  items: ShiftSummaryItem[]
  pendingClaims: number
  approvedClaims: number
}

export type SummaryAvailabilityState = 'AVAILABLE' | 'PARTIAL' | 'UNAVAILABLE' | 'DEFAULT'

export interface AvailabilitySummaryDay {
  date: string
  state: SummaryAvailabilityState
  /** PARTIAL counts as available: some free time exists. */
  available: boolean
  timeOff: boolean
  status: string | null
}

export interface AvailabilitySummaryData {
  today: AvailabilitySummaryDay
  days: AvailabilitySummaryDay[]
  pendingRequests: number
}

export interface ActivitySummaryData {
  since: string
  tasksDone: number
  guideCompletions: number
  noticeAcks: number
  approvedClockHours: number
  approvedClockSessions: number
}

export interface BreachSummaryItem {
  id: string
  kind: string
  severity: string
  status: string
  occurredOn: string
  summary: string
  acknowledged: boolean
}

export interface BreachesSummaryData {
  total: number
  open: number
  items: BreachSummaryItem[]
}

export interface ParkingSummaryPlate {
  id: string
  plate: string
  status: string
  areaName: string | null
}

export interface ParkingSummaryRequest {
  id: string
  plate: string
  areaName: string | null
}

export interface ParkingSummaryData {
  plates: ParkingSummaryPlate[]
  pendingRequests: ParkingSummaryRequest[]
  sharedFrom: { venueId: string; venueName: string } | null
  staffParkingEnabled: boolean
}

export interface LicenceSummaryItem {
  id: string
  typeName: string
  licenceNumber: string | null
  expiresOn: string | null
  status: string
}

export interface LicencesSummaryData {
  total: number
  expiring: number
  expired: number
  items: LicenceSummaryItem[]
}

export interface AccessRoleSummary {
  id: string
  name: string
  permissionKeys: string[]
}

export interface WorkerProfileSummary {
  id: string
  name: string
  permissionKeys: string[]
}

export interface StaffAccessVenueInput {
  venueId: string
  venueName: string
  isHome: boolean
  /** Live shared-staff link at this venue (operational share). */
  operationalShare: boolean
  /** Live admin-access link (ADMIN_ONLY bypass) or home venue. */
  adminAccessLink: boolean
  manualGrants: string[]
  customRole: AccessRoleSummary | null
  workerProfile: WorkerProfileSummary | null
  /** True when an assignment exists but the profile is missing/deleted/inactive. */
  workerProfileDead?: boolean
  anyRoleAssigned: boolean
}

export interface StaffAccessVenueSummary {
  venueId: string
  venueName: string
  isHome: boolean
  venueAccess: 'HOME' | 'SHARED STAFF' | 'ADMIN ACCESS'
  restricted: boolean
  customRoleName: string | null
  customRoleKeys: string[]
  manualGrantCount: number
  adminAccess: boolean
  adminAreas: string[]
  workerProfileName: string | null
  workerKeyCount: number
  workerAreas: string[]
  workerIsDefault: boolean
  workerIsAdminOverride: boolean
  workerDenied: boolean
}

export interface AccessSummaryData {
  role: string
  workProfile: StaffWorkProfile
  restricted: boolean
  effectivelyRestricted: boolean
  adminOverride: boolean
  /** True only for an ADMIN viewer — the editable Access drawer stays ADMIN-only. */
  canEdit: boolean
  venues: StaffAccessVenueSummary[]
}

export interface StaffAccessSummaryInput {
  role: string
  workProfile?: string | null
  staffRestricted: boolean
  viewerRole: string
  venues: StaffAccessVenueInput[]
}

/** Distinct admin permission AREA labels for a set of granted keys. */
export function adminAreaLabelsFromKeys(keys: readonly string[]): string[] {
  const areaKeys = new Set<string>()
  for (const key of keys) {
    const area = areaKeyOfPermissionKey(key)
    if (area) areaKeys.add(area)
  }
  return PERMISSION_TREE.filter((area) => areaKeys.has(area.key)).map((area) => area.label)
}

/** Distinct worker AREA labels for a set of granted worker keys, in registry order. */
export function workerAreaLabelsFromKeys(keys: readonly string[]): string[] {
  const areaKeys = new Set<string>()
  for (const key of keys) {
    const area = workerAreaKeyOf(key)
    if (area) areaKeys.add(area)
  }
  return WORKER_PERMISSION_TREE.filter((area) => areaKeys.has(area.key)).map(
    (area) => workerAreaLabel(area.key),
  )
}

const ALL_ADMIN_AREA_LABELS = PERMISSION_TREE.map((area) => area.label)

/**
 * Read-only Permissions & access summary — the same information the admin
 * Staff Access drawer shows (software role, work profile, custom access role,
 * effective permission areas, worker-app profile + effective worker areas and
 * venue access), with no secrets. Pure and deterministic.
 */
export function summariseStaffAccess(input: StaffAccessSummaryInput): AccessSummaryData {
  const role = input.role
  const workProfile = normaliseWorkProfile(input.workProfile)
  const adminOnly = workProfile === 'ADMIN_ONLY'
  const anyLiveRole = input.venues.some((venue) => venue.customRole !== null)
  const effectivelyRestricted =
    role === 'STAFF'
      ? input.staffRestricted
      : role === 'ADMIN'
        ? false
        : input.staffRestricted || anyLiveRole
  const adminOverride = role === 'ADMIN' || (role === 'MANAGER' && !effectivelyRestricted)

  const venues: StaffAccessVenueSummary[] = input.venues.map((venue) => {
    const roleKeys = venue.customRole?.permissionKeys ?? []
    const manualGrants = venue.manualGrants
    const combinedGrants = [...new Set([...roleKeys, ...manualGrants])]
    const venueRestricted =
      role === 'STAFF' ? input.staffRestricted : input.staffRestricted || venue.anyRoleAssigned

    let adminAccess = false
    let adminAreas: string[] = []
    if (role === 'ADMIN') {
      adminAccess = true
      adminAreas = ALL_ADMIN_AREA_LABELS
    } else if (role === 'MANAGER') {
      adminAccess = true
      adminAreas =
        venueRestricted
          ? adminAreaLabelsFromKeys(completeGrantSet(combinedGrants))
          : ALL_ADMIN_AREA_LABELS
    }

    // Worker-app access mirrors `resolveWorkerAccess` (worker-access.server.ts).
    let workerAllowedKeys: string[] = []
    let workerIsDefault = false
    let workerIsAdminOverride = false
    let workerDenied = false
    if (adminOnly) {
      workerDenied = true
    } else if (venue.workerProfileDead) {
      workerDenied = true
    } else {
      const resolved = resolveWorkerAccess({
        role,
        restricted: effectivelyRestricted,
        workProfile,
        grants: combinedGrants,
        profile: venue.workerProfile
          ? { name: venue.workerProfile.name, permissionKeys: venue.workerProfile.permissionKeys }
          : null,
      })
      workerAllowedKeys = resolved.allowedKeys
      workerIsDefault = resolved.isDefault
      workerIsAdminOverride = resolved.isAdminOverride
    }

    const venueAccess: StaffAccessVenueSummary['venueAccess'] = venue.isHome
      ? 'HOME'
      : adminOnly
        ? 'ADMIN ACCESS'
        : venue.operationalShare
          ? 'SHARED STAFF'
          : 'ADMIN ACCESS'

    return {
      venueId: venue.venueId,
      venueName: venue.venueName,
      isHome: venue.isHome,
      venueAccess,
      restricted: venueRestricted,
      customRoleName: venue.customRole?.name ?? null,
      customRoleKeys: [...roleKeys],
      manualGrantCount: manualGrants.length,
      adminAccess,
      adminAreas,
      workerProfileName: venue.workerProfile?.name ?? null,
      workerKeyCount: workerAllowedKeys.length,
      workerAreas: workerAreaLabelsFromKeys(workerAllowedKeys),
      workerIsDefault,
      workerIsAdminOverride,
      workerDenied,
    }
  })

  return {
    role,
    workProfile,
    restricted: input.staffRestricted,
    effectivelyRestricted,
    adminOverride,
    canEdit: input.viewerRole === 'ADMIN',
    venues,
  }
}

// ── Per-box permission matrix ──────────────────────────────────────────────

export interface StaffSummaryAccessContext {
  viewerRole: string
  viewerRestricted: boolean
  viewerGrants: string[]
  staffParkingEnabled: boolean
  /** A broken shared FTP link fails closed — never show consumer leftovers. */
  ftpShareBroken?: boolean
}

export function viewerCan(
  ctx: Pick<StaffSummaryAccessContext, 'viewerRole' | 'viewerRestricted' | 'viewerGrants'>,
  key: string,
): boolean {
  if (ctx.viewerRole === 'ADMIN') return true
  if (ctx.viewerRole !== 'MANAGER') return false
  if (!ctx.viewerRestricted) return true
  return ctx.viewerGrants.includes(key)
}

/** Number plates are ADMIN + unrestricted MANAGER only (the canManageFtp rule). */
export function viewerCanManageParking(
  ctx: Pick<StaffSummaryAccessContext, 'viewerRole' | 'viewerRestricted'>,
): boolean {
  return (
    ctx.viewerRole === 'ADMIN' || (ctx.viewerRole === 'MANAGER' && !ctx.viewerRestricted)
  )
}

export interface BoxPermission {
  allowed: boolean
  reason: string | null
}

/** The server-side grant matrix for every summary box. */
export function summaryBoxPermissions(
  ctx: StaffSummaryAccessContext,
): Record<StaffSummaryBoxKey, BoxPermission> {
  const allow = (key: string): BoxPermission =>
    viewerCan(ctx, key) ? { allowed: true, reason: null } : { allowed: false, reason: SUMMARY_NO_ACCESS }

  const parkingViewer = viewerCanManageParking(ctx)
  let parking: BoxPermission
  if (!parkingViewer) parking = { allowed: false, reason: SUMMARY_NO_ACCESS }
  else if (ctx.ftpShareBroken) parking = { allowed: false, reason: 'FREE THE PARKING SHARE IS BROKEN' }
  else if (!ctx.staffParkingEnabled) parking = { allowed: false, reason: 'STAFF PARKING IS NOT ENABLED' }
  else parking = { allowed: true, reason: null }

  return {
    training: allow('training.playbook.view'),
    shifts: allow('team.roster.view'),
    availability: allow('team.availability.view'),
    activity:
      viewerCan(ctx, 'performance.reports.view') || viewerCan(ctx, 'performance.reports.export')
        ? { allowed: true, reason: null }
        : { allowed: false, reason: SUMMARY_NO_ACCESS },
    breaches: allow('team.staffbreaches.view'),
    parking,
    licences: allow('team.licences.view'),
    access:
      ctx.viewerRole === 'ADMIN' || ctx.viewerRole === 'MANAGER'
        ? { allowed: true, reason: null }
        : { allowed: false, reason: SUMMARY_NO_ACCESS },
  }
}

// ── Box headlines / lines ──────────────────────────────────────────────────

interface BoxContent {
  headline: string
  lines: string[]
  tone: StaffSummaryTone
}

const EMPTY_BOX: BoxContent = { headline: 'NO DATA', lines: [], tone: 'neutral' }

const LICENCE_STATUS_LABELS: Record<string, string> = {
  EXPIRED: 'EXPIRED',
  EXPIRES_TODAY: 'EXPIRES TODAY',
  EXPIRING: 'EXPIRING',
  VALID: 'VALID',
  NO_EXPIRY: 'NO EXPIRY',
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`
}

export function trainingBoxContent(d?: TrainingSummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const issues: string[] = []
  if (d.missingCount > 0) issues.push(`${d.missingCount} MISSING`)
  if (d.staleCount > 0) issues.push(`${d.staleCount} STALE`)
  if (d.signOffPending > 0) issues.push(`${d.signOffPending} SIGN-OFF`)
  if (d.retrainRequests > 0) issues.push(`${d.retrainRequests} RETRAIN`)
  if (d.overdue > 0) issues.push(`${d.overdue} OVERDUE`)
  if (d.openFollowUps > 0) issues.push(`${d.openFollowUps} FOLLOW-UP`)
  const headline =
    issues.length > 0
      ? issues.slice(0, 2).join(' · ')
      : d.requiredCount > 0
        ? `${d.completedCount}/${d.requiredCount} DONE`
        : 'ALL CLEAR'
  const tone: StaffSummaryTone =
    d.level === 'RED' || d.staleCount > 0 || d.overdue > 0 || d.openFollowUps > 0
      ? 'bad'
      : d.level === 'YELLOW' || d.missingCount > 0 || d.signOffPending > 0 || d.retrainRequests > 0
        ? 'warn'
        : 'good'
  const lines: string[] = []
  if (d.missingGuides.length > 0) lines.push(`MISSING: ${d.missingGuides.slice(0, 3).join(', ')}`)
  if (d.staleGuides.length > 0) lines.push(`STALE: ${d.staleGuides.slice(0, 3).join(', ')}`)
  if (lines.length === 0) lines.push(`${d.requiredCount} REQUIRED · ${d.completedCount} COMPLETE`)
  return { headline, lines, tone }
}

export function shiftsBoxContent(d?: ShiftsSummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const lines: string[] = []
  if (d.items.length > 0) {
    const first = d.items[0]
    lines.push(
      `${first.date} ${first.startTime}–${first.endTime}${first.positionName ? ` · ${first.positionName}` : ''}`,
    )
  }
  if (d.pendingClaims > 0) lines.push(`${plural(d.pendingClaims, 'CLAIM', 'CLAIMS')} PENDING`)
  if (d.approvedClaims > 0) lines.push(`${plural(d.approvedClaims, 'CLAIM', 'CLAIMS')} APPROVED`)
  const headline =
    d.items.length > 0
      ? `${plural(d.items.length, 'SHIFT', 'SHIFTS')} NEXT ${SHIFT_SUMMARY_WINDOW_DAYS} DAYS`
      : 'NO SHIFTS'
  const tone: StaffSummaryTone = d.pendingClaims > 0 ? 'warn' : d.items.length > 0 ? 'good' : 'neutral'
  return { headline, lines, tone }
}

export function availabilityStateLabel(state: SummaryAvailabilityState): string {
  switch (state) {
    case 'AVAILABLE':
      return 'AVAILABLE'
    case 'PARTIAL':
      return 'PARTIAL'
    case 'UNAVAILABLE':
      return 'UNAVAILABLE'
    default:
      return 'NOT SET'
  }
}

export function availabilityBoxContent(d?: AvailabilitySummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const today = d.today
  const headline = today.available
    ? today.timeOff
      ? 'TIME OFF TODAY'
      : today.state === 'PARTIAL'
        ? 'PARTIAL TODAY'
        : 'AVAILABLE TODAY'
    : today.state === 'UNAVAILABLE'
      ? 'UNAVAILABLE TODAY'
      : 'NOT SET TODAY'
  const counts: Record<SummaryAvailabilityState, number> = {
    AVAILABLE: 0,
    PARTIAL: 0,
    UNAVAILABLE: 0,
    DEFAULT: 0,
  }
  for (const day of d.days.slice(1)) counts[day.state] += 1
  const parts: string[] = []
  if (counts.AVAILABLE) parts.push(`${counts.AVAILABLE} AVAILABLE`)
  if (counts.PARTIAL) parts.push(`${counts.PARTIAL} PARTIAL`)
  if (counts.UNAVAILABLE) parts.push(`${counts.UNAVAILABLE} UNAVAILABLE`)
  if (counts.DEFAULT) parts.push(`${counts.DEFAULT} NOT SET`)
  const lines: string[] = []
  if (parts.length > 0) lines.push(`NEXT ${AVAILABILITY_SUMMARY_WINDOW_DAYS} DAYS: ${parts.join(' · ')}`)
  if (d.pendingRequests > 0) lines.push(`${plural(d.pendingRequests, 'REQUEST', 'REQUESTS')} PENDING`)
  const tone: StaffSummaryTone = d.pendingRequests > 0
    ? 'warn'
    : today.available
      ? 'good'
      : today.state === 'UNAVAILABLE'
        ? 'bad'
        : 'neutral'
  return { headline, lines, tone }
}

export function activityBoxContent(d?: ActivitySummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const headline = `${plural(d.tasksDone, 'TASK', 'TASKS')} DONE`
  const lines = [
    `${d.guideCompletions} GUIDES · ${d.noticeAcks} NOTICES`,
    `${d.approvedClockHours.toFixed(1)}H APPROVED CLOCKS`,
  ]
  return { headline, lines, tone: d.tasksDone > 0 ? 'good' : 'neutral' }
}

export function breachesBoxContent(d?: BreachesSummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const headline =
    d.total === 0 ? 'NO BREACHES' : d.open > 0 ? `${d.open} OPEN` : `${d.total} RESOLVED`
  const lines: string[] = []
  if (d.total > 0) {
    lines.push(`${d.total} TOTAL · ${d.total - d.open} RESOLVED`)
    if (d.open > 0) {
      const latest = d.items.find((item) => item.status === 'OPEN') ?? d.items[0]
      if (latest) lines.push(`${latest.kind} · ${latest.occurredOn}`)
    }
  }
  const tone: StaffSummaryTone = d.open > 0 ? 'bad' : d.total > 0 ? 'warn' : 'good'
  return { headline, lines, tone }
}

export function parkingBoxContent(d?: ParkingSummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const active = d.plates.filter((plate) => plate.status === 'ACTIVE')
  const headline =
    active.length > 0
      ? active.map((plate) => plate.plate).slice(0, 2).join(' · ')
      : d.pendingRequests.length > 0
        ? `${plural(d.pendingRequests.length, 'REQUEST', 'REQUESTS')} PENDING`
        : 'NO PLATE'
  const lines: string[] = []
  for (const plate of active.slice(0, 3)) {
    lines.push(`${plate.plate} · ${plate.areaName ?? 'UNASSIGNED'}${d.sharedFrom ? ` · SHARED FROM ${d.sharedFrom.venueName}` : ''}`)
  }
  if (d.pendingRequests.length > 0) {
    lines.push(plural(d.pendingRequests.length, 'REQUEST', 'REQUESTS') + ' PENDING')
  }
  const tone: StaffSummaryTone = active.length > 0 ? 'good' : d.pendingRequests.length > 0 ? 'warn' : 'neutral'
  return { headline, lines, tone }
}

export function licencesBoxContent(d?: LicencesSummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const attention = d.expired + d.expiring
  const headline =
    attention > 0
      ? `${attention} NEED ATTENTION`
      : d.total > 0
        ? plural(d.total, 'LICENCE', 'LICENCES')
        : 'NO LICENCES'
  const lines: string[] = []
  if (d.expired > 0) lines.push(`${d.expired} EXPIRED`)
  if (d.expiring > 0) lines.push(`${d.expiring} EXPIRING`)
  for (const item of d.items.slice(0, 3)) {
    lines.push(
      `${item.typeName} · ${LICENCE_STATUS_LABELS[item.status] ?? item.status}${item.expiresOn ? ` · ${item.expiresOn}` : ''}`,
    )
  }
  const tone: StaffSummaryTone = d.expired > 0
    ? 'bad'
    : d.expiring > 0
      ? 'warn'
      : d.total > 0
        ? 'good'
        : 'neutral'
  return { headline, lines, tone }
}

export function accessBoxContent(d?: AccessSummaryData): BoxContent {
  if (!d) return EMPTY_BOX
  const adminOnly = d.workProfile === 'ADMIN_ONLY'
  const headline = `${d.role}${adminOnly ? ' · ADMIN ACCESS' : ''}`
  const lines: string[] = []
  lines.push(
    d.effectivelyRestricted && d.role !== 'ADMIN' && d.role !== 'STAFF'
      ? 'RESTRICTED'
      : d.role === 'STAFF'
        ? 'FLOOR STAFF — WORKER APP'
        : 'FULL ACCESS',
  )
  const home = d.venues.find((venue) => venue.isHome) ?? d.venues[0]
  if (home) {
    const rolePart = home.customRoleName ? `ROLE: ${home.customRoleName}` : 'CUSTOM ROLE: NONE'
    const workerPart = home.workerDenied
      ? 'WORKER: NO ACCESS'
      : home.workerProfileName
        ? `WORKER: ${home.workerProfileName}`
        : 'WORKER: DEFAULT'
    lines.push(`${rolePart} · ${workerPart}`)
    if (d.venues.length > 1) lines.push(`${d.venues.length} VENUES`)
  }
  return { headline, lines, tone: 'neutral' }
}

// ── Summary payload ────────────────────────────────────────────────────────

export interface StaffSummaryPerson {
  id: string
  firstName: string
  lastName: string
  name: string
  role: string
  workProfile: StaffWorkProfile
  isActive: boolean
  /** Home venue id. */
  venueId: string
  venueName: string | null
  /** True when listed at the session venue via a live staff share. */
  shared: boolean
  positions: StaffDirectoryPosition[]
}

export interface StaffSummary {
  venueId: string
  venueName: string
  /** Venue-local YYYY-MM-DD. */
  today: string
  generatedAt: string
  person: StaffSummaryPerson
  boxes: StaffSummaryBox[]
  training?: TrainingSummaryData
  shifts?: ShiftsSummaryData
  availability?: AvailabilitySummaryData
  activity?: ActivitySummaryData
  breaches?: BreachesSummaryData
  parking?: ParkingSummaryData
  licences?: LicencesSummaryData
  access?: AccessSummaryData
}

export interface StaffSummaryDraft {
  venueId: string
  venueName: string
  today: string
  generatedAt?: string
  person: StaffSummaryPerson
  permissions: Record<StaffSummaryBoxKey, BoxPermission>
  training?: TrainingSummaryData
  shifts?: ShiftsSummaryData
  availability?: AvailabilitySummaryData
  activity?: ActivitySummaryData
  breaches?: BreachesSummaryData
  parking?: ParkingSummaryData
  licences?: LicencesSummaryData
  access?: AccessSummaryData
}

/**
 * Build the final summary from a draft + the permission matrix. Denied boxes
 * are rendered as NO ACCESS and their data is stripped (a second line of
 * defence behind the server skipping the query).
 */
export function buildStaffSummary(draft: StaffSummaryDraft): StaffSummary {
  const allowed = (key: StaffSummaryBoxKey) => draft.permissions[key]?.allowed === true
  const box = (key: StaffSummaryBoxKey, content: BoxContent): StaffSummaryBox => {
    const permission = draft.permissions[key]
    if (!permission?.allowed) {
      return {
        key,
        label: STAFF_SUMMARY_BOX_LABELS[key],
        allowed: false,
        reason: permission?.reason ?? SUMMARY_NO_ACCESS,
        headline: permission?.reason ?? SUMMARY_NO_ACCESS,
        lines: [],
        tone: 'neutral',
      }
    }
    return {
      key,
      label: STAFF_SUMMARY_BOX_LABELS[key],
      allowed: true,
      reason: null,
      ...content,
    }
  }

  const content: Record<StaffSummaryBoxKey, BoxContent> = {
    training: allowed('training') ? trainingBoxContent(draft.training) : EMPTY_BOX,
    shifts: allowed('shifts') ? shiftsBoxContent(draft.shifts) : EMPTY_BOX,
    availability: allowed('availability') ? availabilityBoxContent(draft.availability) : EMPTY_BOX,
    activity: allowed('activity') ? activityBoxContent(draft.activity) : EMPTY_BOX,
    breaches: allowed('breaches') ? breachesBoxContent(draft.breaches) : EMPTY_BOX,
    parking: allowed('parking') ? parkingBoxContent(draft.parking) : EMPTY_BOX,
    licences: allowed('licences') ? licencesBoxContent(draft.licences) : EMPTY_BOX,
    access: allowed('access') ? accessBoxContent(draft.access) : EMPTY_BOX,
  }

  return {
    venueId: draft.venueId,
    venueName: draft.venueName,
    today: draft.today,
    generatedAt: draft.generatedAt ?? new Date().toISOString(),
    person: draft.person,
    boxes: STAFF_SUMMARY_BOX_KEYS.map((key) => box(key, content[key])),
    ...(allowed('training') && draft.training ? { training: draft.training } : {}),
    ...(allowed('shifts') && draft.shifts ? { shifts: draft.shifts } : {}),
    ...(allowed('availability') && draft.availability ? { availability: draft.availability } : {}),
    ...(allowed('activity') && draft.activity ? { activity: draft.activity } : {}),
    ...(allowed('breaches') && draft.breaches ? { breaches: draft.breaches } : {}),
    ...(allowed('parking') && draft.parking ? { parking: draft.parking } : {}),
    ...(allowed('licences') && draft.licences ? { licences: draft.licences } : {}),
    ...(allowed('access') && draft.access ? { access: draft.access } : {}),
  }
}

// Re-exported so callers (and tests) can inspect the worker baseline keys the
// access summary derives from without importing `worker-access` twice.
export { baselineWorkerKeys, intersectWorkerProfileKeys, normaliseWorkerPermissionKeys }
