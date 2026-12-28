// Server loader for the live staff-on-floor dashboard widget (#369/#627).
//
// Batched DB reads (venue + trading-day clocks + trading-day PUBLISHED roster +
// staff rates/swiftPosId) and a guarded, short-cached SwiftPOS read:
//   - clerk sales (`GET /api/analytics/sales?groupBy=clerk&from=tradingDay&to=tradingDay`)
//   - clerks from `GET /api/lookups` for the unlinked count (team.staff.view)
//   - today's pending sales (`loadPendingSales`) for the predicted labour % (#629)
// The window is the venue trading day (`Venue.swiftPosTradingDayStart` /
// shared source config, default 06:00–06:00). The POS pull is cached ~60 s in
// the shared #374 route cache keyed by resolved venue + trading-day key +
// non-secret connection fingerprint (success-only, `refresh=1` bypass,
// original fetchedAt preserved). Vendor failures become a widget status —
// never a throw that breaks the dashboard.
//
// Permissions are resolved at the RETURNED venue with `canAccessAtVenue` and
// wage/POS/clock/roster/staff fields are stripped server-side before the
// route responds. Prisma/network — never import from a client component.

import { prisma } from '@hospo-ops/db'
import type { Session } from 'next-auth'
import { canAccessAtVenue } from '@/lib/permissions'
import type { DashboardAccessibleVenueRow } from '@/lib/dashboard-all-venues.server'
import { canViewHiddenPay } from '@/lib/pay-visibility.server'
import { zonedTimeToUtc } from '@/lib/weather'
import {
  addTradingDays,
  resolveSwiftPosTradingDayStart,
  tradingDayKey,
  tradingDayKeyToDate,
} from '@/lib/swiftpos-trading-day'
import {
  buildLiveStaffView,
  stripLiveStaffView,
  type LiveStaffAccess,
  type LiveStaffClerkInput,
  type LiveStaffPendingSalesInput,
  type LiveStaffPerson,
  type LiveStaffPosStatus,
  type LiveStaffSalesInput,
  type LiveStaffView,
} from '@/lib/live-staff'
import { resolveSwiftPosIdentity } from '@/lib/swiftpos-identity.server'
import {
  SWIFTPOS_CONSUMER_SELECT,
  resolveSwiftPosVenue,
  type SwiftPosConsumerVenueRow,
} from '@/lib/swiftpos-source.server'
import { staffShareSourceVenueIds, staffVenueAccessWhere } from '@/lib/staff-venues.server'
import { operationalStaffWhere } from '@/lib/staff-profile'
import {
  loadSwiftPosLiveStaffClocks,
  type SwiftPosLiveStaffClocks,
} from '@/lib/swiftpos-timeclock.server'
import {
  fetchClerkSales,
  fetchLookups,
  isSwiftPosAuthFailure,
  swiftPosFailureResponse,
} from '@/lib/swiftpos.server'
import { loadPendingSales } from '@/lib/swiftpos-pending-sales.server'
import { SWIFTPOS_AUTH_FAILED_MESSAGE } from '@/lib/swiftpos-connection'
import { filterClerksForLocations, parseClerks } from '@/lib/swiftpos-staff'
import { loadIgnoredClerkKeys } from '@/lib/swiftpos-staff.server'
import { buildCacheKey } from '@/lib/server-ttl-cache'
import {
  SWIFTPOS_LIVE_STAFF_CACHE_TTL_MS,
  swiftPosLiveStaffCache,
} from '@/lib/swiftpos-route-cache.server'
import {
  filterSwiftPosClocksByLocations,
  mergeClerkSalesCalls,
  type ClerkSalesCallResult,
} from '@/lib/swiftpos-location-filter'
import {
  venueSwiftPosExcludedTableNumbers,
  venueSwiftPosLookupLocations,
} from '@/lib/swiftpos-location-filter.server'
import { SWIFTPOS_REPORT_CONCURRENCY, mapWithConcurrency } from '@/lib/swiftpos-multi'

