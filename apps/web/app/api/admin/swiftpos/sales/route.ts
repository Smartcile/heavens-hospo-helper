import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { guardAccess } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { fetchProductSales, isSwiftPosAuthFailure } from '@/lib/swiftpos.server'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  matchSalesToItems,
  salesDateRangeError,
  salesRangeWarning,
} from '@/lib/swiftpos'
import {
  SWIFTPOS_REPORT_CONCURRENCY,
  buildSalesReportPlan,
  mapWithConcurrency,
  mergeSalesReport,
  parseLocationValues,
  parseTerminalValues,
  type SwiftPosGroupOutcome,
} from '@/lib/swiftpos-multi'
import {
  EMPTY_LOOKUP_OPTIONS,
  parseLookupOptions,
  type SwiftPosLookupOptions,
} from '@/lib/swiftpos-connection'
import { computeSwiftPosConsumption } from '@/lib/swiftpos-consumption.server'
import { summariseServes } from '@/lib/menu-serves'
import { getTodayDate } from '@/lib/utils'
import { formatDateKey } from '@/lib/scheduling'

/**
 * SwiftDOSnet takes ONE `location` per call today. Flip this when the vendor
 * ships a repeatable `location` parameter: the plan then makes one call per
 * terminal with every selected location, and the UI needs no change.
 */
const REPEATABLE_LOCATION = false

/** The labels cached by the connection check — no extra POS call per report. */
function cachedLookupOptions(cached: unknown): SwiftPosLookupOptions {
  if (!cached || typeof cached !== 'object' || Array.isArray(cached)) return EMPTY_LOOKUP_OPTIONS
  return parseLookupOptions((cached as Record<string, unknown>).options)
}

// What the POS sold for a date range, matched to products — the input to stock
// consumption. Reads SwiftDOSnet's /api/analytics/sales (groupBy=product) and
// joins each sale's Inventory_Code to a MenuItem via MenuItem.swiftPosId.
//
// PR 3 of #221: `location` (SwiftPOS Location_Number) and `terminal` are
// repeatable, so a combined report is one call per combination (cap 16,
// concurrency 4) merged by inventory code. A failed combination is reported per
// group and never folded into a "complete" total; a truncated page or a wide
// range marks the report incomplete. See MENUS.md §8 and SOP-SWIFTPOS.md.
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
    select: { id: true, swiftPosBaseUrl: true, timezone: true, swiftPosLastCheck: true },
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

  const plan = buildSalesReportPlan(locations.ids, terminals.ids, {
    repeatableLocation: REPEATABLE_LOCATION,
  })
  if (!plan.ok) return NextResponse.json({ error: plan.error }, { status: 422 })

  // Prove the target is SwiftDOSnet before calling it. MISSING (older build)
  // and UNREACHABLE proceed; a wrong service, a version mismatch or a vendor
  // AUTH REQUIRED mode fails closed instead of firing doomed requests.
  const identity = await resolveSwiftPosIdentity(venue.swiftPosBaseUrl)
  if (!identity.canProceed) {
    return NextResponse.json({ error: identity.message, identity }, { status: 409 })
  }

  const baseUrl = venue.swiftPosBaseUrl
  const startedAt = Date.now()
  let results: SwiftPosGroupOutcome[]
  try {
    results = await mapWithConcurrency(
      plan.targets,
      SWIFTPOS_REPORT_CONCURRENCY,
      async (target): Promise<SwiftPosGroupOutcome> => {
        try {
          const fetched = await fetchProductSales(baseUrl, from, to, {
            location: target.location,
            terminal: target.terminal,
            locations: target.locations,
          })
          return { target, sales: fetched.sales, truncated: fetched.truncated, error: null }
        } catch (e) {
          // Auth is global, not per location: abort the whole report.
          if (isSwiftPosAuthFailure(e)) throw e
          return { target, sales: null, error: (e as Error).message }
        }
      },
    )
  } catch (e) {
    if (isSwiftPosAuthFailure(e)) {
      return NextResponse.json(
        { error: `AUTH FAILED — CHECK THE SWIFTPOS LINK: ${(e as Error).message}` },
        { status: 502 },
      )
    }
    return NextResponse.json(
      { error: `COULD NOT REACH SWIFTDOSNET: ${(e as Error).message}` },
      { status: 502 },
    )
  }
  const durationMs = Date.now() - startedAt

  // Every combination failed — there is no honest total to return.
  if (!results.some((result) => result.sales !== null)) {
    return NextResponse.json(
      {
        error: `COULD NOT REACH SWIFTDOSNET: ${results[0]?.error ?? 'UNKNOWN ERROR'}`,
        failures: results.map((result) => ({
          locationId: result.target.location,
          terminalId: result.target.terminal,
          error: result.error,
        })),
        calls: results.length,
        durationMs,
      },
      { status: 502 },
    )
  }

  const options = cachedLookupOptions(venue.swiftPosLastCheck)
  const combined = mergeSalesReport(results, options)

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
  const consumption =
    req.nextUrl.searchParams.get('drawdown') === '1'
      ? await computeSwiftPosConsumption(venueId, combined.sales)
      : null

  return NextResponse.json({
    from,
    to,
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
