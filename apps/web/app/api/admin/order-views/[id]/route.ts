import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'

async function loadScoped(id: string, session: { user: { id: string; venueId: string; availableVenueIds: string[] } }, key: string) {
  const view = await prisma.orderView.findFirst({ where: { id, deletedAt: null } })
  if (!view) return { error: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  // A manager can only touch a view in a venue they can access (#326).
  if (!sessionCanAccessVenue(session, view.venueId)) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  if (!(await staffHasPermission(session.user.id, view.venueId, key))) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { view }
}

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.edit')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'orders.orders.edit')
  if (scoped.error) return scoped.error

  const body = await req.json()
  const data: Record<string, unknown> = {}
  if (body.name !== undefined) data.name = String(body.name).toUpperCase().trim()
  if (body.config !== undefined) data.config = body.config
  if (body.isShared !== undefined) data.isShared = !!body.isShared
  if (body.sortOrder !== undefined) data.sortOrder = Number(body.sortOrder) || 0

  const updated = await prisma.orderView.update({ where: { id: params.id }, data })
  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, _req, 'orders.orders.edit')
  if (denied) return denied

  const scoped = await loadScoped(params.id, session, 'orders.orders.edit')
  if (scoped.error) return scoped.error

  await prisma.orderView.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })

  return NextResponse.json({ ok: true })
}
