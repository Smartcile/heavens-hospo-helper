import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, Prisma } from '@hospo-ops/db'
import { resolveCustomer } from '@/lib/customer-match'
import { logOrderEvent } from '@/lib/gift-card-history'
import type { OrderStatus, OrderOpStatus, PaymentStatus, FulfillmentType } from '@prisma/client'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import {
  optionPriceDelta,
  validateOptionSelection,
  type OptionViolation,
  type OrderLineOption,
} from '@/lib/order-options'
import { loadOptionGroupsForItems } from '@/lib/order-options.server'
import { menuServingViolation } from '@/lib/menu-availability'
import { dayOfWeekForDate } from '@/lib/service-schedule'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

const VALID_STATUSES: OrderStatus[] = ['PENDING', 'PROCESSING', 'COMPLETED', 'CANCELLED']
const VALID_OP_STATUSES: OrderOpStatus[] = [
  'NEW', 'CONFIRMED', 'IN_PREP', 'READY', 'ARRIVED',
  'OUT_FOR_DELIVERY', 'HANDED_OVER', 'FINALISED', 'CANCELLED',
]
const VALID_PAYMENT_STATUSES: PaymentStatus[] = ['UNPAID', 'PARTIAL', 'PAID', 'REFUNDED']
const VALID_FULFILLMENT: FulfillmentType[] = ['DINE_IN', 'PICKUP', 'DELIVERY']

/*
 * Timestamps that should be stamped automatically when an order reaches a
 * state, so nobody has to remember to fill them in. Only set on first arrival —
 * moving backwards and forwards through the list must not rewrite history.
 */
const OP_STATUS_STAMPS: Partial<Record<OrderOpStatus, 'arrivedAt' | 'deliveredAt' | 'finalisedAt'>> = {
  ARRIVED: 'arrivedAt',
  HANDED_OVER: 'deliveredAt',
  FINALISED: 'finalisedAt',
}

