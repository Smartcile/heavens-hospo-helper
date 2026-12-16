// Server half of the staff licence register — Prisma only, never imported by a
// client component. One brain shared by the register routes, the calendar lane
// and the dashboard ATTENTION count, so visibility and status cannot drift.
//
// Visibility rule: a licence is PERSON-OWNED. It is visible at every venue the
// staff member currently works at (their home venue plus live StaffVenue links
// whose home venue shares STAFF — the same resolver the staff pickers use), and
// it is always visible at the venue that recorded it. Writes are scoped to the
// recording venue only; a cross-venue row is read-only.
//
// Certificate files are private: stored under UPLOAD_PATH/licences/<venueId>/
// <licenceId>/ and served only by the session-gated file route (never the
// public /api/upload helper). Overwriting the attachment removes the previous
// file; deleting a licence clears the reference and leaves the file (the guide
// attachment policy).

import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { prisma, type Prisma } from '@hospo-ops/db'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import { resolveWithinRoot, storageRoot } from '@/lib/storage'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import {
  LICENCE_PDF_MAX_BYTES,
  licenceDayKey,
  licenceDaysLeft,
  licenceFileError,
  licenceStatus,
  licenceSummary,
  normaliseLicenceInput,
  normaliseLicenceTypeInput,
  sortLicencesByExpiry,
  type LicenceCategory,
  type LicenceFilters,
  type LicenceInput,
  type LicenceStatus,
  type LicenceSummary,
  type LicenceTypeInput,
  type LicenceTypeValues,
} from './licences'

export type LicenceFailure = { ok: false; status: number; error: string }

/** Re-exported for the server routes (kept testable in the pure module). */
export { LICENCE_PDF_MAX_BYTES, licenceFileError }

// ── Shapes ─────────────────────────────────────────────────────────────────

export interface LicenceTypeRow {
  id: string
  venueId: string
  name: string
  category: LicenceCategory
  issuingAuthority: string | null
  requiresExpiry: boolean
  reminderDays: number
  isActive: boolean
  sortOrder: number
  /** Live licences referencing the type (drives the delete blocker). */
  licenceCount: number
}

export interface LicenceRow {
  id: string
  /** The venue that recorded it — the only venue where it can be edited. */
  venueId: string
  staffId: string
  staffName: string
  staffActive: boolean
  licenceTypeId: string
  typeName: string
  typeCategory: LicenceCategory
  requiresExpiry: boolean
  /** The type's lead time (0..365) — the client recomputes status on re-sort. */
  reminderDays: number
  licenceNumber: string | null
  /** YYYY-MM-DD or null. */
  issuedOn: string | null
  /** YYYY-MM-DD or null. */
  expiresOn: string | null
  daysLeft: number | null
  status: LicenceStatus
  filePath: string | null
  fileName: string | null
  notes: string | null
  verifiedByName: string | null
  verifiedAt: string | null
  createdAt: string
  /** True when the acting venue recorded the row (edit/delete allowed). */
  writable: boolean
}

export interface LicencePickerStaff {
  id: string
  name: string
}

export interface LicencePickerType {
  id: string
  name: string
  category: LicenceCategory
  requiresExpiry: boolean
  reminderDays: number
  isActive: boolean
  licenceCount: number
}

const licenceInclude = {
  staff: { select: { firstName: true, lastName: true, isActive: true, deletedAt: true } },
  licenceType: {
    select: {
      id: true,
      venueId: true,
      name: true,
      category: true,
      requiresExpiry: true,
      reminderDays: true,
    },
  },
  verifiedBy: { select: { firstName: true, lastName: true } },
} as const

type LicenceWithRelations = Prisma.StaffLicenceGetPayload<{ include: typeof licenceInclude }>

const personName = (
  person: { firstName: string; lastName: string } | null | undefined,
): string | null => (person ? `${person.firstName} ${person.lastName}`.trim() : null)

/** Stored `@db.Date` values are UTC midnights — build/parse as day keys. */
function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

