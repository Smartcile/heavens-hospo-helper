import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { parsePrintProfileCreate } from '@/lib/print-profiles'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const profiles = await prisma.printProfile.findMany({
    where: { venueId: scoped.venueId, deletedAt: null },
    orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
  })
  return NextResponse.json(profiles)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.issue')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.issue'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = await req.json().catch(() => null)
  const parsed = parsePrintProfileCreate(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
  const value = parsed.value

  const data = {
    venueId: scoped.venueId,
    name: value.name,
    paper: value.paper,
    orientation: value.orientation,
    marginMm: value.marginMm,
    stubRatio: value.stubRatio,
    stubSide: value.stubSide,
    remainderKind: value.remainderKind,
    blocks: JSON.parse(JSON.stringify(value.blocks)) as Prisma.InputJsonValue,
    isDefault: value.isDefault,
  }

  if (value.isDefault) {
    const created = await prisma.$transaction(async (tx) => {
      await tx.printProfile.updateMany({
        where: { venueId: scoped.venueId, deletedAt: null, isDefault: true },
        data: { isDefault: false },
      })
      return tx.printProfile.create({ data })
    })
    return NextResponse.json(created, { status: 201 })
  }

  const created = await prisma.printProfile.create({ data })
  return NextResponse.json(created, { status: 201 })
}