async function loadScoped(id: string, session: { user: { id: string; venueId: string } }, key: string) {
  const order = await prisma.wooOrder.findFirst({
    where: { id, deletedAt: null },
  })
  if (!order) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  if (!sessionCanAccessVenue(session, order.venueId)) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  if (!(await staffHasPermission(session.user.id, order.venueId, key))) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { order }
}

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.status')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'orders.orders.status')
  if (scoped.error) return scoped.error
  const order = scoped.order!

  const body = await req.json()
  const data: Record<string, unknown> = {}

  if (body.status !== undefined) {
    if (!VALID_STATUSES.includes(body.status)) {
      return NextResponse.json({ error: `status must be one of ${VALID_STATUSES.join(', ')}` }, { status: 400 })
    }
    data.status = body.status
  }

  if (body.opStatus !== undefined) {
    if (!VALID_OP_STATUSES.includes(body.opStatus)) {
      return NextResponse.json({ error: `opStatus must be one of ${VALID_OP_STATUSES.join(', ')}` }, { status: 400 })
    }
    data.opStatus = body.opStatus

    const stampField = OP_STATUS_STAMPS[body.opStatus as OrderOpStatus]
    if (stampField && !order[stampField]) {
      data[stampField] = new Date()
    }
  }

  if (body.paymentStatus !== undefined) {
    if (!VALID_PAYMENT_STATUSES.includes(body.paymentStatus)) {
      return NextResponse.json({ error: `paymentStatus must be one of ${VALID_PAYMENT_STATUSES.join(', ')}` }, { status: 400 })
    }
    data.paymentStatus = body.paymentStatus
    if (body.paymentStatus === 'PAID' && !order.paidAt) data.paidAt = new Date()
  }

  if (body.fulfillmentType !== undefined) {
    if (!VALID_FULFILLMENT.includes(body.fulfillmentType)) {
      return NextResponse.json({ error: `fulfillmentType must be one of ${VALID_FULFILLMENT.join(', ')}` }, { status: 400 })
    }
    data.fulfillmentType = body.fulfillmentType
  }

  if (body.paymentMethod !== undefined) data.paymentMethod = body.paymentMethod || null
  if (body.serviceTime !== undefined) data.serviceTime = body.serviceTime || null
  if (body.partySize !== undefined) {
    data.partySize = body.partySize === '' || body.partySize == null ? null : Number(body.partySize)
  }
  if (body.notes !== undefined) data.notes = body.notes || null
  if (body.allergenNote !== undefined) data.allergenNote = body.allergenNote || null

  if (body.serviceDate !== undefined) {
    if (body.serviceDate && !/^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)) {
      return NextResponse.json({ error: 'serviceDate must be YYYY-MM-DD' }, { status: 400 })
    }
    data.serviceDate = body.serviceDate ? new Date(`${body.serviceDate}T00:00:00.000Z`) : null
  }

  // Menu serving hours apply to a reschedule/retime edit too (#470 D3) — the
  // same rule as POST /api/admin/orders. A cleared date (null) or an order
  // without a menu is skipped.
  if ((body.serviceDate !== undefined || body.serviceTime !== undefined) && order.menuId) {
    const clearedDate = body.serviceDate !== undefined && !body.serviceDate
    const effectiveDateKey =
      body.serviceDate !== undefined
        ? String(body.serviceDate)
        : order.serviceDate
          ? order.serviceDate.toISOString().slice(0, 10)
          : null
    const effectiveTime =
      body.serviceTime !== undefined
        ? body.serviceTime
          ? String(body.serviceTime)
          : null
        : order.serviceTime ?? null
    if (!clearedDate && effectiveDateKey) {
      const menu = await prisma.menu.findFirst({
        where: { id: order.menuId, venueId: order.venueId, deletedAt: null },
        include: { servingWindows: { orderBy: [{ dayOfWeek: 'asc' }, { fromTime: 'asc' }] } },
      })
      if (menu) {
        const violation = menuServingViolation(
          menu.name,
          menu.servingWindows ?? [],
          dayOfWeekForDate(effectiveDateKey),
          effectiveTime,
        )
        if (violation) {
          return NextResponse.json(
            { error: 'Order breaks the menu rules', violations: [violation] },
            { status: 422 },
          )
        }
      }
    }
  }

  // Contact edits re-run dedupe so a corrected phone number links the order to
  // the right person rather than stranding it.
  if (body.customerName !== undefined || body.customerEmail !== undefined || body.customerPhone !== undefined) {
    const name = body.customerName !== undefined ? body.customerName : order.customerName
    const email = body.customerEmail !== undefined ? body.customerEmail : order.customerEmail
    const phone = body.customerPhone !== undefined ? body.customerPhone : order.customerPhone

    data.customerName = name ? String(name).toUpperCase().trim() : null
    data.customerEmail = email || null
    data.customerPhone = phone || null
    data.customerId = await resolveCustomer(prisma, order.venueId, { name, email, phone })
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: 'No supported fields to update' }, { status: 400 })
  }

  const updated = await prisma.wooOrder.update({ where: { id: params.id }, data })

  // App-side actions on the order go into the order's own history feed (shown
  // in the gift card popup as ORDER · APP) — the store's activity stays in
  // SyncLog. Best-effort; never blocks the update.
  const transitions: string[] = []
  if (data.opStatus !== undefined && data.opStatus !== order.opStatus) {
    transitions.push(`OPERATIONAL ${order.opStatus} → ${String(data.opStatus)}`)
  }
  if (data.status !== undefined && data.status !== order.status) {
    transitions.push(`STORE ${order.status} → ${String(data.status)}`)
  }
  if (data.paymentStatus !== undefined && data.paymentStatus !== order.paymentStatus) {
    transitions.push(`PAYMENT ${order.paymentStatus} → ${String(data.paymentStatus)}`)
  }
  if (data.serviceDate !== undefined || data.serviceTime !== undefined || data.fulfillmentType !== undefined) {
    transitions.push('SERVICE DATE/TIME/FULFILLMENT UPDATED')
  }
  if (data.customerName !== undefined || data.customerEmail !== undefined || data.customerPhone !== undefined) {
    transitions.push('CUSTOMER CONTACT UPDATED')
  }
  if (transitions.length > 0) {
    await logOrderEvent(params.id, 'STATUS', transitions.join(' · ')).catch(() => {})
  }

  return NextResponse.json(updated)
}

