// Server half of the food-safety records (#398). Prisma only — never imported
// by a client component. Fixed-query list + options, venue-checked links and
// soft deletes; the route raises the FAIL alert best-effort after the write.

import { prisma, type Prisma } from '@hospo-ops/db'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { venueSharesScope } from '@/lib/venue-sharing'
import { operationalStaffWhere } from '@/lib/staff-profile'
import {
  isFoodSafetyRecordType,
  normaliseRecordInput,
  parseRecordFilters,
  recordAlertSeverity,
  typesInCategory,
  verdictLabel,
  type FoodSafetyRecordFilters,
  type FoodSafetyRecordInput,
  type FoodSafetyRecordType,
  type FoodSafetyVerdict,
} from './food-safety-records'
import {
  resolveTemperaturePickerSetting,
  type FoodSafetyTemperaturePickerSetting,
} from './food-safety-temperature'

export type FoodSafetyFailure = { ok: false; status: number; error: string }

const recordInclude = {
  method: { select: { id: true, name: true } },
  supplier: { select: { id: true, name: true } },
  staff: { select: { firstName: true, lastName: true } },
} as const

type RecordWithRelations = Prisma.FoodSafetyRecordGetPayload<{ include: typeof recordInclude }>

export interface FoodSafetyRecordRow {
  id: string
  venueId: string
  type: string
  recordDate: string
  recordTime: string | null
  title: string | null
  summary: string | null
  result: FoodSafetyVerdict
  isProof: boolean
  notes: string | null
  data: Record<string, unknown> | null
  recordedById: string | null
  recordedByName: string | null
  methodId: string | null
  methodName: string | null
  supplierId: string | null
  supplierName: string | null
  deliveryId: string | null
  staffId: string | null
  staffName: string | null
  menuItemId: string | null
  inventoryItemId: string | null
  temperatureC: number | null
  createdAt: string
  updatedAt: string
}

export interface FoodSafetyPickerOption {
  id: string
  name: string
}

export interface FoodSafetyRecordOptions {
  suppliers: FoodSafetyPickerOption[]
  staff: FoodSafetyPickerOption[]
  menuItems: FoodSafetyPickerOption[]
  inventoryItems: FoodSafetyPickerOption[]
  methods: FoodSafetyPickerOption[]
}

const personName = (person: { firstName: string; lastName: string } | null | undefined): string | null =>
  person ? `${person.firstName} ${person.lastName}`.trim() : null

export function dateValue(key: string): Date {
  return new Date(`${key}T00:00:00.000Z`)
}

function dateKey(value: Date | string | null | undefined): string {
  if (value == null) return ''
  return typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10)
}

/** The venue-local today key (falls back to the default zone). */
export async function foodSafetyTodayForVenue(venueId: string): Promise<string> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { timezone: true },
  })
  return formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland'))
}

/**
 * Worker food-safety screen gate + venue-local today (#406) + the resolved
 * quick temperature picker setting (#498: null/garbage -> chilled defaults).
 * Off by default; a missing/deleted venue fails closed.
 */
export async function workerFoodSafetyAccessForVenue(
  venueId: string,
): Promise<{ enabled: boolean; today: string; temperaturePicker: FoodSafetyTemperaturePickerSetting }> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      workerFoodSafetyEnabled: true,
      timezone: true,
      deletedAt: true,
      foodSafetyTemperaturePicker: true,
    },
  })
  return {
    enabled: Boolean(venue && !venue.deletedAt && venue.workerFoodSafetyEnabled === true),
    today: formatDateKey(getTodayDate(venue?.timezone ?? 'Pacific/Auckland')),
    temperaturePicker: resolveTemperaturePickerSetting(venue?.foodSafetyTemperaturePicker),
  }
}

/**
 * Full actor name for a worker food-safety record. Worker sessions only carry
 * `firstName`; fall back to it when the staff row is missing or the lookup
 * fails — never throws.
 */
export async function workerActorName(
  staffId: string,
  fallbackFirstName?: string | null,
): Promise<string | null> {
  try {
    const staff = await prisma.staff.findFirst({
      where: { id: staffId, deletedAt: null },
      select: { firstName: true, lastName: true },
    })
    const name = staff ? `${staff.firstName} ${staff.lastName}`.trim() : ''
    if (name) return name
  } catch {
    // Fall through to the session's first name.
  }
  const fallback = typeof fallbackFirstName === 'string' ? fallbackFirstName.trim() : ''
  return fallback || null
}

