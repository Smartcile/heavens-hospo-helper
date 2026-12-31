// Pure shaping + helpers for the private supplier portal link (#681).
// Prisma-free and client-safe: the public route, the admin preview route and
// the dashboard all share one explicit WHITELIST for what a supplier may see.
//
// Never emitted: supplier private `notes`, the portal token hash, ordering
// credentials (#679), certificates, PO notes, delivery H&S data (temperatures,
// verdicts, photos, staff), other suppliers/venues, or anything outside the
// selected supplier + venue.

import { GUIDE_SHARE_TOKEN_MIN_LENGTH } from '@/lib/guide-share'
import {
  SUPPLIER_DELIVERY_METHODS,
  SUPPLIER_ORDERING_METHODS,
  type SupplierDeliveryMethod,
  type SupplierOrderingMethod,
} from '@/lib/supplier-terms'
import {
  isDateKey,
  isExceptionKind,
  type SupplierDeliveryExceptionKind,
} from '@/lib/supplier-deliveries'

/** Length floor for a portal token in a public route (192-bit hex = 48 chars). */
export const SUPPLIER_PORTAL_TOKEN_MIN_LENGTH = 20

/** Upcoming exception window shown on the portal (days from today, inclusive). */
export const SUPPLIER_PORTAL_EXCEPTION_DAYS = 180

export const SUPPLIER_PORTAL_ORDER_LIMIT = 20
export const SUPPLIER_PORTAL_DELIVERY_LIMIT = 20

export const SUPPLIER_PORTAL_ORDER_STATUSES = ['SENT', 'PARTIALLY_RECEIVED', 'RECEIVED'] as const

export type SupplierPortalOrderStatus = (typeof SUPPLIER_PORTAL_ORDER_STATUSES)[number]

export interface SupplierPortalTerms {
  deliveryDays: number[]
  orderingDays: number[]
  minimumDeliverySpend: number | null
  minimumOrderQty: number | null
  freightCharge: number | null
  freightFreeThreshold: number | null
  leadTimeDays: number | null
  deliveryWindowFrom: string | null
  deliveryWindowTo: string | null
  deliveryMethod: SupplierDeliveryMethod | null
  orderCutoffDay: number | null
  orderCutoffTime: string | null
  orderingMethods: SupplierOrderingMethod[]
  orderingUrl: string | null
  orderingNotes: string | null
}

export interface SupplierPortalException {
  date: string
  kind: SupplierDeliveryExceptionKind
  timeFrom: string | null
  timeTo: string | null
  replacementDate: string | null
}

export interface SupplierPortalOrderLine {
  description: string
  qty: number
  unit: string | null
  unitPrice: number
  lineTotal: number
  receivedQty: number
}

export interface SupplierPortalOrder {
  number: string
  status: SupplierPortalOrderStatus
  orderedAt: string | null
  expectedAt: string | null
  createdAt: string | null
  subtotal: number
  gst: number
  total: number
  lines: SupplierPortalOrderLine[]
}

export interface SupplierPortalDeliveryItem {
  name: string
  qty: number | null
  unit: string | null
}

export interface SupplierPortalDelivery {
  deliveredAt: string
  poNumber: string | null
  invoiceRef: string | null
  items: SupplierPortalDeliveryItem[]
}

export interface SupplierPortalGuide {
  title: string
  url: string
  pdfUrl: string
}

export interface SupplierPortalView {
  venueName: string
  supplier: {
    name: string
    contact: string | null
    email: string | null
    phone: string | null
    repName: string | null
    repRole: string | null
    repEmail: string | null
    repPhone: string | null
  }
  terms: SupplierPortalTerms
  exceptions: SupplierPortalException[]
  orders: SupplierPortalOrder[]
  deliveries: SupplierPortalDelivery[]
  guide: SupplierPortalGuide | null
}

// --- source shapes (permissive so decoys prove the whitelist) -------------

export interface SupplierPortalGuideSource {
  title: string
  status: string
  guideType: string | null
  shareEnabled: boolean | null
  shareToken: string | null
  deletedAt?: Date | string | null
}

