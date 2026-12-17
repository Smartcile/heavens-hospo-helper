// Server half of the SwiftPOS staff sync (#311): the SwiftDOSnet clerk fetch,
// persisted sync runs, the daily cron runner and audited link/unlink/create
// helpers. The scheduled run NEVER links, creates or unlinks staff — only the
// explicit admin actions do.
//
// Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import bcrypt from 'bcryptjs'
import { decryptSecret, encryptSecret } from './secret-encryption.server'
import { fetchLookups, swiftPosFailureResponse } from './swiftpos.server'
import { resolveSwiftPosIdentity } from './swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from './swiftpos-source.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import {
  staffShareSourceVenueIds,
  staffVenueAccessWhere,
} from './staff-venues.server'
import {
  parseLookupOptions,
  type SwiftPosIdentity,
  type SwiftPosLookupOption,
} from './swiftpos-connection'
import {
  BULK_LINK_MAX,
  buildClerkRows,
  clerkCodeConflict,
  codeKey,
  diffClerks,
  findPinClash,
  normaliseClerkGroupMap,
  parseClerks,
  resolveClerkPin,
  resolveCreatedName,
  validClerkPin,
  type ClerkDiff,
  type SwiftPosClerk,
  type SwiftPosClerkGroupMap,
  type VenueStaffRow,
} from './swiftpos-staff'

// ── Shared shapes ───────────────────────────────────────────────────────

export type SwiftPosStaffSyncSource = 'MANUAL' | 'CRON'

export interface SwiftPosStaffVenueRow {
  id: string
  name: string
  timezone: string
  swiftPosBaseUrl: string | null
  swiftPosAuthMode: string | null
  swiftPosAuthToken: string | null
  sharingEnabled?: boolean | null
  sharingScopes?: unknown
  sharedSwiftPosVenueId?: string | null
  sharedSwiftPosVenue?: unknown
  swiftPosTokenUpdatedAt?: Date | string | null
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
  swiftPosSalesRefreshMinutes?: number | null
  swiftPosDocketRefreshSeconds?: number | null
  deletedAt?: Date | null
}

export interface PublicStaffRow {
  id: string
  firstName: string
  lastName: string
  email: string | null
  employeeNumber: string | null
  swiftPosId: string | null
  isActive: boolean
  hasPin: boolean
}

export type StaffSyncChanges = Pick<ClerkDiff, 'added' | 'renamed' | 'missing'>

export interface StaffSyncRunView {
  id: string
  source: string
  status: string
  actorId: string | null
  clerkCount: number
  newCount: number
  renamedCount: number
  missingCount: number
  error: string | null
  changes: StaffSyncChanges | null
  startedAt: string
  finishedAt: string | null
}

export interface SwiftPosStaffLinkEventView {
  id: string
  action: string
  staffId: string | null
  staffName: string | null
  clerkId: string | null
  clerkName: string | null
  actorId: string | null
  actorName: string | null
  pinSet: boolean
  note: string | null
  before: unknown
  after: unknown
  createdAt: string
}

export interface StaffSyncHistory {
  lastRun: StaffSyncRunView | null
  runs: StaffSyncRunView[]
  recentEvents: SwiftPosStaffLinkEventView[]
}

export interface SwiftPosStaffFailure {
  ok: false
  status: number
  error: string
  body?: Record<string, unknown>
  identity?: SwiftPosIdentity
}

const VENUE_CONNECTION_SELECT = {
  ...SWIFTPOS_CONSUMER_SELECT,
} as const

const STAFF_PUBLIC_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  email: true,
  employeeNumber: true,
  swiftPosId: true,
  isActive: true,
} as const

const STAFF_LINK_SELECT = {
  ...STAFF_PUBLIC_SELECT,
  venueId: true,
  pin: true,
  pinEncrypted: true,
} as const

const RUN_SELECT = {
  id: true,
  source: true,
  status: true,
  actorId: true,
  clerkCount: true,
  newCount: true,
  renamedCount: true,
  missingCount: true,
  error: true,
  changes: true,
  startedAt: true,
  finishedAt: true,
} as const

const LINK_EVENT_SELECT = {
  id: true,
  action: true,
  staffId: true,
  staffName: true,
  clerkId: true,
  clerkName: true,
  actorId: true,
  actorName: true,
  pinSet: true,
  note: true,
  beforeJson: true,
  afterJson: true,
  createdAt: true,
} as const

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function truncateError(error: string): string {
  return error.trim().slice(0, 500) || 'CLERK REFRESH FAILED'
}

