import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import {
  SwiftPosHttpError,
  fetchMemberTypes,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
} from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  SWIFTPOS_MEMBER_LOOKUPS_CACHE_TTL_MS,
  swiftPosMemberLookupsCache,
} from '@/lib/swiftpos-route-cache.server'

// Member type/status lookup labels for the Settings → SWIFT POS → MEMBERS
// mapping editor (#550, paired Smartcile/SwiftDOSnet#90). Read-only vendor GET
// `/api/members/types`, cached ~5 min per venue + connection fingerprint.
// Fails soft with a clear `state` so the editor keeps the saved mapping
// editable as number inputs: NOT_CONNECTED / AUTH_FAILED / NOT_AVAILABLE (old
// build 404) / UNAVAILABLE never pretend to be a complete OK list.
// Guard: session → customers.customers.view → scoped venue (MANAGER
// venue-locked) → grant at the resolved venue → shared connection + identity
// guard → cache.

const NO_STORE = { 'Cache-Control': 'no-store' }
const EMPTY_LOOKUPS = { types: [], statuses: [] }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'customers.customers.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return json({ error: 'Forbidden' }, 403)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'customers.customers.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!(await canAccessAtVenue(session, venueId, 'customers.customers.view'))) {
    return json({ error: 'Forbidden' }, 403)
  }

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: SWIFTPOS_CONSUMER_SELECT,
  })
  if (!venue) return json({ error: 'Venue not found' }, 404)

  const base = { venueId, venueName: venue.name }
  const resolved = await resolveSwiftPosVenue(venueId, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  if (!resolved.ok) {
    // A broken shared source fails closed — never silently falls back.
    return json(
      { state: 'ERROR', ...base, ...EMPTY_LOOKUPS, cached: false, error: resolved.error },
      resolved.status,
    )
  }
  const linked = resolved.context.connection
  if (!linked || !resolved.context.baseUrl) {
    return json({
      state: 'NOT_CONNECTED',
      ...base,
      ...EMPTY_LOOKUPS,
      cached: false,
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    })
  }

  // Identity is verified before the cache (mirrors the other SwiftPOS reads).
  const identity = await resolveSwiftPosIdentity(linked)
  if (!identity.canProceed) {
    return json({
      state: 'AUTH_FAILED',
      ...base,
      ...EMPTY_LOOKUPS,
      cached: false,
      error: identity.message,
      ...(identity.status === 'AUTH_REQUIRED' ? { authFailed: true } : {}),
      identity,
    })
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  const key = buildCacheKey({
    scope: 'swiftpos:member-lookups',
    venueId,
    query: {},
    fingerprint: resolved.context.fingerprint,
  })
  try {
    const loaded = await swiftPosMemberLookupsCache.getOrLoad(
      key,
      SWIFTPOS_MEMBER_LOOKUPS_CACHE_TTL_MS,
      async () => {
        const lookups = await fetchMemberTypes(linked)
        return { types: lookups.types, statuses: lookups.statuses }
      },
      { force },
    )
    return json({
      state: 'OK',
      ...base,
      types: loaded.value.types,
      statuses: loaded.value.statuses,
      cached: loaded.cached,
    })
  } catch (e) {
    if (e instanceof SwiftPosHttpError && e.status === 404) {
      const buildSuffix = identity.build ? ` — BUILD ${identity.build}` : ''
      return json({
        state: 'NOT_AVAILABLE',
        ...base,
        ...EMPTY_LOOKUPS,
        cached: false,
        error: `SWIFTPOS MEMBER LOOKUPS ARE NOT AVAILABLE ON THIS SWIFTDOSNET BUILD${buildSuffix}`,
        ...(identity.build ? { build: identity.build } : {}),
      })
    }
    if (isSwiftPosAuthFailure(e)) {
      const failure = swiftPosFailureResponse(e)
      return json({
        state: 'AUTH_FAILED',
        ...base,
        ...EMPTY_LOOKUPS,
        cached: false,
        ...failure.body,
      })
    }
    if (e instanceof SyntaxError) {
      return json({
        state: 'UNAVAILABLE',
        ...base,
        ...EMPTY_LOOKUPS,
        cached: false,
        error: 'SWIFTDOSNET RETURNED AN INVALID MEMBER LOOKUPS RESPONSE',
      })
    }
    const failure = swiftPosFailureResponse(e)
    const detail = failure.body.error
    return json({
      state: 'UNAVAILABLE',
      ...base,
      ...EMPTY_LOOKUPS,
      cached: false,
      error:
        typeof detail === 'string' && detail.trim()
          ? detail.trim()
          : 'COULD NOT REACH SWIFTDOSNET',
    })
  }
}
