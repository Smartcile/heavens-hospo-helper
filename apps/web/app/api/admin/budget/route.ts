import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { monthDays, formatDateKey } from '@/lib/calendar'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { areaScopeWhereForVenue } from '@/lib/venue-sharing.server'
import { summariseBudgetEvents } from '@/lib/budget-events'
import { isVenueLocked, sessionCanAccessVenue } from '@/lib/venue-scope'
import { loadClosedDateKeys, loadVenueClosedDays } from '@/lib/closed-days.server'

function flattenAllocations(period: {
  categories: { id: string; name: string; allocations: { budgetDayId: string; amount: number; note: string | null; day: { date: Date } }[] }[]
}) {
  const allocations: { budgetDayId: string; budgetCategoryId: string; amount: number; note: string | null; day: { date: Date }; category: { id: string; name: string } }[] = []
  for (const cat of period.categories) {
    for (const a of cat.allocations) {
      allocations.push({
        budgetDayId: a.budgetDayId,
        budgetCategoryId: cat.id,
        amount: a.amount,
        note: a.note,
        day: a.day,
        category: { id: cat.id, name: cat.name },
      })
    }
  }
  allocations.sort((a, b) => {
    const da = new Date(a.day.date).getTime()
    const db = new Date(b.day.date).getTime()
    if (da !== db) return da - db
    return a.category.name.localeCompare(b.category.name)
  })
  return { ...period, allocations }
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.budget.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const now = new Date()
  const year = Number(searchParams.get('year') ?? now.getUTCFullYear())
  const month = Number(searchParams.get('month') ?? now.getUTCMonth() + 1)
  const venueId = searchParams.get('venueId')
  const listMonths = searchParams.get('listMonths') === '1'
  let venueScope: string | undefined
  if (isVenueLocked(session)) {
    venueScope = session.user.venueId
  } else if (venueId) {
    if (!sessionCanAccessVenue(session, venueId)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (!(await staffHasPermission(session.user.id, venueId, 'performance.budget.view'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    venueScope = venueId
  }

  if (!venueScope) {
    return listMonths
      ? NextResponse.json({ months: [] })
      : NextResponse.json({ period: null, closedDays: [] })
  }

  if (listMonths) {
    const months = await prisma.budgetPeriod.findMany({
      where: { venueId: venueScope, year, deletedAt: null },
      select: { month: true },
    })
    return NextResponse.json({ months: months.map((m) => m.month) })
  }

  // Derived, read-only event view (#295): per-day counts by room and month
  // totals so budget planning can see how busy each day is. No writes.
  const monthStart = new Date(Date.UTC(year, month - 1, 1))
  const nextMonthStart = new Date(Date.UTC(year, month, 1))
  const monthEnd = new Date(nextMonthStart.getTime() - 86_400_000)
  const startKey = formatDateKey(monthStart)
  const endKey = formatDateKey(monthEnd)
  const areaScope = await areaScopeWhereForVenue(venueScope)
  const [period, eventRows, areaRows, closedDays] = await Promise.all([
    prisma.budgetPeriod.findFirst({
      where: { venueId: venueScope, year, month, deletedAt: null },
      include: {
        categories: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
          include: {
            allocations: {
              include: { day: { select: { date: true } } },
            },
          },
        },
        days: { orderBy: { date: 'asc' } },
      },
    }),
    prisma.calendarEvent.findMany({
      where: {
        deletedAt: null,
        startsAt: { lt: nextMonthStart },
        AND: [
          {
            OR: [
              { endsAt: null, startsAt: { gte: monthStart } },
              { endsAt: { gte: monthStart } },
            ],
          },
          // Own events + events in a shared room, so the budget matches the
          // calendar/roster (#322).
          { OR: [{ venueId: venueScope }, { area: { deletedAt: null, ...areaScope } }] },
        ],
      },
      select: {
        id: true, title: true, areaId: true, location: true, floorPlanSlug: true,
        startsAt: true, endsAt: true, allDay: true, pax: true,
      },
    }),
    prisma.area.findMany({
      where: { deletedAt: null, ...areaScope },
      select: { id: true, name: true, colour: true, floorPlan: { select: { slug: true } } },
    }),
    loadVenueClosedDays(venueScope, monthStart, monthEnd),
  ])
  const events = summariseBudgetEvents(
    eventRows,
    areaRows.map((a) => ({
      id: a.id,
      name: a.name,
      colour: a.colour,
      floorPlanSlug: a.floorPlan?.slug ?? null,
    })),
    startKey,
    endKey,
  )

  if (!period) {
    const prev = await prisma.budgetPeriod.findFirst({
      where: {
        venueId: venueScope,
        deletedAt: null,
        categories: { some: { deletedAt: null, name: { not: 'REVENUE' } } },
      },
      orderBy: [{ year: 'desc' }, { month: 'desc' }],
      include: { categories: { where: { deletedAt: null, name: { not: 'REVENUE' } } } },
    })
    return NextResponse.json({
      period: null,
      events,
      closedDays,
      defaults: prev ? {
        categories: prev.categories.map((c) => ({
          id: c.id, name: c.name, departmentId: c.departmentId, percentage: c.percentage,
        })),
      } : null,
    })
  }

  return NextResponse.json({ period: flattenAllocations(period), events, closedDays })
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.budget.edit')
  if (denied) return denied

  const body = await req.json()
  const { venueId, year, month, totalBudget } = body as {
    venueId?: string
    year: number
    month: number
    totalBudget: number
  }
  const venueScope = isVenueLocked(session) ? session.user.venueId : venueId
  if (!venueScope || !year || !month) {
    return NextResponse.json({ error: 'venue, year and month are required' }, { status: 400 })
  }
  if (!sessionCanAccessVenue(session, venueScope)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueScope, 'performance.budget.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const period = await prisma.budgetPeriod.upsert({
    where: { venueId_year_month: { venueId: venueScope, year, month } },
    update: { totalBudget: Number(totalBudget) || 0, deletedAt: null },
    create: {
      venueId: venueScope,
      year,
      month,
      totalBudget: Number(totalBudget) || 0,
    },
  })

  const { days } = monthDays(year, month)
  // Seed new budget days from live budget-affecting closures (#706).
  const closedBudgetKeys = await loadClosedDateKeys(
    venueScope,
    days[0],
    days[days.length - 1],
    'budget',
  )
  await prisma.budgetDay.createMany({
    data: days.map((d) => ({
      budgetPeriodId: period.id,
      date: d,
      isWorkingDay: !closedBudgetKeys.has(formatDateKey(d)),
    })),
    skipDuplicates: true,
  })

  const full = await prisma.budgetPeriod.findFirst({
    where: { id: period.id, deletedAt: null },
    include: {
      categories: {
        where: { deletedAt: null },
        orderBy: { createdAt: 'asc' },
        include: {
          allocations: {
            include: { day: { select: { date: true } } },
          },
        },
      },
      days: { orderBy: { date: 'asc' } },
    },
  })

  return NextResponse.json({ period: full ? flattenAllocations(full) : null }, { status: 201 })
}
