import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.view')
  if (denied) return denied
  if (!(await staffHasPermission(session.user.id, session.user.venueId, 'orders.orders.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const dateStr = req.nextUrl.searchParams.get('date')
  if (!dateStr) {
    return NextResponse.json({ error: 'date query parameter required (YYYY-MM-DD)' }, { status: 400 })
  }

  const dateStart = new Date(dateStr + 'T00:00:00.000Z')
  const dateEnd = new Date(dateStr + 'T23:59:59.999Z')

  if (isNaN(dateStart.getTime())) {
    return NextResponse.json({ error: 'invalid date format' }, { status: 400 })
  }

  const orders = await prisma.wooOrder.findMany({
    where: {
      venueId: session.user.venueId,
      fulfillmentDate: { gte: dateStart, lte: dateEnd },
      deletedAt: null,
    },
    include: {
      // A linked reservation is the authoritative seating — its tables win
      // over any layout auto-generated for the order itself.
      booking: {
        select: {
          tables: {
            include: {
              setupItem: {
                select: {
                  assignedNumber: true,
                  tableProfile: { select: { capacity: true } },
                  furnitureItem: { select: { defaultChairCount: true } },
                },
              },
            },
          },
        },
      },
      items: {
        include: {
          menuItem: { select: { id: true, name: true, price: true, dietaryInfo: true, recipeId: true } },
        },
      },
    },
    orderBy: { fulfillmentDate: 'asc' },
  })

  // Resolve table assignments via FloorPlanSetups linked by calendarEventId
  const eventIds = [...new Set(orders.map((o) => o.calendarEventId).filter(Boolean))] as string[]
  const setups = eventIds.length > 0
    ? await prisma.floorPlanSetup.findMany({
        where: { calendarEventId: { in: eventIds }, deletedAt: null },
        include: {
          items: {
            where: { deletedAt: null },
            include: { tableProfile: { select: { id: true, name: true, capacity: true } } },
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

  const result = []

  for (const order of orders) {
    const tables: { number: string; capacity: number }[] = []

    if (order.booking) {
      for (const t of order.booking.tables) {
        if (t.setupItem.assignedNumber) {
          tables.push({
            number: t.setupItem.assignedNumber,
            capacity: t.setupItem.tableProfile?.capacity ?? t.setupItem.furnitureItem?.defaultChairCount ?? 0,
          })
        }
      }
    }

    if (order.calendarEventId && tables.length === 0) {
      const eventSetups = setupsByEvent.get(order.calendarEventId) ?? []
      for (const setup of eventSetups) {
        for (const si of setup.items) {
          if (si.assignedNumber) {
            tables.push({ number: si.assignedNumber, capacity: si.tableProfile?.capacity ?? 0 })
          }
        }
      }
    }

    const lineItems = order.items.map((i) => ({
      id: i.id,
      menuItemName: i.menuItem?.name ?? 'UNKNOWN',
      menuItemId: i.menuItem?.id ?? null,
      dietaryInfo: i.menuItem?.dietaryInfo ?? null,
      recipeId: i.menuItem?.recipeId ?? null,
      kitchenStatus: i.kitchenStatus,
      qty: i.qty,
      unitPrice: i.unitPrice,
    }))

    result.push({
      id: order.id,
      wooOrderId: order.wooOrderId,
      customerName: order.customerName,
      partySize: order.partySize,
      status: order.status,
      totalAmount: order.totalAmount,
      tables,
      items: lineItems,
      calendarEventId: order.calendarEventId,
    })
  }

  const categoryTotals: Record<string, { total: number; items: { name: string; qty: number }[] }> = {}

  for (const order of orders) {
    for (const item of order.items) {
      if (!item.menuItem?.recipeId) continue

      const recipe = await prisma.recipe.findUnique({
        where: { id: item.menuItem.recipeId },
        include: {
          lineItems: {
            include: {
              inventoryItem: { include: { category: { select: { name: true } } } },
            },
          },
        },
      })

      if (!recipe) continue

      const categories = new Set<string>()
      for (const li of recipe.lineItems) {
        if (li.inventoryItem?.category?.name) {
          categories.add(li.inventoryItem.category.name)
        }
      }

      for (const cat of categories) {
        if (!categoryTotals[cat]) {
          categoryTotals[cat] = { total: 0, items: [] }
        }
        categoryTotals[cat].total += item.qty
        const existing = categoryTotals[cat].items.find((x) => x.name === item.menuItem!.name)
        if (existing) {
          existing.qty += item.qty
        } else {
          categoryTotals[cat].items.push({ name: item.menuItem!.name, qty: item.qty })
        }
      }
    }
  }

  return NextResponse.json({ orders: result, categoryTotals })
}