export interface SupplierPortalSupplierSource {
  name: string
  contact?: string | null
  email?: string | null
  phone?: string | null
  repName?: string | null
  repRole?: string | null
  repEmail?: string | null
  repPhone?: string | null
  deliveryDays?: readonly number[] | null
  orderingDays?: readonly number[] | null
  minimumDeliverySpend?: number | null
  minimumOrderQty?: number | null
  freightCharge?: number | null
  freightFreeThreshold?: number | null
  leadTimeDays?: number | null
  deliveryWindowFrom?: string | null
  deliveryWindowTo?: string | null
  deliveryMethod?: string | null
  orderCutoffDay?: number | null
  orderCutoffTime?: string | null
  orderingMethods?: readonly string[] | null
  orderingUrl?: string | null
  orderingNotes?: string | null
  dropOffGuide?: SupplierPortalGuideSource | null
}

export interface SupplierPortalExceptionSource {
  date: Date | string
  kind: string
  timeFrom?: string | null
  timeTo?: string | null
  replacementDate?: Date | string | null
  deletedAt?: Date | string | null
  note?: string | null
  source?: string | null
}

export interface SupplierPortalOrderLineSource {
  description: string
  qty: number
  unitPrice: number
  lineTotal: number
  receivedQty?: number | null
  deletedAt?: Date | string | null
  uom?: { name?: string | null } | null
}

export interface SupplierPortalOrderSource {
  number: string
  status: string
  orderedAt?: Date | string | null
  expectedAt?: Date | string | null
  createdAt?: Date | string | null
  subtotal?: number | null
  gst?: number | null
  total?: number | null
  deletedAt?: Date | string | null
  lines?: readonly SupplierPortalOrderLineSource[]
  note?: string | null
  notes?: string | null
}

export interface SupplierPortalDeliveryItemSource {
  itemName: string
  qty?: number | null
  unit?: string | null
  deletedAt?: Date | string | null
  temp?: number | null
  verdict?: string | null
  disposition?: string | null
  note?: string | null
}

export interface SupplierPortalDeliverySource {
  deliveredAt: Date | string
  invoiceRef?: string | null
  deletedAt?: Date | string | null
  purchaseOrder?: {
    number?: string | null
    supplierId?: string | null
    deletedAt?: Date | string | null
  } | null
  items?: readonly SupplierPortalDeliveryItemSource[]
  vehicleTemp?: number | null
  vehicleVerdict?: string | null
  receivedById?: string | null
  photoUrls?: readonly string[] | null
  notes?: string | null
}

export interface SupplierPortalSource {
  today: string
  supplierId: string
  venueName: string
  supplier: SupplierPortalSupplierSource
  exceptions?: readonly SupplierPortalExceptionSource[]
  orders?: readonly SupplierPortalOrderSource[]
  deliveries?: readonly SupplierPortalDeliverySource[]
}

// --- helpers ---------------------------------------------------------------

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

function finiteOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function dayKey(value: Date | string | null | undefined): string | null {
  if (value == null) return null
  if (typeof value === 'string') {
    const key = value.slice(0, 10)
    return isDateKey(key) ? key : null
  }
  if (Number.isNaN(value.getTime())) return null
  const key = value.toISOString().slice(0, 10)
  return isDateKey(key) ? key : null
}

function cleanWeekdays(value: readonly number[] | null | undefined): number[] {
  if (!Array.isArray(value)) return []
  const days = new Set<number>()
  for (const day of value) {
    if (typeof day === 'number' && Number.isInteger(day) && day >= 0 && day <= 6) days.add(day)
  }
  return [...days].sort((a, b) => a - b)
}

function cleanOrderingMethods(
  value: readonly string[] | null | undefined,
): SupplierOrderingMethod[] {
  if (!Array.isArray(value)) return []
  const chosen = new Set<string>()
  for (const method of value) {
    if (typeof method === 'string' && (SUPPLIER_ORDERING_METHODS as readonly string[]).includes(method)) {
      chosen.add(method)
    }
  }
  return SUPPLIER_ORDERING_METHODS.filter((method) => chosen.has(method))
}

function cleanDeliveryMethod(value: unknown): SupplierDeliveryMethod | null {
  if (typeof value !== 'string') return null
  return (SUPPLIER_DELIVERY_METHODS as readonly string[]).includes(value)
    ? (value as SupplierDeliveryMethod)
    : null
}