/** The venue-local today key for a venue (falls back to the default zone). */
export async function licenceTodayForVenue(venueId: string): Promise<string> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  return formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland'))
}

/** One row → the API/UI shape. `today` is the venue-local day key. */
export function toLicenceRow(
  row: LicenceWithRelations,
  actingVenueId: string,
  today: string,
): LicenceRow {
  const expiresOn = licenceDayKey(row.expiresOn)
  const daysLeft = licenceDaysLeft(expiresOn, today)
  return {
    id: row.id,
    venueId: row.venueId,
    staffId: row.staffId,
    staffName: personName(row.staff) ?? 'STAFF REMOVED',
    staffActive: !!row.staff && !row.staff.deletedAt && row.staff.isActive,
    licenceTypeId: row.licenceTypeId,
    typeName: row.licenceType?.name ?? 'TYPE REMOVED',
    typeCategory: (row.licenceType?.category as LicenceCategory) ?? 'OTHER',
    requiresExpiry: row.licenceType?.requiresExpiry ?? true,
    reminderDays: row.licenceType?.reminderDays ?? 30,
    licenceNumber: row.licenceNumber,
    issuedOn: licenceDayKey(row.issuedOn),
    expiresOn,
    daysLeft,
    status: licenceStatus({
      expiresOn,
      reminderDays: row.licenceType?.reminderDays ?? 30,
      today,
    }),
    filePath: row.filePath,
    fileName: row.fileName,
    notes: row.notes,
    verifiedByName: personName(row.verifiedBy),
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    writable: row.venueId === actingVenueId,
  }
}

// ── Visibility ─────────────────────────────────────────────────────────────

/**
 * The staff ids that count as "works at this venue" right now: their home venue
 * is this one, or a live StaffVenue link where the home venue still shares
 * STAFF. Fails closed (an empty list) when nothing matches.
 */
export async function licenceStaffIdsForVenue(venueId: string): Promise<string[]> {
  const sourceVenueIds = await staffShareSourceVenueIds()
  const staff = await prisma.staff.findMany({
    where: {
      deletedAt: null,
      ...operationalStaffWhere(),
      ...staffVenueAccessWhere([venueId], sourceVenueIds),
    },
    select: { id: true },
    take: 5000,
  })
  return staff.map((person) => person.id)
}

/**
 * The where-fragment for licences visible at a venue: rows it recorded, plus
 * every live row owned by a person who currently works there.
 */
export async function licenceVisibilityWhere(
  venueId: string,
  extra: Prisma.StaffLicenceWhereInput = {},
): Promise<Prisma.StaffLicenceWhereInput> {
  const subjectIds = await licenceStaffIdsForVenue(venueId)
  return {
    deletedAt: null,
    ...extra,
    OR: [
      { venueId },
      ...(subjectIds.length > 0 ? [{ staffId: { in: subjectIds } }] : []),
    ],
  }
}

// ── Licence types ──────────────────────────────────────────────────────────

const typeInclude = {
  _count: { select: { licences: { where: { deletedAt: null } } } },
} as const

type TypeWithCount = Prisma.LicenceTypeGetPayload<{ include: typeof typeInclude }>

function toLicenceTypeRow(row: TypeWithCount): LicenceTypeRow {
  return {
    id: row.id,
    venueId: row.venueId,
    name: row.name,
    category: (row.category as LicenceCategory) ?? 'OTHER',
    issuingAuthority: row.issuingAuthority,
    requiresExpiry: row.requiresExpiry,
    reminderDays: row.reminderDays,
    isActive: row.isActive,
    sortOrder: row.sortOrder,
    licenceCount: row._count.licences,
  }
}

