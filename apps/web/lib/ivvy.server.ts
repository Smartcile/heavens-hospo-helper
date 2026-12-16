// ── iVvy server half (#233) ──────────────────────────────────────────────────
// Read-only client, sync engine and BEO cache. Nothing here ever writes to
// iVvy: every call is one of the documented `venue?action=get…` reads.
//
// Time convention: iVvy timestamps are the VENUE'S wall clock and are stored in
// UTC parts, exactly like `lib/ical.ts` / `lib/external-sync.ts`. Never parse
// them with `new Date(value)` — that would shift a 7 pm booking in Auckland.
//
// Room scoping (addendum 2): each sync resolves the venue's OWN mapped rooms
// and writes only sessions/blockouts for them. A shared room receives the
// owner's imports, so a second integration must not import the same space
// again (#322). A venue with NO mapping imports everything for that run and
// reports a setup warning. Unmapped iVvy spaces are reported, never silently
// dropped.
//
// Clean-fetch guarantee: IVVY calendar rows are swept only for a dataset whose
// every page fetched successfully (same rule as the iCal sync).

import { existsSync } from 'fs'
import { copyFile, mkdir, unlink, writeFile } from 'fs/promises'
import { join } from 'path'
import { randomUUID } from 'node:crypto'
import { prisma, Prisma, type IvvyIntegration } from '@hospo-ops/db'
import { venueSharesScope } from './venue-sharing'
import { areaScopeWhereForVenue } from './venue-sharing.server'
import { SHARED_BOOKING_CONTACT_LABEL } from './room-sharing'
import { resolveWithinRoot, storageDir, storageRel, storageRoot } from './storage'
import { scanRoomClashes } from './room-clashes.server'
import type { RoomClashKind } from './room-clashes'
import {
  beoNeedsDownload,
  beoStatusLabel,
  beoStorageFilename,
  bookingIncluded,
  buildIvvyRequest,
  dedupeIvvySessions,
  IVVY_DEFAULT_INCLUDE_STATUSES,
  ivvyDateRangeFilter,
  ivvyNextStart,
  IVVY_BLOCKOUT_UID_PREFIX,
  IVVY_DEFAULT_HOST,
  IVVY_PAGE_SIZE,
  IVVY_SESSION_UID_PREFIX,
  ivvySyncDue,
  ivvyWindow,
  mapIvvyBlockoutToEvent,
  mapIvvySessionToEvent,
  parseIvvyBeo,
  parseIvvyBlockout,
  parseIvvyBooking,
  parseIvvyBookingDescription,
  parseIvvyEnvelope,
  parseIvvySession,
  parseIvvySpace,
  parseIvvyWallClock,
  pickLatestBeo,
  readNumber,
  readString,
  sessionDate,
  venueDateKey,
  wallClockDateKey,
  wallClockTime,
  withinWindow,
  type IvvyBeoRecord,
  type IvvyBlockoutRecord,
  type IvvyBookingRecord,
  type IvvyEnvelope,
  type IvvyRecord,
  type IvvySessionRecord,
  type IvvySpaceRecord,
  type IvvyWindow,
} from './ivvy'

const MAX_PAGES = 50 // 5,000 records per collection — runaway guard
const REQUEST_TIMEOUT_MS = 30_000

// ── Client ───────────────────────────────────────────────────────────────────

export class IvvyApiError extends Error {
  /** HTTP status from iVvy (0 for a transport failure). */
  status: number
  /** iVvy's `specificCode`, e.g. 23002 — kept separate from the HTTP status. */
  code: string | null

  constructor(message: string, status: number, code: string | null = null) {
    super(message)
    this.name = 'IvvyApiError'
    this.status = status
    this.code = code
  }
}

export interface IvvyClient {
  getVenueList(): Promise<IvvyEnvelope>
  getBookingList(venueId: number, start: number, filter: Record<string, unknown>): Promise<IvvyEnvelope>
  getBookingSessionList(
    venueId: number,
    start: number,
    filter: Record<string, unknown>,
  ): Promise<IvvyEnvelope>
  getSpaceBlockoutList(venueId: number, start: number): Promise<IvvyEnvelope>
  getFunctionSpaceList(venueId: number, start: number): Promise<IvvyEnvelope>
  getBookingBeoList(venueId: number, bookingId: number): Promise<IvvyEnvelope>
  downloadBeo(url: string): Promise<Buffer>
}

interface Credentials {
  host: string
  apiKey: string
  apiSecret: string
}

function credentialsOf(integration: Pick<IvvyIntegration, 'host' | 'apiKey' | 'apiSecret'>): Credentials | null {
  const apiKey = integration.apiKey?.trim()
  const apiSecret = integration.apiSecret?.trim()
  const host = integration.host?.trim()
  if (!host || !apiKey || !apiSecret) return null
  return { host, apiKey, apiSecret }
}

