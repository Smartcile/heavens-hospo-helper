import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import { swiftPosConnectionFingerprint, swiftPosConnectionFromVenue } from '@/lib/swiftpos-auth.server'
import { clampDocketRefreshSeconds, normaliseDocketMinutes } from '@/lib/swiftpos-dockets'
import { loadKitchenDockets } from '@/lib/swiftpos-dockets.server'

// Live kitchen dockets — the open sales SwiftDOSnet reads straight from the POS.
// Proxied server-side with the venue's stored Bearer token when auth is
// configured (the browser never calls SwiftDOSnet directly). Default window is
// the last 60 minutes; `?minutes=0` returns every line on the open sales.
// The shared ~4 s vendor cache (lib/swiftpos-dockets.server.ts) plus the
// additive `freshness` marker (vendor /api/health `tabletracking` source) make
// a 5 s client poll safe. `?refresh=1` bypasses the cache. See MENUS.md §8 and
// SOP-SWIFTPOS.md §6.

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
      swiftPosDocketRefreshSeconds: true,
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
  let loaded
  try {
    loaded = await loadKitchenDockets({
      connection: linked.connection,
      venueId,
      fingerprint: swiftPosConnectionFingerprint(venue),
      minutes,
      timezone: venue.timezone,
      force,
    })
  } catch (e) {
    const failure = swiftPosFailureResponse(e)
    return NextResponse.json(failure.body, { status: failure.status })
  }

  const fetchedAtIso = new Date(loaded.fetchedAt).toISOString()
  return NextResponse.json(
    {
      venueId,
      venueName: venue.name,
      minutes,
      refreshSeconds: clampDocketRefreshSeconds(venue.swiftPosDocketRefreshSeconds),
      from: loaded.from,
      to: loaded.to,
      // Keep `generatedAt` for existing callers; `fetchedAt` is the vendor read time.
      generatedAt: fetchedAtIso,
      fetchedAt: fetchedAtIso,
      freshness: loaded.freshness,
      cached: loaded.cached,
      dockets: loaded.dockets,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
