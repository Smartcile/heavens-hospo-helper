import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { checkSwiftPosVenue } from '@/lib/swiftpos-health.server'
import { swiftPosAuthStatus } from '@/lib/swiftpos-auth.server'

// The SwiftDOSnet connection check (PR 1 of #221 + PR 2 observability).
// POST runs the check: the `/api/version` identity handshake, `/api/lookups`
// reachability (the API's active read path), then the best-effort `/api/health`
// probe with the `/api/status` fallback; the snapshot is cached on the venue.
// GET returns that cache — it never calls the POS, so the page cannot hammer
// live SQL. `/api/diagnostics` is not part of the contract and is never called.
// See SOP-SWIFTPOS.md.

const VENUE_SELECT = {
  id: true,
  name: true,
  swiftPosBaseUrl: true,
  swiftPosAuthMode: true,
  swiftPosAuthToken: true,
  swiftPosTokenUpdatedAt: true,
  swiftPosLastCheckAt: true,
  swiftPosLastCheckOk: true,
  swiftPosLastCheck: true,
} as const

type LoadedVenue = {
  id: string
  name: string
  swiftPosBaseUrl: string
  swiftPosAuthMode: string | null
  swiftPosAuthToken: string | null
  swiftPosTokenUpdatedAt: Date | null
  swiftPosLastCheckAt: Date | null
  swiftPosLastCheckOk: boolean | null
  swiftPosLastCheck: unknown
}

async function loadVenue(
  session: Parameters<typeof resolveScopedVenueId>[0],
  req: NextRequest,
): Promise<{ venue: LoadedVenue } | { error: NextResponse }> {
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) {
    return { error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) }
  }

  const venue = await prisma.venue.findUnique({ where: { id: scoped.venueId }, select: VENUE_SELECT })
  if (!venue) return { error: NextResponse.json({ error: 'Venue not found' }, { status: 404 }) }
  if (!venue.swiftPosBaseUrl) {
    return {
      error: NextResponse.json(
        { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
        { status: 400 },
      ),
    }
  }

  return { venue: { ...venue, swiftPosBaseUrl: venue.swiftPosBaseUrl } }
}

type AuthResult = { session: Session } | { error: NextResponse }

async function authorise(req: NextRequest): Promise<AuthResult> {
  const session = await getServerSession(authOptions)
  if (!session) return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) }
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return { error: denied }
  return { session }
}

export async function GET(req: NextRequest) {
  const auth = await authorise(req)
  if ('error' in auth) return auth.error

  const loaded = await loadVenue(auth.session, req)
  if ('error' in loaded) return loaded.error
  const { venue } = loaded

  return NextResponse.json({
    venueId: venue.id,
    venueName: venue.name,
    baseUrl: venue.swiftPosBaseUrl,
    // Write-only token: only the derived state ever leaves the server.
    ...swiftPosAuthStatus(venue),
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
  const { venue } = loaded

  // Force: TEST CONNECTION must never answer from the short identity cache, and
  // a fresh MISMATCH/AUTH_REQUIRED must replace a cached OK so the data routes
  // see the same verdict within this request.
  const result = await checkSwiftPosVenue(
    {
      id: venue.id,
      swiftPosBaseUrl: venue.swiftPosBaseUrl,
      swiftPosAuthMode: venue.swiftPosAuthMode,
      swiftPosAuthToken: venue.swiftPosAuthToken,
    },
    { now: new Date(), force: true },
  )

  const body = result.ok
    ? {
        ok: true,
        identity: result.snapshot.identity,
        ...swiftPosAuthStatus(venue),
        snapshot: result.snapshot,
      }
    : {
        error: result.error,
        identity: result.snapshot.identity,
        authFailed: result.authFailed,
        ...swiftPosAuthStatus(venue),
        snapshot: result.snapshot,
      }

  return NextResponse.json(body, { status: result.httpStatus })
}
