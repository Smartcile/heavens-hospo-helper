import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { parsePrintProfileUpdate } from '@/lib/print-profiles'

interface Params {
  params: { id: string }
}

export async function GET(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.view')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const profile = await prisma.printProfile.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
  })
  if (!profile) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  return NextResponse.json(profile)
}

export async function PUT(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.issue')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.issue'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const profile = await prisma.printProfile.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
  })
  if (!profile) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const body = await req.json().catch(() => null)
  const parsed = parsePrintProfileUpdate(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })
  const value = parsed.value

  const data: Record<string, unknown> = {}
  if (value.name !== undefined) data.name = value.name
  if (value.paper !== undefined) data.paper = value.paper
  if (value.orientation !== undefined) data.orientation = value.orientation
  if (value.marginMm !== undefined) data.marginMm = value.marginMm
  if (value.stubRatio !== undefined) data.stubRatio = value.stubRatio
  if (value.stubSide !== undefined) data.stubSide = value.stubSide
  if (value.remainderKind !== undefined) data.remainderKind = value.remainderKind
  if (value.blocks !== undefined) {
    data.blocks = JSON.parse(JSON.stringify(value.blocks)) as Prisma.InputJsonValue
  }
  if (value.isDefault !== undefined) data.isDefault = value.isDefault

  if (value.isDefault === true) {
    const updated = await prisma.$transaction(async (tx) => {
      await tx.printProfile.updateMany({
        where: {
          venueId: scoped.venueId,
          deletedAt: null,
          isDefault: true,
          id: { not: params.id },
        },
        data: { isDefault: false },
      })
      return tx.printProfile.update({ where: { id: params.id }, data })
    })
    return NextResponse.json(updated)
  }

  const updated = await prisma.printProfile.update({ where: { id: params.id }, data })
  return NextResponse.json(updated)
}

export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'performance.giftcards.issue')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'performance.giftcards.issue'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const profile = await prisma.printProfile.findFirst({
    where: { id: params.id, venueId: scoped.venueId, deletedAt: null },
  })
  if (!profile) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  // Soft delete only. The default flag is not promoted — deleting the default
  // makes single-card print fall back to the stored PDF snapshot until another
  // profile is marked default.
  await prisma.printProfile.update({
    where: { id: params.id },
    data: { deletedAt: new Date() },
  })
  return NextResponse.json({ ok: true })
}
