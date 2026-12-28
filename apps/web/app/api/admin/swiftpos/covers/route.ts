import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { parseCoversQuery } from '@/lib/swiftpos-covers'
import { runSwiftPosCoversReport } from '@/lib/swiftpos-covers.server'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { SWIFTPOS_COVERS_CACHE_TTL_MS, swiftPosCoversCache } from '@/lib/swiftpos-route-cache.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'

// Guest covers (receipt-header visitation) from SwiftDOSnet's
// GET /api/analytics/covers. Read-only: nothing is written to SwiftDOSnet or
// anywhere locally. Blank dates default to venue-local today. Strict query
// validation runs before any vendor call (unknown groupBy, repeated/comma
// filters, invalid dates and bad/overlapping comparisons are 400s); the shared
// ~60 s vendor cache sits after every auth, grant, venue, scope, validation and
// identity guard. `?refresh=1` bypasses the cache. See SOP-SWIFTPOS.md and
// MENUS.md §8.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  // Same scoping rule as the sales / dockets / staff / menu-links routes: a
  // MANAGER is bound to the active venue cookie, an ADMIN must name an
  // accessible venue.
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'ops.inventory.view'))) {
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
  if (!resolved.context.connection || !resolved.context.baseUrl) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const today = formatDateKey(getTodayDate(venue.timezone))
  const parsed = parseCoversQuery(req.nextUrl.searchParams, { today })
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const query = parsed.query

  // Identity is checked BEFORE the cache (mirrors sales/dockets): a cached
  // report must never skip a MISMATCH / AUTH_REQUIRED 409. The identity cache
  // makes this cheap, and runSwiftPosCoversReport keeps its internal check.
  const identity = await resolveSwiftPosIdentity(resolved.context.connection)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1'

  // Short shared cache around the vendor read only — after every guard. Only
  // successful reports are stored; `?refresh=1` bypasses the fresh entry while
  // single-flight still coalesces a burst. The original fetch time is kept.
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:covers',
    venueId,
    query: {
      from: query.from,
      to: query.to,
      groupBy: query.groupBy,
      location: query.location,
      terminal: query.terminal,
      clerk: query.clerk,
      table: query.table,
      compareFrom: query.compareFrom,
      compareTo: query.compareTo,
    },
    fingerprint: resolved.context.fingerprint,
  })
  const loaded = await swiftPosCoversCache.getOrLoad(
    cacheKey,
    SWIFTPOS_COVERS_CACHE_TTL_MS,
    async () => {
      const report = await runSwiftPosCoversReport({
        venueId,
        query,
        venue,
      })
      return { report, fetchedAt: Date.now() }
    },
    { force, cacheIf: (entry) => entry.report.ok },
  )
  const { report, fetchedAt } = loaded.value
  if (!report.ok) {
    return NextResponse.json(report.body, { status: report.status })
  }

  const fetchedAtIso = new Date(fetchedAt).toISOString()
  return NextResponse.json(
    {
      venueId,
      venueName: venue.name,
      from: query.from,
      to: query.to,
      groupBy: query.groupBy,
      filter: {
        location: query.location,
        terminal: query.terminal,
        clerk: query.clerk,
        table: query.table,
      },
      compare:
        query.compareFrom && query.compareTo
          ? { from: query.compareFrom, to: query.compareTo }
          : null,
      rows: report.report.rows,
      totals: report.report.totals,
      comparison: report.report.comparison,
      truncated: report.report.truncated,
      durationMs: report.durationMs,
      fetchedAt: fetchedAtIso,
      cached: loaded.cached,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
