import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import type { Session } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import type { Prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { fetchLookups } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  buildSwiftPosHealthSnapshot,
  summariseLookupCounts,
  type SwiftPosHealthSnapshot,
  type SwiftPosLookupCounts,
} from '@/lib/swiftpos-connection'

// The SwiftDOSnet connection check (PR 1 of #221 — contract + identity only).
// POST runs the check: the `/api/version` identity handshake + `/api/lookups`
// reachability (the API's active read path), then caches the snapshot on the
// venue. GET returns that cache — it never calls the POS, so the page cannot
// hammer live SQL. `/api/diagnostics` is not part of the contract.
// See SOP-SWIFTPOS.md.

const VENUE_SELECT = {
  id: true,
  name: true,
  swiftPosBaseUrl: true,
  swiftPosLastCheckAt: true,
  swiftPosLastCheckOk: true,
  swiftPosLastCheck: true,
} as const

const EMPTY_COUNTS: SwiftPosLookupCounts = { locations: 0, terminals: 0, clerks: 0 }

type LoadedVenue = {
  id: string
  name: string
  swiftPosBaseUrl: string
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

async function cacheSnapshot(venueId: string, snapshot: SwiftPosHealthSnapshot): Promise<void> {
  await prisma.venue.update({
    where: { id: venueId },
    data: {
      swiftPosLastCheckAt: new Date(snapshot.checkedAt),
      swiftPosLastCheckOk: snapshot.ok,
      swiftPosLastCheck: snapshot as unknown as Prisma.InputJsonValue,
    },
  })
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
  const baseUrl = venue.swiftPosBaseUrl

  const startedAt = Date.now()
  // Force: TEST CONNECTION must never answer from the short identity cache, and
  // a fresh MISMATCH/AUTH_REQUIRED must replace a cached OK so the data routes
  // see the same verdict within this request.
  const identity = await resolveSwiftPosIdentity(baseUrl, { force: true })
  const checkedAt = new Date().toISOString()

  // A wrong service, an apiVersion drift or a vendor AUTH REQUIRED mode is a
  // contract failure — fail closed and cache the failure so the UI can show it.
  if (!identity.canProceed) {
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt,
      baseUrl,
      identity,
      counts: EMPTY_COUNTS,
      latencyMs: Date.now() - startedAt,
      error: identity.message,
    })
    await cacheSnapshot(venue.id, snapshot)
    return NextResponse.json({ error: identity.message, identity, snapshot }, { status: 409 })
  }

  let counts: SwiftPosLookupCounts
  try {
    const lookups = await fetchLookups(baseUrl)
    counts = summariseLookupCounts(lookups)
  } catch (e) {
    const detail = (e as Error).message
    const snapshot = buildSwiftPosHealthSnapshot({
      checkedAt,
      baseUrl,
      identity,
      counts: EMPTY_COUNTS,
      latencyMs: Date.now() - startedAt,
      error: detail,
    })
    await cacheSnapshot(venue.id, snapshot)
    return NextResponse.json(
      { error: `COULD NOT REACH SWIFTDOSNET: ${detail}`, identity, snapshot },
      { status: 502 },
    )
  }

  const snapshot = buildSwiftPosHealthSnapshot({
    checkedAt,
    baseUrl,
    identity,
    counts,
    latencyMs: Date.now() - startedAt,
  })
  await cacheSnapshot(venue.id, snapshot)

  return NextResponse.json({ ok: true, identity, snapshot })
}