export function toFoodSafetyRecordRow(row: RecordWithRelations): FoodSafetyRecordRow {
  const rawData = row.data
  return {
    id: row.id,
    venueId: row.venueId,
    type: row.type,
    recordDate: dateKey(row.recordDate),
    recordTime: row.recordTime,
    title: row.title,
    summary: row.summary,
    result: (row.result === 'PASS' || row.result === 'FAIL' ? row.result : 'NA') as FoodSafetyVerdict,
    isProof: row.isProof,
    notes: row.notes,
    data: rawData && typeof rawData === 'object' && !Array.isArray(rawData) ? (rawData as Record<string, unknown>) : null,
    recordedById: row.recordedById,
    recordedByName: row.recordedByName,
    methodId: row.methodId,
    methodName: row.method?.name ?? null,
    supplierId: row.supplierId,
    supplierName: row.supplier?.name ?? null,
    deliveryId: row.deliveryId,
    staffId: row.staffId,
    staffName: personName(row.staff),
    menuItemId: row.menuItemId,
    inventoryItemId: row.inventoryItemId,
    temperatureC: row.temperatureC,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** Live pickers for the record form / importer. */
export async function loadFoodSafetyRecordOptions(venueId: string): Promise<FoodSafetyRecordOptions> {
  const [suppliers, staff, menuItemsRaw, inventoryItems, methods] = await Promise.all([
    prisma.supplier.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
    prisma.staff.findMany({
      where: { venueId, deletedAt: null, isActive: true, ...operationalStaffWhere() },
      select: { id: true, firstName: true, lastName: true },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }],
      take: 1000,
    }),
    prisma.menuItem.findMany({
      where: {
        deletedAt: null,
        isActive: true,
        OR: [
          { venueId },
          { venueShares: { some: { venueId, deletedAt: null, isActive: true } } },
        ],
      },
      select: {
        id: true,
        name: true,
        venueId: true,
        venue: { select: { sharingEnabled: true, sharingScopes: true, isActive: true, deletedAt: true } },
      },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
    prisma.inventoryItem.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 2000,
    }),
    prisma.foodSafetyMethod.findMany({
      where: { venueId, deletedAt: null },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 1000,
    }),
  ])
  const menuItems = menuItemsRaw
    .filter((item) => item.venueId === venueId || venueSharesScope(item.venue, 'PRODUCTS'))
    .map((item) => ({ id: item.id, name: item.name }))
  return {
    suppliers: suppliers.map((s) => ({ id: s.id, name: s.name })),
    staff: staff.map((p) => ({ id: p.id, name: personName(p) ?? '' })),
    menuItems,
    inventoryItems,
    methods,
  }
}

/**
 * A menu item visible at the acting venue: its own product, or a live shared
 * product whose source venue still allows PRODUCTS sharing (#319 — fail closed
 * on sharingEnabled, per-scope switches, source soft-delete/inactive and mute).
 */
export async function findVisibleMenuItem(
  menuItemId: string,
  venueId: string,
): Promise<{ id: string; name: string } | null> {
  const item = await prisma.menuItem.findFirst({
    where: { id: menuItemId, deletedAt: null },
    select: {
      id: true,
      name: true,
      venueId: true,
      isActive: true,
      venue: { select: { sharingEnabled: true, sharingScopes: true, isActive: true, deletedAt: true } },
      venueShares: {
        where: { venueId, deletedAt: null, isActive: true },
        select: { id: true },
        take: 1,
      },
    },
  })
  if (!item) return null
  if (item.venueId === venueId) return { id: item.id, name: item.name }
  if (!item.isActive) return null
  if ((item.venueShares?.length ?? 0) === 0) return null
  return venueSharesScope(item.venue, 'PRODUCTS') ? { id: item.id, name: item.name } : null
}

async function venueCheck(
  kind: 'supplier' | 'staff' | 'menuItem' | 'inventoryItem' | 'method' | 'delivery' | 'recipe',
  id: string,
  venueId: string,
): Promise<{ id: string; name?: string | null } | null> {
  if (kind === 'supplier') {
    return prisma.supplier.findFirst({
      where: { id, venueId, deletedAt: null },
      select: { id: true, name: true },
    })
  }
  if (kind === 'staff') {
    return prisma.staff.findFirst({
      where: {
        id,
        deletedAt: null,
        ...operationalStaffWhere(),
        OR: [{ venueId }, { staffVenues: { some: { venueId, deletedAt: null } } }],
      },
      select: { id: true, firstName: true, lastName: true },
    })
  }
  if (kind === 'menuItem') {
    return findVisibleMenuItem(id, venueId)
  }
  if (kind === 'inventoryItem') {
    return prisma.inventoryItem.findFirst({
      where: { id, venueId, deletedAt: null },
      select: { id: true, name: true },
    })
  }
  if (kind === 'method') {
    return prisma.foodSafetyMethod.findFirst({
      where: { id, venueId, deletedAt: null },
      select: { id: true, name: true },
    })
  }
  if (kind === 'delivery') {
    return prisma.delivery.findFirst({
      where: { id, venueId, deletedAt: null },
      select: { id: true },
    })
  }
  return prisma.recipe.findFirst({
    where: { id, venueId, deletedAt: null },
    select: { id: true, name: true },
  })
}

