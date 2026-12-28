import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma, type Prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { checkSwiftPosVenue } from '@/lib/swiftpos-health.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  publicSwiftPosSourceState,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
  type SwiftPosSourceContext,
} from '@/lib/swiftpos-source.server'

// The SwiftDOSnet connection check (PR 1 of #221 + PR 2 observability).
// POST runs the check: the `/api/version` identity handshake, `/api/lookups`
// reachability (the API's active read path), then the best-effort `/api/health`
// probe with the `/api/status` fallback; the snapshot is cached on the venue.
// GET returns that cache — it never calls the POS, so the page cannot hammer
// live SQL. `/api/diagnostics` is not part of the contract and is never called.
// #423: a venue sharing another venue's SwiftPOS resolves the source connection
// through one fail-closed resolver; the snapshot stays on the consumer row and
// the source token/hint is never returned to a receiver.
// See SOP-SWIFTPOS.md.

const VENUE_SELECT = {
  ...SWIFTPOS_CONSUMER_SELECT,
  swiftPosLastCheckAt: true,
  swiftPosLastCheckOk: true,
  swiftPosLastCheck: true,
} as const

type LoadedVenue = Prisma.VenueGetPayload<{ select: typeof VENUE_SELECT }>

function sourceState(context: SwiftPosSourceContext, venueId: string, venueName: string) {
  return {
    venueId,
    venueName,
    baseUrl: context.baseUrl,
    ...publicSwiftPosSourceState(context),
    sharedFrom: context.shared ? context.sourceVenueName : null,
  }
}

async function loadVenue(
  session: Parameters<typeof resolveScopedVenueId>[0],
  req: NextRequest,
): Promise<
  | { venue: NonNullable<LoadedVenue>; context: SwiftPosSourceContext }
  | { error: NextResponse }
> {
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  const venue = await prisma.venue.findUnique({ where: { id: scoped.venueId }, select: VENUE_SELECT })
  if (!venue) return { error: NextResponse.json({ error: 'Venue not found' }, { status: 404 }) }

  const resolved = await resolveSwiftPosVenue(scoped.venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    return { error: NextResponse.json({ error: resolved.error }, { status: resolved.status }) }
  }
  if (!resolved.context.connection) {
    return {
      error: NextResponse.json(
        { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
        { status: 400 },
      ),
    }
  }
  return { venue, context: resolved.context }
}

type AuthResult = { session: Session } | { error: NextResponse }

async function authorise(req: NextRequest): Promise<AuthResult> {
  const session = await getServerSession(authOptions)
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return { error: denied }
  const venueId = resolveScopedVenueId(session, req)
  if (
    'error' in venueId ||
    !(await staffHasPermission(session.user.id, venueId.venueId, 'ops.inventory.view'))
  ) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }
  return { session }
}

export async function GET(req: NextRequest) {
  const auth = await authorise(req)
  if ('error' in auth) return auth.error

  const loaded = await loadVenue(auth.session, req)
  if ('error' in loaded) return loaded.error
  const { venue, context } = loaded

  return NextResponse.json({
    ...sourceState(context, venue.id, venue.name),
    lastCheckAt: venue.swiftPosLastCheckAt,
    lastCheckOk: venue.swiftPosLastCheckOk,
    snapshot: venue.swiftPosLastCheck ?? null,
  })
}

export async function POST(req: NextRequest) {
  const auth = await authorise(req)
  if ('error' in auth) return auth.error

  const loaded = await loadVenue(auth.session, req)
  if ('error' in loaded) return loaded.error
  const { venue, context } = loaded

  // Force: TEST CONNECTION must never answer from the short identity cache, and
  // a fresh MISMATCH/AUTH_REQUIRED must replace a cached OK so the data routes
  // see the same verdict within this request.
  const result = await checkSwiftPosVenue(venue, { now: new Date(), force: true })
  const state = sourceState(context, venue.id, venue.name)

  const body = result.ok
    ? {
        ok: true,
        identity: result.snapshot.identity,
        ...state,
        snapshot: result.snapshot,
      }
    : {
        error: result.error,
        identity: result.snapshot.identity,
        authFailed: result.authFailed,
        ...state,
        snapshot: result.snapshot,
      }

  return NextResponse.json(body, { status: result.httpStatus })
}