/** Every live type for a venue, active first, then catalogue order/name. */
export async function listLicenceTypes(venueId: string): Promise<LicenceTypeRow[]> {
  const rows = await prisma.licenceType.findMany({
    where: { venueId, deletedAt: null },
    include: typeInclude,
    orderBy: [{ isActive: 'desc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    take: 200,
  })
  return rows.map(toLicenceTypeRow)
}

async function findLiveTypeByName(
  venueId: string,
  name: string,
  excludeId?: string,
): Promise<{ id: string } | null> {
  return prisma.licenceType.findFirst({
    where: {
      venueId,
      name,
      deletedAt: null,
      ...(excludeId ? { id: { not: excludeId } } : {}),
    },
    select: { id: true },
  })
}

export async function createLicenceType(args: {
  venueId: string
  input: LicenceTypeInput
}): Promise<{ ok: true; type: LicenceTypeRow } | LicenceFailure> {
  const parsed = normaliseLicenceTypeInput(args.input)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const values: LicenceTypeValues = parsed.value

  const existing = await findLiveTypeByName(args.venueId, values.name)
  if (existing) {
    return { ok: false, status: 409, error: 'A LICENCE TYPE WITH THIS NAME ALREADY EXISTS' }
  }

  const created = await prisma.licenceType.create({
    data: {
      venueId: args.venueId,
      name: values.name,
      category: values.category,
      issuingAuthority: values.issuingAuthority,
      requiresExpiry: values.requiresExpiry,
      reminderDays: values.reminderDays,
      isActive: values.isActive,
      sortOrder: values.sortOrder,
    },
    include: typeInclude,
  })
  return { ok: true, type: toLicenceTypeRow(created) }
}

export async function updateLicenceType(args: {
  id: string
  venueId: string
  input: LicenceTypeInput
}): Promise<{ ok: true; type: LicenceTypeRow } | LicenceFailure> {
  const existing = await prisma.licenceType.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'LICENCE TYPE NOT FOUND' }

  const parsed = normaliseLicenceTypeInput(args.input)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const values = parsed.value

  const duplicate = await findLiveTypeByName(args.venueId, values.name, args.id)
  if (duplicate) {
    return { ok: false, status: 409, error: 'A LICENCE TYPE WITH THIS NAME ALREADY EXISTS' }
  }

  const updated = await prisma.licenceType.update({
    where: { id: args.id },
    data: {
      name: values.name,
      category: values.category,
      issuingAuthority: values.issuingAuthority,
      requiresExpiry: values.requiresExpiry,
      reminderDays: values.reminderDays,
      isActive: values.isActive,
      sortOrder: values.sortOrder,
    },
    include: typeInclude,
  })
  return { ok: true, type: toLicenceTypeRow(updated) }
}

export interface LicenceTypeBlockers {
  /** Live licences referencing the type. */
  licenceCount: number
}

/** The blockers that stop a type being deleted (Phase 2 will add role requirements). */
export async function licenceTypeBlockers(typeId: string): Promise<LicenceTypeBlockers> {
  const licenceCount = await prisma.staffLicence.count({
    where: { licenceTypeId: typeId, deletedAt: null },
  })
  return { licenceCount }
}

/**
 * Soft-delete a type. A type still referenced by a live licence is refused with
 * 409 — deleting it would strip the label from historical rows.
 */
export async function deleteLicenceType(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | LicenceFailure> {
  const existing = await prisma.licenceType.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'LICENCE TYPE NOT FOUND' }

  const blockers = await licenceTypeBlockers(args.id)
  if (blockers.licenceCount > 0) {
    return {
      ok: false,
      status: 409,
      error: `IN USE — ${blockers.licenceCount} LIVE LICENCE${blockers.licenceCount === 1 ? '' : 'S'} USE THIS TYPE`,
    }
  }

  await prisma.licenceType.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  return { ok: true }
}

// ── Licence reads ──────────────────────────────────────────────────────────

export interface LicenceListResult {
  items: LicenceRow[]
  summary: LicenceSummary
}

/** Every licence visible at a venue, EXPIRING-SOONEST first. */
export async function listLicences(args: {
  venueId: string
  today: string
  filters?: LicenceFilters
}): Promise<LicenceListResult> {
  const where = await licenceVisibilityWhere(args.venueId, {
    staff: { deletedAt: null },
    ...(args.filters?.staffId ? { staffId: args.filters.staffId } : {}),
    ...(args.filters?.licenceTypeId ? { licenceTypeId: args.filters.licenceTypeId } : {}),
  })
  const rows = await prisma.staffLicence.findMany({
    where,
    include: licenceInclude,
    take: 1000,
  })
  const items = sortLicencesByExpiry(rows.map((row) => toLicenceRow(row, args.venueId, args.today)))
  // The status filter is applied after status is computed (it depends on the
  // type's lead time and the venue-local today). The summary is the unfiltered
  // venue total so the strip always tells the whole story.
  const summary = licenceSummary(items)
  const filtered = args.filters?.status
    ? items.filter((row) => row.status === args.filters?.status)
    : items
  return { items: filtered, summary }
}

/** One visible licence (404 when missing or outside the person's venues). */
export async function getLicence(args: {
  id: string
  venueId: string
  today: string
}): Promise<{ ok: true; licence: LicenceRow } | LicenceFailure> {
  const where = await licenceVisibilityWhere(args.venueId, { id: args.id })
  const row = await prisma.staffLicence.findFirst({ where, include: licenceInclude })
  if (!row) return { ok: false, status: 404, error: 'LICENCE NOT FOUND' }
  return { ok: true, licence: toLicenceRow(row, args.venueId, args.today) }
}

/** The people + types a register form can pick from. */
export async function licencePickerOptions(venueId: string): Promise<{
  staffOptions: LicencePickerStaff[]
  typeOptions: LicencePickerType[]
}> {
  const sourceVenueIds = await staffShareSourceVenueIds()
  const [staff, types] = await Promise.all([
    prisma.staff.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        ...operationalStaffWhere(),
        ...staffVenueAccessWhere([venueId], sourceVenueIds),
      },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 500,
    }),
    listLicenceTypes(venueId),
  ])
  return {
    staffOptions: staff.map((person) => ({ id: person.id, name: personName(person) ?? '' })),
    typeOptions: types.map((type) => ({
      id: type.id,
      name: type.name,
      category: type.category,
      requiresExpiry: type.requiresExpiry,
      reminderDays: type.reminderDays,
      isActive: type.isActive,
      licenceCount: type.licenceCount,
    })),
  }
}

