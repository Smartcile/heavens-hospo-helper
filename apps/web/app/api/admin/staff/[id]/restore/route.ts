import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { getManagerVenueId, isVenueLocked } from '@/lib/venue-scope'
import { staffShareSourceVenueIds } from '@/lib/staff-venues.server'
import { staffScopeWhere } from '@/lib/staff-scope.server'

interface Params {
  params: { id: string }
}

/**
 * Restore a soft-deleted staff member (#485). Writes `deletedAt: null` only —
 * the person returns to the active list as INACTIVE until an admin activates
 * them. Dependents (sections, positions, permissions, live venue links) were
 * never touched by the soft delete and keep working.
 */
export async function POST(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'team.staff.edit')
  if (denied) return denied

  const sourceVenueIds = await staffShareSourceVenueIds()
  const target = await prisma.staff.findFirst({
    where: { id: params.id, ...staffScopeWhere(session, sourceVenueIds, { includeDeleted: true }) },
    select: {
      id: true,
      venueId: true,
      deletedAt: true,
      accessRoles: {
        where: { deletedAt: null },
        select: { role: { select: { deletedAt: true, isActive: true } } },
      },
    },
  })
  if (!target) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (!target.deletedAt) {
    return NextResponse.json({ error: 'STAFF MEMBER IS NOT DELETED' }, { status: 409 })
  }

  if (isVenueLocked(session)) {
    const targetHasAccessRole = (target.accessRoles ?? []).some(
      (assignment) =>
        assignment.role && assignment.role.deletedAt === null && assignment.role.isActive !== false,
    )
    if (targetHasAccessRole) {
      const accessDenied = await guardAccess(session, req, 'team.staff.access')
      if (accessDenied) {
        return NextResponse.json(
          { error: 'ONLY AN ACCESS MANAGER CAN RESTORE AN ACCESS ACCOUNT' },
          { status: 403 },
        )
      }
    }
    if (target.venueId !== getManagerVenueId(session, req)) {
      return NextResponse.json(
        { error: 'SHARED STAFF CAN ONLY BE RESTORED AT THEIR HOME VENUE OR BY AN ADMIN' },
        { status: 403 },
      )
    }
  }

  await prisma.staff.update({
    where: { id: params.id },
    data: { deletedAt: null },
  })

  return NextResponse.json({ ok: true })
}
