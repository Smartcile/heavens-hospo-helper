import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  shapeWorkerProfile,
  validateWorkerProfileInput,
  type WorkerProfileRow,
} from '@/lib/worker-profiles'
import {
  replaceWorkerProfilePermissions,
  WORKER_PROFILE_SELECT,
} from '@/lib/worker-profiles.server'

// Single worker-app access profile (#450). Guard `team.staff.access` + venue
// lock. Deleting is soft, but an assigned profile is refused with 409 `IN USE`
// — never a silent fallback to the legacy default.

export async function PUT(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.access')
  if (denied) return denied

  const profile = await prisma.workerProfile.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      venueId: true,
      name: true,
      description: true,
      isActive: true,
      sortOrder: true,
      deletedAt: true,
      permissions: {
        where: { deletedAt: null },
        select: { permissionKey: true },
      },
    },
  })
  if (!profile || profile.deletedAt) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const scoped = resolveScopedVenueId(session, req, profile.venueId)
  if ('error' in scoped || scoped.venueId !== profile.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staff.access'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const raw = await req.json().catch(() => null)
  const body = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const { error, value } = validateWorkerProfileInput({
    name: body.name !== undefined ? body.name : profile.name,
    description: body.description !== undefined ? body.description : profile.description,
    permissionKeys:
      body.permissionKeys !== undefined
        ? body.permissionKeys
        : profile.permissions.map((permission) => permission.permissionKey),
  })
  if (error) return NextResponse.json({ error }, { status: 422 })

  if (value.name !== profile.name) {
    const clash = await prisma.workerProfile.findUnique({
      where: { venueId_name: { venueId: profile.venueId, name: value.name } },
      select: { id: true },
    })
    if (clash && clash.id !== profile.id) {
      return NextResponse.json({ error: 'PROFILE NAME ALREADY EXISTS' }, { status: 409 })
    }
  }

  const isActive = typeof body.isActive === 'boolean' ? body.isActive : profile.isActive
  const sortOrder =
    typeof body.sortOrder === 'number' && Number.isInteger(body.sortOrder)
      ? body.sortOrder
      : profile.sortOrder

  try {
    const updated = await prisma.$transaction(async (tx) => {
      await tx.workerProfile.update({
        where: { id: profile.id },
        data: {
          name: value.name,
          description: value.description,
          isActive,
          sortOrder,
        },
      })
      await replaceWorkerProfilePermissions(tx, profile.id, value.permissionKeys)
      return tx.workerProfile.findUnique({ where: { id: profile.id }, select: WORKER_PROFILE_SELECT })
    })
    return NextResponse.json(shapeWorkerProfile(updated as WorkerProfileRow))
  } catch (err) {
    if ((err as { code?: string })?.code === 'P2002') {
      return NextResponse.json({ error: 'PROFILE NAME ALREADY EXISTS' }, { status: 409 })
    }
    throw err
  }
}

export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.access')
  if (denied) return denied

  const profile = await prisma.workerProfile.findUnique({
    where: { id: params.id },
    select: { id: true, venueId: true, deletedAt: true },
  })
  if (!profile || profile.deletedAt) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  }

  const scoped = resolveScopedVenueId(session, req, profile.venueId)
  if ('error' in scoped || scoped.venueId !== profile.venueId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'team.staff.access'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const [assignedCount, holders] = await Promise.all([
    prisma.staffWorkerProfile.count({
      where: { profileId: profile.id, deletedAt: null },
    }),
    prisma.staffWorkerProfile.findMany({
      where: { profileId: profile.id, deletedAt: null },
      select: { staff: { select: { id: true, firstName: true, lastName: true } } },
      take: 20,
    }),
  ])
  if (assignedCount > 0) {
    return NextResponse.json(
      {
        error: 'IN USE',
        assignedCount,
        staff: holders.map((row) => ({
          id: row.staff.id,
          name: `${row.staff.firstName} ${row.staff.lastName}`.trim(),
        })),
      },
      { status: 409 },
    )
  }

  const now = new Date()
  await prisma.$transaction(async (tx) => {
    await tx.workerProfile.update({
      where: { id: profile.id },
      data: { deletedAt: now },
    })
    await tx.workerProfilePermission.updateMany({
      where: { profileId: profile.id, deletedAt: null },
      data: { deletedAt: now },
    })
  })

  return NextResponse.json({ success: true })
}