// ── Licence writes ─────────────────────────────────────────────────────────

async function staffWorksAtVenue(staffId: string, venueId: string): Promise<boolean> {
  const sourceVenueIds = await staffShareSourceVenueIds()
  const found = await prisma.staff.findFirst({
    where: {
      id: staffId,
      deletedAt: null,
      ...operationalStaffWhere(),
      ...staffVenueAccessWhere([venueId], sourceVenueIds),
    },
    select: { id: true },
  })
  return !!found
}

async function liveTypeAtVenue(
  licenceTypeId: string,
  venueId: string,
  requireActive: boolean,
): Promise<{ id: string; requiresExpiry: boolean } | null> {
  return prisma.licenceType.findFirst({
    where: {
      id: licenceTypeId,
      venueId,
      deletedAt: null,
      ...(requireActive ? { isActive: true } : {}),
    },
    select: { id: true, requiresExpiry: true },
  })
}

export interface CreateLicenceArgs {
  venueId: string
  input: LicenceInput
  /** The manager who recorded it (stamped as the verifier). */
  actorId: string
  today: string
}

/**
 * Record one certificate. The person must currently work at the venue and the
 * type must be a live type of the same venue (an event of history: a renewal is
 * a NEW row, never an overwrite).
 */
export async function createLicence(
  args: CreateLicenceArgs,
): Promise<{ ok: true; licence: LicenceRow } | LicenceFailure> {
  const raw = args.input
  const staffId = typeof raw.staffId === 'string' ? raw.staffId.trim() : ''
  const licenceTypeId = typeof raw.licenceTypeId === 'string' ? raw.licenceTypeId.trim() : ''
  if (!staffId) return { ok: false, status: 400, error: 'CHOOSE A STAFF MEMBER' }
  if (!licenceTypeId) return { ok: false, status: 400, error: 'CHOOSE A LICENCE TYPE' }

  if (!(await staffWorksAtVenue(staffId, args.venueId))) {
    return { ok: false, status: 404, error: 'STAFF NOT FOUND AT THIS VENUE' }
  }
  const type = await liveTypeAtVenue(licenceTypeId, args.venueId, true)
  if (!type) return { ok: false, status: 400, error: 'LICENCE TYPE NOT FOUND IN THIS VENUE' }

  const parsed = normaliseLicenceInput(raw, {
    requiresExpiry: type.requiresExpiry,
    today: args.today,
  })
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const values = parsed.value

  const created = await prisma.staffLicence.create({
    data: {
      venueId: args.venueId,
      staffId: values.staffId,
      licenceTypeId: values.licenceTypeId,
      licenceNumber: values.licenceNumber,
      issuedOn: values.issuedOn ? dateValue(values.issuedOn) : null,
      expiresOn: values.expiresOn ? dateValue(values.expiresOn) : null,
      notes: values.notes,
      verifiedById: args.actorId,
      verifiedAt: new Date(),
    },
    include: licenceInclude,
  })
  return { ok: true, licence: toLicenceRow(created, args.venueId, args.today) }
}

