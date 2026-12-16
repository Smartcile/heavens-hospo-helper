// Server half of the venue-wide liquor licence register (#431) — Prisma only,
// never imported by a client component.
//
// Visibility rule: a venue licence belongs to the RECORDING VENUE only (never
// person-shared). Every read/write is scoped by `venueId`, so an id from
// another venue simply does not exist here (404 — never a cross-venue leak).
// Writes stamp the acting manager as verifier; a renewal is a NEW row, never an
// overwrite.
//
// Certificate files are private: stored under
// UPLOAD_PATH/venue-licences/<venueId>/<licenceId>/ and served only by the
// session-gated file route (never the public /api/upload helper). Replacing
// removes the previous file; deleting keeps the stored file (guide/register
// attachment policy).

import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { prisma, type Prisma } from '@hospo-ops/db'
import { resolveWithinRoot, storageRoot } from '@/lib/storage'
import { licenceDayKey, licenceDaysLeft, licenceStatus, licenceSummary } from './licences'
import type { LicenceExpiryEntry } from './licences.server'
import { LICENCE_PDF_MAX_BYTES } from './licences'
import {
  filterVenueLicences,
  licenceFileError,
  normaliseVenueLicenceInput,
  normaliseVenueLicenceType,
  sortVenueLicencesByExpiry,
  VENUE_LICENCE_REMINDER_DAYS,
  type LicenceStatus,
  type LicenceSummary,
  type VenueLicenceFilters,
  type VenueLicenceInput,
  type VenueLicenceType,
} from './venue-licences'

export type VenueLicenceFailure = { ok: false; status: number; error: string }

/** Re-exported for the server routes (kept testable in the pure module). */
export { LICENCE_PDF_MAX_BYTES, licenceFileError }

// ── Shapes ─────────────────────────────────────────────────────────────────

export interface VenueLicenceRow {
  id: string
  venueId: string
  licenceType: VenueLicenceType
  licenceNumber: string | null
  licenseeName: string | null
  premisesName: string | null
  premisesAddress: string | null
  /** YYYY-MM-DD or null. */
  issuedOn: string | null
  /** YYYY-MM-DD or null (null = NO_EXPIRY). */
  expiresOn: string | null
  daysLeft: number | null
  status: LicenceStatus
  reminderDays: number
  filePath: string | null
  fileName: string | null
  notes: string | null
  verifiedByName: string | null
  verifiedAt: string | null
  createdAt: string
}

const venueLicenceInclude = {
  verifiedBy: { select: { firstName: true, lastName: true } },
} as const

type VenueLicenceWithRelations = Prisma.VenueLicenceGetPayload<{
  include: typeof venueLicenceInclude
}>

const personName = (
  person: { firstName: string; lastName: string } | null | undefined,
): string | null => (person ? `${person.firstName} ${person.lastName}`.trim() : null)

/** Stored `@db.Date` values are UTC midnights — build/parse as day keys. */
function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