function dateKeyIn(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00'
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function toPublicStaffRow(staff: {
  id: string
  firstName: string
  lastName: string
  email: string | null
  employeeNumber: string | null
  swiftPosId: string | null
  isActive: boolean
  pin: string | null
}): PublicStaffRow {
  return {
    id: staff.id,
    firstName: staff.firstName,
    lastName: staff.lastName,
    email: staff.email,
    employeeNumber: staff.employeeNumber,
    swiftPosId: staff.swiftPosId,
    isActive: staff.isActive,
    hasPin: Boolean(staff.pin),
  }
}

/**
 * Every staff row in scope at a venue: home-venue staff plus live shared staff
 * whose HOME venue still shares STAFF (#423). One row per person.
 */
async function venueStaffWhere(venueId: string) {
  const sourceVenueIds = await staffShareSourceVenueIds()
  return {
    deletedAt: null,
    ...operationalStaffWhere(),
    ...staffVenueAccessWhere([venueId], sourceVenueIds),
  } as const
}

/** Every live venue staff row (incl. shared staff), public fields only (never a PIN hash). */
export async function loadVenueStaff(venueId: string): Promise<PublicStaffRow[]> {
  const rows = await prisma.staff.findMany({
    where: await venueStaffWhere(venueId),
    select: STAFF_LINK_SELECT,
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  })
  return rows.map(toPublicStaffRow)
}

async function loadVenueStaffLinkRows(venueId: string): Promise<VenueStaffRow[]> {
  return prisma.staff.findMany({
    where: await venueStaffWhere(venueId),
    select: STAFF_LINK_SELECT,
  })
}

// ── Clerk fetch ─────────────────────────────────────────────────────────

export type LoadVenueClerksResult =
  | {
      ok: true
      venue: SwiftPosStaffVenueRow
      baseUrl: string
      clerks: SwiftPosClerk[]
      /** Location options from the same `/api/lookups` read (for the group map editor). */
      locations: SwiftPosLookupOption[]
    }
  | {
      ok: false
      status: number
      error: string
      body?: Record<string, unknown>
      identity?: SwiftPosIdentity
      venue?: SwiftPosStaffVenueRow
    }

type FetchClerksResult =
  | {
      ok: true
      baseUrl: string
      clerks: SwiftPosClerk[]
      locations: SwiftPosLookupOption[]
    }
  | SwiftPosStaffFailure

async function fetchClerksForVenue(venue: SwiftPosStaffVenueRow): Promise<FetchClerksResult> {
  // Resolve the effective SwiftPOS source (#423): own or live shared. A broken
  // share fails closed with its clear error.
  const resolved = await resolveSwiftPosVenue(venue.id, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) return { ok: false, status: resolved.status, error: resolved.error }
  const linked = resolved.context.connection
  if (!linked) {
    return {
      ok: false,
      status: 400,
      error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
    }
  }

  const identity = await resolveSwiftPosIdentity(linked)
  if (!identity.canProceed) {
    return { ok: false, status: 409, error: identity.message, identity }
  }

  let raw: unknown
  try {
    raw = await fetchLookups(linked)
  } catch (e) {
    const failure = swiftPosFailureResponse(e)
    const detail = failure.body.error
    return {
      ok: false,
      status: failure.status,
      error: typeof detail === 'string' && detail.trim() ? detail : 'COULD NOT REACH SWIFTDOSNET',
      body: failure.body,
    }
  }

  return {
    ok: true,
    baseUrl: resolved.context.baseUrl!,
    clerks: parseClerks(raw),
    locations: [...parseLookupOptions(raw).locations],
  }
}

/** Fetch + identity-check the live clerk list for one venue (same link/token as today). */
export async function loadVenueClerks(venueId: string): Promise<LoadVenueClerksResult> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: VENUE_CONNECTION_SELECT,
  })
  if (!venue) return { ok: false, status: 404, error: 'Venue not found' }
  const venueRow = venue as SwiftPosStaffVenueRow

  const fetched = await fetchClerksForVenue(venueRow)
  if (!fetched.ok) return { ...fetched, venue: venueRow }
  return {
    ok: true,
    venue: venueRow,
    baseUrl: fetched.baseUrl,
    clerks: fetched.clerks,
    locations: fetched.locations,
  }
}

// ── Ignored clerks + location/group map (#444) ──────────────────────────

export interface IgnoredClerkView {
  id: string
  clerkId: string
  clerkName: string | null
  reason: string | null
  createdById: string | null
  createdByName: string | null
  createdAt: string
}

const IGNORED_CLERK_SELECT = {
  id: true,
  clerkId: true,
  clerkName: true,
  reason: true,
  createdById: true,
  createdByName: true,
  createdAt: true,
  deletedAt: true,
} as const

interface IgnoredClerkRowLike {
  id: string
  clerkId: string
  clerkName: string | null
  reason: string | null
  createdById: string | null
  createdByName: string | null
  createdAt: Date
  deletedAt: Date | null
}

function ignoredClerkView(row: IgnoredClerkRowLike): IgnoredClerkView {
  return {
    id: row.id,
    clerkId: row.clerkId,
    clerkName: row.clerkName,
    reason: row.reason,
    createdById: row.createdById,
    createdByName: row.createdByName,
    createdAt: row.createdAt.toISOString(),
  }
}

function cleanOptionalText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

/** Live ignored clerks for a venue (newest first) — the IGNORED list + audit. */
export async function loadIgnoredClerks(venueId: string): Promise<IgnoredClerkView[]> {
  const rows = await prisma.swiftPosIgnoredClerk.findMany({
    where: { venueId, deletedAt: null },
    orderBy: [{ createdAt: 'desc' }],
    select: IGNORED_CLERK_SELECT,
  })
  return (rows ?? []).map(ignoredClerkView)
}

/** Live ignored clerk ids as uppercase key set (local filters, after caches). */
export async function loadIgnoredClerkKeys(venueId: string): Promise<Set<string>> {
  const rows = await prisma.swiftPosIgnoredClerk.findMany({
    where: { venueId, deletedAt: null },
    select: { clerkId: true },
  })
  const keys = new Set<string>()
  for (const row of rows ?? []) {
    const key = codeKey(String(row.clerkId ?? ''))
    if (key) keys.add(key)
  }
  return keys
}

/** Live per-venue location -> clerk group map (#444). */
export async function loadVenueClerkGroupMap(venueId: string): Promise<SwiftPosClerkGroupMap> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { swiftPosClerkGroupMap: true },
  })
  return normaliseClerkGroupMap(venue?.swiftPosClerkGroupMap)
}

// ── Run persistence + history ───────────────────────────────────────────