async function validateRecordLinks(
  input: { methodId: string | null; supplierId: string | null; deliveryId: string | null; staffId: string | null; menuItemId: string | null; inventoryItemId: string | null },
  venueId: string,
): Promise<{ ok: true } | FoodSafetyFailure> {
  const checks: [keyof typeof input, 'supplier' | 'staff' | 'menuItem' | 'inventoryItem' | 'method' | 'delivery'][] = [
    ['methodId', 'method'],
    ['supplierId', 'supplier'],
    ['deliveryId', 'delivery'],
    ['staffId', 'staff'],
    ['menuItemId', 'menuItem'],
    ['inventoryItemId', 'inventoryItem'],
  ]
  for (const [field, kind] of checks) {
    const id = input[field]
    if (!id) continue
    const found = await venueCheck(kind, id, venueId)
    if (!found) return { ok: false, status: 400, error: `${kind.toUpperCase()} NOT FOUND IN THIS VENUE` }
  }
  return { ok: true }
}

export async function listFoodSafetyRecords(args: {
  venueId: string
  filters?: FoodSafetyRecordFilters
  /** Restrict to these record types (the worker allow-list) — fail closed on unknown values. */
  types?: readonly string[]
  take?: number
}): Promise<FoodSafetyRecordRow[]> {
  const filters = args.filters ?? {}
  const where: Prisma.FoodSafetyRecordWhereInput = {
    venueId: args.venueId,
    deletedAt: null,
  }
  let allowedTypes: FoodSafetyRecordType[] | null = null
  if (filters.category) {
    const inCategory = typesInCategory(filters.category)
    if (filters.type) {
      allowedTypes = inCategory.includes(filters.type) ? [filters.type] : []
    } else {
      allowedTypes = [...inCategory]
    }
  } else if (filters.type) {
    allowedTypes = [filters.type]
  }
  if (args.types) {
    const allowed = new Set(args.types.filter(isFoodSafetyRecordType))
    allowedTypes = allowedTypes === null
      ? [...allowed]
      : allowedTypes.filter((type) => allowed.has(type))
  }
  if (allowedTypes !== null) {
    where.type = allowedTypes.length === 1 ? allowedTypes[0] : { in: allowedTypes }
  }
  if (filters.from || filters.to) {
    where.recordDate = {
      ...(filters.from ? { gte: dateValue(filters.from) } : {}),
      ...(filters.to ? { lte: dateValue(filters.to) } : {}),
    }
  }
  if (filters.methodId) where.methodId = filters.methodId
  if (filters.result) where.result = filters.result
  const rows = await prisma.foodSafetyRecord.findMany({
    where,
    include: recordInclude,
    orderBy: [{ recordDate: 'desc' }, { recordTime: 'desc' }, { createdAt: 'desc' }],
    take: Math.min(Math.max(args.take ?? 2000, 1), 5000),
  })
  return rows.map(toFoodSafetyRecordRow)
}

export async function getFoodSafetyRecord(args: {
  id: string
  venueId: string
}): Promise<{ ok: true; record: FoodSafetyRecordRow } | FoodSafetyFailure> {
  const row = await prisma.foodSafetyRecord.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    include: recordInclude,
  })
  if (!row) return { ok: false, status: 404, error: 'RECORD NOT FOUND' }
  return { ok: true, record: toFoodSafetyRecordRow(row) }
}

export interface CreateFoodSafetyRecordArgs {
  venueId: string
  input: FoodSafetyRecordInput
  actorId: string
  actorName?: string | null
  defaultDate?: string
}

export async function createFoodSafetyRecord(
  args: CreateFoodSafetyRecordArgs,
): Promise<{ ok: true; record: FoodSafetyRecordRow } | FoodSafetyFailure> {
  const parsed = normaliseRecordInput(args.input, { defaultDate: args.defaultDate })
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const v = parsed.value

  const linksOk = await validateRecordLinks(v, args.venueId)
  if (!linksOk.ok) return linksOk

  const actorName = args.actorName?.trim() ? args.actorName.trim().toUpperCase() : null
  const created = await prisma.foodSafetyRecord.create({
    data: {
      venueId: args.venueId,
      type: v.type,
      recordDate: dateValue(v.recordDate),
      recordTime: v.recordTime,
      title: v.title,
      summary: v.summary,
      result: v.result,
      isProof: v.isProof,
      notes: v.notes,
      data: v.data as Prisma.InputJsonValue,
      recordedById: args.actorId,
      recordedByName: actorName,
      methodId: v.methodId,
      supplierId: v.supplierId,
      deliveryId: v.deliveryId,
      staffId: v.staffId,
      menuItemId: v.menuItemId,
      inventoryItemId: v.inventoryItemId,
      temperatureC: v.temperatureC,
    },
    include: recordInclude,
  })
  return { ok: true, record: toFoodSafetyRecordRow(created) }
}

