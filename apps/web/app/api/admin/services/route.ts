import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { adminServiceMenus } from '@/lib/service-menus'
import { serviceMenusAdminInclude } from '@/lib/service-menus.server'
import { resolveScopedVenueId, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.services.view')
  if (denied) return denied

  const scope = resolveVenueScopeIds(session, new URL(req.url).searchParams.get('venueId'))
  if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const allowedScopeVenueIds: string[] = []
  for (const scopeVenueId of scope.venueIds) {
    if (await staffHasPermission(session.user.id, scopeVenueId, 'ops.services.view')) {
      allowedScopeVenueIds.push(scopeVenueId)
    }
  }
  if (allowedScopeVenueIds.length === 0) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  scope.venueIds = allowedScopeVenueIds
  const where = { venueId: venueIdFilter(scope.venueIds) }

  const services = await prisma.service.findMany({
    where: { deletedAt: null, ...where },
    include: {
      venue: { select: { id: true, name: true } },
      slots: { orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }] },
      exceptions: { orderBy: { date: 'asc' } },
      tablePlanSetup: { select: { id: true, name: true, floorPlan: { select: { id: true, name: true } } } },
      menus: serviceMenusAdminInclude,
      _count: { select: { orders: true } },
    },
    orderBy: [{ venueId: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
  })

  return NextResponse.json(
    services.map((service) => ({
      ...service,
      menus: adminServiceMenus(service.menus ?? []),
    })),
  )
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.services.create')
  if (denied) return denied

  const body = await req.json()
  const { name, venueId } = body as { name?: string; venueId?: string }

  if (!name?.trim()) {
    return NextResponse.json({ error: 'Service name is required' }, { status: 400 })
  }

  const scopedVenue = resolveScopedVenueId(session, req, typeof venueId === 'string' ? venueId : null)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scopedVenue.venueId, 'ops.services.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const scopedVenueId = scopedVenue.venueId

  const service = await prisma.service.create({
    data: { name: name.toUpperCase().trim(), venueId: scopedVenueId },
  })

  return NextResponse.json(service, { status: 201 })
}