function cleanWeekday(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6
    ? value
    : null
}

function cleanLeadTime(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}

export function isSupplierPortalOrderStatus(value: unknown): value is SupplierPortalOrderStatus {
  return (
    typeof value === 'string' &&
    (SUPPLIER_PORTAL_ORDER_STATUSES as readonly string[]).includes(value)
  )
}

/** The public portal path for a raw token. */
export function supplierPortalPath(token: string): string {
  return `/s/${token}`
}

// --- builder ---------------------------------------------------------------

function buildTerms(source: SupplierPortalSupplierSource): SupplierPortalTerms {
  return {
    deliveryDays: cleanWeekdays(source.deliveryDays),
    orderingDays: cleanWeekdays(source.orderingDays),
    minimumDeliverySpend: finiteOrNull(source.minimumDeliverySpend),
    minimumOrderQty: finiteOrNull(source.minimumOrderQty),
    freightCharge: finiteOrNull(source.freightCharge),
    freightFreeThreshold: finiteOrNull(source.freightFreeThreshold),
    leadTimeDays: cleanLeadTime(source.leadTimeDays),
    deliveryWindowFrom: cleanText(source.deliveryWindowFrom),
    deliveryWindowTo: cleanText(source.deliveryWindowTo),
    deliveryMethod: cleanDeliveryMethod(source.deliveryMethod),
    orderCutoffDay: cleanWeekday(source.orderCutoffDay),
    orderCutoffTime: cleanText(source.orderCutoffTime),
    orderingMethods: cleanOrderingMethods(source.orderingMethods),
    orderingUrl: cleanText(source.orderingUrl),
    orderingNotes: cleanText(source.orderingNotes),
  }
}

function buildGuide(
  source: SupplierPortalGuideSource | null | undefined,
): SupplierPortalGuide | null {
  if (!source || source.deletedAt) return null
  if (source.status !== 'PUBLISHED' || source.guideType !== 'SUPPLIER_INFO') return null
  if (source.shareEnabled !== true) return null
  const token = typeof source.shareToken === 'string' ? source.shareToken.trim() : ''
  if (token.length < GUIDE_SHARE_TOKEN_MIN_LENGTH) return null
  return {
    title: cleanText(source.title) ?? 'DELIVERY INSTRUCTIONS',
    url: `/g/${token}`,
    pdfUrl: `/api/public/guides/${token}/pdf`,
  }
}

function buildException(
  source: SupplierPortalExceptionSource,
  today: string,
): SupplierPortalException | null {
  if (source.deletedAt) return null
  if (!isExceptionKind(source.kind)) return null
  const date = dayKey(source.date)
  if (!date) return null
  const replacementDate = dayKey(source.replacementDate)
  // Future rows only: an exception whose own date is in the past is only kept
  // when it moved the delivery to a future replacement date.
  const future = date >= today || (replacementDate != null && replacementDate >= today)
  if (!future) return null
  return {
    date,
    kind: source.kind,
    timeFrom: cleanText(source.timeFrom),
    timeTo: cleanText(source.timeTo),
    replacementDate,
  }
}

function buildOrderLine(source: SupplierPortalOrderLineSource): SupplierPortalOrderLine | null {
  if (source.deletedAt) return null
  return {
    description: cleanText(source.description) ?? '',
    qty: finiteOr(source.qty, 0),
    unit: cleanText(source.uom?.name),
    unitPrice: finiteOr(source.unitPrice, 0),
    lineTotal: finiteOr(source.lineTotal, 0),
    receivedQty: finiteOr(source.receivedQty, 0),
  }
}

function buildOrder(source: SupplierPortalOrderSource): SupplierPortalOrder | null {
  if (source.deletedAt) return null
  if (!isSupplierPortalOrderStatus(source.status)) return null
  const lines = (source.lines ?? [])
    .map(buildOrderLine)
    .filter((line): line is SupplierPortalOrderLine => line !== null)
  return {
    number: cleanText(source.number) ?? '',
    status: source.status,
    orderedAt: dayKey(source.orderedAt),
    expectedAt: dayKey(source.expectedAt),
    createdAt: dayKey(source.createdAt),
    subtotal: finiteOr(source.subtotal, 0),
    gst: finiteOr(source.gst, 0),
    total: finiteOr(source.total, 0),
    lines,
  }
}