export interface LoadLiveStaffInput {
  session: Session | null
  venueId: string
  /** Manual REFRESH — bypass the POS cache (still single-flight). */
  refresh?: boolean
  /** Injectable clock for tests. */
  now?: Date
  /** Selected dashboard SwiftPOS locations (#443); empty = all. */
  locations?: number[]
  /**
   * Pre-loaded venue row when called from the ALL VENUES fan-out (#494) —
   * skips the second venue query. Omitted/null keeps the single-venue lookup.
   */
  venue?: DashboardAccessibleVenueRow | null
}

/** The permission set resolved at the venue whose data is returned. */
export async function getLiveStaffAccess(
  session: Session | null,
  venueId: string,
): Promise<LiveStaffAccess> {
  const [clocks, roster, wages, pos, staff] = await Promise.all([
    canAccessAtVenue(session, venueId, 'team.clocks.view'),
    canAccessAtVenue(session, venueId, 'team.roster.view'),
    canAccessAtVenue(session, venueId, 'team.payroll.view'),
    canAccessAtVenue(session, venueId, 'ops.inventory.view'),
    canAccessAtVenue(session, venueId, 'team.staff.view'),
  ])
  return { clocks, roster, wages, pos, staff }
}

function loadClockRows(venueId: string, dayStart: Date, dayEnd: Date) {
  return prisma.timeClock.findMany({
    where: {
      venueId,
      deletedAt: null,
      clockIn: { lt: dayEnd },
      OR: [{ clockOut: null }, { clockOut: { gt: dayStart } }],
    },
    select: {
      id: true,
      staffId: true,
      positionId: true,
      clockIn: true,
      clockOut: true,
      isActive: true,
      breaksMinutes: true,
      staff: { select: { id: true, firstName: true, lastName: true } },
      position: { select: { name: true, hourlyRate: true } },
    },
    orderBy: { clockIn: 'asc' },
  })
}

function loadShiftRows(venueId: string, todayDate: Date) {
  return prisma.shift.findMany({
    where: { venueId, deletedAt: null, date: todayDate, status: 'PUBLISHED' },
    select: {
      id: true,
      staffId: true,
      positionId: true,
      startTime: true,
      endTime: true,
      breakMinutes: true,
      status: true,
      staff: { select: { id: true, firstName: true, lastName: true } },
      position: { select: { name: true, hourlyRate: true } },
    },
    orderBy: { startTime: 'asc' },
  })
}

async function loadStaffRows(venueId: string) {
  // Shared staff are part of the floor at a receiving venue too (#423): SwiftPOS
  // clerk and clock matching needs their `swiftPosId`. Roster/availability are
  // separate surfaces and stay home-venue.
  const sourceVenueIds = await staffShareSourceVenueIds()
  return prisma.staff.findMany({
    where: { deletedAt: null, ...operationalStaffWhere(), ...staffVenueAccessWhere([venueId], sourceVenueIds) },
    select: {
      id: true,
      firstName: true,
      lastName: true,
      hourlyRate: true,
      payHidden: true,
      swiftPosId: true,
      positions: {
        select: {
          positionId: true,
          hourlyRate: true,
          position: { select: { hourlyRate: true, name: true, venueId: true } },
        },
      },
    },
  })
}

interface PosVenue {
  id: string
  timezone?: string | null
  swiftPosExcludedTableNumbers?: unknown
}

type ResolvedSwiftPosVenue = Awaited<ReturnType<typeof resolveSwiftPosVenue>>

interface LiveStaffPosValue {
  posStatus: LiveStaffPosStatus
  posMessage: string | null
  sales: LiveStaffSalesInput | null
  /** Today-only pending sales summary for the predicted labour % (#629). */
  pendingSales: LiveStaffPendingSalesInput | null
  lookups: LiveStaffClerkInput[] | null
  fetchedAt: string | null
}