export interface UpdateLicenceArgs {
  id: string
  venueId: string
  input: LicenceInput
  actorId: string
  today: string
}

/**
 * Edit a licence the acting venue recorded. The person is fixed (a correction
 * never moves a certificate to someone else) and a row recorded at another
 * venue is read-only here.
 */
export async function updateLicence(
  args: UpdateLicenceArgs,
): Promise<{ ok: true; licence: LicenceRow } | LicenceFailure> {
  const existing = await prisma.staffLicence.findFirst({
    where: { id: args.id, deletedAt: null },
    select: { id: true, venueId: true, staffId: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'LICENCE NOT FOUND' }
  if (existing.venueId !== args.venueId) {
    return { ok: false, status: 409, error: 'THIS LICENCE IS RECORDED AT ANOTHER VENUE' }
  }

  const raw: LicenceInput = { ...args.input, staffId: existing.staffId }
  const licenceTypeId = typeof raw.licenceTypeId === 'string' ? raw.licenceTypeId.trim() : ''
  if (!licenceTypeId) return { ok: false, status: 400, error: 'CHOOSE A LICENCE TYPE' }
  // Any live type of the venue is accepted on edit, so deactivating a type
  // never strands an existing record.
  const type = await liveTypeAtVenue(licenceTypeId, args.venueId, false)
  if (!type) return { ok: false, status: 400, error: 'LICENCE TYPE NOT FOUND IN THIS VENUE' }

  const parsed = normaliseLicenceInput(raw, {
    requiresExpiry: type.requiresExpiry,
    today: args.today,
  })
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const values = parsed.value

  await prisma.staffLicence.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: {
      licenceTypeId: values.licenceTypeId,
      licenceNumber: values.licenceNumber,
      issuedOn: values.issuedOn ? dateValue(values.issuedOn) : null,
      expiresOn: values.expiresOn ? dateValue(values.expiresOn) : null,
      notes: values.notes,
      verifiedById: args.actorId,
      verifiedAt: new Date(),
    },
  })

  const updated = await prisma.staffLicence.findUnique({
    where: { id: args.id },
    include: licenceInclude,
  })
  if (!updated) return { ok: false, status: 404, error: 'LICENCE NOT FOUND' }
  return { ok: true, licence: toLicenceRow(updated, args.venueId, args.today) }
}

