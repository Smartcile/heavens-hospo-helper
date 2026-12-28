import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getAccessibleVenueIds } from '@/lib/venue-scope'
import { publicSwiftPosVenue } from '@/lib/swiftpos-auth.server'
import { SWIFTPOS_SOURCE_FIELDS } from '@/lib/swiftpos-source.server'
import { LOCATION_SOURCE_NESTED_SELECT } from '@/lib/location-source.server'
import { serializeVenueForAdmin } from '@/lib/venue-admin-serialization.server'
import { markVenueWorkerProfilesMigrated } from '@/lib/worker-profiles.server'
import { guardGlobalAccess } from '@/lib/permissions'

export async function GET() {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const where = {
    deletedAt: null,
    NOT: { isDemo: true, isActive: false },
    id: { in: getAccessibleVenueIds(session) },
  }

  const venues = await prisma.venue.findMany({
    where,
    include: {
      departments: { where: { deletedAt: null } },
      // #423: needed to resolve effective shared SwiftPOS/location state in one
      // pass; the serialiser strips the nested rows before responding.
      sharedSwiftPosVenue: { select: SWIFTPOS_SOURCE_FIELDS },
      sharedLocationVenue: { select: LOCATION_SOURCE_NESTED_SELECT },
    },
    orderBy: { createdAt: 'asc' },
  })

  // Never serialise the write-only SwiftDOSnet token — only its derived state.
  const serialized = []
  for (const venue of venues) {
    serialized.push(await serializeVenueForAdmin(venue))
  }
  return NextResponse.json(serialized)
}

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  const denied = await guardGlobalAccess(session, 'settings.system.manage')
  if (denied) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json()
  const { name, address, timezone } = body

  if (!name?.trim()) {
    return NextResponse.json({ error: 'Name is required' }, { status: 400 })
  }

  const venue = await prisma.venue.create({
    data: {
      name: String(name).toUpperCase().trim(),
      address: address?.trim() ?? null,
      timezone: timezone ?? 'Pacific/Auckland',
    },
  })
  await markVenueWorkerProfilesMigrated(venue.id)

  return NextResponse.json(await serializeVenueForAdmin(venue), { status: 201 })
}
