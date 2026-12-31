// Server half of the supplier delivery schedule + exceptions (#680). Prisma
// only — never imported by a client component. The pure overlay/validation
// lives in `lib/supplier-deliveries.ts`.

import { prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import {
  isDateKey,
  parseExceptionInput,
  parseExceptionPatch,
  resolveSupplierDeliveries,
  type DeliveryExceptionLike,
  type DeliverySupplierLike,
  type PublicHolidayLike,
  type ResolvedDelivery,
  type SupplierDeliveryExceptionKind,
  type SupplierDeliveryExceptionSource,
} from './supplier-deliveries'

export type SupplierDeliveryFailure = {
  ok: false
  status: number
  error: string
  conflicts?: string[]
}

export interface SupplierDeliverySupplier {
  id: string
  name: string
  isActive: boolean
  deliveryDays: number[]
  deliveryWindowFrom: string | null
  deliveryWindowTo: string | null
}

export interface SupplierDeliveryExceptionRow {
  id: string
  venueId: string
  supplierId: string
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  replacementDate: string | null
  note: string | null
  source: SupplierDeliveryExceptionSource
  createdAt: string
  updatedAt: string
}

interface ExceptionRecord {
  id: string
  venueId: string
  supplierId: string
  date: Date
  kind: string
  timeFrom: string | null
  timeTo: string | null
  replacementDate: Date | null
  note: string | null
  source: string
  createdAt: Date
  updatedAt: Date
  deletedAt?: Date | null
}

function dayKey(value: Date | string | null | undefined): string | null {
  if (value == null) return null
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

export function toSupplierDeliveryExceptionRow(row: ExceptionRecord): SupplierDeliveryExceptionRow {
  return {
    id: row.id,
    venueId: row.venueId,
    supplierId: row.supplierId,
    date: dayKey(row.date) as string,
    kind: row.kind as SupplierDeliveryExceptionKind,
    timeFrom: row.timeFrom,
    timeTo: row.timeTo,
    replacementDate: dayKey(row.replacementDate),
    note: row.note,
    source: row.source as SupplierDeliveryExceptionSource,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export async function deliveryTodayForVenue(venueId: string): Promise<string> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  return formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland'))
}

export interface SupplierDeliveryContext {
  suppliers: SupplierDeliverySupplier[]
  exceptions: SupplierDeliveryExceptionRow[]
  deliveriesByDay: Record<string, ResolvedDelivery[]>
}

/**
 * Suppliers + live exceptions overlapping `[from, to]` (a NO_DELIVERY row whose
 * replacement date lands inside the range is included even when its own date is
 * outside it, so moved-in deliveries resolve). Returns the resolved day map.
 */
export async function listSupplierDeliveryContext(args: {
  venueId: string
  from: string
  to: string
  supplierId?: string
}): Promise<SupplierDeliveryContext> {
  const fromDate = dateValue(args.from)
  const toDate = dateValue(args.to)

  const [suppliers, rows] = await Promise.all([
    prisma.supplier.findMany({
      where: {
        venueId: args.venueId,
        deletedAt: null,
        ...(args.supplierId ? { id: args.supplierId } : {}),
      },
      select: {
        id: true,
        name: true,
        isActive: true,
        deliveryDays: true,
        deliveryWindowFrom: true,
        deliveryWindowTo: true,
      },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
    prisma.supplierDeliveryException.findMany({
      where: {
        venueId: args.venueId,
        deletedAt: null,
        supplier: { deletedAt: null },
        ...(args.supplierId ? { supplierId: args.supplierId } : {}),
        OR: [
          { date: { gte: fromDate, lte: toDate } },
          { replacementDate: { gte: fromDate, lte: toDate } },
        ],
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      take: 5000,
    }),
  ])

  const exceptions = (rows as ExceptionRecord[])
    .map(toSupplierDeliveryExceptionRow)
    .filter((row) => isDateKey(row.date))

  const deliveriesByDay = resolveSupplierDeliveries(
    suppliers as DeliverySupplierLike[],
    exceptions as DeliveryExceptionLike[],
    args.from,
    args.to,
  )

  return {
    suppliers: suppliers.map((supplier) => ({
      ...supplier,
      deliveryDays: [...supplier.deliveryDays],
    })),
    exceptions,
    deliveriesByDay,
  }
}

export async function listSupplierDeliveryHolidays(args: {
  venueId: string
  from: string
  to: string
}): Promise<PublicHolidayLike[]> {
  const holidays = await prisma.publicHoliday.findMany({
    where: {
      deletedAt: null,
      OR: [{ venueId: null }, { venueId: args.venueId }],
      date: { gte: dateValue(args.from), lte: dateValue(args.to) },
    },
    orderBy: { date: 'asc' },
    take: 500,
  })
  return holidays.map((holiday) => ({
    date: dayKey(holiday.date) as string,
    name: holiday.name,
    isRegional: holiday.isRegional,
  }))
}

/**
 * Create one or more exceptions for a supplier (atomic). An existing
 * soft-deleted row for the same supplier+date is revived in place; a live row
 * is a 409 (with the conflicting day keys listed).
 */
export async function createSupplierDeliveryExceptions(args: {
  venueId: string
  raw: unknown
}): Promise<
  { ok: true; exceptions: SupplierDeliveryExceptionRow[] } | SupplierDeliveryFailure
> {
  const parsed = parseExceptionInput(args.raw)
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const input = parsed.value

  const supplierId =
    args.raw && typeof args.raw === 'object' && !Array.isArray(args.raw)
      ? (args.raw as Record<string, unknown>).supplierId
      : null
  if (typeof supplierId !== 'string' || !supplierId.trim()) {
    return { ok: false, status: 400, error: 'SUPPLIER IS REQUIRED' }
  }
  const cleanSupplierId = supplierId.trim()

  const supplier = await prisma.supplier.findFirst({
    where: { id: cleanSupplierId, venueId: args.venueId, deletedAt: null },
    select: { id: true },
  })
  if (!supplier) {
    return { ok: false, status: 400, error: 'SUPPLIER NOT FOUND IN THIS VENUE' }
  }

  const existingRows = (await prisma.supplierDeliveryException.findMany({
    where: {
      supplierId: cleanSupplierId,
      date: { in: input.dates.map(dateValue) },
    },
  })) as ExceptionRecord[]

  const conflicts = input.dates.filter((date) =>
    existingRows.some((row) => dayKey(row.date) === date && row.deletedAt == null),
  )
  if (conflicts.length > 0) {
    return {
      ok: false,
      status: 409,
      error: `EXCEPTION ALREADY EXISTS FOR ${conflicts.join(', ')}`,
      conflicts,
    }
  }

  const dataFor = (date: string) => ({
    venueId: args.venueId,
    supplierId: cleanSupplierId,
    date: dateValue(date),
    kind: input.kind,
    timeFrom: input.timeFrom,
    timeTo: input.timeTo,
    replacementDate: input.replacementDate ? dateValue(input.replacementDate) : null,
    note: input.note,
    source: input.source,
    deletedAt: null,
  })

  try {
    const saved = await prisma.$transaction(async (tx) => {
      const results: ExceptionRecord[] = []
      for (const date of input.dates) {
        const existing = existingRows.find((row) => dayKey(row.date) === date)
        if (existing) {
          results.push(
            (await tx.supplierDeliveryException.update({
              where: { id: existing.id },
              data: dataFor(date),
            })) as ExceptionRecord,
          )
        } else {
          results.push(
            (await tx.supplierDeliveryException.create({
              data: dataFor(date),
            })) as ExceptionRecord,
          )
        }
      }
      return results
    })
    return { ok: true, exceptions: saved.map(toSupplierDeliveryExceptionRow) }
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002'
    ) {
      return { ok: false, status: 409, error: 'EXCEPTION ALREADY EXISTS FOR ONE OF THE DATES' }
    }
    throw error
  }
}

/** Patch kind/window/replacement/note on a live exception (date + supplier immutable). */
export async function updateSupplierDeliveryException(args: {
  id: string
  venueId: string
  raw: unknown
}): Promise<{ ok: true; exception: SupplierDeliveryExceptionRow } | SupplierDeliveryFailure> {
  const existing = (await prisma.supplierDeliveryException.findFirst({
    where: {
      id: args.id,
      venueId: args.venueId,
      deletedAt: null,
      supplier: { deletedAt: null },
    },
  })) as ExceptionRecord | null
  if (!existing) return { ok: false, status: 404, error: 'EXCEPTION NOT FOUND' }

  const parsed = parseExceptionPatch(
    {
      date: dayKey(existing.date) as string,
      kind: existing.kind as SupplierDeliveryExceptionKind,
      timeFrom: existing.timeFrom,
      timeTo: existing.timeTo,
      replacementDate: dayKey(existing.replacementDate),
      note: existing.note,
    },
    args.raw,
  )
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const patch = parsed.value

  const updated = (await prisma.supplierDeliveryException.update({
    where: { id: existing.id },
    data: {
      kind: patch.kind,
      timeFrom: patch.timeFrom,
      timeTo: patch.timeTo,
      replacementDate: patch.replacementDate ? dateValue(patch.replacementDate) : null,
      note: patch.note,
    },
  })) as ExceptionRecord
  return { ok: true, exception: toSupplierDeliveryExceptionRow(updated) }
}

/** Soft delete — the date reverts to the supplier's regular weekly pattern. */
export async function deleteSupplierDeliveryException(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | SupplierDeliveryFailure> {
  const result = await prisma.supplierDeliveryException.updateMany({
    where: {
      id: args.id,
      venueId: args.venueId,
      deletedAt: null,
      supplier: { deletedAt: null },
    },
    data: { deletedAt: new Date() },
  })
  if (result.count === 0) return { ok: false, status: 404, error: 'EXCEPTION NOT FOUND' }
  return { ok: true }
}

export interface DeliverySupplierContext {
  supplier: { id: string; name: string; deliveryDays: number[] }
  existingDates: string[]
}

/** Supplier terms + live exception dates for `.ics` candidate mapping. */
export async function deliverySupplierContext(args: {
  venueId: string
  supplierId: string
}): Promise<DeliverySupplierContext | null> {
  const supplier = await prisma.supplier.findFirst({
    where: { id: args.supplierId, venueId: args.venueId, deletedAt: null },
    select: { id: true, name: true, deliveryDays: true },
  })
  if (!supplier) return null
  const rows = await prisma.supplierDeliveryException.findMany({
    where: {
      venueId: args.venueId,
      supplierId: args.supplierId,
      deletedAt: null,
    },
    select: { date: true },
    take: 2000,
  })
  return {
    supplier: { id: supplier.id, name: supplier.name, deliveryDays: [...supplier.deliveryDays] },
    existingDates: rows
      .map((row) => dayKey(row.date))
      .filter((key): key is string => !!key),
  }
}

/** Today → +days day keys for default range payloads. */
export function defaultDeliveryRange(today: string, days: number): { from: string; to: string } {
  const end = new Date(`${today}T00:00:00.000Z`)
  end.setUTCDate(end.getUTCDate() + days)
  return { from: today, to: formatDateKey(end) }
}
