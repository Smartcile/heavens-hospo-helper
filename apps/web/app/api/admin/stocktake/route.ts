import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.stocktake.view')
  if (denied) return denied

  const scope = resolveVenueScopeIds(session, new URL(req.url).searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'ops.stocktake.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds

  const where: any = { deletedAt: null, venueId: venueIdFilter(scope.venueIds) }

  const records = await prisma.stocktakeRecord.findMany({
    where,
    include: {
      completedBy: { select: { id: true, firstName: true, lastName: true } },
      assignedStaff: { select: { id: true, firstName: true, lastName: true } },
      _count: { select: { lineItems: true } },
    },
    orderBy: { date: 'desc' },
  })
  return NextResponse.json(records)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.stocktake.create')
  if (denied) return denied

  const { date, assignedRoleId, assignedStaffId, notes, venueId: bodyVenueId } = await req.json()
  if (!date) return NextResponse.json({ error: 'date is required' }, { status: 400 })

  const scoped = requireScopedVenueId(session, req, typeof bodyVenueId === 'string' ? bodyVenueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.stocktake.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const record = await prisma.stocktakeRecord.create({
    data: {
      venueId,
      date: new Date(date),
      assignedRoleId: assignedRoleId ?? null,
      assignedStaffId: assignedStaffId ?? null,
      notes: notes ?? null,
      status: 'PENDING',
    },
  })

  const items = await prisma.inventoryItem.findMany({
    where: { venueId, deletedAt: null },
    include: {
      elements: { where: { element: { deletedAt: null } }, select: { quantity: true } },
    },
  })

  const lineItems = items.map((item) => {
    const expected = item.elements.reduce((sum, e) => sum + e.quantity, 0)
    return {
      recordId: record.id,
      itemId: item.id,
      expectedQuantity: expected,
      countedQuantity: 0,
      variance: -expected,
    }
  })

  if (lineItems.length > 0) {
    await prisma.stocktakeLineItem.createMany({ data: lineItems })
  }

  const created = await prisma.stocktakeRecord.findUnique({
    where: { id: record.id },
    include: {
      lineItems: { include: { item: { include: { category: true } } } },
      _count: { select: { lineItems: true } },
    },
  })
  return NextResponse.json(created, { status: 201 })
}