async function ivvyCall(
  credentials: Credentials,
  namespace: string,
  action: string,
  params: Record<string, unknown>,
  fetchImpl: typeof fetch,
): Promise<IvvyEnvelope> {
  const plan = buildIvvyRequest({ ...credentials, namespace, action, params })
  let response: Response
  try {
    response = await fetchImpl(plan.url, {
      method: plan.method,
      headers: plan.headers,
      body: plan.body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (e) {
    throw new IvvyApiError(`iVvy ${action}: ${(e as Error).message}`, 0)
  }

  const text = await response.text()
  let payload: unknown = null
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    payload = null
  }

  if (!response.ok) {
    const rec = typeof payload === 'object' && payload !== null ? (payload as IvvyRecord) : {}
    const code =
      readString(rec, [
        'specificCode',
        'errorCode',
        'code',
        'error.specificCode',
        'error.code',
        'errors.specificCode',
      ]) ??
      readNumber(rec, ['specificCode', 'errorCode'])?.toString() ??
      null
    const detail =
      readString(rec, ['message', 'error.message', 'error', 'errorMessage', 'detail']) ??
      text.slice(0, 200) ??
      response.statusText
    // The vendor's specificCode (e.g. 23002) is part of the message so it
    // reaches `lastError` and the sync result, not just the thrown object.
    throw new IvvyApiError(
      `iVvy ${action} failed (${response.status}${code ? `/${code}` : ''}): ${detail}`,
      response.status,
      code,
    )
  }

  // Some proxies/edge cases answer 200 with an error body instead of a
  // collection. That must be a failed read, never an "empty clean page" — an
  // empty page would sweep every imported row for the dataset.
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const rec = payload as IvvyRecord
    const hasCollection = ['data', 'result', 'items', 'results', 'rows'].some((key) => key in rec)
    const errorText = readString(rec, [
      'error',
      'error.message',
      'errors',
      'errors.message',
      'errorMessage',
      'message',
    ])
    if (!hasCollection && errorText) {
      const code = readString(rec, [
        'specificCode',
        'errorCode',
        'code',
        'error.specificCode',
        'error.code',
      ])
      throw new IvvyApiError(
        `iVvy ${action} failed (200${code ? `/${code}` : ''}): ${errorText}`,
        response.status,
        code,
      )
    }
  }

  return parseIvvyEnvelope(payload)
}

export function createIvvyClient(
  integration: Pick<IvvyIntegration, 'host' | 'apiKey' | 'apiSecret'>,
  fetchImpl: typeof fetch = fetch,
): IvvyClient {
  const credentials = credentialsOf(integration)
  if (!credentials) throw new IvvyApiError('IVVY API KEY AND SECRET ARE REQUIRED', 422)
  return {
    getVenueList: () => ivvyCall(credentials, 'venue', 'getVenueList', {}, fetchImpl),
    getBookingList: (venueId, start, filter) =>
      ivvyCall(
        credentials,
        'venue',
        'getBookingList',
        { venueId, start, perPage: IVVY_PAGE_SIZE, filter },
        fetchImpl,
      ),
    getBookingSessionList: (venueId, start, filter) =>
      ivvyCall(
        credentials,
        'venue',
        'getBookingSessionList',
        { venueId, start, perPage: IVVY_PAGE_SIZE, filter, includeBookingDetails: true },
        fetchImpl,
      ),
    getSpaceBlockoutList: (venueId, start) =>
      ivvyCall(credentials, 'venue', 'getSpaceBlockoutList', { venueId, start }, fetchImpl),
    getFunctionSpaceList: (venueId, start) =>
      ivvyCall(credentials, 'venue', 'getFunctionSpaceList', { venueId, start }, fetchImpl),
    getBookingBeoList: (venueId, bookingId) =>
      ivvyCall(
        credentials,
        'venue',
        'getBookingBeoList',
        { venueId, bookingId, start: 0, perPage: IVVY_PAGE_SIZE, onlyGenerated: false },
        fetchImpl,
      ),
    downloadBeo: async (url) => {
      const parsed = new URL(url)
      if (!/^https?:$/.test(parsed.protocol)) throw new IvvyApiError('INVALID BEO URL', 0)
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
      if (!response.ok) {
        throw new IvvyApiError(`BEO download failed (${response.status})`, response.status)
      }
      return Buffer.from(await response.arrayBuffer())
    },
  }
}

/** Fetch every page of a collection. `clean` is false when the page cap hits. */
async function collectPages(
  fetchPage: (start: number) => Promise<IvvyEnvelope>,
): Promise<{ rows: IvvyRecord[]; clean: boolean }> {
  const rows: IvvyRecord[] = []
  let start = 0
  for (let page = 0; page < MAX_PAGES; page++) {
    const envelope = await fetchPage(start)
    rows.push(...envelope.rows)
    const next = ivvyNextStart(envelope.totalResults, start, envelope.rows.length)
    if (next == null) return { rows, clean: true }
    start = next
  }
  return { rows, clean: false }
}

// ── Connection resolution ────────────────────────────────────────────────────

export interface IvvyVenueContext {
  venueId: string
  venueName: string
  timezone: string
  sourceVenueId: string
  sourceVenueName: string
  shared: boolean
  integration: IvvyIntegration | null
}

export type IvvyContextResult =
  | { ok: true; context: IvvyVenueContext }
  | { ok: false; status: number; error: string }

/**
 * Resolve the venue whose credentials/cache this HHH venue uses. Mirrors
 * `resolveWooVenueId`: `sharedIvvyVenueId` wins, but only while the consumer's
 * `sharingEnabled` is on AND the SOURCE venue still shares its IVVY connection
 * (#322). A disabled or cleared link fails clearly and leaves existing calendar
 * data untouched.
 */
export async function ivvyVenueContext(venueId: string): Promise<IvvyContextResult> {
  const venue = await prisma.venue.findFirst({
    where: { id: venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      timezone: true,
      sharingEnabled: true,
      sharedIvvyVenueId: true,
      sharedIvvyVenue: {
        select: {
          id: true,
          name: true,
          deletedAt: true,
          isActive: true,
          sharingEnabled: true,
          sharingScopes: true,
        },
      },
    },
  })
  if (!venue) return { ok: false, status: 404, error: 'VENUE NOT FOUND' }

  let sourceVenueId = venue.id
  let shared = false
  if (venue.sharedIvvyVenueId) {
    if (!venue.sharingEnabled) {
      return {
        ok: false,
        status: 409,
        error: 'SHARING IS OFF — RE-ENABLE SHARING OR CLEAR THE IVVY LINK',
      }
    }
    if (!venue.sharedIvvyVenue || venue.sharedIvvyVenue.deletedAt) {
      return { ok: false, status: 409, error: 'THE SHARED IVVY VENUE NO LONGER EXISTS' }
    }
    if (!venueSharesScope(venue.sharedIvvyVenue, 'IVVY')) {
      return {
        ok: false,
        status: 409,
        error: `${venue.sharedIvvyVenue.name} IS NOT SHARING IVVY — ASK THAT VENUE TO ENABLE THE IVVY SCOPE`,
      }
    }
    sourceVenueId = venue.sharedIvvyVenue.id
    shared = true
  }

  const integration = await prisma.ivvyIntegration.findUnique({ where: { venueId: sourceVenueId } })
  const sourceVenueName = shared ? (venue.sharedIvvyVenue?.name ?? sourceVenueId) : venue.name

  return {
    ok: true,
    context: {
      venueId: venue.id,
      venueName: venue.name,
      timezone: venue.timezone,
      sourceVenueId,
      sourceVenueName,
      shared,
      integration: integration && !integration.deletedAt ? integration : null,
    },
  }
}

/**
 * The venue whose `IvvyBeo` cache rows belong to this venue (#456): the
 * integration source (a consumer sharing another venue's iVvy connection reads
 * the source's cache), falling back to the venue itself when unresolved.
 */
async function ivvyBeoCacheVenueId(venueId: string): Promise<string> {
  const resolved = await ivvyVenueContext(venueId)
  return resolved.ok ? resolved.context.sourceVenueId : venueId
}

/** Throw when the connection cannot be used at all. */
function requireIntegration(context: IvvyVenueContext): IvvyIntegration {
  const integration = context.integration
  if (!integration) throw new IvvyApiError('IVVY IS NOT CONNECTED FOR THIS VENUE', 404)
  if (!integration.isActive) throw new IvvyApiError('THE IVVY CONNECTION IS TURNED OFF', 409)
  if (integration.ivvyVenueId == null) {
    throw new IvvyApiError('SET THE IVVY VENUE ID FIRST', 422)
  }
  if (!credentialsOf(integration)) {
    throw new IvvyApiError('IVVY API KEY AND SECRET ARE REQUIRED', 422)
  }
  return integration
}

export interface IvvyVenueSummary {
  id: number
  name: string
}

function venueRows(rows: IvvyRecord[]): IvvyVenueSummary[] {
  const out: IvvyVenueSummary[] = []
  for (const row of rows) {
    const id = readNumber(row, ['id', 'venueId'])
    if (id == null) continue
    out.push({ id, name: readString(row, ['name', 'venueName']) ?? `VENUE ${id}` })
  }
  return out
}

/** TEST CONNECTION — identity check via `getVenueList` and the configured id. */
export async function testIvvyConnection(
  context: IvvyVenueContext,
  opts: { client?: IvvyClient } = {},
): Promise<{ venueId: number; venueName: string; venues: IvvyVenueSummary[] }> {
  const integration = requireIntegration(context)
  const client = opts.client ?? createIvvyClient(integration)
  const envelope = await client.getVenueList()
  const venues = venueRows(envelope.rows)
  const match = venues.find((v) => v.id === integration.ivvyVenueId)
  if (!match) {
    throw new IvvyApiError(
      `THE KEY CANNOT SEE IVVY VENUE ${integration.ivvyVenueId}`,
      422,
    )
  }
  return { venueId: match.id, venueName: match.name, venues }
}

// ── Sync engine ──────────────────────────────────────────────────────────────

export interface IvvySyncResult {
  ok: boolean
  venueId: string
  sourceVenueId: string
  imported: number
  removed: number
  bookings: number
  sessions: number
  /** Sessions fetched but skipped because their booking was not in this run. */
  skippedSessions: number
  /** Exact same booking+space+window duplicates collapsed before upsert (#376). */
  duplicateSessions: number
  blockouts: number
  beosDownloaded: number
  beosSkipped: number
  roomsMapped: boolean
  unmappedSpaces: Array<{ id: number; name: string }>
  /** Room-clash reconciliation for this sync (#306). */
  roomClashes: { open: number; created: number; resolved: number }
  warning?: string
  errors: string[]
  message?: string
}

function failure(venueId: string, sourceVenueId: string, error: string): IvvySyncResult {
  return {
    ok: false,
    venueId,
    sourceVenueId,
    imported: 0,
    removed: 0,
    bookings: 0,
    sessions: 0,
    skippedSessions: 0,
    duplicateSessions: 0,
    blockouts: 0,
    beosDownloaded: 0,
    beosSkipped: 0,
    roomsMapped: false,
    unmappedSpaces: [],
    roomClashes: { open: 0, created: 0, resolved: 0 },
    errors: [error],
  }
}

function errorMessage(e: unknown): string {
  return (e as Error).message || 'UNKNOWN ERROR'
}

async function upsertIvvyEvent(
  venueId: string,
  fields: NonNullable<ReturnType<typeof mapIvvySessionToEvent>>,
): Promise<void> {
  await prisma.calendarEvent.upsert({
    where: { venueId_source_uid: { venueId, source: 'IVVY', uid: fields.uid } },
    create: {
      venueId,
      source: 'IVVY',
      uid: fields.uid,
      title: fields.title,
      description: fields.description,
      location: fields.location,
      startsAt: fields.startsAt,
      endsAt: fields.endsAt,
      allDay: fields.allDay,
      pax: fields.pax,
      areaId: fields.areaId,
    },
    update: {
      title: fields.title,
      description: fields.description,
      location: fields.location,
      startsAt: fields.startsAt,
      endsAt: fields.endsAt,
      allDay: fields.allDay,
      pax: fields.pax,
      areaId: fields.areaId,
      lastSyncedAt: new Date(),
      deletedAt: null,
    },
  })
}

async function sweepIvvyEvents(
  venueId: string,
  prefix: string,
  seen: Set<string>,
): Promise<number> {
  const sweep = await prisma.calendarEvent.updateMany({
    where: {
      venueId,
      source: 'IVVY',
      deletedAt: null,
      uid: { startsWith: prefix, ...(seen.size > 0 ? { notIn: [...seen] } : {}) },
    },
    data: { deletedAt: new Date() },
  })
  return sweep.count
}

interface BeoSyncOutcome {
  downloaded: number
  skipped: number
  clean: boolean
  errors: string[]
}

/**
 * BEO coverage for a set of bookings. Downloads immediately (the signed URL
 * expires in five minutes) and never stores the URL. Highest version only —
 * an older version is overwritten in place.
 */
async function syncBeosForBookings(args: {
  client: IvvyClient
  ivvyVenueId: number
  cacheVenueId: string
  bookingIds: number[]
  now: Date
}): Promise<BeoSyncOutcome> {
  const { client, ivvyVenueId, cacheVenueId, bookingIds, now } = args
  const seen = new Set<number>()
  const errors: string[] = []
  let downloaded = 0
  let skipped = 0
  let clean = true

  for (const bookingId of bookingIds) {
    let rows: IvvyBeoRecord[]
    try {
      const envelope = await client.getBookingBeoList(ivvyVenueId, bookingId)
      rows = envelope.rows.map(parseIvvyBeo).filter((r): r is IvvyBeoRecord => r !== null)
    } catch (e) {
      clean = false
      errors.push(`BEO ${bookingId}: ${errorMessage(e)}`)
      continue
    }

    const latest = pickLatestBeo(rows)
    if (!latest) continue

    const existing = await prisma.ivvyBeo.findFirst({
      where: { venueId: cacheVenueId, ivvyBeoId: latest.id },
    })

    if (!latest.url) {
      // The PDF is still being built. Keep every cached copy for this booking
      // (the sweep must not delete the last good document while we wait).
      const existingRows = await prisma.ivvyBeo.findMany({
        where: { venueId: cacheVenueId, ivvyBookingId: bookingId, deletedAt: null },
        select: { ivvyBeoId: true },
      })
      for (const row of existingRows) seen.add(row.ivvyBeoId)
      continue
    }

    const filename = beoStorageFilename(latest)
    const dir = storageDir('ivvy', 'beo', cacheVenueId, String(bookingId))
    const absPath = join(dir, filename)
    const storagePath = storageRel(storageRoot(), absPath)
    const existingAbs = existing ? resolveWithinRoot(storageRoot(), existing.storagePath) : null
    const fileExists = Boolean(existingAbs && existsSync(existingAbs))

    if (!beoNeedsDownload(latest.version, existing?.ivvyVersion ?? null, fileExists)) {
      await prisma.ivvyBeo.update({
        where: { id: existing!.id },
        data: {
          lastSeenAt: now,
          status: latest.status ?? null,
          beoType: latest.beoType ?? null,
          templateName: latest.templateName ?? null,
          beoNumber: latest.beoNumber,
          deletedAt: null,
        },
      })
      seen.add(latest.id)
      skipped++
      continue
    }

    try {
      const buffer = await client.downloadBeo(latest.url)
      // A pre-signed GET that returns an error page (200 HTML) must never be
      // cached as a PDF.
      if (buffer.subarray(0, 4).toString('latin1') !== '%PDF') {
        throw new Error('BEO DOWNLOAD IS NOT A PDF')
      }
      await mkdir(dir, { recursive: true })
      await writeFile(absPath, buffer)
      if (existingAbs && existing && existing.storagePath !== storagePath) {
        await unlink(existingAbs).catch(() => undefined)
      }
      await prisma.ivvyBeo.upsert({
        where: { venueId_ivvyBeoId: { venueId: cacheVenueId, ivvyBeoId: latest.id } },
        create: {
          venueId: cacheVenueId,
          ivvyBookingId: bookingId,
          ivvyBeoId: latest.id,
          beoNumber: latest.beoNumber,
          beoType: latest.beoType,
          templateName: latest.templateName,
          status: latest.status,
          filename,
          storagePath,
          ivvyVersion: latest.version,
          downloadedAt: now,
          lastSeenAt: now,
        },
        update: {
          ivvyBookingId: bookingId,
          beoNumber: latest.beoNumber,
          beoType: latest.beoType,
          templateName: latest.templateName,
          status: latest.status,
          filename,
          storagePath,
          ivvyVersion: latest.version,
          downloadedAt: now,
          lastSeenAt: now,
          deletedAt: null,
        },
      })
      seen.add(latest.id)
      downloaded++
    } catch (e) {
      clean = false
      errors.push(`BEO ${bookingId}: ${errorMessage(e)}`)
    }
  }

  if (clean && bookingIds.length > 0) {
    await prisma.ivvyBeo.updateMany({
      where: {
        venueId: cacheVenueId,
        ivvyBookingId: { in: bookingIds },
        deletedAt: null,
        ...(seen.size > 0 ? { ivvyBeoId: { notIn: [...seen] } } : {}),
      },
      data: { deletedAt: new Date() },
    })
  }

  return { downloaded, skipped, clean, errors }
}

export interface IvvySyncOptions {
  now?: Date
  client?: IvvyClient
}

export async function syncIvvyVenue(
  venueId: string,
  opts: IvvySyncOptions = {},
): Promise<IvvySyncResult> {
  const resolved = await ivvyVenueContext(venueId)
  if (!resolved.ok) return failure(venueId, venueId, resolved.error)
  const { context } = resolved
  const { venueId: targetId, sourceVenueId } = context

  let integration: IvvyIntegration
  try {
    integration = requireIntegration(context)
  } catch (e) {
    return failure(targetId, sourceVenueId, errorMessage(e))
  }

  const client = opts.client ?? createIvvyClient(integration)
  const now = opts.now ?? new Date()
  const ivvyVenueId = integration.ivvyVenueId!
  const window = ivvyWindow(now, context.timezone, integration.syncPastDays, integration.syncFutureDays)
  // Explicit allow-list. An empty list means NOTHING imports (the settings UI
  // warns about it) — it is never silently replaced with the defaults.
  const includeStatuses = integration.includeStatuses ?? []

  const errors: string[] = []
  let imported = 0
  let removed = 0
  const seenSessions = new Set<string>()
  const seenBlockouts = new Set<string>()
  let bookingsClean = false
  let sessionsClean = false
  let blockoutsClean = false
  let sessionsSkippedUnknownBooking = 0
  let duplicateSessions = 0
  let beosDownloaded = 0
  let beosSkipped = 0

  // Rooms the target HHH venue can see (owned + shared). Mapping is per venue:
  // two venues can map the same iVvy space to different rooms.
  const areas = await prisma.area.findMany({
    where: {
      deletedAt: null,
      isActive: true,
      // The sync imports a venue's own mapped rooms only. A room shared from
      // another venue already receives that venue's imports — importing the
      // same iVvy space here would duplicate the events (#322).
      venueId: targetId,
      ivvySpaceId: { not: null },
    },
    select: { id: true, name: true, ivvySpaceId: true },
  })
  const roomMap = new Map<number, { id: string; name: string }>()
  for (const area of areas) {
    if (area.ivvySpaceId == null || roomMap.has(area.ivvySpaceId)) continue
    roomMap.set(area.ivvySpaceId, { id: area.id, name: area.name })
  }
  const roomsMapped = roomMap.size > 0
  if (context.shared && !roomsMapped) {
    // A consumer of another venue's iVvy connection must map its own rooms.
    // Falling through would import EVERY unmapped space a second time (the
    // source already imports them), duplicating events (#322 review).
    return failure(
      targetId,
      sourceVenueId,
      'SHARED IVVY CONNECTION HAS NO MAPPED ROOMS — MAP AT LEAST ONE ROOM IN SETTINGS → IVVY BEFORE SYNCING',
    )
  }
  // A space mapped to a visible shared-in room is handled by the owner's sync,
  // so it is never reported as unmapped here (#456). Own-rooms-only import is
  // unchanged — this only trims the report.
  const sharedMappedSpaceIds = new Set<number>()
  if (roomsMapped) {
    const sharedMappedAreas = await prisma.area.findMany({
      where: {
        deletedAt: null,
        ivvySpaceId: { not: null },
        venueId: { not: targetId },
        ...(await areaScopeWhereForVenue(targetId)),
      },
      select: { ivvySpaceId: true },
    })
    for (const row of sharedMappedAreas) {
      if (typeof row.ivvySpaceId === 'number') sharedMappedSpaceIds.add(row.ivvySpaceId)
    }
  }
  const spaceNames = new Map<number, string>()
  const unmappedSpaceIds = new Set<number>()

  // Function spaces (names + the "not mapped" report). A failure here must not
  // block the calendar import.
  try {
    const spaces = await collectPages((start) => client.getFunctionSpaceList(ivvyVenueId, start))
    for (const raw of spaces.rows) {
      const space = parseIvvySpace(raw)
      if (space) spaceNames.set(space.id, space.name)
    }
  } catch (e) {
    errors.push(`SPACES: ${errorMessage(e)}`)
  }

  // Bookings — the status filter and the BEO coverage list.
  let bookings: IvvyBookingRecord[] = []
  try {
    const page = await collectPages((start) =>
      client.getBookingList(
        ivvyVenueId,
        start,
        ivvyDateRangeFilter('dateEventStart', window.from, window.to),
      ),
    )
    bookings = page.rows.map(parseIvvyBooking).filter((b): b is IvvyBookingRecord => b !== null)
    bookingsClean = page.clean
  } catch (e) {
    errors.push(`BOOKINGS: ${errorMessage(e)}`)
  }

  const bookingMap = new Map(bookings.map((b) => [b.id, b] as const))
  const includedBookings = bookings.filter((booking) => {
    if (!bookingIncluded(booking.status, includeStatuses)) return false
    const start = parseIvvyWallClock(booking.dateStart)
    return start ? withinWindow(start, window) : true
  })

  // BEOs — only after a clean booking read so a failed list never sweeps the
  // cache. One list call per booking in the window (iVvy bills per call).
  if (bookingsClean) {
    const beos = await syncBeosForBookings({
      client,
      ivvyVenueId,
      cacheVenueId: sourceVenueId,
      bookingIds: includedBookings.map((b) => b.id),
      now,
    })
    beosDownloaded = beos.downloaded
    beosSkipped = beos.skipped
    errors.push(...beos.errors)
  }

  // Sessions — real times, room and the booking detail.
  let sessions: IvvySessionRecord[] = []
  try {
    const page = await collectPages((start) =>
      client.getBookingSessionList(
        ivvyVenueId,
        start,
        ivvyDateRangeFilter('startDate', window.from, window.to),
      ),
    )
    sessions = page.rows
      .map(parseIvvySession)
      .filter((s): s is IvvySessionRecord => s !== null)
    sessionsClean = page.clean
  } catch (e) {
    errors.push(`SESSIONS: ${errorMessage(e)}`)
  }

  const beoNumbers = new Map<number, string[]>()
  // BEO numbers already cached for the included bookings give the description
  // its document references without another API call.
  if (includedBookings.length > 0) {
    const cached = await prisma.ivvyBeo.findMany({
      where: {
        venueId: sourceVenueId,
        deletedAt: null,
        ivvyBookingId: { in: includedBookings.map((b) => b.id) },
      },
      select: { ivvyBookingId: true, beoNumber: true },
    })
    for (const row of cached) {
      const list = beoNumbers.get(row.ivvyBookingId) ?? []
      if (!list.includes(row.beoNumber)) list.push(row.beoNumber)
      beoNumbers.set(row.ivvyBookingId, list)
    }
  }

  interface MappedSessionCandidate {
    bookingId: number
    sessionId: number
    spaceId: number | null
    startsAt: Date
    endsAt: Date | null
    fields: NonNullable<ReturnType<typeof mapIvvySessionToEvent>>
  }
  const sessionCandidates: MappedSessionCandidate[] = []
  for (const session of sessions) {
    const start = sessionDate(session.dateStart, session.startTime)
    if (!start || !withinWindow(start, window)) continue
    const booking = (session.bookingId != null ? bookingMap.get(session.bookingId) : null) ?? session.booking
    if (!booking) {
      // The session's booking was not in this run (failed/partial booking read,
      // or a booking outside the booking filter). We cannot prove the row is
      // gone, so the session sweep is suppressed below.
      sessionsSkippedUnknownBooking++
      continue
    }
    if (!bookingIncluded(booking.status, includeStatuses)) continue

    const mapped = session.spaceId != null ? roomMap.get(session.spaceId) : undefined
    if (roomsMapped && session.spaceId != null && !mapped) {
      if (!sharedMappedSpaceIds.has(session.spaceId)) unmappedSpaceIds.add(session.spaceId)
      continue // room not visible to this venue
    }

    const fields = mapIvvySessionToEvent({
      booking,
      session,
      areaId: mapped?.id ?? null,
      spaceName: session.spaceId != null ? spaceNames.get(session.spaceId) ?? null : null,
      beoNumbers: beoNumbers.get(booking.id) ?? [],
    })
    if (!fields) continue
    sessionCandidates.push({
      bookingId: booking.id,
      sessionId: session.id,
      spaceId: session.spaceId,
      startsAt: fields.startsAt,
      endsAt: fields.endsAt,
      fields,
    })
  }

  // Safety net (#376): vendor-returned exact duplicates (same booking + space +
  // identical window) collapse to the lowest session id before any upsert.
  // Dropped uids stay out of `seenSessions`, so a clean sweep removes a
  // previously imported duplicate row.
  const dedupedSessions = dedupeIvvySessions(sessionCandidates)
  duplicateSessions = dedupedSessions.duplicateSessions
  for (const candidate of dedupedSessions.kept) {
    const fields = candidate.fields
    try {
      await upsertIvvyEvent(targetId, fields)
      seenSessions.add(fields.uid)
      imported++
    } catch (e) {
      errors.push(`SESSION ${candidate.sessionId}: ${errorMessage(e)}`)
    }
  }

  // Blockouts — no server-side date filter; windowed locally.
  let blockouts: IvvyBlockoutRecord[] = []
  try {
    const page = await collectPages((start) => client.getSpaceBlockoutList(ivvyVenueId, start))
    blockouts = page.rows
      .map(parseIvvyBlockout)
      .filter((b): b is IvvyBlockoutRecord => b !== null)
    blockoutsClean = page.clean
  } catch (e) {
    errors.push(`BLOCKOUTS: ${errorMessage(e)}`)
  }

  for (const blockout of blockouts) {
    const start = parseIvvyWallClock(blockout.dateStart)
    if (!start || !withinWindow(start, window)) continue

    const mapped = blockout.spaceId != null ? roomMap.get(blockout.spaceId) : undefined
    if (roomsMapped && blockout.spaceId != null && !mapped) {
      if (!sharedMappedSpaceIds.has(blockout.spaceId)) unmappedSpaceIds.add(blockout.spaceId)
      continue
    }

    const fields = mapIvvyBlockoutToEvent({
      blockout,
      areaId: mapped?.id ?? null,
      spaceName: blockout.spaceId != null ? spaceNames.get(blockout.spaceId) ?? null : null,
    })
    if (!fields) continue
    try {
      await upsertIvvyEvent(targetId, fields)
      seenBlockouts.add(fields.uid)
      imported++
    } catch (e) {
      errors.push(`BLOCKOUT ${blockout.id}: ${errorMessage(e)}`)
    }
  }

  // Clean-fetch sweeps, per dataset. A session sweep additionally requires the
  // booking read to be clean and every session to have been matched to its
  // booking: a failed booking list leaves `seenSessions` empty, and sweeping
  // with an empty seen set would soft-delete every imported session.
  const sessionSweepSafe =
    bookingsClean && sessionsClean && sessionsSkippedUnknownBooking === 0
  if (sessionSweepSafe) {
    removed += await sweepIvvyEvents(targetId, IVVY_SESSION_UID_PREFIX, seenSessions)
  } else if (sessionsClean && sessionsSkippedUnknownBooking > 0) {
    errors.push(
      `${sessionsSkippedUnknownBooking} SESSION(S) HAD NO BOOKING IN THIS RUN — SESSION SWEEP SKIPPED`,
    )
  }
  if (blockoutsClean) {
    removed += await sweepIvvyEvents(targetId, IVVY_BLOCKOUT_UID_PREFIX, seenBlockouts)
  }

  // Room-clash reconciliation (#306), after both sweeps. Only datasets fetched
  // cleanly this run may create or resolve rows; the target venue owns the
  // imported rows (the source venue owns only credentials/BEO cache). A failure
  // here is reported but never fails or delays the sync, and never writes to
  // iVvy or to a booking/event.
  const reliableKinds: RoomClashKind[] = [
    ...(sessionSweepSafe ? (['SESSION'] as const) : []),
    ...(blockoutsClean ? (['BLOCKOUT'] as const) : []),
  ]
  let roomClashes = { open: 0, created: 0, resolved: 0 }
  if (reliableKinds.length > 0 && (sessions.length > 0 || blockouts.length > 0)) {
    try {
      roomClashes = await scanRoomClashes(targetId, { reliableKinds, now })
    } catch (e) {
      errors.push(`ROOM CLASHES: ${errorMessage(e)}`)
    }
  }

  const unmappedSpaces = [...unmappedSpaceIds]
    .sort((a, b) => a - b)
    .map((id) => ({ id, name: spaceNames.get(id) ?? `SPACE ${id}` }))

  // A failed booking read makes the whole run unsafe to treat as a success even
  // when sessions/blockouts fetched: it is recorded as a failure and nothing is
  // swept from the session dataset.
  const ok = bookingsClean && (sessionsClean || blockoutsClean)
  await prisma.ivvyIntegration.update({
    where: { id: integration.id },
    data: ok
      ? { lastSyncAt: now, lastError: null }
      : { lastError: errors.join('; ').slice(0, 500) || 'SYNC FAILED' },
  })

  return {
    ok,
    venueId: targetId,
    sourceVenueId,
    imported,
    removed,
    bookings: includedBookings.length,
    sessions: seenSessions.size,
    skippedSessions: sessionsSkippedUnknownBooking,
    duplicateSessions,
    blockouts: seenBlockouts.size,
    beosDownloaded,
    beosSkipped,
    roomsMapped,
    unmappedSpaces,
    roomClashes,
    warning: roomsMapped
      ? undefined
      : 'NO ROOMS MAPPED — EVERYTHING WAS IMPORTED. MAP IVVY SPACES TO YOUR ROOMS IN SETTINGS → IVVY.',
    errors,
    message: !ok ? 'SYNC FAILED' : undefined,
  }
}

/** Start date for a session — the pure helper shared with the mapper. */
/** On-demand BEO refresh for one booking (from the calendar BEO panel). */
export async function refreshIvvyBeos(
  venueId: string,
  bookingId: number,
  opts: IvvySyncOptions = {},
): Promise<{ ok: boolean; downloaded: number; skipped: number; errors: string[] }> {
  const resolved = await ivvyVenueContext(venueId)
  if (!resolved.ok) return { ok: false, downloaded: 0, skipped: 0, errors: [resolved.error] }
  let integration: IvvyIntegration
  try {
    integration = requireIntegration(resolved.context)
  } catch (e) {
    return { ok: false, downloaded: 0, skipped: 0, errors: [errorMessage(e)] }
  }
  const client = opts.client ?? createIvvyClient(integration)
  const outcome = await syncBeosForBookings({
    client,
    ivvyVenueId: integration.ivvyVenueId!,
    cacheVenueId: resolved.context.sourceVenueId,
    bookingIds: [bookingId],
    now: opts.now ?? new Date(),
  })
  return {
    ok: outcome.errors.length === 0,
    downloaded: outcome.downloaded,
    skipped: outcome.skipped,
    errors: outcome.errors,
  }
}

// ── BEO cache reads ──────────────────────────────────────────────────────────

export interface IvvyBeoView {
  id: string
  beoNumber: string
  beoType: string | null
  templateName: string | null
  status: number | null
  statusLabel: string | null
  version: string | null
  filename: string
  downloadedAt: string | null
}

function beoView(row: {
  id: string
  beoNumber: string
  beoType: string | null
  templateName: string | null
  status: number | null
  ivvyVersion: string | null
  filename: string
  downloadedAt: Date | null
}): IvvyBeoView {
  return {
    id: row.id,
    beoNumber: row.beoNumber,
    beoType: row.beoType,
    templateName: row.templateName,
    status: row.status,
    statusLabel: beoStatusLabel(row.status),
    version: row.ivvyVersion,
    filename: row.filename,
    downloadedAt: row.downloadedAt?.toISOString() ?? null,
  }
}

export interface IvvyBookingPanel {
  booking: {
    id: number
    name: string
    code: string | null
    status: string | null
    contact: string | null
    pax: number | null
    date: string
    startTime: string | null
    endTime: string | null
    areaName: string | null
    beoNumbers: string[]
  }
  beos: IvvyBeoView[]
  importedEventId: string | null
  /** True when the booking is only visible through a room shared into this venue (#456). */
  sharedRoom: boolean
}

/** Session rows for one iVvy booking: owned by this venue, else shared into it. */
async function bookingSessionsForVenue(venueId: string, bookingId: number) {
  const uid = { startsWith: `${IVVY_SESSION_UID_PREFIX}${bookingId}-` }
  const select = {
    venueId: true,
    uid: true,
    title: true,
    description: true,
    startsAt: true,
    endsAt: true,
    pax: true,
    areaId: true,
    area: { select: { name: true } },
  }
  const own = await prisma.calendarEvent.findMany({
    where: { venueId, source: 'IVVY', deletedAt: null, uid },
    orderBy: { startsAt: 'asc' },
    select,
  })
  if (own.length > 0) return { sessions: own, sharedRoom: false }
  // #456: a receiving venue may read the owner's events in a shared-in room.
  const shared = await prisma.calendarEvent.findMany({
    where: {
      source: 'IVVY',
      deletedAt: null,
      venueId: { not: venueId },
      uid,
      area: { deletedAt: null, ...(await areaScopeWhereForVenue(venueId)) },
    },
    orderBy: { startsAt: 'asc' },
    select,
  })
  return { sessions: shared, sharedRoom: shared.length > 0 }
}

/**
 * BEO panel data for one booking that appears in this HHH venue's calendar
 * (or in a room shared into it, read-only with the owner's cached BEOs, #456).
 * The booking summary is read back from the synced session event's description
 * (the sync stores the point-in-time booking detail there).
 */
export async function ivvyBookingPanel(
  venueId: string,
  bookingId: number,
): Promise<IvvyBookingPanel | null> {
  const { sessions, sharedRoom } = await bookingSessionsForVenue(venueId, bookingId)
  if (sessions.length === 0) return null
  const first = sessions[0]
  const last = sessions[sessions.length - 1]
  const info = parseIvvyBookingDescription(first.description)
  // A booking can span several rooms (#376) — name every distinct room.
  const roomNames: string[] = []
  for (const session of sessions) {
    const name = session.area?.name?.trim()
    if (name && !roomNames.includes(name)) roomNames.push(name)
  }

  // Read cached BEOs from the venue that owns the cache (the owner's venue for
  // a shared room) — a receiving venue never triggers a new iVvy call (#456).
  const cacheVenueId = await ivvyBeoCacheVenueId(sharedRoom ? first.venueId : venueId)
  const beos = await prisma.ivvyBeo.findMany({
    where: { venueId: cacheVenueId, ivvyBookingId: bookingId, deletedAt: null },
    orderBy: [{ downloadedAt: 'desc' }, { beoNumber: 'asc' }],
  })
  const imported = await prisma.event.findFirst({
    where: { venueId, ivvyBookingId: bookingId, deletedAt: null },
    select: { id: true },
  })

  return {
    sharedRoom,
    booking: {
      id: bookingId,
      name: first.title,
      code: info.code,
      status: info.status,
      contact: sharedRoom ? SHARED_BOOKING_CONTACT_LABEL : info.contact,
      pax: first.pax,
      date: wallClockDateKey(first.startsAt),
      startTime: wallClockTime(first.startsAt),
      endTime: last.endsAt ? wallClockTime(last.endsAt) : null,
      areaName: roomNames.length ? roomNames.join(' + ') : null,
      beoNumbers: info.beoNumbers,
    },
    beos: beos.map(beoView),
    importedEventId: imported?.id ?? null,
  }
}

/** True when this booking has at least one synced session in the venue (or a shared-in room). */
export async function ivvyBookingInVenue(venueId: string, bookingId: number): Promise<boolean> {
  const uid = { startsWith: `${IVVY_SESSION_UID_PREFIX}${bookingId}-` }
  const own = await prisma.calendarEvent.count({
    where: { venueId, source: 'IVVY', deletedAt: null, uid },
  })
  if (own > 0) return true
  const shared = await prisma.calendarEvent.count({
    where: {
      source: 'IVVY',
      deletedAt: null,
      venueId: { not: venueId },
      uid,
      area: { deletedAt: null, ...(await areaScopeWhereForVenue(venueId)) },
    },
  })
  return shared > 0
}

export async function findIvvyBeo(id: string) {
  return prisma.ivvyBeo.findFirst({ where: { id, deletedAt: null } })
}

export interface IvvyConfigView {
  host: string
  ivvyVenueId: number | null
  apiKey: string | null
  /** The secret itself is NEVER returned — only whether one is stored. */
  hasSecret: boolean
  isActive: boolean
  syncPastDays: number
  syncFutureDays: number
  includeStatuses: number[]
  lastSyncAt: string | null
  lastError: string | null
}

/** The only shape a config GET/PUT may return. */
export function ivvyConfigView(integration: IvvyIntegration | null): IvvyConfigView {
  if (!integration) {
    return {
      host: IVVY_DEFAULT_HOST,
      ivvyVenueId: null,
      apiKey: null,
      hasSecret: false,
      isActive: false,
      syncPastDays: 30,
      syncFutureDays: 365,
      includeStatuses: [...IVVY_DEFAULT_INCLUDE_STATUSES],
      lastSyncAt: null,
      lastError: null,
    }
  }
  return {
    host: integration.host,
    ivvyVenueId: integration.ivvyVenueId,
    apiKey: integration.apiKey
      ? integration.apiKey.length <= 8
        ? '••••••'
        : `${integration.apiKey.slice(0, 4)}${'•'.repeat(Math.min(12, integration.apiKey.length - 4))}`
      : null,
    hasSecret: Boolean(integration.apiSecret),
    isActive: integration.isActive,
    syncPastDays: integration.syncPastDays,
    syncFutureDays: integration.syncFutureDays,
    includeStatuses: integration.includeStatuses,
    lastSyncAt: integration.lastSyncAt?.toISOString() ?? null,
    lastError: integration.lastError,
  }
}

/** Resolve a cached BEO to an absolute path inside the storage root. */
export function ivvyBeoAbsolutePath(beo: { storagePath: string }): string | null {
  return resolveWithinRoot(storageRoot(), beo.storagePath)
}

// ── Explicit import to the BEO planner ──────────────────────────────────────

export interface IvvyImportResult {
  eventId: string
  created: boolean
  pdfAttached: boolean
}

/**
 * Import one booking into the BEO planner. Idempotent per
 * `(venueId, ivvyBookingId)`: re-import updates the same event and replaces the
 * attached PDF. No BeoBlock is created — blocks are authored in HHH if wanted.
 * This is only ever called from the explicit IMPORT action.
 */
export async function importIvvyBookingToEvent(args: {
  venueId: string
  bookingId: number
  now?: Date
}): Promise<{ ok: true; result: IvvyImportResult } | { ok: false; status: number; error: string }> {
  const { venueId, bookingId } = args
  const now = args.now ?? new Date()

  // Own sessions, else the owner's sessions in a shared-in room — importing
  // creates a receiver-owned event on that shared room from the owner's cached
  // BEO (#456). No iVvy call is made.
  const { sessions, sharedRoom } = await bookingSessionsForVenue(venueId, bookingId)
  if (sessions.length === 0) {
    return {
      ok: false,
      status: 404,
      error: 'THIS BOOKING IS NOT IN THIS VENUE’S CALENDAR — SYNC FIRST',
    }
  }

  const first = sessions[0]
  const last = sessions[sessions.length - 1]
  const areaId = sessions.find((s) => s.areaId)?.areaId ?? null
  const cacheVenueId = await ivvyBeoCacheVenueId(sharedRoom ? first.venueId : venueId)
  const beo = await prisma.ivvyBeo.findFirst({
    where: { venueId: cacheVenueId, ivvyBookingId: bookingId, deletedAt: null },
    orderBy: [{ downloadedAt: 'desc' }, { updatedAt: 'desc' }],
  })

  let attachment: { pdfPath: string; pdfName: string } | null = null
  if (beo) {
    const abs = ivvyBeoAbsolutePath(beo)
    if (abs && existsSync(abs)) {
      const safeName = beo.filename.replace(/[^a-zA-Z0-9._-]/g, '_')
      const filename = `${randomUUID()}-${safeName}`
      try {
        await copyFile(abs, join(storageRoot(), filename))
        attachment = { pdfPath: `/api/upload/${filename}`, pdfName: beo.filename }
      } catch {
        attachment = null
      }
    }
  }

  const existing = await prisma.event.findFirst({ where: { venueId, ivvyBookingId: bookingId } })
  const history = Array.isArray(existing?.history) ? (existing!.history as unknown[]) : []
  const entry = {
    at: now.toISOString(),
    type: 'IVVY_IMPORT',
    note: `IMPORTED FROM IVVY BOOKING ${bookingId}`,
  }

  const eventDate = new Date(
    Date.UTC(first.startsAt.getUTCFullYear(), first.startsAt.getUTCMonth(), first.startsAt.getUTCDate()),
  )
  const endTime = last.endsAt ? wallClockTime(last.endsAt) : null
  const data = {
    name: first.title,
    eventDate,
    startTime: wallClockTime(first.startsAt),
    endTime,
    guestCount: first.pax ?? 0,
    areaId,
    ...(attachment ?? {}),
  }

  const updateData = {
    ...data,
    deletedAt: null,
    history: [...history, entry] as Prisma.InputJsonValue,
  }

  if (existing) {
    await prisma.event.update({ where: { id: existing.id }, data: updateData })
    return {
      ok: true,
      result: { eventId: existing.id, created: false, pdfAttached: Boolean(attachment) },
    }
  }

  let created: { id: string }
  try {
    created = await prisma.event.create({
      data: {
        venueId,
        ivvyBookingId: bookingId,
        status: 'DRAFT',
        ...data,
        history: [entry] as Prisma.InputJsonValue,
      },
    })
  } catch (error) {
    // A concurrent double-click can lose the unique (venueId, ivvyBookingId)
    // race. Revive that row instead of failing the import.
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? (error as { code?: string }).code
        : null
    if (code !== 'P2002') throw error
    const concurrent = await prisma.event.findFirst({
      where: { venueId, ivvyBookingId: bookingId },
    })
    if (!concurrent) throw error
    await prisma.event.update({ where: { id: concurrent.id }, data: updateData })
    return {
      ok: true,
      result: { eventId: concurrent.id, created: false, pdfAttached: Boolean(attachment) },
    }
  }

  return {
    ok: true,
    result: { eventId: created.id, created: true, pdfAttached: Boolean(attachment) },
  }
}

// ── Daily runner ─────────────────────────────────────────────────────────────

export interface IvvyDailyResult {
  venueId: string
  skipped: boolean
  result?: IvvySyncResult
  error?: string
}

const dailyAttempts = new Map<string, string>()

/** Test helper — clears the in-process once-a-day guard. */
export function resetIvvyDailyAttempts(): void {
  dailyAttempts.clear()
}

/**
 * Sync every enabled venue at most once per venue-local day. The persisted
 * marker is the source `IvvyIntegration.lastSyncAt`, snapshotted before any
 * venue is synced (a shared connection's watchers must all sync in the same
 * run), plus a per-process `dailyAttempts` guard. iVvy bills per call, so this
 * deliberately never runs more often than daily.
 *
 * A consumer venue (sharing the source connection) is included: the source
 * caches credentials + BEOs once, and every shared venue writes its own
 * room-scoped calendar rows.
 */
export async function runIvvySyncAll(
  opts: { now?: Date; force?: boolean; client?: IvvyClient } = {},
): Promise<IvvyDailyResult[]> {
  const now = opts.now ?? new Date()
  const integrations = await prisma.ivvyIntegration.findMany({
    where: { isActive: true, deletedAt: null },
    select: { venueId: true, lastSyncAt: true },
  })
  const consumers = integrations.length
    ? await prisma.venue.findMany({
        where: {
          deletedAt: null,
          sharingEnabled: true,
          sharedIvvyVenueId: { in: integrations.map((i) => i.venueId) },
        },
        select: { id: true },
      })
    : []
  const targets = [
    ...integrations.map((i) => i.venueId),
    ...consumers.map((c) => c.id).filter((id) => !integrations.some((i) => i.venueId === id)),
  ]
  // Snapshot BEFORE syncing: the first sync writes lastSyncAt and must not make
  // a consumer sharing the same source look "already done" in this run.
  const lastSyncBySource = new Map(
    integrations.map((i) => [i.venueId, i.lastSyncAt] as const),
  )
  const out: IvvyDailyResult[] = []

  for (const venueId of targets) {
    const resolved = await ivvyVenueContext(venueId)
    if (!resolved.ok) {
      out.push({ venueId, skipped: true, error: resolved.error })
      continue
    }
    if (!resolved.context.integration?.isActive) {
      out.push({ venueId, skipped: true })
      continue
    }
    const dayKey = venueDateKey(now, resolved.context.timezone)
    if (!opts.force && dailyAttempts.get(venueId) === dayKey) {
      out.push({ venueId, skipped: true })
      continue
    }
    const lastSyncAt = lastSyncBySource.get(resolved.context.sourceVenueId) ?? null
    if (!opts.force && !ivvySyncDue(lastSyncAt, now, resolved.context.timezone)) {
      out.push({ venueId, skipped: true })
      continue
    }

    dailyAttempts.set(venueId, dayKey)
    try {
      const result = await syncIvvyVenue(venueId, { now, client: opts.client })
      out.push({ venueId, skipped: false, result })
    } catch (e) {
      out.push({ venueId, skipped: false, error: errorMessage(e) })
    }
  }

  return out
}