interface SyncRunRowLike {
  id: string
  source: string
  status: string
  actorId: string | null
  clerkCount: number
  newCount: number
  renamedCount: number
  missingCount: number
  error: string | null
  changes: unknown
  startedAt: Date
  finishedAt: Date | null
}

function syncRunView(run: SyncRunRowLike): StaffSyncRunView {
  const changes =
    run.changes && typeof run.changes === 'object' && !Array.isArray(run.changes)
      ? (run.changes as StaffSyncChanges)
      : null
  return {
    id: run.id,
    source: run.source,
    status: run.status,
    actorId: run.actorId,
    clerkCount: run.clerkCount,
    newCount: run.newCount,
    renamedCount: run.renamedCount,
    missingCount: run.missingCount,
    error: run.error,
    changes,
    startedAt: run.startedAt.toISOString(),
    finishedAt: run.finishedAt ? run.finishedAt.toISOString() : null,
  }
}

interface LinkEventRowLike {
  id: string
  action: string
  staffId: string | null
  staffName: string | null
  clerkId: string | null
  clerkName: string | null
  actorId: string | null
  actorName: string | null
  pinSet: boolean
  note: string | null
  beforeJson: unknown
  afterJson: unknown
  createdAt: Date
}

function linkEventView(row: LinkEventRowLike): SwiftPosStaffLinkEventView {
  return {
    id: row.id,
    action: row.action,
    staffId: row.staffId,
    staffName: row.staffName,
    clerkId: row.clerkId,
    clerkName: row.clerkName,
    actorId: row.actorId,
    actorName: row.actorName,
    pinSet: row.pinSet,
    note: row.note,
    before: row.beforeJson,
    after: row.afterJson,
    createdAt: row.createdAt.toISOString(),
  }
}

function clerkSnapshot(value: unknown): SwiftPosClerk[] | null {
  if (!Array.isArray(value)) return null
  const out: SwiftPosClerk[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const clerkId = typeof row.clerkId === 'string' ? row.clerkId.trim() : ''
    if (!clerkId) continue
    const name = typeof row.name === 'string' ? row.name : ''
    const email = typeof row.email === 'string' && row.email.trim() ? row.email.trim() : undefined
    const employeeNumber =
      typeof row.employeeNumber === 'string' && row.employeeNumber.trim()
        ? row.employeeNumber.trim()
        : undefined
    out.push({
      clerkId,
      name,
      ...(email ? { email } : {}),
      ...(employeeNumber ? { employeeNumber } : {}),
    })
  }
  return out
}

export interface RecordStaffSyncRunInput {
  venueId: string
  source: SwiftPosStaffSyncSource
  actorId?: string | null
  clerks?: readonly SwiftPosClerk[]
  error?: string | null
  startedAt?: Date
  now?: Date
}

/**
 * Persist one refresh. A successful run diffs against the latest OK run's
 * `clerks` snapshot (the first OK run saves the baseline with `changes: null`);
 * a failed run writes `status: FAILED`/`error` and leaves the baseline alone.
 */
export async function recordStaffSyncRun(
  input: RecordStaffSyncRunInput,
): Promise<StaffSyncRunView> {
  const now = input.now ?? new Date()
  const startedAt = input.startedAt ?? now

  if (input.error || !input.clerks) {
    const failed = await prisma.swiftPosStaffSyncRun.create({
      data: {
        venueId: input.venueId,
        source: input.source,
        status: 'FAILED',
        actorId: input.actorId ?? null,
        error: truncateError(input.error ?? 'CLERK REFRESH FAILED'),
        startedAt,
        finishedAt: now,
      },
      select: RUN_SELECT,
    })
    return syncRunView(failed)
  }

  const previous = await prisma.swiftPosStaffSyncRun.findFirst({
    where: { venueId: input.venueId, deletedAt: null, status: 'OK' },
    orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
    select: { clerks: true },
  })
  const baseline = clerkSnapshot(previous?.clerks)

  // A transient empty lookup (or a vendor shape change) must never replace a
  // real baseline: doing so would report every clerk as missing, then every
  // clerk as NEW on the next good run. Record a failed run instead and keep
  // the previous snapshot untouched.
  if (input.clerks.length === 0 && baseline && baseline.length > 0) {
    const failed = await prisma.swiftPosStaffSyncRun.create({
      data: {
        venueId: input.venueId,
        source: input.source,
        status: 'FAILED',
        actorId: input.actorId ?? null,
        error: 'EMPTY CLERK LIST — BASELINE KEPT',
        startedAt,
        finishedAt: now,
      },
      select: RUN_SELECT,
    })
    return syncRunView(failed)
  }

  // Ignored clerks (#444) never count as NEW / renamed / no longer listed, but
  // the raw snapshot still stores them so the baseline stays faithful.
  const ignoredKeys = await loadIgnoredClerkKeys(input.venueId)
  const diff = diffClerks(baseline, input.clerks, { ignoredClerkIds: ignoredKeys })
  const changes: StaffSyncChanges | null = diff.baseline
    ? null
    : { added: diff.added, renamed: diff.renamed, missing: diff.missing }

  const created = await prisma.swiftPosStaffSyncRun.create({
    data: {
      venueId: input.venueId,
      source: input.source,
      status: 'OK',
      actorId: input.actorId ?? null,
      clerkCount: input.clerks.length,
      newCount: diff.added.length,
      renamedCount: diff.renamed.length,
      missingCount: diff.missing.length,
      clerks: input.clerks as unknown as Prisma.InputJsonValue,
      ...(changes ? { changes: changes as unknown as Prisma.InputJsonValue } : {}),
      startedAt,
      finishedAt: now,
    },
    select: RUN_SELECT,
  })
  return syncRunView(created)
}

