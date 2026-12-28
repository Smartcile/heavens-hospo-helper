import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardFtpManage, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  nextPlateFromApproval,
  reviewTransitionError,
  validateReviewAction,
} from '@/lib/staff-parking'
import { ftpReadOnlyError, resolveFtpContext } from '@/lib/ftp-source.server'

// Manager approves or rejects a staff plate request. Approval retires the
// specific plate being replaced (if any) and creates the new ACTIVE plate with
// its "entered in the system" tick reset to false.

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardFtpManage(session)
  if (denied) return denied

  const request = await prisma.staffParkingPlateRequest.findUnique({
    where: { id: params.id },
  })
  if (!request || request.deletedAt) {
    return NextResponse.json({ error: 'REQUEST NOT FOUND' }, { status: 404 })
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
  if (resolved.context.effectiveVenueId !== request.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = validateReviewAction(body.action)
  if (!action) return NextResponse.json({ error: 'INVALID ACTION' }, { status: 422 })

  const transitionError = reviewTransitionError(request.status)
  if (transitionError) {
    return NextResponse.json({ error: transitionError }, { status: 409 })
  }

  const note = typeof body.note === 'string' ? body.note.trim() || null : null
  const reviewerId = session.user.id

  if (action === 'REJECT') {
    const rejected = await prisma.staffParkingPlateRequest.update({
      where: { id: request.id },
      data: {
        status: 'REJECTED',
        reviewedById: reviewerId,
        reviewedAt: new Date(),
        reviewNote: note,
      },
    })
    return NextResponse.json({ request: rejected, plate: null })
  }

  const existing = await prisma.staffParkingPlate.findMany({
    where: {
      venueId: request.venueId,
      staffId: request.staffId,
      deletedAt: null,
      status: 'ACTIVE',
    },
    select: { id: true, plate: true, status: true },
  })

  const plan = nextPlateFromApproval({
    existing,
    plate: request.plate,
    previousPlate: request.previousPlate,
  })
  const alreadyActive = existing.some(
    (row) => row.plate === plan.plate && row.status === 'ACTIVE',
  )

  // A request created before areas existed (or by the breach auto-file path)
  // may still have a null area. Stamp the venue's first active area so the
  // approved plate always belongs somewhere.
  let areaId = request.staffParkingAreaId
  if (!areaId) {
    const firstArea = await prisma.staffParkingArea.findFirst({
      where: { venueId: request.venueId, deletedAt: null, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true },
    })
    areaId = firstArea?.id ?? null
  }

  const result = await prisma.$transaction(async (tx) => {
    if (plan.retireIds.length > 0) {
      await tx.staffParkingPlate.updateMany({
        where: { id: { in: plan.retireIds } },
        data: { status: 'RETIRED' },
      })
    }

    const plate = alreadyActive
      ? null
      : await tx.staffParkingPlate.create({
          data: {
            venueId: request.venueId,
            staffId: request.staffId,
            staffParkingAreaId: areaId,
            plate: plan.plate,
            status: 'ACTIVE',
            enteredInSystem: false,
            approvedById: reviewerId,
            approvedAt: new Date(),
          },
        })

    const reviewed = await tx.staffParkingPlateRequest.update({
      where: { id: request.id },
      data: {
        status: 'APPROVED',
        reviewedById: reviewerId,
        reviewedAt: new Date(),
        reviewNote: note,
      },
    })

    return { plate, request: reviewed }
  })

  return NextResponse.json(result)
}
