import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { findAccessiblePlanSetup } from '@/lib/floorplan-scope.server'

interface Params { params: { id: string; setupId: string; groupId: string } }

interface GroupWithItems {
  id: string
  name: string | null
  items: {
    id: string
    furnitureItemId: string | null
    tableProfileId: string | null
    x: number
    y: number
    rotation: number
    label: string | null
  }[]
}

type GroupAccess = { ok: true; group: GroupWithItems } | { ok: false; response: NextResponse }

/** #318: the group must belong to a setup/plan this session can access. */
async function loadGroupAccess(
  req: NextRequest,
  params: Params['params'],
  permission: 'floorplans.plans.view' | 'floorplans.plans.edit',
): Promise<GroupAccess> {
  const session = await getServerSession(authOptions)
  if (!session) {
    return { ok: false, response: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  }
  const denied = await guardAccess(session, req, permission)
  if (denied) return { ok: false, response: denied }

  const lookup = await findAccessiblePlanSetup(params.id, params.setupId, getAccessibleVenueIds(session))
  if ('status' in lookup) {
    return {
      ok: false,
      response: NextResponse.json({ error: lookup.error }, { status: lookup.status }),
    }
  }
  if (!(await staffHasPermission(session.user.id, lookup.setup.venueId, permission))) {
    return { ok: false, response: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  const group = await prisma.tableGroup.findFirst({
    // Plan-scoped: a group id from another setup/plan 404s instead of leaking.
    where: { id: params.groupId, setupId: params.setupId, deletedAt: null },
    include: {
      items: {
        where: { deletedAt: null, isActive: true },
        select: {
          id: true, furnitureItemId: true, tableProfileId: true,
          x: true, y: true, rotation: true, label: true,
        },
      },
    },
  })
  if (!group) {
    return { ok: false, response: NextResponse.json({ error: 'Not found' }, { status: 404 }) }
  }
  return { ok: true, group }
}

export async function GET(_req: NextRequest, { params }: Params) {
  const access = await loadGroupAccess(_req, params, 'floorplans.plans.view')
  if (!access.ok) return access.response
  return NextResponse.json(access.group)
}

export async function PUT(req: NextRequest, { params }: Params) {
  const access = await loadGroupAccess(req, params, 'floorplans.plans.edit')
  if (!access.ok) return access.response

  const body = await req.json()
  const { name, itemIds } = body

  // Every placement must belong to this setup — the old write attached any id.
  if (Array.isArray(itemIds)) {
    const valid = await prisma.setupItem.findMany({
      where: { id: { in: itemIds }, setupId: params.setupId, deletedAt: null },
      select: { id: true, furnitureItemId: true, tableProfileId: true },
    })
    if (valid.length !== itemIds.length) {
      return NextResponse.json({ error: 'One or more itemIds are invalid' }, { status: 400 })
    }
    const keys = valid.map((i) => i.furnitureItemId ?? i.tableProfileId ?? null)
    if (keys.some((k) => !k)) {
      return NextResponse.json({ error: 'Each item must reference a furniture item' }, { status: 400 })
    }
    if (new Set(keys).size > 1) {
      return NextResponse.json({ error: 'All items in a group must have the same furniture' }, { status: 400 })
    }
  }

  await prisma.$transaction(async (tx) => {
    if (name !== undefined) {
      await tx.tableGroup.update({ where: { id: params.groupId }, data: { name: name?.trim() || null } })
    }

    if (Array.isArray(itemIds)) {
      // Remove all existing items from group
      await tx.setupItem.updateMany({
        where: { tableGroupId: params.groupId, deletedAt: null },
        data: { tableGroupId: null },
      })
      await tx.setupItem.updateMany({
        where: { id: { in: itemIds } },
        data: { tableGroupId: params.groupId },
      })
    }
  })

  const updated = await prisma.tableGroup.findFirst({
    where: { id: params.groupId },
    include: {
      items: {
        where: { deletedAt: null, isActive: true },
        select: {
          id: true, furnitureItemId: true, tableProfileId: true,
          x: true, y: true, rotation: true, label: true,
        },
      },
    },
  })
  return NextResponse.json(updated)
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const access = await loadGroupAccess(_req, params, 'floorplans.plans.edit')
  if (!access.ok) return access.response

  await prisma.$transaction(async (tx) => {
    await tx.setupItem.updateMany({
      where: { tableGroupId: params.groupId, deletedAt: null },
      data: { tableGroupId: null },
    })
    await tx.tableGroup.update({
      where: { id: params.groupId },
      data: { deletedAt: new Date() },
    })
  })

  return NextResponse.json({ success: true })
}
