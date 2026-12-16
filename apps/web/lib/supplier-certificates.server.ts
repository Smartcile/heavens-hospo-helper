// Server half of the supplier certificate store (#398). Prisma only — never
// imported by a client component. Files are private: stored under
// UPLOAD_PATH/supplier-certificates/<venueId>/<id>/ and served only by the
// session-gated file route (never the public /api/upload helper). Replacing
// removes the previous file; deleting a row keeps the file.

import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { prisma, type Prisma } from '@hospo-ops/db'
import { resolveWithinRoot, storageRoot } from '@/lib/storage'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import {
  certificateContentType,
  certificateDaysLeft,
  certificateFileError,
  certificateFileType,
  supplierCertificateStatus,
  certificateSummary,
  normaliseSupplierCertificateInput,
  sortCertificatesByExpiry,
  type CertificateStatus,
  type CertificateSummary,
  type SupplierCertificateInput,
  type SupplierCertificateKind,
} from './supplier-certificates'

export type CertificateFailure = { ok: false; status: number; error: string }

export interface SupplierCertificateRow {
  id: string
  venueId: string
  supplierId: string
  supplierName: string
  supplierContact: string | null
  kind: SupplierCertificateKind
  title: string
  reference: string | null
  issuedOn: string | null
  expiresOn: string | null
  reminderDays: number
  daysLeft: number | null
  status: CertificateStatus
  hasFile: boolean
  fileName: string | null
  sourceUrl: string | null
  notes: string | null
  verifiedByName: string | null
  verifiedAt: string | null
  createdAt: string
}

export interface SupplierRegisterRow {
  id: string
  name: string
  contact: string | null
  email: string | null
  phone: string | null
  certificateCount: number
  expired: number
  expiresToday: number
  expiring: number
  valid: number
  noExpiry: number
  needsAttention: number
}

const certInclude = {
  supplier: { select: { id: true, name: true, contact: true, deletedAt: true } },
  verifiedBy: { select: { firstName: true, lastName: true } },
} as const

type CertWithRelations = Prisma.SupplierCertificateGetPayload<{ include: typeof certInclude }>

function dateKey(value: Date | string | null | undefined): string | null {
  if (value == null) return null
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

async function todayForVenue(venueId: string): Promise<string> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  return formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland'))
}

export function toSupplierCertificateRow(row: CertWithRelations, today: string): SupplierCertificateRow {
  const expiresOn = dateKey(row.expiresOn)
  const verifiedByName = row.verifiedBy
    ? `${row.verifiedBy.firstName} ${row.verifiedBy.lastName}`.trim()
    : null
  return {
    id: row.id,
    venueId: row.venueId,
    supplierId: row.supplierId,
    supplierName: row.supplier?.name ?? 'SUPPLIER REMOVED',
    supplierContact: row.supplier?.contact ?? null,
    kind: row.kind as SupplierCertificateKind,
    title: row.title,
    reference: row.reference,
    issuedOn: dateKey(row.issuedOn),
    expiresOn,
    reminderDays: row.reminderDays,
    daysLeft: certificateDaysLeft(expiresOn, today),
    status: supplierCertificateStatus({ expiresOn, reminderDays: row.reminderDays, today }),
    hasFile: !!row.filePath,
    fileName: row.fileName,
    sourceUrl: row.sourceUrl,
    notes: row.notes,
    verifiedByName,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  }
}

export interface CertificateFilters {
  supplierId?: string
  status?: CertificateStatus
}

export interface CertificateListResult {
  items: SupplierCertificateRow[]
  summary: CertificateSummary
  suppliers: SupplierRegisterRow[]
  today: string
}