/** Replace the line items of an order. */
export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.preorder')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'orders.orders.preorder')
  if (scoped.error) return scoped.error

  const body = await req.json()
  if (!Array.isArray(body.items)) {
    return NextResponse.json({ error: 'items array is required' }, { status: 400 })
  }

  const lines = body.items.filter((l: { menuItemId?: string }) => l?.menuItemId) as {
    id?: string
    menuItemId: string
    qty?: number
    unitPrice?: number | string | null
    customerNote?: string | null
    allergenNote?: string | null
    options?: unknown
  }[]

  // A line that supplies `options` is validated against the live product
  // groups and re-priced (the submitted `unitPrice` is the base price). A line
  // that omits `options` keeps its stored snapshot and final price untouched —
  // so editing one line never rewrites an untouched legacy line.
  const existingItems = await prisma.wooOrderItem.findMany({
    where: { orderId: params.id },
    select: { id: true, options: true, unitPrice: true },
  })

  const optionCheck = await loadOptionGroupsForItems(
    lines.filter((l) => l.options !== undefined).map((l) => l.menuItemId),
    scoped.order!.venueId,
  )
  const optionViolations: (OptionViolation & { lineIndex: number })[] = []
  const resolvedOptions: (OrderLineOption[] | null)[] = []
  const finalUnitPrices: (number | null)[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]

    const base = line.unitPrice == null || line.unitPrice === '' ? null : Number(line.unitPrice)

    // `options` omitted → preserve the stored choice + final price.
    if (line.options === undefined) {
      const existing = line.id ? existingItems.find((e) => e.id === line.id) : undefined
      resolvedOptions.push(null)
      finalUnitPrices.push(existing ? existing.unitPrice : base)
      continue
    }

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

  await prisma.$transaction(async (tx) => {
    const existing = await tx.wooOrderItem.findMany({
      where: { orderId: params.id },
      select: { id: true },
    })
    const keep = new Set<string>()

    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      const options = resolvedOptions[i]
      const payload = {
        qty: Number(l.qty) || 1,
        unitPrice: finalUnitPrices[i],
        // `null` means "leave the stored snapshot alone".
        ...(options === null
          ? {}
          : {
              options: options.length
                ? (options as unknown as Prisma.InputJsonValue)
                : Prisma.DbNull,
            }),
        customerNote: l.customerNote || null,
        allergenNote: l.allergenNote || null,
      }

      if (l.id && existing.some((e) => e.id === l.id)) {
        await tx.wooOrderItem.update({ where: { id: l.id }, data: payload })
        keep.add(l.id)
      } else {
        const created = await tx.wooOrderItem.create({
          data: {
            orderId: params.id,
            menuItemId: l.menuItemId,
            ...payload,
            ...(options === null ? { options: Prisma.DbNull } : {}),
          },
        })
        keep.add(created.id)
      }
    }

    const remove = existing.filter((e) => !keep.has(e.id)).map((e) => e.id)
    if (remove.length > 0) await tx.wooOrderItem.deleteMany({ where: { id: { in: remove } } })

    const total = finalUnitPrices.reduce(
      (sum: number, price, i) => sum + (price ?? 0) * (Number(lines[i].qty) || 0),
      0,
    )
    await tx.wooOrder.update({ where: { id: params.id }, data: { totalAmount: total } })
  })

  const updated = await prisma.wooOrder.findUnique({
    where: { id: params.id },
    include: { items: { include: { menuItem: { select: { id: true, name: true } } } } },
  })

  // App-side edit on the order (shown in the gift card popup's ORDER · APP feed).
  await logOrderEvent(params.id, 'DETAILS_UPDATED', `LINE ITEMS REPLACED — ${lines.length} LINE(S), NEW TOTAL $${(updated?.totalAmount ?? 0).toFixed(2)}`).catch(() => {})

  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'orders.orders.delete')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'orders.orders.delete')
  if (scoped.error) return scoped.error

  await prisma.wooOrder.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })

  return NextResponse.json({ ok: true })
}
