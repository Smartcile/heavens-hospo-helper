import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { staffHasPermission } from '@/lib/permissions'
import { checkAvailability } from '@/lib/booking-availability'
import { resolvePlacedFurniture } from '@/lib/furniture-server'
import { isVenueLocked, resolveScopedVenueId } from '@/lib/venue-scope'

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { searchParams } = new URL(req.url)
  const date = searchParams.get('date')
  const startTime = searchParams.get('startTime')
  const endTime = searchParams.get('endTime')
  const partySize = parseInt(searchParams.get('partySize') || '0')
  const requestedVenue = searchParams.get('venueId')
  if (!isVenueLocked(session) && !requestedVenue) {
    return NextResponse.json({ error: 'venueId is required' }, { status: 400 })
  }
  const scopedVenue = resolveScopedVenueId(session, req, requestedVenue)
  if ('error' in scopedVenue) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scopedVenue.venueId
  const allowed =
    (await staffHasPermission(session.user.id, venueId, 'bookings.bookings.view')) ||
    (await staffHasPermission(session.user.id, venueId, 'bookings.bookings.create')) ||
    (await staffHasPermission(session.user.id, venueId, 'bookings.bookings.edit'))
  if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  if (!date || !startTime || !endTime || !partySize || !venueId) {
    return NextResponse.json({ error: 'date, startTime, endTime, partySize, and venueId are required' }, { status: 400 })
  }

  const slot = { date, startTime, endTime }

  const [existingBookings, setups] = await Promise.all([
    prisma.booking.findMany({
      where: {
        deletedAt: null,
        venueId,
        date: new Date(date),
        status: { notIn: ['CANCELLED', 'NO_SHOW'] },
      },
      select: {
        id: true,
        date: true,
        startTime: true,
        endTime: true,
        partySize: true,
        tables: { select: { setupItemId: true } },
      },
    }),
    prisma.floorPlanSetup.findMany({
      where: { deletedAt: null, floorPlan: { venueId, deletedAt: null } },
      include: {
        items: {
          where: { deletedAt: null },
          include: {
            furnitureItem: {
              select: {
                id: true, name: true, elementWidth: true, elementDepth: true,
                elementShape: true, elementVertices: true, defaultColour: true,
                defaultChairCount: true, seatingDensity: true, maxHeadChairs: true,
              },
            },
            tableProfile: {
              select: { id: true, name: true, capacity: true, chairCount: true, width: true, depth: true, colour: true },
            },
          },
          orderBy: { sortOrder: 'asc' },
        },
      },
    }),
  ])

  // Convert DB dates to strings for the pure availability check
  const bookings = existingBookings.map((b) => ({
    id: b.id,
    date: typeof b.date === 'string' ? b.date : (b.date as Date).toISOString().slice(0, 10),
    startTime: b.startTime,
    endTime: b.endTime,
    partySize: b.partySize,
    tables: b.tables,
  }))

  const setupInfos = setups.map((s) => ({
    id: s.id,
    name: s.name,
    // Placements whose furniture is gone can't seat anyone, so they're left out
    // of availability rather than counted as free tables.
    tables: s.items.flatMap((i) => {
      const f = resolvePlacedFurniture(i)
      if (!f) return []
      return [{
        id: i.id,
        profile: {
          id: f.id,
          name: f.name,
          capacity: i.tableProfile?.capacity ?? f.chairCount,
          chairCount: f.chairCount,
          width: f.width,
          depth: f.depth,
          colour: f.colour,
        },
        assignedNumber: i.assignedNumber,
      }]
    }),
  }))

  const results = checkAvailability(slot, partySize, setupInfos, bookings)

  return NextResponse.json({
    slot,
    partySize,
    setups: results.map((r) => ({
      id: r.setup.id,
      name: r.setup.name,
      available: r.available,
      availableTables: r.availableTableCount,
      totalCapacity: r.totalCapacity,
    })),
  })
}
