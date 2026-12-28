import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { plateMoveError } from '@/lib/staff-parking'
import { ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'

// Two manager actions on an approved plate:
//   • tick it off once it has been entered into the external parking system,
//   • MOVE it to another parking area (#240 PR 2) — the area changes only,
//     status and entered stamps are untouched.

export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const plate = await prisma.staffParkingPlate.findUnique({ where: { id: params.id } })
  if (!plate || plate.deletedAt) {
    return NextResponse.json({ error: 'PLATE NOT FOUND' }, { status: 404 })
  }

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'settings.integrations.manage'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const resolved = await resolveFtpContext(scoped.venueId)
  if (!resolved.ok) return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  // Owner-only admin writes on a shared receiver (#424).
  const readOnly = ftpReadOnlyError(resolved.context)
  if (readOnly) return NextResponse.json({ error: readOnly.error }, { status: readOnly.status })
  if (resolved.context.effectiveVenueId !== plate.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>

  // MOVE and the entered tick share this route. Be explicit about which action
  // was requested so a malformed area value can never fall through to a tick
  // that clears the entered stamps.
  if (Object.prototype.hasOwnProperty.call(body, 'staffParkingAreaId')) {
    const targetAreaId =
      typeof body.staffParkingAreaId === 'string' ? body.staffParkingAreaId.trim() : ''
    if (!targetAreaId) {
      return NextResponse.json({ error: 'A PARKING AREA IS REQUIRED TO MOVE A PLATE' }, { status: 422 })
    }

    const targetArea = await prisma.staffParkingArea.findUnique({
      where: { id: targetAreaId },
      select: { id: true, venueId: true, isActive: true, deletedAt: true },
    })

    let duplicateInTarget = false
    if (targetArea && !targetArea.deletedAt && targetArea.venueId === plate.venueId) {
      const [activePlate, pendingRequest] = await Promise.all([
        prisma.staffParkingPlate.findFirst({
          where: {
            venueId: plate.venueId,
            plate: plate.plate,
            staffParkingAreaId: targetAreaId,
            status: 'ACTIVE',
            deletedAt: null,
          },
          select: { id: true },
        }),
        prisma.staffParkingPlateRequest.findFirst({
          where: {
            venueId: plate.venueId,
            plate: plate.plate,
            staffParkingAreaId: targetAreaId,
            status: 'PENDING',
            deletedAt: null,
          },
          select: { id: true },
        }),
      ])
      duplicateInTarget = Boolean(activePlate || pendingRequest)
    }

    const moveError = plateMoveError({
      plateVenueId: plate.venueId,
      currentAreaId: plate.staffParkingAreaId,
      targetAreaId,
      targetArea,
      duplicateInTarget,
    })
    if (moveError) {
      return NextResponse.json({ error: moveError.error }, { status: moveError.status })
    }

    const moved = await prisma.staffParkingPlate.update({
      where: { id: plate.id },
      data: { staffParkingAreaId: targetAreaId },
    })
    return NextResponse.json({ plate: moved })
  }

  if (typeof body.enteredInSystem !== 'boolean') {
    return NextResponse.json(
      { error: 'SEND enteredInSystem OR staffParkingAreaId' },
      { status: 422 },
    )
  }

  const enteredInSystem = body.enteredInSystem

  const updated = await prisma.staffParkingPlate.update({
    where: { id: plate.id },
    data: {
      enteredInSystem,
      enteredAt: enteredInSystem ? new Date() : null,
      enteredById: enteredInSystem ? session.user.id : null,
    },
  })

  return NextResponse.json({ plate: updated })
}