/** One row → the API/UI shape. `today` is the venue-local day key. */
export function toVenueLicenceRow(
  row: VenueLicenceWithRelations,
  today: string,
): VenueLicenceRow {
  const expiresOn = licenceDayKey(row.expiresOn)
  const daysLeft = licenceDaysLeft(expiresOn, today)
  return {
    id: row.id,
    venueId: row.venueId,
    licenceType: normaliseVenueLicenceType(row.licenceType) ?? (row.licenceType as VenueLicenceType),
    licenceNumber: row.licenceNumber,
    licenseeName: row.licenseeName,
    premisesName: row.premisesName,
    premisesAddress: row.premisesAddress,
    issuedOn: licenceDayKey(row.issuedOn),
    expiresOn,
    daysLeft,
    status: licenceStatus({
      expiresOn,
      reminderDays: VENUE_LICENCE_REMINDER_DAYS,
      today,
    }),
    reminderDays: VENUE_LICENCE_REMINDER_DAYS,
    filePath: row.filePath,
    fileName: row.fileName,
    notes: row.notes,
    verifiedByName: personName(row.verifiedBy),
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

// ── Reads ──────────────────────────────────────────────────────────────────

export interface VenueLicenceListResult {
  items: VenueLicenceRow[]
  summary: LicenceSummary
}

/**
 * Every live venue licence recorded at this venue, EXPIRING-SOONEST first.
 * The summary is the unfiltered venue total (mirroring the staff register).
 */
export async function listVenueLicences(args: {
  venueId: string
  today: string
  filters?: VenueLicenceFilters
}): Promise<VenueLicenceListResult> {
  const rows = await prisma.venueLicence.findMany({
    where: { venueId: args.venueId, deletedAt: null },
    include: venueLicenceInclude,
    take: 500,
  })
  const items = sortVenueLicencesByExpiry(rows.map((row) => toVenueLicenceRow(row, args.today)))
  const summary = licenceSummary(items)
  const filtered = args.filters ? filterVenueLicences(items, args.filters) : items
  return { items: filtered, summary }
}

/** One live licence recorded at this venue (404 otherwise — no cross-venue leak). */
export async function getVenueLicence(args: {
  id: string
  venueId: string
  today: string
}): Promise<{ ok: true; licence: VenueLicenceRow } | VenueLicenceFailure> {
  const row = await prisma.venueLicence.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    include: venueLicenceInclude,
  })
  if (!row) return { ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' }
  return { ok: true, licence: toVenueLicenceRow(row, args.today) }
}

// ── Writes ─────────────────────────────────────────────────────────────────

export interface CreateVenueLicenceArgs {
  venueId: string
  input: VenueLicenceInput
  /** The manager who recorded it (stamped as the verifier). */
  actorId: string
  today: string
}

/**
 * Record one venue licence. A renewal is a NEW row — this never updates an
 * existing row. `sellsAlcohol` is deliberately not consulted: turning the
 * setting off keeps existing rows (and this helper) intact.
 */
export async function createVenueLicence(
  args: CreateVenueLicenceArgs,
): Promise<{ ok: true; licence: VenueLicenceRow } | VenueLicenceFailure> {
  const parsed = normaliseVenueLicenceInput(args.input)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const values = parsed.value

  const created = await prisma.venueLicence.create({
    data: {
      venueId: args.venueId,
      licenceType: values.licenceType,
      licenceNumber: values.licenceNumber,
      licenseeName: values.licenseeName,
      premisesName: values.premisesName,
      premisesAddress: values.premisesAddress,
      issuedOn: values.issuedOn ? dateValue(values.issuedOn) : null,
      expiresOn: values.expiresOn ? dateValue(values.expiresOn) : null,
      notes: values.notes,
      verifiedById: args.actorId,
      verifiedAt: new Date(),
    },
    include: venueLicenceInclude,
  })
  return { ok: true, licence: toVenueLicenceRow(created, args.today) }
}

export interface UpdateVenueLicenceArgs {
  id: string
  venueId: string
  input: VenueLicenceInput
  actorId: string
  today: string
}

/** Edit a licence recorded at the acting venue (cross-venue ids 404). */
export async function updateVenueLicence(
  args: UpdateVenueLicenceArgs,
): Promise<{ ok: true; licence: VenueLicenceRow } | VenueLicenceFailure> {
  const existing = await prisma.venueLicence.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' }

  const parsed = normaliseVenueLicenceInput(args.input)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const values = parsed.value

  await prisma.venueLicence.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: {
      licenceType: values.licenceType,
      licenceNumber: values.licenceNumber,
      licenseeName: values.licenseeName,
      premisesName: values.premisesName,
      premisesAddress: values.premisesAddress,
      issuedOn: values.issuedOn ? dateValue(values.issuedOn) : null,
      expiresOn: values.expiresOn ? dateValue(values.expiresOn) : null,
      notes: values.notes,
      verifiedById: args.actorId,
      verifiedAt: new Date(),
    },
  })

  const updated = await prisma.venueLicence.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    include: venueLicenceInclude,
  })
  if (!updated) return { ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' }
  return { ok: true, licence: toVenueLicenceRow(updated, args.today) }
}

