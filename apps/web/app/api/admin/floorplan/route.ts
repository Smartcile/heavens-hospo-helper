import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { getAccessibleVenueIds, resolveVenueScopeIds, venueIdFilter } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied = await guardAccess(session, req, 'floorplans.plans.view')
    if (denied) return denied

    const { searchParams } = new URL(req.url)
    const venueId = searchParams.get('venueId')

    const scope = resolveVenueScopeIds(session, venueId)
    if ('error' in scope) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const allowedScopeVenueIds: string[] = []
    for (const scopeVenueId of scope.venueIds) {
      if (await staffHasPermission(session.user.id, scopeVenueId, 'floorplans.plans.view')) {
        allowedScopeVenueIds.push(scopeVenueId)
      }
    }
    if (allowedScopeVenueIds.length === 0) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    scope.venueIds = allowedScopeVenueIds
    const where: Record<string, unknown> = {
      deletedAt: null,
      venueId: venueIdFilter(scope.venueIds),
    }

    const plans = await prisma.floorPlan.findMany({
      where,
      select: {
        id: true,
        venueId: true,
        name: true,
        slug: true,
        isDefault: true,
        roomWidth: true,
        roomDepth: true,
        gridUnit: true,
        isActive: true,
        createdAt: true,
        _count: { select: { elements: true } },
      },
      orderBy: [{ isDefault: 'desc' }, { name: 'asc' }],
    })

    return NextResponse.json(plans)
  } catch (e: any) {
    console.error('GET /api/admin/floorplan error:', e)
    return NextResponse.json({ error: e?.message ?? 'Internal error' }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const session = await getServerSession(authOptions)
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied = await guardAccess(session, req, 'floorplans.plans.edit')
    if (denied) return denied

    let body: any
    try { body = await req.json() } catch { return NextResponse.json({ error: 'Invalid request body' }, { status: 400 }) }
    const { venueId, name, slug, roomWidth, roomDepth, gridUnit } = body

    if (!venueId || !name?.trim() || !slug?.trim()) {
      return NextResponse.json({ error: 'venueId, name, and slug are required' }, { status: 400 })
    }

    // Same venue gate as the plan PUT/DELETE (#318): a plan may be created or
    // restored only into a venue this session can access.
    if (!getAccessibleVenueIds(session).includes(venueId)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }
    if (!(await staffHasPermission(session.user.id, venueId, 'floorplans.plans.edit'))) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Check slug uniqueness within venue (including soft-deleted records
    // since the DB unique constraint covers them too)
    const existing = await prisma.floorPlan.findFirst({
      where: { venueId, slug: slug.trim().toLowerCase() },
      select: { id: true, deletedAt: true, isDefault: true },
    })

    if (existing) {
      if (existing.deletedAt) {
        // Restore the soft-deleted plan with the same slug. The plan DELETE
        // writes ONE shared timestamp to every row it cascades, so reviving the
        // rows carrying that exact stamp is the precise inverse — anything
        // deleted individually before the plan went is left alone (#291).
        const stamp = existing.deletedAt

        const plan = await prisma.$transaction(async (tx) => {
          // Never demote another live default: if this plan was the default and
          // a replacement already exists, it comes back as a normal plan.
          // Counted inside the transaction so a concurrent promote is seen.
          const anotherDefault = existing.isDefault
            ? await tx.floorPlan.count({
                where: {
                  venueId,
                  isDefault: true,
                  deletedAt: null,
                  id: { not: existing.id },
                },
              })
            : 0

          await tx.floorPlanElement.updateMany({
            where: { floorPlanId: existing.id, deletedAt: stamp },
            data: { deletedAt: null, isActive: true },
          })
          await tx.sectionBoundary.updateMany({
            where: { floorPlanId: existing.id, deletedAt: stamp },
            data: { deletedAt: null },
          })

          const setups = await tx.floorPlanSetup.findMany({
            where: { floorPlanId: existing.id, deletedAt: stamp },
            select: { id: true },
          })
          const setupIds = setups.map((s) => s.id)
          if (setupIds.length > 0) {
            await tx.setupItem.updateMany({
              where: { setupId: { in: setupIds }, deletedAt: stamp },
              data: { deletedAt: null, isActive: true },
            })
            await tx.tableGroup.updateMany({
              where: { setupId: { in: setupIds }, deletedAt: stamp },
              data: { deletedAt: null },
            })
            await tx.floorPlanSetup.updateMany({
              where: { id: { in: setupIds }, deletedAt: stamp },
              data: { deletedAt: null, isActive: true },
            })
          }

          const restoredPlan = await tx.floorPlan.update({
            where: { id: existing.id },
            data: {
              name: String(name).toUpperCase().trim(),
              roomWidth: roomWidth ?? 2000,
              roomDepth: roomDepth ?? 1500,
              gridUnit: gridUnit ?? 50,
              isActive: true,
              isDefault: existing.isDefault && anotherDefault === 0,
              deletedAt: null,
            },
          })
          // Tell the client whether the saved layouts came back or the restore
          // matched no cascade (older-format delete) and a blank default will be
          // created on the next editor open.
          return { restoredPlan, restoredLayouts: setupIds.length }
        })
        return NextResponse.json(
          { ...plan.restoredPlan, restored: true, restoredLayouts: plan.restoredLayouts },
          { status: 201 },
        )
      }
      return NextResponse.json({ error: 'A plan with this slug already exists for this venue' }, { status: 409 })
    }

    // If first plan for venue, auto-set as default
    const count = await prisma.floorPlan.count({ where: { venueId, deletedAt: null } })

    const plan = await prisma.floorPlan.create({
      data: {
        venueId,
        name: String(name).toUpperCase().trim(),
        slug: slug.trim().toLowerCase(),
        isDefault: count === 0,
        roomWidth: roomWidth ?? 2000,
        roomDepth: roomDepth ?? 1500,
        gridUnit: gridUnit ?? 50,
      },
    })

    return NextResponse.json(plan, { status: 201 })
  } catch (e: any) {
    console.error('POST /api/admin/floorplan error:', e)
    return NextResponse.json({ error: e?.message ?? 'Internal error' }, { status: 500 })
  }
}
