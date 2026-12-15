import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { fetchKitchenDockets, swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import { swiftPosConnectionFingerprint, swiftPosConnectionFromVenue } from '@/lib/swiftpos-auth.server'
import { docketWindow, normaliseDocketMinutes } from '@/lib/swiftpos-dockets'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { SWIFTPOS_DOCKETS_CACHE_TTL_MS, swiftPosDocketsCache } from '@/lib/swiftpos-route-cache.server'

// Live kitchen dockets — the open sales SwiftDOSnet reads straight from the POS.
// Proxied server-side with the venue's stored Bearer token when auth is
// configured (the browser never calls SwiftDOSnet directly). Default window is
// the last 60 minutes; `?minutes=0` returns every line on the open sales. See
// MENUS.md §8.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      id: true,
      name: true,
      swiftPosBaseUrl: true,
      swiftPosAuthMode: true,
      swiftPosAuthToken: true,
      timezone: true,
    },
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  const linked = swiftPosConnectionFromVenue(venue)
  if (!linked) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const identity = await resolveSwiftPosIdentity(linked.connection)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  const minutes = normaliseDocketMinutes(req.nextUrl.searchParams.get('minutes'))
  const force = req.nextUrl.searchParams.get('refresh') === '1'

  // ~4 s shared cache around the vendor read only — after every auth, grant,
  // scope and identity guard. The relative window is computed inside the loader
  // and the cached response keeps the original generatedAt/from/to metadata.
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:dockets',
    venueId,
    query: { minutes },
    fingerprint: swiftPosConnectionFingerprint(venue),
  })

  let loaded
  try {
    loaded = await swiftPosDocketsCache.getOrLoad(
      cacheKey,
      SWIFTPOS_DOCKETS_CACHE_TTL_MS,
      async () => {
        const window = docketWindow(Date.now(), venue.timezone, minutes)
        const dockets = await fetchKitchenDockets(linked.connection, window.from, window.to)
        return { dockets, from: window.from, to: window.to, fetchedAt: Date.now() }
      },
      { force },
    )
  } catch (e) {
    const failure = swiftPosFailureResponse(e)
    return NextResponse.json(failure.body, { status: failure.status })
  }

  const { dockets, from, to, fetchedAt } = loaded.value

  return NextResponse.json({
    venueId,
    venueName: venue.name,
    minutes,
    from,
    to,
    generatedAt: new Date(fetchedAt).toISOString(),
    dockets,
  })
}