/** Recent runs + link audit events for the STAFF SYNC panel / GET payload. */
export async function loadStaffSyncHistory(venueId: string): Promise<StaffSyncHistory> {
  const [runs, events] = await Promise.all([
    prisma.swiftPosStaffSyncRun.findMany({
      where: { venueId, deletedAt: null },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      take: 5,
      select: RUN_SELECT,
    }),
    prisma.swiftPosStaffLinkEvent.findMany({
      where: { venueId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: LINK_EVENT_SELECT,
    }),
  ])
  const views = runs.map(syncRunView)
  return {
    lastRun: views[0] ?? null,
    runs: views,
    recentEvents: events.map(linkEventView),
  }
}

// ── Sync runner ─────────────────────────────────────────────────────────

export type VenueStaffSyncResult =
  | {
      venueId: string
      status: 'OK'
      httpStatus: 200
      venueName: string
      baseUrl: string
      run: StaffSyncRunView
      clerks: SwiftPosClerk[]
      locations: SwiftPosLookupOption[]
    }
  | {
      venueId: string
      status: 'FAILED'
      httpStatus: number
      error: string
      venueName: string | null
      run?: StaffSyncRunView
      body?: Record<string, unknown>
      identity?: SwiftPosIdentity
    }
  | {
      venueId: string
      status: 'SKIPPED'
      httpStatus: 200
      venueName: string | null
      reason: string
    }

export interface RunVenueStaffSyncOptions {
  source: SwiftPosStaffSyncSource
  actorId?: string | null
  actorName?: string | null
  /** Default true. `false` skips a venue already run on the same venue-local day. */
  force?: boolean
  now?: Date
  /** A venue row the caller already loaded (saves a second query). */
  venue?: SwiftPosStaffVenueRow | null
}

/**
 * Refresh one venue's clerk list and persist the run. Never links, creates or
 * unlinks staff. A vendor/identity failure is recorded as a FAILED run (the
 * baseline snapshot is untouched) and returned with the HTTP status the admin
 * route should use.
 */
export async function runVenueStaffSync(
  venueId: string,
  options: RunVenueStaffSyncOptions,
): Promise<VenueStaffSyncResult> {
  const now = options.now ?? new Date()
  const force = options.force ?? true
  const venue =
    options.venue === undefined
      ? await prisma.venue.findUnique({
          where: { id: venueId },
          select: VENUE_CONNECTION_SELECT,
        })
      : options.venue
  if (!venue) {
    return {
      venueId,
      status: 'FAILED',
      httpStatus: 404,
      error: 'Venue not found',
      venueName: null,
    }
  }
  const venueName = venue.name
  if (!venue.swiftPosBaseUrl?.trim() && !venue.sharedSwiftPosVenueId) {
    return {
      venueId,
      status: 'FAILED',
      httpStatus: 400,
      error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
      venueName,
    }
  }

  if (!force) {
    const timezone = venue.timezone || 'Pacific/Auckland'
    const latest = await prisma.swiftPosStaffSyncRun.findFirst({
      // Only a successful run blocks the rest of the venue-local day. A failed
      // 07:00 cron attempt must not stop a plain retry later in the day.
      where: { venueId, deletedAt: null, status: 'OK' },
      orderBy: [{ startedAt: 'desc' }, { createdAt: 'desc' }],
      select: { startedAt: true },
    })
    if (latest && dateKeyIn(latest.startedAt, timezone) === dateKeyIn(now, timezone)) {
      return {
        venueId,
        status: 'SKIPPED',
        httpStatus: 200,
        venueName,
        reason: 'ALREADY RAN TODAY',
      }
    }
  }

  const startedAt = now
  const fetched = await fetchClerksForVenue(venue)
  if (!fetched.ok) {
    const run = await recordStaffSyncRun({
      venueId,
      source: options.source,
      actorId: options.actorId,
      error: fetched.error,
      startedAt,
      now,
    })
    return {
      venueId,
      status: 'FAILED',
      httpStatus: fetched.status,
      error: fetched.error,
      venueName,
      run,
      ...(fetched.body ? { body: fetched.body } : {}),
      ...(fetched.identity ? { identity: fetched.identity } : {}),
    }
  }

  const run = await recordStaffSyncRun({
    venueId,
    source: options.source,
    actorId: options.actorId,
    clerks: fetched.clerks,
    startedAt,
    now,
  })
  if (run.status === 'FAILED') {
    return {
      venueId,
      status: 'FAILED',
      httpStatus: 502,
      error: run.error ?? 'CLERK SYNC FAILED',
      venueName,
      run,
    }
  }
  return {
    venueId,
    status: 'OK',
    httpStatus: 200,
    venueName,
    baseUrl: fetched.baseUrl,
    run,
    clerks: fetched.clerks,
    locations: fetched.locations,
  }
}

export type SwiftPosStaffSyncRunRow =
  | { venueId: string; result: VenueStaffSyncResult }
  | { venueId: string; error: string }

/**
 * Daily cron runner: active, non-demo, URL-configured venues only, once per
 * venue-local day unless `force`, one venue's failure never aborts the rest.
 * With no configured venue there are no network calls at all.
 */
export async function runSwiftPosStaffSyncAll(
  args: { now?: Date; force?: boolean } = {},
): Promise<SwiftPosStaffSyncRunRow[]> {
  const now = args.now ?? new Date()
  const venues = await prisma.venue.findMany({
    where: {
      isActive: true,
      isDemo: false,
      deletedAt: null,
    },
    select: VENUE_CONNECTION_SELECT,
  })

  const configured = venues.filter(
    (v) =>
      Boolean(v.swiftPosBaseUrl && v.swiftPosBaseUrl.trim()) ||
      Boolean(v.sharedSwiftPosVenueId),
  )
  if (configured.length === 0) return []

  const rows: SwiftPosStaffSyncRunRow[] = []
  for (const venue of configured) {
    try {
      const result = await runVenueStaffSync(venue.id, {
        source: 'CRON',
        force: args.force ?? false,
        now,
        venue,
      })
      rows.push({ venueId: venue.id, result })
    } catch (e) {
      rows.push({ venueId: venue.id, error: errorText(e) })
    }
  }
  return rows
}

// ── Audited link / unlink / create helpers ──────────────────────────────

interface LinkEventInput {
  venueId: string
  staffId?: string | null
  staffName?: string | null
  clerkId?: string | null
  clerkName?: string | null
  action: 'LINK' | 'UNLINK' | 'CREATE' | 'IGNORE_CLERK' | 'UNIGNORE_CLERK'
  actorId?: string | null
  actorName?: string | null
  pinSet?: boolean
  note?: string | null
  beforeJson?: Prisma.InputJsonValue
  afterJson?: Prisma.InputJsonValue
}

async function writeStaffLinkEvent(
  tx: Prisma.TransactionClient,
  input: LinkEventInput,
): Promise<void> {
  await tx.swiftPosStaffLinkEvent.create({
    data: {
      venueId: input.venueId,
      staffId: input.staffId ?? null,
      staffName: input.staffName ?? null,
      clerkId: input.clerkId ?? null,
      clerkName: input.clerkName ?? null,
      action: input.action,
      actorId: input.actorId ?? null,
      actorName: input.actorName ?? null,
      pinSet: input.pinSet ?? false,
      note: input.note ?? null,
      ...(input.beforeJson !== undefined ? { beforeJson: input.beforeJson } : {}),
      ...(input.afterJson !== undefined ? { afterJson: input.afterJson } : {}),
    },
  })
}

/**
 * PIN-clash comparison: prefer the encrypted copy when it decrypts (cheap for
 * a bulk batch) and fall back to bcrypt for legacy/rotated rows. Mirrors the
 * pure `findPinClash` contract exactly.
 */
async function comparePin(
  plain: string,
  hash: string,
  row: VenueStaffRow,
): Promise<boolean> {
  if (row.pinEncrypted) {
    const decrypted = decryptSecret(row.pinEncrypted)
    if (decrypted !== null) return decrypted === plain
  }
  return bcrypt.compare(plain, hash)
}

export interface LinkClerkInput {
  venueId: string
  clerkId: string
  clerkName?: string | null
  staffId: string
  pin?: string
  actorId?: string | null
  actorName?: string | null
  note?: string | null
  /** ADMIN may edit a shared staff member's clerk link from a receiving venue (#423). */
  allowSharedStaff?: boolean
}

const SHARED_STAFF_READ_ONLY = 'SHARED STAFF ARE MANAGED AT THEIR HOME VENUE'

/** Receiving-venue edits to shared staff are read-only unless ADMIN (#423). */
function sharedStaffWriteBlocked(
  staff: { venueId?: string | null },
  venueId: string,
  allowSharedStaff: boolean | undefined,
): boolean {
  return !allowSharedStaff && Boolean(staff.venueId) && staff.venueId !== venueId
}

export interface LinkClerkSuccess {
  ok: true
  staff: PublicStaffRow
  pinSet: boolean
  pinWarning?: string
}

export type LinkClerkResult = LinkClerkSuccess | SwiftPosStaffFailure

/**
 * Link a clerk to an existing staff member and write the audit row in the same
 * transaction. PIN policy is unchanged: the clerk id becomes the PIN only when
 * the person has no PIN; an existing PIN is never overwritten; a PIN clash or
 * non-1–4-digit clerk id links WITHOUT a PIN and reports the warning.
 */
export async function linkClerkToStaff(input: LinkClerkInput): Promise<LinkClerkResult> {
  const clerkId = String(input.clerkId ?? '').trim()
  if (!clerkId) return { ok: false, status: 400, error: 'CLERK ID REQUIRED' }

  const venueStaff = await loadVenueStaffLinkRows(input.venueId)
  const staff = venueStaff.find((s) => s.id === input.staffId)
  if (!staff) return { ok: false, status: 404, error: 'STAFF NOT FOUND' }
  if (sharedStaffWriteBlocked(staff, input.venueId, input.allowSharedStaff)) {
    return { ok: false, status: 403, error: SHARED_STAFF_READ_ONLY }
  }

  const clash = clerkCodeConflict(venueStaff, clerkId, staff.id)
  if (clash) {
    return {
      ok: false,
      status: 409,
      error: `${clash.firstName} ${clash.lastName} IS ALREADY LINKED TO CLERK ${clerkId}`,
    }
  }

  const data: { swiftPosId: string; pin?: string; pinEncrypted?: string } = {
    swiftPosId: clerkId,
  }
  let pinSet = false
  let pinWarning: string | undefined
  let attemptedPin: string | null = null

  if (!staff.pin) {
    const pin = resolveClerkPin(input.pin, clerkId)
    attemptedPin = pin
    if (!validClerkPin(pin)) {
      pinWarning = 'NO PIN SET — ENTER A 1–4 DIGIT PIN'
    } else {
      const pinClash = await findPinClash(venueStaff, pin, comparePin)
      if (pinClash) {
        pinWarning = `NO PIN SET — PIN ${pin} IS ALREADY IN USE BY ${pinClash.firstName} ${pinClash.lastName}`
      } else {
        data.pin = await bcrypt.hash(pin, 10)
        data.pinEncrypted = encryptSecret(pin)
        pinSet = true
      }
    }
  } else {
    const same = await bcrypt.compare(clerkId, staff.pin)
    pinWarning = same ? 'PIN ALREADY SET FROM CLERK ID' : 'EXISTING PIN KEPT'
  }

  const staffName = `${staff.firstName} ${staff.lastName}`.trim()
  // The response may show the attempted PIN to the operator, but the audit
  // note must never store it — replace it with a masked marker.
  const auditWarning =
    pinWarning && attemptedPin
      ? pinWarning.split(attemptedPin).join('****')
      : pinWarning
  const note =
    input.note && auditWarning
      ? `${input.note} · ${auditWarning}`
      : auditWarning ?? input.note ?? null

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.staff.update({
      where: { id: staff.id },
      data,
      select: STAFF_LINK_SELECT,
    })
    await writeStaffLinkEvent(tx, {
      venueId: input.venueId,
      staffId: staff.id,
      staffName,
      clerkId,
      clerkName: input.clerkName ?? null,
      action: 'LINK',
      actorId: input.actorId ?? null,
      actorName: input.actorName ?? null,
      pinSet,
      note,
      beforeJson: { swiftPosId: staff.swiftPosId ?? null } as unknown as Prisma.InputJsonValue,
      afterJson: { swiftPosId: clerkId } as unknown as Prisma.InputJsonValue,
    })
    return next
  })

  return {
    ok: true,
    staff: toPublicStaffRow(updated),
    pinSet,
    ...(pinWarning ? { pinWarning } : {}),
  }
}

