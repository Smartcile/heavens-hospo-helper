import { NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { getTodayDate } from '@/lib/utils'
import { KITCHEN_STATUSES, kitchenCounts } from '@/lib/kitchen-status'

/**
 * Worker kitchen pass (#120). Returns today's order lines grouped by table.
 *
 * The day is the VENUE-LOCAL calendar day (`serviceDate`, falling back to the
 * legacy `fulfillmentDate`), not the server's midnight: manual orders and BEO
 * pre-orders write `serviceDate` only, so the old server-local window hid every
 * order raised in the app.
 */

interface KitchenLine {
  id: string
  orderRef: string
  name: string
  dietaryInfo: string | null
  qty: number
  kitchenStatus: string
  kitchenStatusAt: string | null
  byName: string | null
}

export async function GET() {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.kitchen.view')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const venue = await prisma.venue.findUnique({
    where: { id: session.venueId },
    select: { timezone: true },
  })
  const today = getTodayDate(venue?.timezone)
  const tomorrow = new Date(today)
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1)

  const orders = await prisma.wooOrder.findMany({
    where: {
      venueId: session.venueId,
      deletedAt: null,
      status: { not: 'CANCELLED' },
      OR: [
        { serviceDate: today },
        // Legacy Woo orders only carry fulfillmentDate — keep them visible.
        { serviceDate: null, fulfillmentDate: { gte: today, lt: tomorrow } },
      ],
    },
    include: {
      booking: {
        select: {
          tables: {
            include: { setupItem: { select: { assignedNumber: true } } },
          },
        },
      },
      items: {
        include: {
          menuItem: { select: { id: true, name: true, dietaryInfo: true } },
        },
      },
    },
    orderBy: [{ serviceTime: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
  })

  const eventIds = [...new Set(orders.map((o) => o.calendarEventId).filter(Boolean))] as string[]
  const setups = eventIds.length > 0
    ? await prisma.floorPlanSetup.findMany({
        where: { calendarEventId: { in: eventIds }, deletedAt: null },
        include: {
          items: {
            where: { deletedAt: null },
            include: { tableProfile: { select: { capacity: true } } },
            orderBy: { assignedNumber: 'asc' },
          },
        },
      })
    : []

  const setupsByEvent = new Map<string, (typeof setups)>()
  for (const s of setups) {
    if (!s.calendarEventId) continue
    const arr = setupsByEvent.get(s.calendarEventId) ?? []
    arr.push(s)
    setupsByEvent.set(s.calendarEventId, arr)
  }

  // Who tapped the status — plain Staff ids, resolved in one query.
  const statusById = [
    ...new Set(orders.flatMap((o) => o.items.map((i) => i.kitchenStatusById)).filter(Boolean)),
  ] as string[]
  const staff = statusById.length > 0
    ? await prisma.staff.findMany({
        where: { id: { in: statusById } },
        select: { id: true, firstName: true, lastName: true },
      })
    : []
  const nameById = new Map(staff.map((s) => [s.id, `${s.firstName} ${s.lastName}`.trim()]))

  const tableItems: Record<string, { tableNumber: string; items: KitchenLine[] }> = {}
  const unassignedItems: KitchenLine[] = []

  for (const order of orders) {
    const tables: string[] = []

    // A linked reservation is the authoritative seating — its tables win
    // over any layout auto-generated for the order itself.
    if (order.booking) {
      for (const t of order.booking.tables) {
        if (t.setupItem.assignedNumber) tables.push(t.setupItem.assignedNumber)
      }
    }

    if (order.calendarEventId && tables.length === 0) {
      const eventSetups = setupsByEvent.get(order.calendarEventId) ?? []
      for (const setup of eventSetups) {
        for (const si of setup.items) {
          if (si.assignedNumber) tables.push(si.assignedNumber)
        }
      }
    }

    for (const item of order.items) {
      const entry: KitchenLine = {
        id: item.id,
        // Manual orders carry no wooOrderId — fall back to the local reference.
        orderRef: order.wooOrderId ?? order.orderNumber ?? order.id,
        name: item.menuItem?.name ?? 'UNKNOWN',
        dietaryInfo: item.menuItem?.dietaryInfo ?? null,
        qty: item.qty,
        kitchenStatus: item.kitchenStatus,
        kitchenStatusAt: item.kitchenStatusAt?.toISOString() ?? null,
        byName: item.kitchenStatusById ? nameById.get(item.kitchenStatusById) ?? null : null,
      }

      if (tables.length > 0) {
        for (const t of tables) {
          if (!tableItems[t]) {
            tableItems[t] = { tableNumber: t, items: [] }
          }
          tableItems[t].items.push(entry)
        }
      } else {
        unassignedItems.push(entry)
      }
    }
  }

  // PREP TOTALS is the day-wide prep sheet — deliberately unchanged by status.
  const itemTotals: Record<string, { name: string; qty: number; dietaryInfo: string | null }> = {}
  for (const order of orders) {
    for (const item of order.items) {
      const name = item.menuItem?.name ?? 'UNKNOWN'
      if (!itemTotals[name]) {
        itemTotals[name] = { name, qty: 0, dietaryInfo: item.menuItem?.dietaryInfo ?? null }
      }
      itemTotals[name].qty += item.qty
    }
  }

  // Counts come from the order lines, not the per-table projection, so a line
  // repeated across tables is only counted once (kitchenCounts also dedupes).
  const allLines = orders.flatMap((o) =>
    o.items.map((i) => ({ id: i.id, qty: i.qty, kitchenStatus: i.kitchenStatus as string })),
  )

  return NextResponse.json({
    tables: Object.values(tableItems),
    unassigned: unassignedItems,
    itemTotals: Object.values(itemTotals).sort((a, b) => b.qty - a.qty),
    counts: kitchenCounts(allLines),
    kitchenStatuses: KITCHEN_STATUSES,
  })
}
