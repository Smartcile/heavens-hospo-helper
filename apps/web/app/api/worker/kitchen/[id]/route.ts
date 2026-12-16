import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@hospo-ops/db'
import { getWorkerSession } from '@/lib/worker-session'
import { requireWorkerKey } from '@/lib/worker-route-guard'
import { isKitchenStatus } from '@/lib/kitchen-status'

/**
 * Move one kitchen line through the pass (#120). Any authenticated worker in
 * the venue may change it — floor cooks hold no grants, and the real control is
 * attribution (`kitchenStatusById`), mirroring the shared task-completion rule.
 *
 * A repeat of the current status is a no-op so the waiting clock never resets.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getWorkerSession()
  const guardDenied = await requireWorkerKey(session, 'worker.kitchen.status')
  if (guardDenied) return guardDenied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => null)
  const status = body?.status
  if (!isKitchenStatus(status)) {
    return NextResponse.json({ error: 'UNKNOWN KITCHEN STATUS' }, { status: 400 })
  }

  const line = await prisma.wooOrderItem.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      kitchenStatus: true,
      kitchenStatusAt: true,
      kitchenStatusById: true,
      order: { select: { venueId: true, status: true, deletedAt: true } },
    },
  })
  // A line is only addressable through its parent order, so the venue check
  // keeps another venue's kitchen unreachable.
  if (!line || line.order.venueId !== session.venueId || line.order.deletedAt) {
    return NextResponse.json({ error: 'LINE NOT FOUND' }, { status: 404 })
  }
  if (line.order.status === 'CANCELLED') {
    return NextResponse.json({ error: 'ORDER IS CANCELLED' }, { status: 409 })
  }

  // Resolve the acting person (and, on a no-op, whoever set the current
  // status) for the BY label.
  const staffIds = [...new Set([session.staffId, line.kitchenStatusById].filter(Boolean))] as string[]
  const staff = await prisma.staff.findMany({
    where: { id: { in: staffIds } },
    select: { id: true, firstName: true, lastName: true },
  })
  const nameById = new Map(staff.map((s) => [s.id, `${s.firstName} ${s.lastName}`.trim()]))
  const byName = nameById.get(session.staffId) ?? null

  if (line.kitchenStatus === status) {
    return NextResponse.json({
      id: line.id,
      kitchenStatus: line.kitchenStatus,
      kitchenStatusAt: line.kitchenStatusAt?.toISOString() ?? null,
      byName: line.kitchenStatusById ? nameById.get(line.kitchenStatusById) ?? null : null,
    })
  }

  const updated = await prisma.wooOrderItem.update({
    where: { id: line.id },
    data: {
      kitchenStatus: status,
      kitchenStatusAt: new Date(),
      kitchenStatusById: session.staffId,
    },
    select: { id: true, kitchenStatus: true, kitchenStatusAt: true },
  })

  return NextResponse.json({
    id: updated.id,
    kitchenStatus: updated.kitchenStatus,
    kitchenStatusAt: updated.kitchenStatusAt?.toISOString() ?? null,
    byName,
  })
}
