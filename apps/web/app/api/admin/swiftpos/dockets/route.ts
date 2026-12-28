import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  OPEN_DOCKETS_NOT_LOCATION_FILTERED_NOTE,
  clampDocketRefreshSeconds,
  normaliseDocketMinutes,
} from '@/lib/swiftpos-dockets'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { loadKitchenDockets } from '@/lib/swiftpos-dockets.server'
import { parseLocationFilterParams } from '@/lib/swiftpos-location-filter'

// Live kitchen dockets — the open-table sales PLUS straight / table-0 sales
// (paid-dockets) SwiftDOSnet reads straight from the POS. Proxied server-side
// with the venue's stored Bearer token when auth is configured (the browser
// never calls SwiftDOSnet directly). Default window is the last 60 minutes;
// `?minutes=0` returns every line on the open sales and the last 24 h of paid
// receipts. `dockets` stays the open-table list (backward compatible) and
// `straightDockets` adds the table-0 tickets; `straight` reports the paid
// source's availability/truncation/cleared cutoff, `dietary` maps normalised
// inventory codes to local menu allergens, `composition` maps normalised
// inventory codes / PLU text to local parent/component option groups (#467
// PR4 — cook totals are computed client-side from the same poll), and each
// line carries its HHH-local KVS status/statusAt/who. The shared ~4 s vendor cache
// (lib/swiftpos-dockets.server.ts) plus the additive `freshness` marker
// (vendor /api/health `tabletracking` source) make a 5 s client poll safe;
// line states are merged AFTER the cache. `?refresh=1` bypasses the cache.
// #630 adds the HOSPO `printGroups` list and a resolved `printGroupId` on every
// line (category move > raw printGroupNumber > label; instructions follow their
// dish; null = UNMAPPED), resolved post-cache and best-effort.
// See MENUS.md §8 and SOP-SWIFTPOS.md §6.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'orders.orders.view')
  if (denied) return denied

  const parsedLocations = parseLocationFilterParams(req.nextUrl.searchParams)
  if (!parsedLocations.ok) {
    return NextResponse.json(
      { error: parsedLocations.error },
      { status: 422, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  const appliedLocations = parsedLocations.locations

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'orders.orders.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status })
  }
  if (!resolved.context.connection) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const identity = await resolveSwiftPosIdentity(resolved.context.connection)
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
      connection: resolved.context.connection,
      venueId,
      fingerprint: resolved.context.fingerprint,
      minutes,
      timezone: venue.timezone,
      force,
      locations: appliedLocations,
    })
  } catch (e) {
    const failure = swiftPosFailureResponse(e)
    return NextResponse.json(failure.body, { status: failure.status })
  }

  let canUpdate = false
  try {
    canUpdate = await canAccessAtVenue(session, venueId, 'orders.orders.status')
  } catch {
    canUpdate = false
  }

  const fetchedAtIso = new Date(loaded.fetchedAt).toISOString()
  return NextResponse.json(
    {
      venueId,
      venueName: venue.name,
      minutes,
      refreshSeconds: clampDocketRefreshSeconds(resolved.context.config.docketRefreshSeconds),
      from: loaded.from,
      to: loaded.to,
      // Keep `generatedAt` for existing callers; `fetchedAt` is the vendor read time.
      generatedAt: fetchedAtIso,
      fetchedAt: fetchedAtIso,
      freshness: loaded.freshness,
      cached: loaded.cached,
      canUpdate,
      appliedLocations,
      // Open-table dockets now carry a location (shown on cards, #630) but the
      // dashboard location filter still narrows straight receipts only — keep
      // the visible note, with wording that no longer says "no location".
      openDocketsNote:
        appliedLocations.length > 0 ? OPEN_DOCKETS_NOT_LOCATION_FILTERED_NOTE : null,
      dockets: loaded.dockets,
      straightDockets: loaded.straightDockets,
      straight: loaded.straight,
      dietary: loaded.dietary,
      composition: loaded.composition,
      printGroups: loaded.printGroups,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
