import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import {
  parseOptionalSwiftPosNumberInput,
  parseSwiftPosPrintGroupNameInput,
} from '@/lib/swiftpos-print-groups'

function requestedVenue(body: Record<string, unknown> | null, req: NextRequest): string | null {
  if (body && typeof body.venueId === 'string' && body.venueId.trim()) return body.venueId
  const param = req.nextUrl.searchParams.get('venueId')
  return param && param.trim() ? param : null
}

export async function PUT(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return NextResponse.json({ error: 'INVALID REQUEST BODY' }, { status: 400 })
  }
  const body = raw as Record<string, unknown>

  const scoped = requireScopedVenueId(session, req, requestedVenue(body, req))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const group = await prisma.swiftPosPrintGroup.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true, name: true, swiftPosPrintGroupNumber: true },
  })
  if (!group) return NextResponse.json({ error: 'PRINT GROUP NOT FOUND' }, { status: 404 })

  const data: { name?: string; swiftPosPrintGroupNumber?: number | null } = {}
  if ('name' in body) {
    const name = parseSwiftPosPrintGroupNameInput(body.name)
    if (!name.ok) return NextResponse.json({ error: name.error }, { status: 400 })
    data.name = name.value
  }
  if ('swiftPosPrintGroupNumber' in body) {
    const number = parseOptionalSwiftPosNumberInput(body.swiftPosPrintGroupNumber)
    if (!number.ok) return NextResponse.json({ error: number.error }, { status: 400 })
    if (number.value !== null) {
      const clash = await prisma.swiftPosPrintGroup.findFirst({
        where: {
          venueId,
          deletedAt: null,
          swiftPosPrintGroupNumber: number.value,
          id: { not: group.id },
        },
        select: { id: true, name: true },
      })
      if (clash) {
        return NextResponse.json(
          {
            error: `SWIFTPOS PRINT GROUP ${number.value} IS ALREADY ASSIGNED TO ${clash.name.toUpperCase()}`,
          },
          { status: 409 },
        )
      }
    }
    data.swiftPosPrintGroupNumber = number.value
  }
  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: 'NOTHING TO UPDATE' }, { status: 400 })
  }

  const updated = await prisma.swiftPosPrintGroup.update({
    where: { id: group.id },
    data,
    select: { id: true, name: true, swiftPosPrintGroupNumber: true, sortOrder: true },
  })
  return NextResponse.json({ ok: true, printGroup: updated })
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: { id: string } },
) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const raw = await req.json().catch(() => null)
  const body =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : null
  const scoped = requireScopedVenueId(session, req, requestedVenue(body, req))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const group = await prisma.swiftPosPrintGroup.findFirst({
    where: { id: params.id, venueId, deletedAt: null },
    select: { id: true },
  })
  if (!group) return NextResponse.json({ error: 'PRINT GROUP NOT FOUND' }, { status: 404 })

  await prisma.$transaction([
    prisma.swiftPosPrintGroupCategory.deleteMany({
      where: { venueId, printGroupId: group.id },
    }),
    prisma.swiftPosPrinterPrintGroup.deleteMany({
      where: { venueId, printGroupId: group.id },
    }),
    prisma.swiftPosPrintGroup.update({
      where: { id: group.id },
      data: { deletedAt: new Date() },
    }),
  ])
  return NextResponse.json({ ok: true })
}
