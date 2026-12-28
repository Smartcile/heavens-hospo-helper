import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { floorPlanSetupWhereForVenue } from '@/lib/floorplan-scope.server'
import { isVenueLocked, sessionCanAccessVenue } from '@/lib/venue-scope'

/**
 * Venue-scoped floor plan setups, for pickers (Services → TABLE PLAN).
 * Lightweight on purpose: id + name + plan only, no items.
 */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'floorplans.plans.view')
  if (denied) return denied

  const { searchParams } = new URL(req.url)
  const venueId =
    isVenueLocked(session) ? session.user.venueId : searchParams.get('venueId')

  if (!venueId) return NextResponse.json({ error: 'venueId required' }, { status: 400 })
  if (!sessionCanAccessVenue(session, venueId)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  if (!(await staffHasPermission(session.user.id, venueId, 'floorplans.plans.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const setups = await prisma.floorPlanSetup.findMany({
    // Plans owned by this venue, plus setups for a room shared into it (#318).
    where: await floorPlanSetupWhereForVenue(venueId),
    select: {
      id: true,
      name: true,
      roomName: true,
      areaId: true,
      guestCapacity: true,
      setupStyle: true,
      imageUrls: true,
      floorPlan: { select: { id: true, name: true, slug: true, venueId: true } },
    },
    orderBy: [{ floorPlan: { isDefault: 'desc' } }, { floorPlan: { name: 'asc' } }, { name: 'asc' }],
  })

  return NextResponse.json(
    setups.map(({ floorPlan, ...setup }) => {
      const isOwner = floorPlan.venueId === venueId
      return {
        ...setup,
        // #353: a receiving venue keeps the room metadata (name/pax/style) but
        // never the owner's dressed-room photos, and cannot edit the owner's
        // setup presentation.
        imageUrls: isOwner ? setup.imageUrls : [],
        floorPlan: { id: floorPlan.id, name: floorPlan.name, slug: floorPlan.slug },
        isOwner,
      }
    }),
  )
}