async function loadLiveStaffPos(args: {
  venue: PosVenue
  resolved: ResolvedSwiftPosVenue
  dayKey: string
  timezone: string
  now: Date
  access: LiveStaffAccess
  refresh: boolean
  locations: number[]
}): Promise<LiveStaffPosValue> {
  const { venue, dayKey, timezone, now, access, refresh, locations } = args
  const empty = (
    posStatus: LiveStaffPosStatus,
    posMessage: string | null = null,
  ): LiveStaffPosValue => ({
    posStatus,
    posMessage,
    sales: null,
    pendingSales: null,
    lookups: null,
    fetchedAt: null,
  })

  const needsSales = access.pos
  // Clerks also feed the timeclock unmatched-clerk location filter when a
  // location selection is active, even without team.staff.view (#443).
  const needsLookups = access.staff || (access.clocks && locations.length > 0)
  if (!needsSales && !needsLookups) return empty('NO_ACCESS')

  if (!args.resolved.ok) {
    return needsSales ? empty('UNAVAILABLE', args.resolved.error) : empty('NO_ACCESS')
  }
  const linked = args.resolved.context.connection
  if (!linked) return empty(needsSales ? 'NOT_CONNECTED' : 'NO_ACCESS')

  // Identity guard runs before the cache on every request (the identity handshake
  // has its own short cache), so a MISMATCH / missing token is never hidden by a
  // cached POS read.
  const identity = await resolveSwiftPosIdentity(linked)
  if (!identity.canProceed) {
    if (!needsSales) return empty('NO_ACCESS')
    return empty(identity.status === 'AUTH_REQUIRED' ? 'AUTH_FAILED' : 'IDENTITY_BLOCKED', identity.message)
  }

  const resolvedContext = args.resolved.context
  const cacheKey = buildCacheKey({
    scope: 'swiftpos:live-staff',
    venueId: venue.id,
    query: {
      day: dayKey,
      lookups: needsLookups ? '1' : '0',
      sales: needsSales ? '1' : '0',
      locations: locations.join(','),
    },
    fingerprint: resolvedContext.fingerprint,
  })
  const loaded = await swiftPosLiveStaffCache.getOrLoad(
    cacheKey,
    SWIFTPOS_LIVE_STAFF_CACHE_TTL_MS,
    async (): Promise<LiveStaffPosValue> => {
      try {
        // Today-only pending sales (#629) run in parallel with clerk sales
        // inside the same cached POS load so both labour % halves share the
        // trading-day window, fetch moment and `?refresh=1` bypass. Pending
        // fails soft (null) so confirmed sales still render.
        const pendingSalesPromise: Promise<LiveStaffPendingSalesInput | null> = needsSales
          ? loadPendingSales({
              connection: linked,
              venueId: venue.id,
              fingerprint: resolvedContext.fingerprint,
              locationScope: {
                source: locations.length > 0 ? 'EXPLICIT' : 'ALL',
                locations,
              },
              excludedTableNumbers: venueSwiftPosExcludedTableNumbers(venue),
              timezone,
              tradingDayStart: resolvedContext.config.tradingDayStart,
              now: () => now.getTime(),
              force: refresh,
            })
              .then((summary) => ({
                total: summary.total,
                available: summary.available,
                freshnessLevel: summary.freshness.level,
              }))
              .catch(() => null)
          : Promise.resolve(null)
        let sales: LiveStaffSalesInput | null = null
        let fetchedAt: string | null = null
        if (needsSales) {
          if (locations.length === 0) {
            const report = await fetchClerkSales(linked, dayKey, dayKey)
            fetchedAt = new Date().toISOString()
            sales = {
              rows: report.rows,
              totals: report.totals,
              truncated: report.truncated,
              fetchedAt,
            }
          } else {
            // One vendor clerk-sales call per selected location (#443), capped
            // concurrency 4 and merged with partial propagation. An auth
            // failure is global and rethrows to the outer AUTH_FAILED mapping.
            const calls = await mapWithConcurrency(
              locations,
              SWIFTPOS_REPORT_CONCURRENCY,
              async (location): Promise<ClerkSalesCallResult> => {
                try {
                  const report = await fetchClerkSales(linked, dayKey, dayKey, { location })
                  return {
                    ok: true,
                    rows: report.rows,
                    totals: report.totals,
                    truncated: report.truncated,
                  }
                } catch (error) {
                  if (isSwiftPosAuthFailure(error)) throw error
                  const failure = swiftPosFailureResponse(error)
                  return {
                    ok: false,
                    kind: 'UNAVAILABLE',
                    status: failure.status,
                    body: failure.body,
                  }
                }
              },
            )
            const merged = mergeClerkSalesCalls(calls)
            if (!merged.ok) {
              const error = String(merged.body.error ?? 'COULD NOT REACH SWIFTDOSNET')
              return empty('UNAVAILABLE', error)
            }
            fetchedAt = new Date().toISOString()
            sales = {
              rows: merged.rows,
              totals: merged.totals,
              truncated: merged.truncated,
              ...(merged.partial ? { partial: true } : {}),
              fetchedAt,
            }
          }
        }
        // Clerks are fetched whenever the viewer may see the unlinked count —
        // independent of POS sales access; a lookup failure never fails the
        // sales read.
        let lookups: LiveStaffClerkInput[] | null = null
        if (needsLookups) {
          try {
            lookups = parseClerks(await fetchLookups(linked))
          } catch {
            lookups = null
          }
        }
        const pendingSales = await pendingSalesPromise
        return {
          posStatus: needsSales ? 'OK' : 'NO_ACCESS',
          posMessage: null,
          sales,
          pendingSales,
          lookups,
          fetchedAt,
        }
      } catch (error) {
        if (isSwiftPosAuthFailure(error)) {
          const failure = swiftPosFailureResponse(error)
          const raw = failure.body.error
          return empty(
            'AUTH_FAILED',
            typeof raw === 'string' && raw.trim() ? raw.trim() : SWIFTPOS_AUTH_FAILED_MESSAGE,
          )
        }
        const failure = swiftPosFailureResponse(error)
        const raw = failure.body.error
        return empty(
          'UNAVAILABLE',
          typeof raw === 'string' && raw.trim() ? raw.trim() : 'COULD NOT REACH SWIFTDOSNET',
        )
      }
    },
    {
      force: refresh,
      cacheIf: (entry) => (needsSales ? entry.posStatus === 'OK' : entry.lookups !== null),
    },
  )
  return loaded.value
}