export interface UnlinkStaffInput {
  venueId: string
  staffId: string
  actorId?: string | null
  actorName?: string | null
  /** ADMIN may edit a shared staff member's clerk link from a receiving venue (#423). */
  allowSharedStaff?: boolean
}

export interface UnlinkStaffSuccess {
  ok: true
  staff: PublicStaffRow
}

export type UnlinkStaffResult = UnlinkStaffSuccess | SwiftPosStaffFailure

export async function unlinkStaff(input: UnlinkStaffInput): Promise<UnlinkStaffResult> {
  const sourceVenueIds = await staffShareSourceVenueIds()
  const staff = await prisma.staff.findFirst({
    where: {
      id: input.staffId,
      deletedAt: null,
      ...staffVenueAccessWhere([input.venueId], sourceVenueIds),
    },
    select: STAFF_LINK_SELECT,
  })
  if (!staff) return { ok: false, status: 404, error: 'STAFF NOT FOUND' }
  if (sharedStaffWriteBlocked(staff, input.venueId, input.allowSharedStaff)) {
    return { ok: false, status: 403, error: SHARED_STAFF_READ_ONLY }
  }

  const previousClerk = staff.swiftPosId
  const staffName = `${staff.firstName} ${staff.lastName}`.trim()

  const updated = await prisma.$transaction(async (tx) => {
    const next = await tx.staff.update({
      where: { id: staff.id },
      data: { swiftPosId: null },
      select: STAFF_LINK_SELECT,
    })
    await writeStaffLinkEvent(tx, {
      venueId: input.venueId,
      staffId: staff.id,
      staffName,
      clerkId: previousClerk,
      action: 'UNLINK',
      actorId: input.actorId ?? null,
      actorName: input.actorName ?? null,
      pinSet: false,
      beforeJson: { swiftPosId: previousClerk ?? null } as unknown as Prisma.InputJsonValue,
      afterJson: { swiftPosId: null } as unknown as Prisma.InputJsonValue,
    })
    return next
  })

  return { ok: true, staff: toPublicStaffRow(updated) }
}

