import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { resolveCustomer } from '@/lib/customer-match'
import { validateOrderAgainstMenu, type Violation } from '@/lib/menu-rules'
import { menuServingViolation } from '@/lib/menu-availability'
import { dayOfWeekForDate } from '@/lib/service-schedule'
import { autoLinkBooking } from '@/lib/order-booking-link'
import type { OrderView, OrderLineView } from '@/lib/order-views'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { optionGroupInclude } from '@/lib/menu-lines.server'
import { normaliseOptionGroups } from '@/lib/menu-options'
import {
  normaliseOrderOptions,
  optionPriceDelta,
  validateOptionSelection,
  type OptionViolation,
  type OrderLineOption,
} from '@/lib/order-options'
import { loadOptionGroupsForItems } from '@/lib/order-options.server'
import { isVenueLocked, requireScopedVenueId, sessionCanAccessVenue } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { effectiveMenuPrice } from '@/lib/venue-sharing'
import { priceOverridesForVenue } from '@/lib/venue-sharing.server'

/*
 * One payload, four views.
 *
 * Everything the SERVICE / KITCHEN / FOH / PRODUCTION renderers need arrives in
 * a fixed number of queries so switching view costs no round-trip, and adding
 * orders does not add queries. (The previous implementation fetched every order
 * ever with no date filter, and ran a recipe lookup per line item.)
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.view')
  if (denied) return denied

  const venueId =
    isVenueLocked(session)
      ? session.user.venueId
      : req.nextUrl.searchParams.get('venueId') || session.user.venueId

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'orders.orders.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  // ── scope=all — every synced order, newest first (debug view) ──
  // The date-driven views below cannot show orders with no service date, so
  // this scope exists for operators to see everything that came through —
  // undated and unbooked included — and open each in the detail drawer.
  if (req.nextUrl.searchParams.get('scope') === 'all') {
    const rows = await prisma.wooOrder.findMany({
      where: { venueId, deletedAt: null, status: { not: 'CANCELLED' } },
      include: ORDER_INCLUDE,
      orderBy: [{ syncedAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take: 100,
    })

    const tablesByEvent = await loadTablesByEvent(rows)
    const categoryByMenuItem = await loadCategoryPairs(rows)
    const overrides = await orderPriceOverrides(venueId, rows)
    const orders = projectOrders(rows, tablesByEvent, categoryByMenuItem, overrides)
    const undatedCount = await countUndated(venueId)

    return NextResponse.json({ scope: 'all', orders, categoryByMenuItem, undatedCount })
  }

  const dateStr = req.nextUrl.searchParams.get('date')
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return NextResponse.json({ error: 'date query parameter required (YYYY-MM-DD)' }, { status: 400 })
  }
  const serviceDate = new Date(`${dateStr}T00:00:00.000Z`)

  /*
   * Optional range end — a multi-day selection (e.g. a week) fetches every day
   * in [date, endDate] in one payload. The views show per-order dates so the
   * days stay distinguishable. Invalid or backwards ranges degrade to the
   * single-day query.
   */
  const endDateStr = req.nextUrl.searchParams.get('endDate')
  const endDate =
    endDateStr && /^\d{4}-\d{2}-\d{2}$/.test(endDateStr) && endDateStr >= dateStr
      ? new Date(`${endDateStr}T00:00:00.000Z`)
      : null

  // ── 1. Orders for the service date (or date range) ──
  // Cancelled orders are dead — the day views skip them (same rule as
  // scope=all above); the delete/cancel history stays in the DB.
  const rows = await prisma.wooOrder.findMany({
    where: {
      venueId,
      deletedAt: null,
      status: { not: 'CANCELLED' },
      serviceDate: endDate ? { gte: serviceDate, lte: endDate } : serviceDate,
    },
    include: ORDER_INCLUDE,
    orderBy: [{ serviceTime: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
  })

  // ── 2. Table assignments via the CalendarEvent → FloorPlanSetup chain ──
  const tablesByEvent = await loadTablesByEvent(rows)

  // ── 3. Inventory categories per menu item, in ONE query ──
  const categoryByMenuItem = await loadCategoryPairs(rows)

  // #320: charge/display the receiving venue's override for shared products.
  const overrides = await orderPriceOverrides(venueId, rows)
  const orders = projectOrders(rows, tablesByEvent, categoryByMenuItem, overrides)

  /*
   * Orders that arrived without a usable service date would otherwise be
   * invisible on a date-driven page. Surface the count so the operator can act
   * on it (usually a WooCommerce field-mapping problem) instead of silently
   * losing work.
   */
  const undatedCount = await countUndated(venueId)

  return NextResponse.json({
    date: dateStr,
    endDate: endDate ? endDateStr : null,
    orders,
    categoryByMenuItem,
    undatedCount,
  })
}

// ── Shared projections ─────────────────────────────────────────────────

const ORDER_INCLUDE = {
  menu: { select: { name: true } },
  service: { select: { name: true } },
  // A linked reservation is the authoritative seating — its tables win over
  // any layout auto-generated for the order itself. The full booking is
  // exposed so the order detail popout can edit or create one in place.
  booking: {
    select: {
      id: true,
      date: true,
      startTime: true,
      endTime: true,
      partySize: true,
      contactName: true,
      tables: { select: { setupItem: { select: { assignedNumber: true } } } },
    },
  },
  items: {
    include: {
      menuItem: {
        select: {
          id: true,
          name: true,
          price: true,
          dietaryInfo: true,
          recipeId: true,
          optionGroups: optionGroupInclude,
        },
      },
    },
  },
} as const

/** The fields projectOrders reads off a WooOrder row. */
type OrderRow = {
  id: string
  wooOrderId: string | null
  orderNumber: string | null
  source: string
  customerName: string | null
  customerPhone: string | null
  customerEmail: string | null
  customerId: string | null
  serviceDate: Date | null
  serviceTime: string | null
  syncedAt: Date | null
  partySize: number | null
  fulfillmentType: string
  opStatus: string
  status: string
  paymentStatus: string
  paymentMethod: string | null
  totalAmount: number | null
  allergenNote: string | null
  notes: string | null
  bookTable: boolean
  bookingId: string | null
  calendarEventId: string | null
  menu: { name: string } | null
  service: { name: string } | null
  booking: {
    id: string
    date: Date
    startTime: string
    endTime: string
    partySize: number
    contactName: string
    tables: { setupItem: { assignedNumber: string | null } | null }[]
  } | null
  items: {
    id: string
    qty: number
    unitPrice: number | null
    productName: string | null
    options: unknown
    customerNote: string | null
    allergenNote: string | null
    kitchenStatus: string
    menuItem: {
      id: string
      name: string
      price: number
      dietaryInfo: string | null
      recipeId: string | null
      optionGroups?: unknown
    } | null
  }[]
}

function projectOrders(
  rows: OrderRow[],
  tablesByEvent: Map<string, string[]>,
  categoryByMenuItem: [string, string[]][],
  priceOverrides: Map<string, number | null> = new Map(),
): OrderView[] {
  const orders: OrderView[] = rows.map((o) => {
    const items: OrderLineView[] = o.items.map((i) => ({
      id: i.id,
      menuItemId: i.menuItem?.id ?? null,
      name: i.menuItem?.name ?? i.productName ?? 'UNKNOWN',
      qty: i.qty,
      unitPrice: i.unitPrice,
      menuItemPrice: i.menuItem
        ? effectiveMenuPrice(i.menuItem.price, priceOverrides.get(i.menuItem.id) ?? null)
        : null,
      dietaryInfo: i.menuItem?.dietaryInfo ?? null,
      customerNote: i.customerNote,
      allergenNote: i.allergenNote,
      kitchenStatus: i.kitchenStatus,
      options: normaliseOrderOptions(i.options),
      optionGroups: normaliseOptionGroups(i.menuItem?.optionGroups),
    }))

    return {
      id: o.id,
      ref: o.wooOrderId ? `#${o.wooOrderId}` : o.orderNumber ?? o.id.slice(0, 8).toUpperCase(),
      source: o.source,
      customerName: o.customerName,
      customerPhone: o.customerPhone,
      customerEmail: o.customerEmail,
      customerId: o.customerId ?? null,
      serviceDate: o.serviceDate ? o.serviceDate.toISOString().slice(0, 10) : null,
      serviceTime: o.serviceTime,
      syncedAt: o.syncedAt ? o.syncedAt.toISOString() : null,
      partySize: o.partySize,
      fulfillmentType: o.fulfillmentType,
      opStatus: o.opStatus,
      status: o.status,
      paymentStatus: o.paymentStatus,
      paymentMethod: o.paymentMethod,
      totalAmount: o.totalAmount,
      allergenNote: o.allergenNote,
      notes: o.notes,
      menuName: o.menu?.name ?? null,
      serviceName: o.service?.name ?? null,
      bookTable: o.bookTable,
      bookingId: o.bookingId,
      tables: bookingTables(o) ?? (o.calendarEventId ? tablesByEvent.get(o.calendarEventId) ?? [] : []),
      booking: o.booking
        ? {
            id: o.booking.id,
            date: o.booking.date.toISOString().slice(0, 10),
            startTime: o.booking.startTime,
            endTime: o.booking.endTime,
            partySize: o.booking.partySize,
            contactName: o.booking.contactName,
            tables: o.booking.tables
              .map((t) => t.setupItem?.assignedNumber)
              .filter((n): n is string => !!n),
          }
        : null,
      items,
    }
  })

  return orders
}

/** The receiving venue's product overrides for every product on these orders. */
async function orderPriceOverrides(
  venueId: string,
  rows: OrderRow[],
): Promise<Map<string, number | null>> {
  const ids = [
    ...new Set(
      rows.flatMap((o) => o.items.map((i) => i.menuItem?.id).filter((id): id is string => !!id)),
    ),
  ]
  return priceOverridesForVenue(venueId, ids)
}

async function loadTablesByEvent(rows: OrderRow[]): Promise<Map<string, string[]>> {
  const eventIds = [...new Set(rows.map((o) => o.calendarEventId).filter(Boolean))] as string[]
  const setups = eventIds.length
    ? await prisma.floorPlanSetup.findMany({
        where: { calendarEventId: { in: eventIds }, deletedAt: null },
        select: {
          calendarEventId: true,
          items: {
            where: { deletedAt: null, assignedNumber: { not: null } },
            select: { assignedNumber: true },
            orderBy: { assignedNumber: 'asc' },
          },
        },
      })
    : []

  const tablesByEvent = new Map<string, string[]>()
  for (const s of setups) {
    if (!s.calendarEventId) continue
    const list = tablesByEvent.get(s.calendarEventId) ?? []
    for (const i of s.items) if (i.assignedNumber) list.push(i.assignedNumber)
    tablesByEvent.set(s.calendarEventId, list)
  }
  return tablesByEvent
}

/** Recipe → inventory-category names per menu item, in one query. */
async function loadCategoryPairs(rows: OrderRow[]): Promise<[string, string[]][]> {
  const recipeIds = [
    ...new Set(rows.flatMap((o) => o.items.map((i) => i.menuItem?.recipeId).filter(Boolean))),
  ] as string[]

  const recipes = recipeIds.length
    ? await prisma.recipe.findMany({
        where: { id: { in: recipeIds } },
        select: {
          id: true,
          lineItems: {
            select: { inventoryItem: { select: { category: { select: { name: true } } } } },
          },
        },
      })
    : []

  const categoriesByRecipe = new Map<string, string[]>()
  for (const r of recipes) {
    const names = new Set<string>()
    for (const li of r.lineItems) {
      const name = li.inventoryItem?.category?.name
      if (name) names.add(name)
    }
    categoriesByRecipe.set(r.id, [...names])
  }

  const categoryByMenuItem: [string, string[]][] = []
  const seenMenuItems = new Set<string>()
  for (const o of rows) {
    for (const i of o.items) {
      const mi = i.menuItem
      if (!mi || seenMenuItems.has(mi.id)) continue
      seenMenuItems.add(mi.id)
      categoryByMenuItem.push([mi.id, mi.recipeId ? categoriesByRecipe.get(mi.recipeId) ?? [] : []])
    }
  }
  return categoryByMenuItem
}

async function countUndated(venueId: string): Promise<number> {
  return prisma.wooOrder.count({
    where: { venueId, serviceDate: null, deletedAt: null, status: { not: 'CANCELLED' } },
  })
}

// ── Manual order creation ──────────────────────────────────────────────

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.create')
  if (denied) return denied

  const body = await req.json()
  const scoped = requireScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : null,
  )
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'orders.orders.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!body.serviceDate || !/^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)) {
    return NextResponse.json({ error: 'serviceDate (YYYY-MM-DD) is required' }, { status: 400 })
  }

  const lines: {
    menuItemId: string
    qty: number
    unitPrice?: number
    customerNote?: string
    allergenNote?: string
    options?: unknown
  }[] = Array.isArray(body.items)
    ? body.items.filter((l: { menuItemId?: string }) => l?.menuItemId)
    : []

  const partySize = body.partySize == null || body.partySize === '' ? null : Number(body.partySize)

  // Menu rules are enforced here as well as in the browser — the client-side
  // check is for feedback, this one is the one that actually holds.
  if (body.menuId) {
    const menu = await prisma.menu.findFirst({
      where: { id: body.menuId, venueId, deletedAt: null },
      include: {
        items: { where: { menuItemId: { not: null } }, include: { menuItem: { select: { name: true } } } },
        servingWindows: { orderBy: [{ dayOfWeek: 'asc' }, { fromTime: 'asc' }] },
      },
    })
    if (!menu) return NextResponse.json({ error: 'Menu not found' }, { status: 404 })

    const violations: Violation[] = validateOrderAgainstMenu(
      { name: menu.name, minPax: menu.minPax, maxPax: menu.maxPax },
      menu.items
        .filter((i) => i.menuItemId && i.menuItem)
        .map((i) => ({
          menuItemId: i.menuItemId as string,
          name: i.menuItem!.name,
          minQty: i.minQty,
          maxQty: i.maxQty,
        })),
      lines.map((l) => ({ menuItemId: l.menuItemId, qty: Number(l.qty) || 0 })),
      partySize,
    )
    const servingViolation = menuServingViolation(
      menu.name,
      menu.servingWindows ?? [],
      dayOfWeekForDate(body.serviceDate),
      body.serviceTime || null,
    )
    if (servingViolation) violations.push(servingViolation)

    if (violations.length > 0) {
      return NextResponse.json(
        { error: 'Order breaks the menu rules', violations },
        { status: 422 },
      )
    }
  }

  // Product options are re-validated against the product's LIVE groups — the
  // client-side picker is only feedback. The live upcharges are folded into the
  // stored line price; the incoming `unitPrice` is the base product price.
  const optionCheck = await loadOptionGroupsForItems(lines.map((l) => l.menuItemId), venueId)
  const optionViolations: (OptionViolation & { lineIndex: number })[] = []
  const resolvedOptions: OrderLineOption[][] = []
  const finalUnitPrices: (number | null)[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (optionCheck.missingItemIds.includes(line.menuItemId)) {
      optionViolations.push({ lineIndex: i, message: `LINE ${i + 1} — PRODUCT NOT FOUND IN THIS VENUE` })
      resolvedOptions.push([])
      finalUnitPrices.push(null)
      continue
    }

    const groups = optionCheck.groupsByItem.get(line.menuItemId) ?? []
    const result = validateOptionSelection(groups, line.options)
    for (const violation of result.violations) {
      optionViolations.push({ ...violation, lineIndex: i })
    }

    const base = line.unitPrice == null ? null : Number(line.unitPrice)
    const delta = optionPriceDelta(result.resolved)
    const productPrice = optionCheck.priceByItem.get(line.menuItemId) ?? 0
    resolvedOptions.push(result.resolved)
    finalUnitPrices.push(
      base == null
        // No base price supplied: fall back to the product's list price so an
        // upcharge on a zero-priced line is never stored as just the delta.
        ? result.resolved.length > 0
          ? Math.round((productPrice + delta) * 100) / 100
          : null
        : Math.round((base + delta) * 100) / 100,
    )
  }

  if (optionViolations.length > 0) {
    return NextResponse.json(
      { error: 'Invalid product options', violations: optionViolations },
      { status: 422 },
    )
  }

  const customerId = await resolveCustomer(prisma, venueId, {
    name: body.customerName,
    email: body.customerEmail,
    phone: body.customerPhone,
  })

  const orderNumber = await nextOrderNumber(venueId)

  const totalAmount = lines.reduce(
    (sum, l, i) => sum + (finalUnitPrices[i] ?? 0) * (Number(l.qty) || 0),
    0,
  )

  const order = await prisma.wooOrder.create({
    data: {
      venueId,
      source: body.source === 'PHONE' ? 'PHONE' : 'MANUAL',
      orderNumber,
      customerId,
      menuId: body.menuId || null,
      customerName: body.customerName ? String(body.customerName).toUpperCase().trim() : null,
      customerEmail: body.customerEmail || null,
      customerPhone: body.customerPhone || null,
      partySize,
      serviceDate: new Date(`${body.serviceDate}T00:00:00.000Z`),
      serviceTime: body.serviceTime || null,
      fulfillmentType: body.fulfillmentType || 'DINE_IN',
      status: 'PENDING',
      opStatus: body.opStatus || 'NEW',
      paymentStatus: body.paymentStatus || 'UNPAID',
      paymentMethod: body.paymentMethod || null,
      totalAmount,
      notes: body.notes || null,
      allergenNote: body.allergenNote || null,
      items: {
        create: lines.map((l, i) => ({
          menuItemId: l.menuItemId,
          qty: Number(l.qty) || 1,
          unitPrice: finalUnitPrices[i],
          options: resolvedOptions[i].length
            ? (resolvedOptions[i] as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
          customerNote: l.customerNote || null,
          allergenNote: l.allergenNote || null,
        })),
      },
    },
  })

  // Best-effort — an unlinked order is a minor inconvenience, a failed save is not.
  try {
    await autoLinkBooking(prisma, order.id, venueId, order.serviceDate, {
      customerId,
      customerPhone: order.customerPhone,
      customerEmail: order.customerEmail,
      serviceTime: order.serviceTime,
    })
  } catch (e) {
    console.error('Booking auto-link failed (non-blocking):', e)
  }

  return NextResponse.json(order, { status: 201 })
}

/** Tables from a linked reservation, or null when there is no usable link. */
function bookingTables(order: {
  booking?: { tables: { setupItem: { assignedNumber: string | null } | null }[] } | null
}): string[] | null {
  if (!order.booking) return null
  const nums = order.booking.tables
    .map((t) => t.setupItem?.assignedNumber)
    .filter((n): n is string => !!n)
  return nums.length > 0 ? nums : null
}

/*
 * Sequential local reference (M-0001). Scoped per venue and derived from the
 * highest existing number so it survives deletions.
 */
async function nextOrderNumber(venueId: string): Promise<string> {
  const last = await prisma.wooOrder.findFirst({
    where: { venueId, orderNumber: { startsWith: 'M-' } },
    orderBy: { orderNumber: 'desc' },
    select: { orderNumber: true },
  })

  const n = last?.orderNumber ? parseInt(last.orderNumber.slice(2), 10) : 0
  return `M-${String((isNaN(n) ? 0 : n) + 1).padStart(4, '0')}`
}