interface LiveStaffClockStaffRow {
  id: string
  firstName: string
  lastName: string
  swiftPosId: string | null
}

async function loadLiveStaffTimeClock(args: {
  venue: PosVenue
  resolved: ResolvedSwiftPosVenue
  dayKey: string
  timezone: string
  refresh: boolean
  now: Date
  staff: readonly LiveStaffClockStaffRow[]
}): Promise<SwiftPosLiveStaffClocks> {
  if (!args.resolved.ok) {
    return {
      clocks: [],
      timeClock: { status: 'UNAVAILABLE', message: args.resolved.error },
    }
  }
  const linked = args.resolved.context.connection
  return loadSwiftPosLiveStaffClocks({
    venueId: args.venue.id,
    connection: linked,
    fingerprint: linked ? args.resolved.context.fingerprint : '',
    timezone: args.timezone,
    dayKey: args.dayKey,
    staff: args.staff.map((person) => ({
      id: person.id,
      firstName: person.firstName,
      lastName: person.lastName,
      swiftPosId: person.swiftPosId,
    })),
    force: args.refresh,
    now: args.now,
  })
}

/**
 * Load the live staff view for one resolved venue. Returns `null` when the
 * venue does not exist. Permission stripping happens here, server-side, at the
 * returned venue.
 */