export async function listSupplierCertificates(args: {
  venueId: string
  today: string
  filters?: CertificateFilters
}): Promise<CertificateListResult> {
  const [rows, suppliers] = await Promise.all([
    prisma.supplierCertificate.findMany({
      where: { venueId: args.venueId, deletedAt: null, supplier: { deletedAt: null } },
      include: certInclude,
      orderBy: [{ expiresOn: 'asc' }, { createdAt: 'asc' }],
      take: 2000,
    }),
    prisma.supplier.findMany({
      where: { venueId: args.venueId, deletedAt: null },
      select: { id: true, name: true, contact: true, email: true, phone: true },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
  ])

  const all = sortCertificatesByExpiry(rows.map((row) => toSupplierCertificateRow(row, args.today)))
  const summary = certificateSummary(all)

  const bySupplier = new Map<string, SupplierCertificateRow[]>()
  for (const row of all) {
    const list = bySupplier.get(row.supplierId) ?? []
    list.push(row)
    bySupplier.set(row.supplierId, list)
  }

  const register: SupplierRegisterRow[] = suppliers.map((supplier) => {
    const certs = bySupplier.get(supplier.id) ?? []
    const s = certificateSummary(certs)
    return {
      id: supplier.id,
      name: supplier.name,
      contact: supplier.contact,
      email: supplier.email,
      phone: supplier.phone,
      certificateCount: certs.length,
      expired: s.expired,
      expiresToday: s.expiresToday,
      expiring: s.expiring,
      valid: s.valid,
      noExpiry: s.noExpiry,
      needsAttention: s.needsAttention,
    }
  })

  let items = all
  if (args.filters?.supplierId) {
    items = items.filter((row) => row.supplierId === args.filters?.supplierId)
  }
  if (args.filters?.status) {
    items = items.filter((row) => row.status === args.filters?.status)
  }
  return { items, summary, suppliers: register, today: args.today }
}

export async function getSupplierCertificate(args: {
  id: string
  venueId: string
  today: string
}): Promise<{ ok: true; certificate: SupplierCertificateRow } | CertificateFailure> {
  const row = await prisma.supplierCertificate.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null, supplier: { deletedAt: null } },
    include: certInclude,
  })
  if (!row) return { ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' }
  return { ok: true, certificate: toSupplierCertificateRow(row, args.today) }
}

async function supplierAtVenue(supplierId: string, venueId: string): Promise<{ id: string } | null> {
  return prisma.supplier.findFirst({
    where: { id: supplierId, venueId, deletedAt: null },
    select: { id: true },
  })
}

export async function createSupplierCertificate(args: {
  venueId: string
  input: SupplierCertificateInput
  actorId: string
  today: string
}): Promise<{ ok: true; certificate: SupplierCertificateRow } | CertificateFailure> {
  const parsed = normaliseSupplierCertificateInput(args.input)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const v = parsed.value

  if (!(await supplierAtVenue(v.supplierId, args.venueId))) {
    return { ok: false, status: 400, error: 'SUPPLIER NOT FOUND IN THIS VENUE' }
  }

  const created = await prisma.supplierCertificate.create({
    data: {
      venueId: args.venueId,
      supplierId: v.supplierId,
      kind: v.kind,
      title: v.title,
      reference: v.reference,
      issuedOn: v.issuedOn ? dateValue(v.issuedOn) : null,
      expiresOn: v.expiresOn ? dateValue(v.expiresOn) : null,
      reminderDays: v.reminderDays,
      sourceUrl: v.sourceUrl,
      notes: v.notes,
      verifiedById: args.actorId,
      verifiedAt: new Date(),
    },
    include: certInclude,
  })
  return { ok: true, certificate: toSupplierCertificateRow(created, args.today) }
}

export async function updateSupplierCertificate(args: {
  id: string
  venueId: string
  input: SupplierCertificateInput
  actorId: string
  today: string
}): Promise<{ ok: true; certificate: SupplierCertificateRow } | CertificateFailure> {
  const existing = await prisma.supplierCertificate.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null, supplier: { deletedAt: null } },
    select: { id: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' }

  const parsed = normaliseSupplierCertificateInput(args.input)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const v = parsed.value
  if (!(await supplierAtVenue(v.supplierId, args.venueId))) {
    return { ok: false, status: 400, error: 'SUPPLIER NOT FOUND IN THIS VENUE' }
  }

  const updated = await prisma.supplierCertificate.update({
    where: { id: args.id },
    data: {
      supplierId: v.supplierId,
      kind: v.kind,
      title: v.title,
      reference: v.reference,
      issuedOn: v.issuedOn ? dateValue(v.issuedOn) : null,
      expiresOn: v.expiresOn ? dateValue(v.expiresOn) : null,
      reminderDays: v.reminderDays,
      sourceUrl: v.sourceUrl,
      notes: v.notes,
      verifiedById: args.actorId,
      verifiedAt: new Date(),
    },
    include: certInclude,
  })
  return { ok: true, certificate: toSupplierCertificateRow(updated, args.today) }
}

