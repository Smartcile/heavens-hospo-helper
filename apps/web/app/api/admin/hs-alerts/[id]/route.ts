import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'

interface Params {
  params: { id: string }
}

// Resolve an alert (manager action) or soft-delete it.
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'compliance.alerts.resolve')
  if (denied) return denied

  const existing = await prisma.hsAlert.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { venueId: true },
  })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'compliance.alerts.resolve'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json()
  if (body.action !== 'resolve') {
    return NextResponse.json({ error: 'action must be "resolve"' }, { status: 400 })
  }

  const alert = await prisma.hsAlert.update({
    where: { id: params.id },
    data: {
      status: 'RESOLVED',
      resolvedById: session.user.id,
      resolvedAt: new Date(),
      resolutionNote: body.note ?? null,
    },
  })

  return NextResponse.json(alert)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'compliance.alerts.resolve')
  if (denied) return denied

  const existing = await prisma.hsAlert.findFirst({
    where: { id: params.id, deletedAt: null },
    select: { venueId: true },
  })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!(await staffHasPermission(session.user.id, existing.venueId, 'compliance.alerts.resolve'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.hsAlert.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })

  return NextResponse.json({ success: true })
}