/** Soft delete only — the audit row (and the stored certificate) stays. */
export async function softDeleteLicence(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | LicenceFailure> {
  const existing = await prisma.staffLicence.findFirst({
    where: { id: args.id, deletedAt: null },
    select: { id: true, venueId: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'LICENCE NOT FOUND' }
  if (existing.venueId !== args.venueId) {
    return { ok: false, status: 409, error: 'THIS LICENCE IS RECORDED AT ANOTHER VENUE' }
  }
  await prisma.staffLicence.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  return { ok: true }
}

// ── Private certificate storage ────────────────────────────────────────────

export interface LicenceFileInput {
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
      .slice(0, 80) || 'licence'
  return `${randomUUID()}-${base}.pdf`
}

/** A row can only be changed at the venue that recorded it. */
async function ownLicence(id: string, venueId: string) {
  return prisma.staffLicence.findFirst({
    where: { id, venueId, deletedAt: null },
    select: { id: true, filePath: true },
  })
}

/**
 * Store the certificate privately and point the row at it. The relative path is
 * always built from generated segments (venue id, licence id, a sanitised file
 * name) and re-checked with `resolveWithinRoot`, so no request can escape the
 * storage root.
 */
export async function saveLicenceAttachment(args: {
  id: string
  venueId: string
  file: LicenceFileInput
}): Promise<{ ok: true; filePath: string; fileName: string } | LicenceFailure> {
  const row = await ownLicence(args.id, args.venueId)
  if (!row) return { ok: false, status: 404, error: 'LICENCE NOT FOUND' }

  const problem = licenceFileError(args.file)
  if (problem) return { ok: false, status: 400, error: problem }

  const filename = pdfFileName(args.file.name)
  const relative = ['licences', args.venueId, args.id, filename].join('/')
  const root = storageRoot()
  const absolute = resolveWithinRoot(root, relative)
  if (!absolute) return { ok: false, status: 400, error: 'INVALID FILE PATH' }

  await mkdir(resolveWithinRoot(root, ['licences', args.venueId, args.id].join('/')) ?? root, {
    recursive: true,
  })
  await writeFile(absolute, Buffer.from(args.file.bytes))

  const fileName = args.file.name.replace(/[^a-z0-9._ -]/gi, '_').slice(0, 200) || filename
  await prisma.staffLicence.updateMany({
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

/** Clear the reference. The stored file is kept (guide attachment policy). */
export async function removeLicenceAttachment(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | LicenceFailure> {
  const row = await ownLicence(args.id, args.venueId)
  if (!row) return { ok: false, status: 404, error: 'LICENCE NOT FOUND' }
  await prisma.staffLicence.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { filePath: null, fileName: null },
  })
  return { ok: true }
}

/** The absolute file path + download name for the private stream route. */
export async function licenceFileForDownload(args: {
  id: string
  venueId: string
}): Promise<{ ok: true; absolutePath: string; fileName: string } | LicenceFailure> {
  const where = await licenceVisibilityWhere(args.venueId, { id: args.id })
  const row = await prisma.staffLicence.findFirst({
    where,
    select: { id: true, filePath: true, fileName: true },
  })
  if (!row) return { ok: false, status: 404, error: 'LICENCE NOT FOUND' }
  if (!row.filePath) return { ok: false, status: 404, error: 'NO CERTIFICATE STORED' }

  const absolutePath = resolveWithinRoot(storageRoot(), row.filePath)
  if (!absolutePath) return { ok: false, status: 404, error: 'CERTIFICATE FILE IS MISSING' }

  return {
    ok: true,
    absolutePath,
    fileName: row.fileName || `licence-${row.id}.pdf`,
  }
}

// ── Derived lanes (calendar + dashboard) ───────────────────────────────────

export interface LicenceExpiryEntry {
  /** STAFF = a staff certificate; VENUE = a venue-wide liquor licence (#431). */
  kind: 'STAFF' | 'VENUE'
  id: string
  /** Null for a venue licence entry. */
  staffId: string | null
  /** Null for a venue licence entry. */
  staffName: string | null
  typeName: string
  expiresOn: string
}

/**
 * One read for the calendar lane: live licences expiring inside the window,
 * for ACTIVE staff, visible at the venue (own rows + people who work there).
 * Keyed by YYYY-MM-DD; no writes, no recurrence.
 */
export async function licenceExpiryLane(args: {
  venueId: string
  first: Date
  last: Date
}): Promise<Record<string, LicenceExpiryEntry[]>> {
  const subjectIds = await licenceStaffIdsForVenue(args.venueId)
  const rows = await prisma.staffLicence.findMany({
    where: {
      deletedAt: null,
      expiresOn: { gte: args.first, lte: args.last },
      staff: { deletedAt: null, isActive: true, ...operationalStaffWhere() },
      OR: [
        { venueId: args.venueId },
        ...(subjectIds.length > 0 ? [{ staffId: { in: subjectIds } }] : []),
      ],
    },
    select: {
      id: true,
      staffId: true,
      expiresOn: true,
      staff: { select: { firstName: true, lastName: true } },
      licenceType: { select: { name: true, deletedAt: true } },
    },
    orderBy: { expiresOn: 'asc' },
    take: 2000,
  })

  const lane: Record<string, LicenceExpiryEntry[]> = {}
  for (const row of rows) {
    if (!row.licenceType || row.licenceType.deletedAt) continue
    const key = licenceDayKey(row.expiresOn)
    if (!key) continue
    if (!lane[key]) lane[key] = []
    lane[key].push({
      kind: 'STAFF',
      id: row.id,
      staffId: row.staffId,
      staffName: `${row.staff.firstName} ${row.staff.lastName}`.trim(),
      typeName: row.licenceType.name,
      expiresOn: key,
    })
  }
  return lane
}

export interface LicenceWarnings {
  /** Already past expiry. */
  expired: number
  /** Expires today or inside the type's reminder window. */
  expiring: number
  /** The soonest non-expired expiry (drives "1 EXPIRES IN 14 DAYS"). */
  nearest: { staffName: string; typeName: string; expiresOn: string; daysLeft: number } | null
}

/**
 * Venue-wide counts for the dashboard ATTENTION line. Active staff only, live
 * rows only. The route gates the whole call behind `team.licences.view`, so a
 * restricted manager without the grant never receives a count or a name.
 */
export async function licenceDashboardWarnings(venueId: string): Promise<LicenceWarnings> {
  const today = await licenceTodayForVenue(venueId)
  const subjectIds = await licenceStaffIdsForVenue(venueId)
  const rows = await prisma.staffLicence.findMany({
    where: {
      deletedAt: null,
      expiresOn: { not: null },
      staff: { deletedAt: null, isActive: true, ...operationalStaffWhere() },
      OR: [
        { venueId },
        ...(subjectIds.length > 0 ? [{ staffId: { in: subjectIds } }] : []),
      ],
    },
    select: {
      expiresOn: true,
      staff: { select: { firstName: true, lastName: true } },
      licenceType: { select: { name: true, reminderDays: true, deletedAt: true } },
    },
    take: 2000,
  })

  let expired = 0
  let expiring = 0
  let nearest: LicenceWarnings['nearest'] = null
  for (const row of rows) {
    if (!row.licenceType || row.licenceType.deletedAt) continue
    const expiresOn = licenceDayKey(row.expiresOn)
    if (!expiresOn) continue
    const status = licenceStatus({
      expiresOn,
      reminderDays: row.licenceType.reminderDays,
      today,
    })
    if (status === 'EXPIRED') {
      expired += 1
      continue
    }
    if (status === 'EXPIRES_TODAY' || status === 'EXPIRING') {
      expiring += 1
      const daysLeft = licenceDaysLeft(expiresOn, today) ?? 0
      if (!nearest || daysLeft < nearest.daysLeft) {
        nearest = {
          staffName: `${row.staff.firstName} ${row.staff.lastName}`.trim(),
          typeName: row.licenceType.name,
          expiresOn,
          daysLeft,
        }
      }
    }
  }

  return { expired, expiring, nearest }
}