export async function softDeleteSupplierCertificate(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | CertificateFailure> {
  const result = await prisma.supplierCertificate.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null, supplier: { deletedAt: null } },
    data: { deletedAt: new Date() },
  })
  if (result.count === 0) return { ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' }
  return { ok: true }
}

// ─── Private certificate storage ─────────────────────────────────────────────

export interface CertificateFileInput {
  name: string
  type: string
  size: number
  bytes: Uint8Array
}

async function ownCertificate(id: string, venueId: string) {
  return prisma.supplierCertificate.findFirst({
    where: { id, venueId, deletedAt: null, supplier: { deletedAt: null } },
    select: { id: true, filePath: true },
  })
}

export async function saveSupplierCertificateAttachment(args: {
  id: string
  venueId: string
  file: CertificateFileInput
}): Promise<{ ok: true; filePath: string; fileName: string } | CertificateFailure> {
  const row = await ownCertificate(args.id, args.venueId)
  if (!row) return { ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' }

  const problem = certificateFileError(args.file)
  if (problem) return { ok: false, status: 400, error: problem }
  const type = certificateFileType(args.file)
  if (!type) return { ok: false, status: 400, error: 'ONLY PDF, JPG, PNG OR WEBP FILES ARE ALLOWED' }

  const base =
    args.file.name
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[^a-z0-9._-]/gi, '_')
      .slice(0, 80) || 'certificate'
  const filename = `${randomUUID()}-${base}.${type}`
  const relative = ['supplier-certificates', args.venueId, args.id, filename].join('/')
  const root = storageRoot()
  const absolute = resolveWithinRoot(root, relative)
  if (!absolute) return { ok: false, status: 400, error: 'INVALID FILE PATH' }

  await mkdir(resolveWithinRoot(root, ['supplier-certificates', args.venueId, args.id].join('/')) ?? root, {
    recursive: true,
  })
  await writeFile(absolute, Buffer.from(args.file.bytes))

  const fileName = args.file.name.replace(/[^a-z0-9._ -]/gi, '_').slice(0, 200) || filename
  await prisma.supplierCertificate.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { filePath: relative, fileName },
  })

  if (row.filePath && row.filePath !== relative) {
    const previous = resolveWithinRoot(root, row.filePath)
    if (previous) await unlink(previous).catch(() => {})
  }

  return { ok: true, filePath: relative, fileName }
}

/** Clear the reference. The stored file is kept (guide attachment policy). */
export async function removeSupplierCertificateAttachment(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | CertificateFailure> {
  const row = await ownCertificate(args.id, args.venueId)
  if (!row) return { ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' }
  await prisma.supplierCertificate.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { filePath: null, fileName: null },
  })
  return { ok: true }
}

export async function supplierCertificateFileForDownload(args: {
  id: string
  venueId: string
}): Promise<{ ok: true; absolutePath: string; fileName: string; contentType: string } | CertificateFailure> {
  const row = await prisma.supplierCertificate.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null, supplier: { deletedAt: null } },
    select: { id: true, filePath: true, fileName: true },
  })
  if (!row) return { ok: false, status: 404, error: 'CERTIFICATE NOT FOUND' }
  if (!row.filePath) return { ok: false, status: 404, error: 'NO CERTIFICATE STORED' }

  const absolutePath = resolveWithinRoot(storageRoot(), row.filePath)
  if (!absolutePath) return { ok: false, status: 404, error: 'CERTIFICATE FILE IS MISSING' }

  const fileName = row.fileName || `certificate-${row.id}`
  const fromStored = certificateContentType(absolutePath)
  const contentType = fromStored !== 'application/octet-stream' ? fromStored : certificateContentType(fileName)
  return { ok: true, absolutePath, fileName, contentType }
}

export { todayForVenue as certificateTodayForVenue }
