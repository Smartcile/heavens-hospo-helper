import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { matchSalesToItems, salesDateRangeError, salesRangeWarning } from '@/lib/swiftpos'
import { parseLocationValues, parseTerminalValues } from '@/lib/swiftpos-multi'
import { runSwiftPosSalesReport } from '@/lib/swiftpos-sales.server'
import { computeSwiftPosConsumption } from '@/lib/swiftpos-consumption.server'
import { summariseServes } from '@/lib/menu-serves'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import { SWIFTPOS_SALES_CACHE_TTL_MS, swiftPosSalesCache } from '@/lib/swiftpos-route-cache.server'
import { swiftPosConnectionFingerprint, swiftPosConnectionFromVenue } from '@/lib/swiftpos-auth.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'

// What the POS sold for a date range, matched to products — the input to stock
// consumption. Reads SwiftDOSnet's /api/analytics/sales (groupBy=product) and
// joins each sale's Inventory_Code to a MenuItem via MenuItem.swiftPosId.
//
// PR 3 of #221: `location` (SwiftPOS Location_Number) and `terminal` are
// repeatable, so a combined report is one call per combination (cap 16,
// concurrency 4) merged by inventory code. A failed combination is reported per
// group and never folded into a "complete" total; a truncated page or a wide
// range marks the report incomplete. See MENUS.md §8 and SOP-SWIFTPOS.md.
//
// The plan/fan-out/merge lives in `lib/swiftpos-sales.server.ts` (Phase 0 of
// #269) so meeting metrics can read the same report without copying it.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'ops.inventory.view')
  if (denied) return denied

  // Same scoping rule as the staff / menu-links / dockets routes: a MANAGER is
  // bound to the active venue cookie, an ADMIN must name an accessible venue.
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      id: true,
      swiftPosBaseUrl: true,
      timezone: true,
      swiftPosLastCheck: true,
      swiftPosAuthMode: true,
      swiftPosAuthToken: true,
    },
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  if (!venue.swiftPosBaseUrl) {
    return NextResponse.json(
      { error: 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE' },
      { status: 400 },
    )
  }

  const today = formatDateKey(getTodayDate(venue.timezone))
  const from = req.nextUrl.searchParams.get('from') || today
  const to = req.nextUrl.searchParams.get('to') || today

  const dateError = salesDateRangeError(from, to)
  if (dateError) return NextResponse.json({ error: dateError }, { status: 400 })

  // `location` / `terminal` are repeatable (and commas are accepted); the values
  // are POS numbers, never names, so a typo must 400 rather than silently
  // dropping a location from the total.
  const locations = parseLocationValues(req.nextUrl.searchParams.getAll('location'))
  if (locations.invalid.length > 0) {
    return NextResponse.json(
      { error: `LOCATION MUST BE A POSITIVE NUMBER — ${locations.invalid.join(', ')}` },
      { status: 400 },
    )
  }
  const terminals = parseTerminalValues(req.nextUrl.searchParams.getAll('terminal'))
  if (terminals.invalid.length > 0) {
    return NextResponse.json(
      { error: `TERMINAL MUST BE A POSITIVE NUMBER — ${terminals.invalid.join(', ')}` },
      { status: 400 },
    )
  }

  // Identity is checked BEFORE the cache (mirrors dockets): a cached report
  // must never skip a MISMATCH / AUTH_REQUIRED 409. The identity cache makes
  // this cheap, and runSwiftPosSalesReport keeps its internal check.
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

  const useDrawdown = req.nextUrl.searchParams.get('drawdown') === '1'
  const force = req.nextUrl.searchParams.get('refresh') === '1'

  // Short shared cache around the vendor read only — after every auth, grant,
  // venue, identity and validation guard. Local product matching below is
  // cheap and always recomputed; the response keeps the original vendor fetch
  // time. `drawdown` only affects local post-processing, so it is not keyed.
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:sales',
    venueId,
    query: {
      from,
      to,
      location: locations.ids,
      terminal: terminals.ids,
    },
    fingerprint: swiftPosConnectionFingerprint(venue),
  })
  const loaded = await swiftPosSalesCache.getOrLoad(
    cacheKey,
    SWIFTPOS_SALES_CACHE_TTL_MS,
    async () => {
      const report = await runSwiftPosSalesReport({
        venueId,
        from,
        to,
        locations: locations.ids,
        terminals: terminals.ids,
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

  const { combined, durationMs } = report
  const items = await prisma.menuItem.findMany({
    where: { venueId, deletedAt: null },
    select: {
      id: true,
      name: true,
      swiftPosId: true,
      serves: {
        where: { deletedAt: null },
        orderBy: { sortOrder: 'asc' },
        select: {
          method: true,
          label: true,
          qty: true,
          uom: { select: { name: true } },
          recipe: { select: { name: true } },
          inventoryItem: { select: { name: true } },
        },
      },
    },
  })

  const match = matchSalesToItems(combined.sales, items)
  const servesById = new Map(items.map((i) => [i.id, summariseServes(i.serves)]))

  // Per-call rows stay separate for the UI; only the merged set feeds the match
  // and the drawdown, so a sold-everywhere product is never double-counted.
  const groups = combined.groups.map((group) => {
    const groupMatch = matchSalesToItems(group.sales, items)
    return {
      label: group.label,
      locationId: group.locationId,
      locationName: group.locationName,
      terminalId: group.terminalId,
      terminalName: group.terminalName,
      ok: group.ok,
      error: group.error,
      truncated: group.truncated,
      totalQty: group.totalQty,
      matchedQty: groupMatch.matchedQty,
      matchedCount: groupMatch.matched.length,
      unmatchedCount: groupMatch.unmatched.length,
      rows: group.rowCount,
    }
  })

  const warnings = [salesRangeWarning(from, to)].filter((w): w is string => Boolean(w))

  // ?drawdown=1 also expands every matched sale through its serves into the
  // stock it would consume (the consumption report).
  const consumption = useDrawdown
    ? await computeSwiftPosConsumption(venueId, combined.sales)
    : null

  return NextResponse.json({
    from,
    to,
    fetchedAt: new Date(fetchedAt).toISOString(),
    products: items.length,
    mapped: items.filter((i) => i.swiftPosId).length,
    totalQty: match.totalQty,
    matchedQty: match.matchedQty,
    matched: match.matched.map((m) => ({
      ...m,
      serveSummary: m.itemId ? servesById.get(m.itemId) ?? null : null,
    })),
    unmatched: match.unmatched,
    // A SwiftPOS code carried by several local products is surfaced, never
    // resolved by silently picking one (the MENU LINKS rule).
    duplicates: match.duplicates,
    ambiguous: match.ambiguous,
    // Multi-location detail (PR 3). `complete` is false whenever a combination
    // failed or a call was truncated, so the total is never presented as whole.
    filter: { locations: locations.ids, terminals: terminals.ids },
    calls: combined.calls,
    durationMs,
    partial: combined.partial,
    truncated: combined.truncated,
    complete: combined.complete,
    groups,
    failures: groups.filter((group) => !group.ok),
    warnings,
    ...(consumption ? { consumption } : {}),
  })
}