export interface CreateStaffFromClerkInput {
  venueId: string
  clerkId: string
  clerkName?: string | null
  pin?: string
  firstName?: string
  lastName?: string
  actorId?: string | null
  actorName?: string | null
  note?: string | null
}

export interface CreateStaffSuccess {
  ok: true
  staff: PublicStaffRow
}

export type CreateStaffResult = CreateStaffSuccess | SwiftPosStaffFailure

export async function createStaffFromClerk(
  input: CreateStaffFromClerkInput,
): Promise<CreateStaffResult> {
  const clerkId = String(input.clerkId ?? '').trim()
  if (!clerkId) return { ok: false, status: 400, error: 'CLERK ID REQUIRED' }

  const venueStaff = await loadVenueStaffLinkRows(input.venueId)
  const clash = clerkCodeConflict(venueStaff, clerkId)
  if (clash) {
    return {
      ok: false,
      status: 409,
      error: `${clash.firstName} ${clash.lastName} IS ALREADY LINKED TO CLERK ${clerkId}`,
    }
  }

  const { firstName, lastName } = resolveCreatedName(
    { firstName: input.firstName, lastName: input.lastName },
    typeof input.clerkName === 'string' ? input.clerkName : '',
  )
  if (!firstName) return { ok: false, status: 400, error: 'CLERK NAME REQUIRED' }

  const pin = resolveClerkPin(input.pin, clerkId)
  if (!validClerkPin(pin)) {
    return { ok: false, status: 400, error: 'PIN MUST BE 1–4 DIGITS' }
  }
  const pinClash = await findPinClash(venueStaff, pin, comparePin)
  if (pinClash) {
    return {
      ok: false,
      status: 409,
      error: `PIN ${pin} IS ALREADY IN USE BY ${pinClash.firstName} ${pinClash.lastName}`,
    }
  }

  const pinHash = await bcrypt.hash(pin, 10)
  const pinEncrypted = encryptSecret(pin)

  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.staff.create({
      data: {
        firstName,
        lastName,
        pin: pinHash,
        pinEncrypted,
        role: 'STAFF',
        venueId: input.venueId,
        swiftPosId: clerkId,
        isActive: true,
      },
      select: STAFF_LINK_SELECT,
    })
    await writeStaffLinkEvent(tx, {
      venueId: input.venueId,
      staffId: row.id,
      staffName: `${row.firstName} ${row.lastName}`.trim(),
      clerkId,
      clerkName: input.clerkName ?? null,
      action: 'CREATE',
      actorId: input.actorId ?? null,
      actorName: input.actorName ?? null,
      pinSet: true,
      note: input.note ?? null,
      afterJson: {
        staffId: row.id,
        swiftPosId: clerkId,
      } as unknown as Prisma.InputJsonValue,
    })
    return row
  })

  return { ok: true, staff: toPublicStaffRow(created) }
}

