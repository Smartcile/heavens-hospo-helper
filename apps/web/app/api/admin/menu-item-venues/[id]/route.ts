import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, getManagerVenueId, isVenueLocked } from '@/lib/venue-scope'
import { recordVenueShareEvent } from '@/lib/venue-sharing.server'

interface Params {
  params: { id: string }
}

type SessionLike = {
  user: { id?: string; name?: string | null; venueId: string; availableVenueIds: string[] }
}

/**
 * The share row may only be managed by the receiving venue: a MANAGER is bound
 * to their active venue, an ADMIN must be able to access the target venue.
 */
function canManageTarget(session: SessionLike, req: NextRequest, venueId: string): boolean {
  if (isVenueLocked(session)) {
    return getManagerVenueId(session, req) === venueId
  }
  return getAccessibleVenueIds(session).includes(venueId)
}

// PATCH /api/admin/menu-item-venues/[id] — update price override on a shared menu item
export async function PATCH(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const existing = await prisma.menuItemVenue.findUnique({
    where: { id: params.id },
    select: { venueId: true, deletedAt: true, menuItem: { select: { venueId: true } } },
  })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (existing.venueId && !(await staffHasPermission(session.user.id, existing.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!canManageTarget(session as SessionLike, req, existing.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (existing.deletedAt) {
    return NextResponse.json({ error: 'SHARE IS REVOKED — RE-SHARE IT FIRST' }, { status: 409 })
  }

  const body = await req.json()
  const { priceOverride } = body

  if (priceOverride !== undefined) {
    let value: number | null = null
    if (priceOverride !== null && String(priceOverride).trim() !== '') {
      const parsed = Number(priceOverride)
      if (!Number.isFinite(parsed) || parsed < 0) {
        return NextResponse.json({ error: 'PRICE OVERRIDE MUST BE A POSITIVE NUMBER' }, { status: 422 })
      }
      value = parsed
    }
    await prisma.menuItemVenue.update({
      where: { id: params.id },
      data: { priceOverride: value },
    })
  }

  const updated = await prisma.menuItemVenue.findUnique({
    where: { id: params.id },
    include: { menuItem: { select: { id: true, name: true, price: true } } },
  })

  return NextResponse.json(updated)
}

// DELETE /api/admin/menu-item-venues/[id] — real soft revoke of one product
// share. The row survives so a re-share revives it; the audit records who/when.
export async function DELETE(req: NextRequest, { params }: Params) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.menus.edit')
  if (denied) return denied

  const existing = await prisma.menuItemVenue.findUnique({
    where: { id: params.id },
    select: {
      id: true,
      venueId: true,
      deletedAt: true,
      menuItem: { select: { id: true, venueId: true } },
    },
  })
  if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (existing.venueId && !(await staffHasPermission(session.user.id, existing.venueId, 'ops.menus.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!canManageTarget(session as SessionLike, req, existing.venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (existing.deletedAt) {
    return NextResponse.json({ success: true, already: true })
  }

  await prisma.menuItemVenue.update({
    where: { id: existing.id },
    data: { deletedAt: new Date(), isActive: false },
  })
  await recordVenueShareEvent({
    sourceVenueId: existing.menuItem.venueId,
    targetVenueId: existing.venueId,
    scope: 'PRODUCTS',
    action: 'REVOKE',
    itemCount: 1,
    session,
  })

  return NextResponse.json({ success: true })
}
