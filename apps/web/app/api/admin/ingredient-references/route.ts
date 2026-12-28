import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { isVenueLocked, requireScopedVenueId, sessionCanAccessVenue } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const venueId = isVenueLocked(session)
    ? session.user.venueId
    : req.nextUrl.searchParams.get('venueId') || session.user.venueId

  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const refs = await prisma.ingredientReference.findMany({
    where: {
      deletedAt: null,
      OR: [{ venueId: null, isBuiltIn: true }, { venueId }],
    },
    orderBy: [{ isBuiltIn: 'desc' }, { name: 'asc' }],
  })
  return NextResponse.json(refs)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.create')
  if (denied) return denied

  const { name, densityGramsPerMl, weightPerUnitGrams, notes, venueId: bodyVenueId } = await req.json()
  if (!name?.trim()) return NextResponse.json({ error: 'name is required' }, { status: 400 })

  const scoped = requireScopedVenueId(session, req, typeof bodyVenueId === 'string' ? bodyVenueId : null)
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.create'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId
  const upper = name.toUpperCase().trim()

  const existing = await prisma.ingredientReference.findFirst({
    where: { venueId, name: upper, deletedAt: null },
  })
  if (existing) return NextResponse.json({ error: 'KNOWN INGREDIENT ALREADY EXISTS' }, { status: 409 })

  const ref = await prisma.ingredientReference.create({
    data: {
      venueId,
      name: upper,
      densityGramsPerMl: densityGramsPerMl != null && densityGramsPerMl !== '' ? parseFloat(String(densityGramsPerMl)) : null,
      weightPerUnitGrams: weightPerUnitGrams != null && weightPerUnitGrams !== '' ? parseFloat(String(weightPerUnitGrams)) : null,
      notes: notes || null,
      isBuiltIn: false,
    },
  })
  return NextResponse.json(ref, { status: 201 })
}

export async function DELETE(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.delete')
  if (denied) return denied

  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id is required' }, { status: 400 })

  const ref = await prisma.ingredientReference.findFirst({
    where: { id, deletedAt: null },
    select: { id: true, venueId: true, isBuiltIn: true },
  })
  if (!ref) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (ref.isBuiltIn) return NextResponse.json({ error: 'Built-in references cannot be deleted' }, { status: 403 })
  if (!sessionCanAccessVenue(session, ref.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (ref.venueId && !(await staffHasPermission(session.user.id, ref.venueId, 'ops.inventory.delete'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  await prisma.ingredientReference.update({ where: { id }, data: { deletedAt: new Date() } })
  return NextResponse.json({ success: true })
}
