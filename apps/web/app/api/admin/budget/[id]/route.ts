import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

interface Params {
  params: { id: string }
}

interface IncomingCategory {
  id?: string
  name: string
  departmentId?: string | null
  percentage: number
}

interface IncomingDay {
  id: string
  isWorkingDay: boolean
  label?: string | null
  pinnedAmount?: number | null
}

interface IncomingAllocation {
  budgetDayId: string
  budgetCategoryId: string
  amount: number
  note?: string | null
}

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

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.budget.edit')
  if (denied) return denied

  const period = await prisma.budgetPeriod.findFirst({
    where: { id: params.id, deletedAt: null },
  })
  if (!period) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, period.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, period.venueId, 'performance.budget.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  const { totalBudget, dailyWeights, categories, days, allocations } = body as {
    totalBudget?: number
    dailyWeights?: Record<string, number>
    categories?: IncomingCategory[]
    days?: IncomingDay[]
    allocations?: IncomingAllocation[]
  }

  const sanitized = categories?.map((c) => ({
    ...c,
    departmentId: !c.departmentId || c.departmentId === '__venue__' ? null : c.departmentId,
  }))

  // Day label: trim, uppercase, 80-char cap, blank → null. Pin: finite ≥ 0,
  // else null. Only touch a field the payload actually carries, so an old
  // client sending `{ id, isWorkingDay }` cannot wipe a label/pin; closing a
  // day always forces `pinnedAmount: null`.
  const normalizedDays = days?.map((d) => {
    const normalized: {
      id: string
      isWorkingDay: boolean
      label?: string | null
      pinnedAmount?: number | null
    } = { id: d.id, isWorkingDay: !!d.isWorkingDay }
    if ('label' in d) {
      normalized.label = typeof d.label === 'string' && d.label.trim()
        ? d.label.trim().toUpperCase().slice(0, 80)
        : null
    }
    if (!d.isWorkingDay) {
      normalized.pinnedAmount = null
    } else if ('pinnedAmount' in d) {
      normalized.pinnedAmount =
        typeof d.pinnedAmount === 'number' &&
        Number.isFinite(d.pinnedAmount) &&
        d.pinnedAmount >= 0
          ? d.pinnedAmount
          : null
    }
    return normalized
  })

  await prisma.$transaction(async (tx) => {
    await tx.budgetPeriod.update({
      where: { id: params.id },
      data: {
        ...(totalBudget !== undefined ? { totalBudget: Number(totalBudget) || 0 } : {}),
        ...(dailyWeights !== undefined ? { dailyWeights } : {}),
      },
    })

    if (sanitized) {
      const incomingIds = sanitized.filter((c) => c.id).map((c) => c.id!)
      if (incomingIds.length > 0) {
        await tx.budgetCategory.updateMany({
          where: { budgetPeriodId: params.id, deletedAt: null, id: { notIn: incomingIds } },
          data: { deletedAt: new Date() },
        })
      } else {
        await tx.budgetCategory.updateMany({
          where: { budgetPeriodId: params.id, deletedAt: null },
          data: { deletedAt: new Date() },
        })
      }

      for (const cat of sanitized) {
        if (!cat.id) continue
        await tx.budgetCategory.upsert({
          where: { id: cat.id },
          update: {
            name: cat.name.toUpperCase().trim(),
            departmentId: cat.departmentId || null,
            percentage: Number(cat.percentage) || 0,
            deletedAt: null,
          },
          create: {
            id: cat.id,
            budgetPeriodId: params.id,
            name: cat.name.toUpperCase().trim(),
            departmentId: cat.departmentId || null,
            percentage: Number(cat.percentage) || 0,
          },
        })
      }
    }

    const closedDayIds: string[] = []
    if (normalizedDays) {
      for (const d of normalizedDays) {
        // Scoped to this period: an id from another period updates nothing.
        const updated = await tx.budgetDay.updateMany({
          where: { id: d.id, budgetPeriodId: params.id },
          data: {
            isWorkingDay: d.isWorkingDay,
            ...(d.label !== undefined ? { label: d.label } : {}),
            ...(d.pinnedAmount !== undefined ? { pinnedAmount: d.pinnedAmount } : {}),
          },
        })
        if (updated.count > 0 && !d.isWorkingDay) closedDayIds.push(d.id)
      }
    }

    if (allocations) {
      for (const a of allocations) {
        await tx.budgetDayAllocation.upsert({
          where: { budgetDayId_budgetCategoryId: { budgetDayId: a.budgetDayId, budgetCategoryId: a.budgetCategoryId } },
          update: { amount: Number(a.amount) || 0, note: a.note?.trim() || null },
          create: {
            budgetDayId: a.budgetDayId,
            budgetCategoryId: a.budgetCategoryId,
            amount: Number(a.amount) || 0,
            note: a.note?.trim() || null,
          },
        })
      }
    }

    // A closed day must never keep money, even if a stale client (or a direct
    // call) sent a REVENUE allocation for it. Zero after the allocation pass so
    // it cannot be re-added in the same request.
    if (closedDayIds.length > 0) {
      const revenue = await tx.budgetCategory.findFirst({
        where: { budgetPeriodId: params.id, name: 'REVENUE', deletedAt: null },
        select: { id: true },
      })
      if (revenue) {
        await tx.budgetDayAllocation.updateMany({
          where: { budgetDayId: { in: closedDayIds }, budgetCategoryId: revenue.id },
          data: { amount: 0 },
        })
      }
    }
  })

  const full = await prisma.budgetPeriod.findFirst({
    where: { id: params.id, deletedAt: null },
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

  return NextResponse.json({ period: full ? flattenAllocations(full) : null })
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'performance.budget.edit')
  if (denied) return denied

  const period = await prisma.budgetPeriod.findFirst({
    where: { id: params.id, deletedAt: null },
  })
  if (!period) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!sessionCanAccessVenue(session, period.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, period.venueId, 'performance.budget.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.budgetPeriod.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })
  return NextResponse.json({ success: true })
}
