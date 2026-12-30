// Server half of the private supplier portal link (#681). Prisma-backed —
// never import from a client component. The pure whitelist builder lives in
// `lib/supplier-portal.ts`; this file only mints/hashes tokens, looks up the
// supplier behind a token, and loads the scoped source rows.

import { randomBytes } from 'node:crypto'
import { prisma } from '@hospo-ops/db'
import { hashApiKey } from '@/lib/public-api'
import { guideShareBase } from '@/lib/guide-share.server'
import { formatDateKey } from '@/lib/scheduling'
import { getTodayDate } from '@/lib/utils'
import { addDaysToKey, dayKeyToUtcDate } from '@/lib/supplier-deliveries'
import {
  SUPPLIER_PORTAL_DELIVERY_LIMIT,
  SUPPLIER_PORTAL_EXCEPTION_DAYS,
  SUPPLIER_PORTAL_ORDER_LIMIT,
  SUPPLIER_PORTAL_ORDER_STATUSES,
  SUPPLIER_PORTAL_TOKEN_MIN_LENGTH,
  buildSupplierPortalView,
  supplierPortalPath,
  type SupplierPortalView,
} from '@/lib/supplier-portal'

/** Opaque 192-bit portal token (48 hex chars). Only its sha256 is stored. */
export function generateSupplierPortalToken(): string {
  return randomBytes(24).toString('hex')
}

/** Same base-URL precedence as the guide share link. */
export function supplierPortalBase(req?: { url: string }): string {
  return guideShareBase(req)
}

/** Full absolute `/s/<token>` URL for a raw portal token. */
export function supplierPortalLink(token: string, req?: { url: string }): string {
  return `${supplierPortalBase(req)}${supplierPortalPath(token)}`
}

export interface SupplierPortalTarget {
  id: string
  venueId: string
}

/**
 * Resolve a live, active supplier from a raw portal token. Hashes before the
 * lookup (no plaintext at rest) and returns null for anything invalid, short,
 * disabled, revoked, deleted or inactive — the caller 404s without saying why.
 */
export async function supplierByPortalToken(token: string): Promise<SupplierPortalTarget | null> {
  if (!token || token.length < SUPPLIER_PORTAL_TOKEN_MIN_LENGTH) return null
  return prisma.supplier.findFirst({
    where: {
      portalShareTokenHash: hashApiKey(token),
      portalShareEnabled: true,
      deletedAt: null,
      isActive: true,
    },
    select: { id: true, venueId: true },
  })
}

/**
 * Load the whitelisted supplier portal payload for one supplier in one venue.
 * Used by BOTH the public token route and the admin preview route so the two
 * payloads can never drift. Every query is scoped to venueId + supplierId,
 * excludes soft-deleted rows, and selects only whitelisted columns.
 */
export async function loadSupplierPortalPayload(
  supplierId: string,
  venueId: string,
): Promise<SupplierPortalView | null> {
  const supplier = await prisma.supplier.findFirst({
    where: { id: supplierId, venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      contact: true,
      email: true,
      phone: true,
      repName: true,
      repRole: true,
      repEmail: true,
      repPhone: true,
      deliveryDays: true,
      orderingDays: true,
      minimumDeliverySpend: true,
      minimumOrderQty: true,
      freightCharge: true,
      freightFreeThreshold: true,
      leadTimeDays: true,
      deliveryWindowFrom: true,
      deliveryWindowTo: true,
      deliveryMethod: true,
      orderCutoffDay: true,
      orderCutoffTime: true,
      orderingMethods: true,
      orderingUrl: true,
      orderingNotes: true,
      venue: { select: { name: true, timezone: true } },
      dropOffGuide: {
        select: {
          title: true,
          status: true,
          guideType: true,
          shareEnabled: true,
          shareToken: true,
          deletedAt: true,
        },
      },
    },
  })
  if (!supplier) return null

  const today = formatDateKey(getTodayDate(supplier.venue.timezone))
  const fromDate = dayKeyToUtcDate(today)
  const toDate = dayKeyToUtcDate(addDaysToKey(today, SUPPLIER_PORTAL_EXCEPTION_DAYS))

  const [exceptions, orders, deliveries] = await Promise.all([
    prisma.supplierDeliveryException.findMany({
      where: {
        venueId,
        supplierId,
        deletedAt: null,
        OR: [
          { date: { gte: fromDate, lte: toDate } },
          { replacementDate: { gte: fromDate, lte: toDate } },
        ],
      },
      select: {
        date: true,
        kind: true,
        timeFrom: true,
        timeTo: true,
        replacementDate: true,
        deletedAt: true,
      },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
      take: 500,
    }),
    prisma.purchaseOrder.findMany({
      where: {
        venueId,
        supplierId,
        deletedAt: null,
        status: { in: [...SUPPLIER_PORTAL_ORDER_STATUSES] },
      },
      select: {
        number: true,
        status: true,
        orderedAt: true,
        expectedAt: true,
        createdAt: true,
        subtotal: true,
        gst: true,
        total: true,
        deletedAt: true,
        lines: {
          where: { deletedAt: null },
          select: {
            description: true,
            qty: true,
            unitPrice: true,
            lineTotal: true,
            receivedQty: true,
            deletedAt: true,
            uom: { select: { name: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: SUPPLIER_PORTAL_ORDER_LIMIT,
    }),
    prisma.delivery.findMany({
      where: { venueId, supplierId, deletedAt: null },
      select: {
        deliveredAt: true,
        invoiceRef: true,
        deletedAt: true,
        purchaseOrder: { select: { number: true, supplierId: true, deletedAt: true } },
        items: {
          where: { deletedAt: null },
          select: { itemName: true, qty: true, unit: true, deletedAt: true },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { deliveredAt: 'desc' },
      take: SUPPLIER_PORTAL_DELIVERY_LIMIT,
    }),
  ])

  return buildSupplierPortalView({
    today,
    supplierId,
    venueName: supplier.venue.name,
    supplier,
    exceptions,
    orders,
    deliveries,
  })
}
