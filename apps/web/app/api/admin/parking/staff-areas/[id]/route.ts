import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { normaliseStaffAreaInput } from '@/lib/staff-parking'
import { ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'

// Edit / soft-delete one staff parking area. Deleting is refused (409) while
// any live plate or request still references it — plates keep their historical
// area, so removal must never cascade.

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const area = await prisma.staffParkingArea.findUnique({ where: { id: params.id } })
  if (!area || area.deletedAt) {
    return NextResponse.json({ error: 'PARKING AREA NOT FOUND' }, { status: 404 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const scoped = resolveScopedVenueId(
    session,
    req,
    typeof body.venueId === 'string' ? body.venueId : undefined,
  )
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  if (resolved.context.effectiveVenueId !== area.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const parsed = normaliseStaffAreaInput(body)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 422 })

  const clash = await prisma.staffParkingArea.findFirst({
    where: {
      venueId: area.venueId,
      name: parsed.value.name,
      id: { not: area.id },
    },
    select: { id: true },
  })
  if (clash) {
    return NextResponse.json({ error: 'AN AREA WITH THAT NAME ALREADY EXISTS' }, { status: 409 })
  }

  const updated = await prisma.staffParkingArea.update({
    where: { id: area.id },
    data: parsed.value,
  })
  return NextResponse.json({ area: updated })
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const area = await prisma.staffParkingArea.findUnique({ where: { id: params.id } })
  if (!area || area.deletedAt) {
    return NextResponse.json({ error: 'PARKING AREA NOT FOUND' }, { status: 404 })
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  if (resolved.context.effectiveVenueId !== area.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [plates, requests] = await Promise.all([
    prisma.staffParkingPlate.count({
      where: {
        venueId: area.venueId,
        staffParkingAreaId: area.id,
        deletedAt: null,
        status: 'ACTIVE',
      },
    }),
    prisma.staffParkingPlateRequest.count({
      where: {
        venueId: area.venueId,
        staffParkingAreaId: area.id,
        deletedAt: null,
        status: 'PENDING',
      },
    }),
  ])

  if (plates + requests > 0) {
    return NextResponse.json(
      {
        error: 'MOVE OR DEACTIVATE THE ACTIVE PLATES AND RESOLVE THE PENDING REQUESTS FIRST',
        plates,
        requests,
      },
      { status: 409 },
    )
  }

  await prisma.staffParkingArea.update({
    where: { id: area.id },
    data: { deletedAt: new Date() },
  })
  return NextResponse.json({ ok: true })
}