// ── Ignored clerks + location/group map (#444) ──────────────────────────

export interface IgnoreClerkInput {
  venueId: string
  clerkId: string
  clerkName?: string | null
  reason?: string | null
  actorId?: string | null
  actorName?: string | null
}

export interface IgnoreClerkSuccess {
  ok: true
  ignored: IgnoredClerkView
}

export type IgnoreClerkResult = IgnoreClerkSuccess | SwiftPosStaffFailure

/**
 * Mark a clerk ignored for the venue — revives a soft-deleted row in place so
 * a re-ignore never duplicates and keeps the original unique key. Writes the
 * `IGNORE_CLERK` audit event in the same transaction as the write.
 */
export async function ignoreClerk(input: IgnoreClerkInput): Promise<IgnoreClerkResult> {
  const clerkId = String(input.clerkId ?? '').trim()
  if (!clerkId) return { ok: false, status: 400, error: 'CLERK ID REQUIRED' }
  const clerkName = cleanOptionalText(input.clerkName, 200)
  const reason = cleanOptionalText(input.reason, 500)

  const existing = await prisma.swiftPosIgnoredClerk.findFirst({
    where: { venueId: input.venueId, clerkId: { equals: clerkId, mode: 'insensitive' } },
    select: IGNORED_CLERK_SELECT,
  })

  const written = await prisma.$transaction(async (tx) => {
    const row = existing
      ? await tx.swiftPosIgnoredClerk.update({
          where: { id: existing.id },
          data: {
            clerkId,
            clerkName: clerkName ?? existing.clerkName ?? null,
            reason,
            createdById: input.actorId ?? null,
            createdByName: input.actorName ?? null,
            deletedAt: null,
          },
          select: IGNORED_CLERK_SELECT,
        })
      : await tx.swiftPosIgnoredClerk.create({
          data: {
            venueId: input.venueId,
            clerkId,
            clerkName,
            reason,
            createdById: input.actorId ?? null,
            createdByName: input.actorName ?? null,
          },
          select: IGNORED_CLERK_SELECT,
        })
    await writeStaffLinkEvent(tx, {
      venueId: input.venueId,
      clerkId,
      clerkName: clerkName ?? existing?.clerkName ?? null,
      action: 'IGNORE_CLERK',
      actorId: input.actorId ?? null,
      actorName: input.actorName ?? null,
      note: reason,
      beforeJson: {
        ignored: existing ? existing.deletedAt === null : false,
        reason: existing?.reason ?? null,
      } as unknown as Prisma.InputJsonValue,
      afterJson: { ignored: true, reason } as unknown as Prisma.InputJsonValue,
    })
    return row
  })

  return { ok: true, ignored: ignoredClerkView(written) }
}

export interface UnignoreClerkInput {
  venueId: string
  clerkId: string
  actorId?: string | null
  actorName?: string | null
  note?: string | null
}

export interface UnignoreClerkSuccess {
  ok: true
  clerkId: string
}

export type UnignoreClerkResult = UnignoreClerkSuccess | SwiftPosStaffFailure

/** Soft-delete the venue's ignore row and write the `UNIGNORE_CLERK` audit event. */
export async function unignoreClerk(input: UnignoreClerkInput): Promise<UnignoreClerkResult> {
  const clerkId = String(input.clerkId ?? '').trim()
  if (!clerkId) return { ok: false, status: 400, error: 'CLERK ID REQUIRED' }

  const existing = await prisma.swiftPosIgnoredClerk.findFirst({
    where: {
      venueId: input.venueId,
      clerkId: { equals: clerkId, mode: 'insensitive' },
      deletedAt: null,
    },
    select: IGNORED_CLERK_SELECT,
  })
  if (!existing) return { ok: false, status: 404, error: 'CLERK IS NOT IGNORED' }

  const note = cleanOptionalText(input.note, 500)
  await prisma.$transaction(async (tx) => {
    await tx.swiftPosIgnoredClerk.update({
      where: { id: existing.id },
      data: { deletedAt: new Date() },
      select: { id: true },
    })
    await writeStaffLinkEvent(tx, {
      venueId: input.venueId,
      clerkId: existing.clerkId,
      clerkName: existing.clerkName,
      action: 'UNIGNORE_CLERK',
      actorId: input.actorId ?? null,
      actorName: input.actorName ?? null,
      note,
      beforeJson: {
        ignored: true,
        reason: existing.reason ?? null,
      } as unknown as Prisma.InputJsonValue,
      afterJson: { ignored: false } as unknown as Prisma.InputJsonValue,
    })
  })

  return { ok: true, clerkId: existing.clerkId }
}

export interface SaveClerkGroupMapInput {
  venueId: string
  clerkGroupMap?: unknown
}

export interface SaveClerkGroupMapSuccess {
  ok: true
  clerkGroupMap: SwiftPosClerkGroupMap
}