export interface UpdateFoodSafetyRecordArgs {
  id: string
  venueId: string
  input: FoodSafetyRecordInput
  actorId: string
  actorName?: string | null
}

export async function updateFoodSafetyRecord(
  args: UpdateFoodSafetyRecordArgs,
): Promise<{ ok: true; record: FoodSafetyRecordRow; previousResult: FoodSafetyVerdict } | FoodSafetyFailure> {
  const existing = await prisma.foodSafetyRecord.findFirst({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    select: { id: true, result: true, type: true, recordDate: true },
  })
  if (!existing) return { ok: false, status: 404, error: 'RECORD NOT FOUND' }

  // An edit that omits the date keeps the record's existing date — never today.
  const defaultDate = dateKey(existing.recordDate)
  const parsed = normaliseRecordInput(
    { ...args.input, type: args.input.type ?? existing.type, recordDate: args.input.recordDate ?? defaultDate },
    { defaultDate },
  )
  if (!parsed.ok) return { ok: false, status: 422, error: parsed.error }
  const v = parsed.value

  const linksOk = await validateRecordLinks(v, args.venueId)
  if (!linksOk.ok) return linksOk

  const actorName = args.actorName?.trim() ? args.actorName.trim().toUpperCase() : null
  const updated = await prisma.foodSafetyRecord.update({
    where: { id: args.id },
    data: {
      type: v.type,
      recordDate: dateValue(v.recordDate),
      recordTime: v.recordTime,
      title: v.title,
      summary: v.summary,
      result: v.result,
      isProof: v.isProof,
      notes: v.notes,
      data: v.data as Prisma.InputJsonValue,
      recordedById: args.actorId,
      recordedByName: actorName,
      methodId: v.methodId,
      supplierId: v.supplierId,
      deliveryId: v.deliveryId,
      staffId: v.staffId,
      menuItemId: v.menuItemId,
      inventoryItemId: v.inventoryItemId,
      temperatureC: v.temperatureC,
    },
    include: recordInclude,
  })
  return {
    ok: true,
    record: toFoodSafetyRecordRow(updated),
    previousResult: (existing.result === 'PASS' || existing.result === 'FAIL' ? existing.result : 'NA') as FoodSafetyVerdict,
  }
}

export async function softDeleteFoodSafetyRecord(args: {
  id: string
  venueId: string
}): Promise<{ ok: true } | FoodSafetyFailure> {
  const result = await prisma.foodSafetyRecord.updateMany({
    where: { id: args.id, venueId: args.venueId, deletedAt: null },
    data: { deletedAt: new Date() },
  })
  if (result.count === 0) return { ok: false, status: 404, error: 'RECORD NOT FOUND' }
  return { ok: true }
}

export interface RaiseRecordFailEscalationArgs {
  record: FoodSafetyRecordRow
  actorId: string
  actorName?: string | null
}

/**
 * Best-effort FAIL escalation (#409): a RECORD_FAIL HsAlert at the computed
 * severity, plus a venue-wide pinned URGENT Notice when the failure is past the
 * danger limit. Never throws — the record save is already committed.
 */
export async function raiseRecordFailEscalation(args: RaiseRecordFailEscalationArgs): Promise<void> {
  const { record } = args
  if (record.result !== 'FAIL') return
  try {
    const severity = isFoodSafetyRecordType(record.type)
      ? recordAlertSeverity(record.type, record.data)
      : 'WARNING'
    const title = record.title ?? 'FOOD SAFETY RECORD'
    const message =
      `${title} - ${record.summary ?? ''}`.trim().slice(0, 500) || 'FOOD SAFETY RECORD FAILED'
    await prisma.hsAlert.create({
      data: {
        venueId: record.venueId,
        recordId: record.id,
        severity,
        kind: 'RECORD_FAIL',
        message,
        value: record.temperatureC ?? null,
      },
    })
    if (severity === 'CRITICAL') {
      const actorName = args.actorName?.trim() || null
      await prisma.notice.create({
        data: {
          venueId: record.venueId,
          departmentId: null,
          title: `${title} — CRITICAL FOOD SAFETY FAILURE`.slice(0, 200),
          body: `${message}. Logged by ${actorName ?? 'a staff member'}. Check and correct immediately.`,
          priority: 'URGENT',
          requiresAck: false,
          pinned: true,
          startsAt: new Date(),
          isActive: true,
          createdById: args.actorId,
        },
      })
    }
  } catch {
    // Best-effort: an alert/notice insert failure must never fail the record save.
  }
}

/** Re-exported for the routes so filter validation lives in one place. */
export { parseRecordFilters, verdictLabel }
