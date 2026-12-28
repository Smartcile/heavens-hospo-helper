import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isVenueLocked, requireScopedVenueId, sessionCanAccessVenue } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { ensureBuiltInUoms } from '@/lib/uom-builtins.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  // Auto-seed built-in UOMs
  await ensureBuiltInUoms(prisma)

  const where: any = { deletedAt: null }
  const venueId = isVenueLocked(session)
    ? session.user.venueId
    : req.nextUrl.searchParams.get('venueId') || session.user.venueId

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }  where.OR = [{ venueId: null, isBuiltIn: true }, { venueId }]

  const uoms = await prisma.unitOfMeasure.findMany({
    where,
    orderBy: [{ isBuiltIn: 'desc' }, { name: 'asc' }],
  })
  return NextResponse.json(uoms)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.create')
  if (denied) return denied

  const { name, baseUnit, conversionRatio, kind, venueId: bodyVenueId } = await req.json()
  if (!name?.trim() || !baseUnit?.trim()) {
    return NextResponse.json({ error: 'name and baseUnit are required' }, { status: 400 })
  }

  const scoped = requireScopedVenueId(session, req, typeof bodyVenueId === 'string' ? bodyVenueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const upper = name.toUpperCase().trim()
  const existing = await prisma.unitOfMeasure.findFirst({
    where: { venueId, name: upper, deletedAt: null },
  })
  if (existing) return NextResponse.json({ error: 'UNIT ALREADY EXISTS' }, { status: 409 })

  const validKinds = ['VOLUME', 'MASS', 'COUNT']
  const uom = await prisma.unitOfMeasure.create({
    data: {
      venueId,
      name: upper,
      baseUnit: baseUnit.toLowerCase().trim(),
      conversionRatio: parseFloat(String(conversionRatio)) || 1,
      kind: (validKinds.includes(kind) ? kind : 'COUNT') as any,
      isBuiltIn: false,
    },
  })
  return NextResponse.json(uom, { status: 201 })
}