export type SaveClerkGroupMapResult = SaveClerkGroupMapSuccess | SwiftPosStaffFailure

/** Save the venue's location -> clerk group map (`{ locationId: groupKey[] }`; legacy strings upgrade to one-item arrays). */
export async function saveClerkGroupMap(
  input: SaveClerkGroupMapInput,
): Promise<SaveClerkGroupMapResult> {
  const map = normaliseClerkGroupMap(input.clerkGroupMap)
  const venue = await prisma.venue.findUnique({
    where: { id: input.venueId },
    select: { id: true },
  })
  if (!venue) return { ok: false, status: 404, error: 'VENUE NOT FOUND' }
  await prisma.venue.update({
    where: { id: input.venueId },
    data: { swiftPosClerkGroupMap: map as unknown as Prisma.InputJsonValue },
  })
  return { ok: true, clerkGroupMap: map }
}

// ── Bulk link ───────────────────────────────────────────────────────────

export interface BulkLinkRowResult {
  clerkId: string
  clerkName: string | null
  status: 'LINKED' | 'SKIPPED'
  staffId: string | null
  staffName: string | null
  pinSet?: boolean
  pinWarning?: string
  reason?: string
}

export interface BulkLinkSuccess {
  ok: true
  linked: number
  skipped: number
  results: BulkLinkRowResult[]
}

export type BulkLinkResult = BulkLinkSuccess | SwiftPosStaffFailure

/**
 * Re-resolve suggestions from a FRESH lookup and link the requested clerks
 * (cap 20). A stale page cannot link the wrong person: a clerk that is no
 * longer listed, is already linked, or is no longer uniquely suggested is
 * skipped with a reason. Each link uses the normal helper (PIN policy + audit);
 * there is no rollback across rows.
 */
export async function bulkLinkSuggested(input: {
  venueId: string
  clerkIds: readonly string[]
  actorId?: string | null
  actorName?: string | null
  allowSharedStaff?: boolean
}): Promise<BulkLinkResult> {
  const requested = [...new Set(input.clerkIds.map((id) => String(id).trim()).filter(Boolean))]
  if (requested.length === 0) {
    return { ok: false, status: 400, error: 'CLERK IDS REQUIRED' }
  }

  const lookup = await loadVenueClerks(input.venueId)
  if (!lookup.ok) {
    return {
      ok: false,
      status: lookup.status,
      error: lookup.error,
      ...(lookup.body ? { body: lookup.body } : {}),
      ...(lookup.identity ? { identity: lookup.identity } : {}),
    }
  }

  const [staff, ignoredKeys] = await Promise.all([
    loadVenueStaff(input.venueId),
    loadIgnoredClerkKeys(input.venueId),
  ])
  const rows = buildClerkRows(lookup.clerks, staff, { ignoredClerkIds: ignoredKeys })
  const rowByClerk = new Map(rows.map((row) => [row.clerkId.trim().toUpperCase(), row]))

  const results: BulkLinkRowResult[] = []
  const accepted = requested.slice(0, BULK_LINK_MAX)
  const overflow = requested.slice(BULK_LINK_MAX)

  for (const clerkId of accepted) {
    const row = rowByClerk.get(clerkId.toUpperCase())
    if (!row) {
      results.push({
        clerkId,
        clerkName: null,
        status: 'SKIPPED',
        staffId: null,
        staffName: null,
        reason: 'CLERK NO LONGER LISTED',
      })
      continue
    }
    if (row.status === 'LINKED') {
      results.push({
        clerkId,
        clerkName: row.name || null,
        status: 'SKIPPED',
        staffId: row.staffId,
        staffName: row.staffName,
        reason: 'ALREADY LINKED',
      })
      continue
    }
    if (row.status === 'IGNORED') {
      results.push({
        clerkId,
        clerkName: row.name || null,
        status: 'SKIPPED',
        staffId: null,
        staffName: null,
        reason: 'IGNORED',
      })
      continue
    }
    if (row.status !== 'SUGGESTED' || !row.suggestedStaffId) {
      results.push({
        clerkId,
        clerkName: row.name || null,
        status: 'SKIPPED',
        staffId: null,
        staffName: null,
        reason: row.suggestNote || 'NO SUGGESTION',
      })
      continue
    }

    const linked = await linkClerkToStaff({
      venueId: input.venueId,
      clerkId,
      clerkName: row.name,
      staffId: row.suggestedStaffId,
      actorId: input.actorId,
      actorName: input.actorName,
      note: 'BULK',
      allowSharedStaff: input.allowSharedStaff,
    })

    if (!linked.ok) {
      results.push({
        clerkId,
        clerkName: row.name || null,
        status: 'SKIPPED',
        staffId: row.suggestedStaffId,
        staffName: row.suggestedStaffName,
        reason: linked.error,
      })
      continue
    }

    results.push({
      clerkId,
      clerkName: row.name || null,
      status: 'LINKED',
      staffId: linked.staff.id,
      staffName: `${linked.staff.firstName} ${linked.staff.lastName}`.trim(),
      pinSet: linked.pinSet,
      ...(linked.pinWarning ? { pinWarning: linked.pinWarning } : {}),
    })
  }

  for (const clerkId of overflow) {
    results.push({
      clerkId,
      clerkName: null,
      status: 'SKIPPED',
      staffId: null,
      staffName: null,
      reason: `MAX ${BULK_LINK_MAX} PER BATCH`,
    })
  }

  const linkedCount = results.filter((r) => r.status === 'LINKED').length
  return {
    ok: true,
    linked: linkedCount,
    skipped: results.length - linkedCount,
    results,
  }
}