export async function loadLiveStaffDashboard(
  input: LoadLiveStaffInput,
): Promise<LiveStaffView | null> {
  const venue =
    input.venue === undefined
      ? await prisma.venue.findUnique({
          where: { id: input.venueId },
          select: {
            ...SWIFTPOS_CONSUMER_SELECT,
            swiftPosLastCheck: true,
            swiftPosClerkGroupMap: true,
            swiftPosLocationIds: true,
            swiftPosExcludedTableNumbers: true,
          },
        })
      : input.venue
  if (!venue) return null

  const locations = [...new Set(input.locations ?? [])]
    .filter((value) => Number.isSafeInteger(value) && value >= 1)
    .sort((a, b) => a - b)
  const access = await getLiveStaffAccess(input.session, venue.id)
  const canSeeHiddenPay = await canViewHiddenPay(input.session, venue.id)
  const resolved = await resolveSwiftPosVenue(venue.id, {
    venue: venue as unknown as SwiftPosConsumerVenueRow,
  })
  const timezone = venue.timezone?.trim() || 'Pacific/Auckland'
  const now = input.now ?? new Date()
  // Trading-day window (#627): shared source config wins when the SwiftPOS
  // link resolves; otherwise fall back to the venue's own stored setting.
  const tradingDayStart = resolved.ok
    ? resolved.context.config.tradingDayStart
    : resolveSwiftPosTradingDayStart(venue.swiftPosTradingDayStart)
  const dayKey = tradingDayKey(now, timezone, tradingDayStart)
  const todayDate = tradingDayKeyToDate(dayKey)
  const dayStart = zonedTimeToUtc(dayKey, tradingDayStart, timezone)
  const dayEnd = zonedTimeToUtc(addTradingDays(dayKey, 1), tradingDayStart, timezone)

  const needClocks = access.clocks || access.wages || access.pos
  const needRoster = access.roster
  // team.clocks.view also needs staff rows now: SwiftPOS clocks match clerks on
  // `Staff.swiftPosId` and resolve the HOSPO rate server-side (#419).
  const needStaff = access.wages || access.pos || access.staff || access.clocks

  const staffRowsPromise = needStaff ? loadStaffRows(venue.id) : Promise.resolve(null)
  // Ignored clerks (#444) load fresh on EVERY request (never cached) so an
  // ignore/unignore applies immediately after the ~60 s vendor cache read.
  const ignoredKeysPromise =
    access.staff || access.clocks
      ? loadIgnoredClerkKeys(venue.id)
      : Promise.resolve(new Set<string>())
  const [clockRows, shiftRows, staffRows, pos, timeClockRead, ignoredKeys] = await Promise.all([
    needClocks ? loadClockRows(venue.id, dayStart, dayEnd) : Promise.resolve(null),
    needRoster ? loadShiftRows(venue.id, todayDate) : Promise.resolve(null),
    staffRowsPromise,
    loadLiveStaffPos({
      venue,
      resolved,
      dayKey,
      timezone,
      now,
      access,
      refresh: input.refresh === true,
      locations,
    }),
    // SwiftPOS clocks are read-only and fetched only for team.clocks.view
    // viewers; the read is independent of the sales/lookups call so either
    // failure leaves the other intact (#419).
    access.clocks
      ? staffRowsPromise.then((rows) =>
          loadLiveStaffTimeClock({
            venue,
            resolved,
            dayKey,
            timezone,
            refresh: input.refresh === true,
            now,
            staff: rows ?? [],
          }),
        )
      : Promise.resolve(null),
    ignoredKeysPromise,
  ])

  const staffPeople: LiveStaffPerson[] = (staffRows ?? []).map((person) => ({
    id: person.id,
    firstName: person.firstName,
    lastName: person.lastName,
    hourlyRate: person.hourlyRate,
    payHidden: person.payHidden === true,
    swiftPosId: person.swiftPosId,
    positions: person.positions.map((sp) => ({
      positionId: sp.positionId,
      hourlyRate: sp.hourlyRate,
      positionRate: sp.position?.hourlyRate ?? null,
      positionName: sp.position?.name ?? null,
      positionVenueId: sp.position?.venueId ?? null,
    })),
  }))

  const clocks = (clockRows ?? []).map((clock) => ({
    id: clock.id,
    staffId: clock.staffId,
    positionId: clock.positionId,
    clockIn: clock.clockIn,
    clockOut: clock.clockOut,
    isActive: clock.isActive,
    breaksMinutes: clock.breaksMinutes,
    staff: clock.staff
      ? {
          id: clock.staff.id,
          firstName: clock.staff.firstName,
          lastName: clock.staff.lastName,
        }
      : null,
    position: clock.position
      ? { name: clock.position.name, hourlyRate: clock.position.hourlyRate }
      : null,
  }))

  const shifts = (shiftRows ?? []).map((shift) => ({
    id: shift.id,
    staffId: shift.staffId,
    positionId: shift.positionId,
    startTime: shift.startTime,
    endTime: shift.endTime,
    breakMinutes: shift.breakMinutes,
    status: shift.status,
    staff: shift.staff
      ? {
          id: shift.staff.id,
          firstName: shift.staff.firstName,
          lastName: shift.staff.lastName,
        }
      : null,
    position: shift.position
      ? { name: shift.position.name, hourlyRate: shift.position.hourlyRate }
      : null,
  }))

  // Filter ignored clerks AFTER the cached POS read so a change takes effect
  // immediately; never mutate the cached lookup array. When dashboard
  // locations are selected, unlinked clerks are further scoped by the venue's
  // location -> security-group map (#444) — an unmapped location shows all.
  // Lookups are also fetched for clocks-only viewers with a location selection
  // so timeclock unmatched clerks follow the same mapping.
  const filterLookups = access.staff || (access.clocks && locations.length > 0)
  const unignoredLookups =
    filterLookups && Array.isArray(pos.lookups)
      ? pos.lookups.filter((clerk) => {
          const key = String(clerk.clerkId ?? '').trim().toUpperCase()
          return key === '' || !ignoredKeys.has(key)
        })
      : filterLookups
        ? pos.lookups
        : null
  const groupScopedLookups =
    filterLookups && Array.isArray(unignoredLookups) && locations.length > 0
      ? filterClerksForLocations(
          unignoredLookups,
          venue.swiftPosClerkGroupMap,
          locations.map(String),
        )
      : unignoredLookups
  const groupRestricted =
    filterLookups &&
    Array.isArray(unignoredLookups) &&
    Array.isArray(groupScopedLookups) &&
    groupScopedLookups.length !== unignoredLookups.length
  const visibleLookups = access.staff ? groupScopedLookups : null

  // Filter SwiftPOS clocks to the selected locations (vendor timeclock has no
  // location filter); untagged rows stay visible and are counted for the note.
  // Local HOSPO clocks, roster and venue cost stay venue-wide by design.
  let swiftPosClocks = access.clocks ? (timeClockRead?.clocks ?? []) : []
  let untaggedSwiftPosClocks = 0
  if (access.clocks && locations.length > 0 && swiftPosClocks.length > 0) {
    const filteredClocks = filterSwiftPosClocksByLocations(
      swiftPosClocks,
      locations,
      venueSwiftPosLookupLocations(venue),
    )
    swiftPosClocks = filteredClocks.clocks
    untaggedSwiftPosClocks = filteredClocks.untagged
  }

  // Timeclock unmatched clerks follow the same location -> group scope when
  // the mapping actually restricts the clerk set (unmapped = everything).
  let timeClockState = access.clocks ? (timeClockRead?.timeClock ?? null) : null
  if (timeClockState && locations.length > 0) {
    if (groupRestricted && Array.isArray(groupScopedLookups)) {
      const allowed = new Set(
        groupScopedLookups.map((clerk) => String(clerk.clerkId ?? '').trim().toUpperCase()),
      )
      if (Array.isArray(timeClockState.unmatchedClerks)) {
        timeClockState = {
          ...timeClockState,
          unmatchedClerks: timeClockState.unmatchedClerks.filter((clerk) =>
            allowed.has(String(clerk.clerk ?? '').trim().toUpperCase()),
          ),
        }
      }
    }
    if (timeClockState.status === 'OK') {
      timeClockState = { ...timeClockState, matchedCount: swiftPosClocks.length }
    }
  }

  const built = buildLiveStaffView({
    venueId: venue.id,
    venueName: venue.name,
    now,
    timezone,
    tradingDayStart,
    clocks,
    shifts,
    staff: staffPeople,
    sales: access.pos ? pos.sales : null,
    pendingSales: access.pos ? pos.pendingSales : null,
    lookups: visibleLookups,
    access,
    swiftPosClocks,
    timeClock: timeClockState,
    ignoredClerkIds: [...ignoredKeys],
    appliedLocations: locations,
    untaggedSwiftPosClocks,
  })
  const stripped = stripLiveStaffView(built, access, { canViewHiddenPay: canSeeHiddenPay })
  const result: LiveStaffView = {
    ...stripped,
    posStatus: access.pos ? pos.posStatus : 'NO_ACCESS',
    fetchedAt: access.pos ? pos.fetchedAt : null,
    appliedLocations: locations,
    sharedFrom: resolved.ok && resolved.context.shared ? resolved.context.sourceVenueName : null,
  }
  if (access.pos && pos.posMessage) result.posMessage = pos.posMessage
  if (access.clocks && timeClockState) result.timeClock = timeClockState
  return result
}