/** Soft delete only — the audit row (and the stored certificate) stays. */
export async function softDeleteVenueLicence(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | VenueLicenceFailure> {
  const existing = await prisma.venueLicence.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' }
  await prisma.venueLicence.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  return { ok: true }
}

// ── Private certificate storage ────────────────────────────────────────────

export interface VenueLicenceFileInput {
  name: string
  type: string
  size: number
  bytes: Uint8Array
}

function pdfFileName(name: string): string {
  const base =
    name
      .replace(/[^a-z0-9._-]/gi, '_')
      .replace(/\.pdf$/i, '')
      .slice(0, 80) || 'venue-licence'
  return `${randomUUID()}-${base}.pdf`
}

/** A row can only be changed at the venue that recorded it. */
async function ownVenueLicence(id: string, venueId: string) {
  return prisma.venueLicence.findFirst({
    where: { id, venueId, deletedAt: null },
    select: { id: true, filePath: true },
  })
}

/**
 * Store the certificate privately and point the row at it. The relative path
 * is built from generated segments (venue id, licence id, a sanitised file
 * name) and re-checked with `resolveWithinRoot`, so no request can escape the
 * storage root.
 */
export async function saveVenueLicenceAttachment(args: {
  id: string
  venueId: string
  file: VenueLicenceFileInput
}): Promise<{ ok: true; filePath: string; fileName: string } | VenueLicenceFailure> {
  const row = await ownVenueLicence(args.id, args.venueId)
  if (!row) return { ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' }

  const problem = licenceFileError(args.file)
  if (problem) return { ok: false, status: 400, error: problem }

  const filename = pdfFileName(args.file.name)
  const relative = ['venue-licences', args.venueId, args.id, filename].join('/')
  const root = storageRoot()
  const absolute = resolveWithinRoot(root, relative)
  if (!absolute) return { ok: false, status: 400, error: 'INVALID FILE PATH' }

  await mkdir(
    resolveWithinRoot(root, ['venue-licences', args.venueId, args.id].join('/')) ?? root,
    { recursive: true },
  )
  await writeFile(absolute, Buffer.from(args.file.bytes))

  const fileName = args.file.name.replace(/[^a-z0-9._ -]/gi, '_').slice(0, 200) || filename
  await prisma.venueLicence.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { filePath: relative, fileName },
  })

  // Replacing a certificate removes the previous file; best-effort, never
  // fails the save (the row already points at the new file).
  if (row.filePath && row.filePath !== relative) {
    const previous = resolveWithinRoot(root, row.filePath)
    if (previous) await unlink(previous).catch(() => {})
  }

  return { ok: true, filePath: relative, fileName }
}

/** Clear the reference. The stored file is kept (attachment policy). */
export async function removeVenueLicenceAttachment(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | VenueLicenceFailure> {
  const row = await ownVenueLicence(args.id, args.venueId)
  if (!row) return { ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' }
  await prisma.venueLicence.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { filePath: null, fileName: null },
  })
  return { ok: true }
}

/** The absolute file path + download name for the private stream route. */
export async function venueLicenceFileForDownload(args: {
  id: string
  venueId: string
}): Promise<
  { ok: true; absolutePath: string; fileName: string } | VenueLicenceFailure
> {
  const row = await prisma.venueLicence.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true, filePath: true, fileName: true },
  })
  if (!row) return { ok: false, status: 404, error: 'VENUE LICENCE NOT FOUND' }
  if (!row.filePath) return { ok: false, status: 404, error: 'NO CERTIFICATE STORED' }

  const absolutePath = resolveWithinRoot(storageRoot(), row.filePath)
  if (!absolutePath) {
    return { ok: false, status: 404, error: 'CERTIFICATE FILE IS MISSING' }
  }

  return {
    ok: true,
    absolutePath,
    fileName: row.fileName || `venue-licence-${row.id}.pdf`,
  }
}

// ── Derived calendar lane ──────────────────────────────────────────────────

/**
 * Venue-licence expiry lane: live rows recorded at this venue expiring inside
 * the month window. Recording-venue only; no CalendarEvent writes, no
 * recurrence. `sellsAlcohol` is deliberately not consulted — existing rows
 * still show their expiry even when tracking is switched off.
 */
export async function venueLicenceExpiryLane(args: {
  venueId: string
  first: Date
  last: Date
}): Promise<Record<string, LicenceExpiryEntry[]>> {
  const rows = await prisma.venueLicence.findMany({
    where: {
      venueId: args.venueId,
      deletedAt: null,
      expiresOn: { gte: args.first, lte: args.last },
    },
    select: {
      id: true,
      licenceType: true,
      expiresOn: true,
    },
    orderBy: { expiresOn: 'asc' },
    take: 1000,
  })

  const lane: Record<string, LicenceExpiryEntry[]> = {}
  for (const row of rows) {
    const key = licenceDayKey(row.expiresOn)
    if (!key) continue
    if (!lane[key]) lane[key] = []
    lane[key].push({
      kind: 'VENUE',
      id: row.id,
      staffId: null,
      staffName: null,
      typeName: normaliseVenueLicenceType(row.licenceType) ?? row.licenceType,
      expiresOn: key,
    })
  }
  return lane
}
