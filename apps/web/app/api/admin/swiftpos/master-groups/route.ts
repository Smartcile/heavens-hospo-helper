import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { fetchProducts, swiftPosFailureResponse } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { buildMasterGroupOptions } from '@/lib/swiftpos-master-groups'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  SWIFTPOS_MASTER_GROUPS_CACHE_TTL_MS,
  swiftPosMasterGroupsCache,
} from '@/lib/swiftpos-route-cache.server'

// Distinct SwiftPOS master groups ({ key, name }) for the venue's master-group
// → location attribution editor (#482). Read-only vendor GET /api/products
// (paged, cached ~5 min per venue + connection fingerprint). Fails soft with a
// clear `state` so the editor can keep showing saved keys: NOT_CONFIGURED /
// AUTH_FAILED / ERROR never pretend to be a complete OK list.
// Guard: session → ops.inventory.view → scoped venue (MANAGER venue-locked) →
// grant at the resolved venue → connection + identity guard → cache.

const NO_STORE = { 'Cache-Control': 'no-store' }

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: NO_STORE })
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return json({ error: 'Unauthorized' }, 401)
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return json({ error: 'Forbidden' }, 403)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const venueId = scoped.venueId

  if (!(await canAccessAtVenue(session, venueId, 'ops.inventory.view'))) {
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
    return json({ state: 'ERROR', ...base, groups: [], error: resolved.error }, resolved.status)
  }
  const linked = resolved.context.connection
  if (!linked || !resolved.context.baseUrl) {
    return json({
      state: 'NOT_CONFIGURED',
      ...base,
      groups: [],
      error: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
    })
  }

  // Identity is verified before the cache (mirrors the other SwiftPOS reads).
  const identity = await resolveSwiftPosIdentity(linked)
  if (!identity.canProceed) {
    return json({
      state: 'AUTH_FAILED',
      ...base,
      groups: [],
      error: identity.message,
      identity,
    })
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1'
  const key = buildCacheKey({
    scope: 'swiftpos:master-groups',
    venueId,
    query: {},
    fingerprint: resolved.context.fingerprint,
  })
  try {
    const loaded = await swiftPosMasterGroupsCache.getOrLoad(
      key,
      SWIFTPOS_MASTER_GROUPS_CACHE_TTL_MS,
      async () => {
        const fetched = await fetchProducts(linked)
        return {
          groups: buildMasterGroupOptions(fetched.rows),
          truncated: fetched.truncated,
        }
      },
      { force },
    )
    return json({
      state: 'OK',
      ...base,
      groups: loaded.value.groups,
      truncated: loaded.value.truncated,
      cached: loaded.cached,
    })
  } catch (e) {
    const failure = swiftPosFailureResponse(e)
    const authFailed = failure.body.authFailed === true
    return json({
      state: authFailed ? 'AUTH_FAILED' : 'ERROR',
      ...base,
      groups: [],
      ...failure.body,
    })
  }
}