function buildDeliveryItem(
  source: SupplierPortalDeliveryItemSource,
): SupplierPortalDeliveryItem | null {
  if (source.deletedAt) return null
  const name = cleanText(source.itemName)
  if (!name) return null
  return {
    name,
    qty: finiteOrNull(source.qty),
    unit: cleanText(source.unit),
  }
}

function buildDelivery(
  source: SupplierPortalDeliverySource,
  supplierId: string,
): SupplierPortalDelivery | null {
  if (source.deletedAt) return null
  const deliveredAt = dayKey(source.deliveredAt)
  if (!deliveredAt) return null
  const po = source.purchaseOrder
  const poNumber =
    po && !po.deletedAt && po.supplierId === supplierId ? cleanText(po.number) : null
  const items = (source.items ?? [])
    .map(buildDeliveryItem)
    .filter((item): item is SupplierPortalDeliveryItem => item !== null)
  return {
    deliveredAt,
    poNumber,
    invoiceRef: cleanText(source.invoiceRef),
    items,
  }
}

/**
 * Build the complete supplier portal view from a loaded source. Every emitted
 * field is picked explicitly; anything else on the source (notes, hashes,
 * credentials, certificates, temps, photos, staff, other rows) is dropped.
 */
export function buildSupplierPortalView(input: SupplierPortalSource): SupplierPortalView {
  const supplier = input.supplier
  const exceptions = (input.exceptions ?? [])
    .map((row) => buildException(row, input.today))
    .filter((row): row is SupplierPortalException => row !== null)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 500)
  const orders = (input.orders ?? [])
    .map(buildOrder)
    .filter((order): order is SupplierPortalOrder => order !== null)
    .slice(0, SUPPLIER_PORTAL_ORDER_LIMIT)
  const deliveries = (input.deliveries ?? [])
    .map((row) => buildDelivery(row, input.supplierId))
    .filter((delivery): delivery is SupplierPortalDelivery => delivery !== null)
    .slice(0, SUPPLIER_PORTAL_DELIVERY_LIMIT)

  return {
    venueName: cleanText(input.venueName) ?? '',
    supplier: {
      name: cleanText(supplier.name) ?? '',
      contact: cleanText(supplier.contact),
      email: cleanText(supplier.email),
      phone: cleanText(supplier.phone),
      repName: cleanText(supplier.repName),
      repRole: cleanText(supplier.repRole),
      repEmail: cleanText(supplier.repEmail),
      repPhone: cleanText(supplier.repPhone),
    },
    terms: buildTerms(supplier),
    exceptions,
    orders,
    deliveries,
    guide: buildGuide(supplier.dropOffGuide),
  }
}

// --- admin payload helpers -------------------------------------------------

export interface SupplierPortalState {
  portalEnabled: boolean
  portalSharedAt: string | null
}

export function supplierPortalState(supplier: {
  portalShareEnabled?: boolean | null
  portalShareCreatedAt?: Date | string | null
}): SupplierPortalState {
  const created = supplier.portalShareCreatedAt
  const sharedAt =
    created instanceof Date
      ? Number.isNaN(created.getTime())
        ? null
        : created.toISOString()
      : typeof created === 'string' && created.trim()
        ? created
        : null
  return {
    portalEnabled: supplier.portalShareEnabled === true,
    portalSharedAt: sharedAt,
  }
}

/**
 * Strip the portal hash/state columns from any admin supplier payload and add
 * only the derived `portalEnabled` / `portalSharedAt` flags. The hash must
 * never leave the server.
 */
export function withoutSupplierPortalSecret<
  T extends {
    portalShareTokenHash?: unknown
    portalShareEnabled?: boolean | null
    portalShareCreatedAt?: Date | string | null
  },
>(
  supplier: T,
): Omit<T, 'portalShareTokenHash' | 'portalShareEnabled' | 'portalShareCreatedAt'> &
  SupplierPortalState {
  const copy = { ...supplier }
  delete copy.portalShareTokenHash
  delete copy.portalShareEnabled
  delete copy.portalShareCreatedAt
  return { ...copy, ...supplierPortalState(supplier) }
}
