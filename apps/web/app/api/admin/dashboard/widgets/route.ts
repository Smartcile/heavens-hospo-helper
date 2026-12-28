import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { getTodayDate } from '@/lib/utils'
import { canAccess, canAccessAtVenue } from '@/lib/permissions'
import { tipsProgress } from '@/lib/tips'
import { trainingStatusForVenue } from '@/lib/training-status.server'
import { parkingHealthForVenue } from '@/lib/parking-health.server'
import { ftpHealthForVenue, worstFtpHealth } from '@/lib/ftp-health-state.server'
import { resolveFtpContext } from '@/lib/ftp-source.server'
import { swiftPosHealthForVenue } from '@/lib/swiftpos-health.server'
import { swiftPosSalesHealthForVenue } from '@/lib/swiftpos-sales-pull.server'
import { swiftPosDataHealthForVenue } from '@/lib/data-health.server'
import { getVenueWeather } from '@/lib/weather.server'
import { localDateKey } from '@/lib/weather'
import { backupStaleness } from '@/lib/backup-schedule'
import { getAccessibleVenueIds, resolveScopedVenueId } from '@/lib/venue-scope'
import { listRoomClashes } from '@/lib/room-clashes.server'
import { venueSwiftPosLocations } from '@/lib/swiftpos-location-filter.server'
import { mergeSwiftPosLocationOptions } from '@/lib/swiftpos-location-filter'
import { isAllVenuesScope, loadAccessibleVenues } from '@/lib/dashboard-all-venues.server'
import { licenceDashboardWarnings, type LicenceWarnings } from '@/lib/licences.server'
import {
  managerChangeDashboardWarnings,
  type ManagerChangeWarnings,
} from '@/lib/manager-changes.server'
import { computeWorkerPermissionReview } from '@/lib/worker-permission-review'

// Data for the draggable dashboard modules that the core /api/admin/dashboard
// payload doesn't carry: today's bookings/orders, upcoming events, open
// food-safety alerts, who is clocked in, and the training traffic lights.
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const scoped = resolveScopedVenueId(session, req, new URL(req.url).searchParams.get('venueId'))
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  const venueId = scoped.venueId

  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: {
      timezone: true,
      swiftPosLastCheck: true,
      swiftPosLocationIds: true,
      workerPermissionsReviewedKeys: true,
    },
  })
  if (!venue) return NextResponse.json({ error: 'Venue not found' }, { status: 404 })
  // Shared dashboard SwiftPOS location filter options (#443): the venue's
  // configured locations in cached-lookup order (empty config = all lookups).
  // Under ADMIN ALL VENUES (#494) the bar is the union of the accessible
  // venues' configured locations (first non-empty label wins).
  let swiftPosLocationOptions = venueSwiftPosLocations(venue)
  if (isAllVenuesScope(session, req)) {
    try {
      const venues = await loadAccessibleVenues(session)
      swiftPosLocationOptions = mergeSwiftPosLocationOptions(
        venues.map((row) => venueSwiftPosLocations(row)),
      )
    } catch {
      // Best-effort: keep the home venue's options if the venue list fails.
    }
  }
  const today = getTodayDate(venue.timezone ?? 'Pacific/Auckland')

  // #424: parking / FTP health reads follow the shared FTP source; a broken
  // share fails closed (no health shown) rather than reading the receiver's rows.
  const ftpCtxResolved = await resolveFtpContext(venueId).catch(() => null)
  const effectiveFtpVenueId = ftpCtxResolved?.ok ? ftpCtxResolved.context.effectiveVenueId : null

  const [bookings, bookingCount, orders, orderAgg, events, hsAlerts, clockedIn, training, parkingHealthRaw, ftpHealth, swiftPosHealth, swiftPosSalesHealth, dataHealth, weatherResult, backupSettings, roomClashes] = await Promise.all([
    prisma.booking.findMany({
      where: { venueId, deletedAt: null, date: today, status: { notIn: ['CANCELLED', 'NO_SHOW'] } },
      orderBy: { startTime: 'asc' },
      take: 5,
      select: { id: true, startTime: true, partySize: true, contactName: true, status: true },
    }),
    prisma.booking.count({
      where: { venueId, deletedAt: null, date: today, status: { notIn: ['CANCELLED', 'NO_SHOW'] } },
    }),
    prisma.wooOrder.findMany({
      where: { venueId, deletedAt: null, serviceDate: today },
      orderBy: { serviceTime: 'asc' },
      take: 5,
      select: { id: true, orderNumber: true, serviceTime: true, totalAmount: true, opStatus: true, customerName: true },
    }),
    prisma.wooOrder.aggregate({
      where: { venueId, deletedAt: null, serviceDate: today },
      _count: { _all: true },
      _sum: { totalAmount: true },
    }),
    prisma.event.findMany({
      where: {
        venueId,
        deletedAt: null,
        eventDate: { gte: today },
        status: { in: ['ENQUIRY', 'DRAFT', 'TENTATIVE', 'CONFIRMED', 'IN_PROGRESS'] },
      },
      orderBy: { eventDate: 'asc' },
      take: 5,
      select: { id: true, name: true, eventDate: true, guestCount: true, status: true },
    }),
    prisma.hsAlert.count({ where: { venueId, deletedAt: null, status: 'OPEN' } }),
    prisma.timeClock.count({ where: { venueId, deletedAt: null, clockOut: null } }),
    trainingStatusForVenue(venueId),
    effectiveFtpVenueId
      ? parkingHealthForVenue(effectiveFtpVenueId)
      : Promise.resolve({ ok: false, stale: true, message: 'NOT CONFIGURED' }),
    effectiveFtpVenueId ? ftpHealthForVenue(effectiveFtpVenueId) : Promise.resolve([]),
    swiftPosHealthForVenue(venueId),
    // Morning SwiftPOS sales pull state (#123): DB-only, zero vendor calls. A
    // failure omits the field and never takes the dashboard down.
    swiftPosSalesHealthForVenue(venueId).catch(() => null),
    // Cached SwiftPOS data-health view (#373): DB-only, zero network. A failure
    // omits the field and never takes the dashboard down.
    swiftPosDataHealthForVenue(venueId).catch(() => null),
    // Weather runs in the same fan-out with a short cap so it can never hold
    // the rest of the dashboard hostage; failure simply omits the entry.
    getVenueWeather(venueId, { days: 3, timeoutMs: 2000 }).catch(() => null),
    // Install-wide backup health is ADMIN-only (#296 Phase 2). Managers must
    // never receive the field, so it is not fetched for them at all. A missing
    // table during a rolling deploy must not take the dashboard down.
    (await canAccess(session, req, 'settings.backups.view'))
      ? prisma.backupSettings.findUnique({ where: { id: 'global' } }).catch(() => null)
      : Promise.resolve(null),
    // Room clashes (#306): dashboard reads revalidate only OPEN rows and never
    // run a full scan or call iVvy. A failure omits the widget, never the page.
    listRoomClashes(venueId, { accessibleVenueIds: getAccessibleVenueIds(session) }).catch(() => null),
  ])

  const scan2PayHealth =
    parkingHealthRaw.message === 'NOT CONFIGURED' ? null : parkingHealthRaw
  const ftpWorst = worstFtpHealth(ftpHealth)
  const parkingHealth =
    ftpWorst && !ftpWorst.ok
      ? { ...ftpWorst, message: `FTP: ${ftpWorst.message}` }
      : scan2PayHealth ??
        (ftpWorst ? { ok: ftpWorst.ok, stale: ftpWorst.stale, message: `FTP: ${ftpWorst.message}` } : null)

  // STATUS-ONLY tips projection: counts + percent. Never cash, POS, weights or
  // per-person amounts (those live on the TIPS page, which is permission-gated).
  let tips: {
    label: string
    total: number
    planned: number
    approved: number
    issued: number
    fullyIssued: number
    percent: number
    stage: string
  } | null = null
  if (await canAccess(session, req, 'performance.tips.view')) {
    const period = await prisma.tipsPeriod.findFirst({
      where: { venueId, deletedAt: null },
      orderBy: [{ fromDate: 'desc' }, { createdAt: 'desc' }],
      select: {
        label: true,
        fromDate: true,
        toDate: true,
        shares: { where: { deletedAt: null }, select: { status: true } },
      },
    })
    if (period) {
      const progress = tipsProgress(period.shares)
      tips = {
        label:
          period.label ||
          `${period.fromDate.toISOString().slice(0, 10)} - ${period.toDate.toISOString().slice(0, 10)}`,
        total: progress.total,
        planned: progress.planned,
        approved: progress.approved,
        issued: progress.issuedCount,
        fullyIssued: progress.fullyIssued,
        percent: progress.percent,
        stage: progress.stage,
      }
    }
  }

  // Today's + tomorrow's deck verdicts (#234). Best-effort and venue-local; a
  // provider failure (or an unconfigured venue) simply omits the weather entry
  // from ATTENTION — the dashboard is never blocked.
  let weather: {
    stale: boolean
    today: { date: string; verdict: string | null; conditionLabel: string; tempMaxC: number | null; windSpeedMaxKph: number | null; windDirection: string | null } | null
    tomorrow: { date: string; verdict: string | null; conditionLabel: string; tempMaxC: number | null; windSpeedMaxKph: number | null; windDirection: string | null } | null
  } | null = null
  if (weatherResult && weatherResult.configured && weatherResult.days.length > 0) {
    const todayKey = localDateKey(new Date(), weatherResult.venue.timezone)
    const find = (offset: number) => {
      const summary = weatherResult.days[offset]
      if (!summary) return null
      return {
        date: summary.day.date,
        verdict: summary.verdict,
        conditionLabel: summary.day.conditionLabel,
        tempMaxC: summary.day.tempMaxC,
        windSpeedMaxKph: summary.day.windSpeedMaxKph,
        windDirection: summary.day.windDirection,
      }
    }
    const first = weatherResult.days.find((s) => s.day.date === todayKey)
    const firstOffset = first ? weatherResult.days.indexOf(first) : 0
    weather = {
      stale: weatherResult.stale,
      today: find(firstOffset),
      tomorrow: find(firstOffset + 1),
    }
  }

  // Install-wide scheduled-backup health (#296 Phase 2). ADMIN-only: a manager
  // has no business seeing (or being warned about) the server's backups.
  let backupHealth: {
    enabled: boolean
    lastRunAt: string | null
    lastStatus: string | null
    lastError: string | null
    stale: boolean
    daysSince: number | null
  } | null = null
  if (await canAccess(session, req, 'settings.backups.view')) {
    const enabled = backupSettings?.enabled ?? false
    const staleness = backupStaleness(
      enabled,
      backupSettings?.lastRunAt ?? null,
      new Date(),
      backupSettings?.lastStatus ?? null,
    )
    backupHealth = {
      enabled,
      lastRunAt: backupSettings?.lastRunAt ? backupSettings.lastRunAt.toISOString() : null,
      lastStatus: backupSettings?.lastStatus ?? null,
      lastError: backupSettings?.lastError ?? null,
      ...staleness,
    }
  }

  // Licence expiries are only fetched for a viewer with team.licences.view at
  // the venue whose data this payload is for — not the sidebar cookie — so a
  // restricted multi-venue manager only receives the count/name from the venue
  // where the grant applies. A restricted manager without the grant never
  // receives the field at all (omitted, not CSS-hidden). Best-effort: a failure
  // must never take the dashboard down.
  let licenceWarnings: LicenceWarnings | null = null
  let managerChangeWarnings: ManagerChangeWarnings | null = null
  if (await canAccessAtVenue(session, venueId, 'team.licences.view')) {
    ;[licenceWarnings, managerChangeWarnings] = await Promise.all([
      licenceDashboardWarnings(venueId).catch(() => null),
      // Duty manager change notices (#418): outstanding DLC/police notifications
      // and overdue 2-working-day deadlines. Same grant gate as the licence
      // register; a failure omits the field and never takes the dashboard down.
      managerChangeDashboardWarnings(venueId).catch(() => null),
    ])
  }

  // New worker-permission review prompt (#450): per-venue reviewed-key state;
  // only for a viewer with team.staff.access at the venue whose data is shown.
  let workerPermissionReview: { unreviewedKeys: string[]; unreviewedCount: number } | null = null
  if (await canAccessAtVenue(session, venueId, 'team.staff.access')) {
    const review = computeWorkerPermissionReview(venue.workerPermissionsReviewedKeys ?? [])
    workerPermissionReview = {
      unreviewedKeys: review.unreviewedKeys,
      unreviewedCount: review.unreviewedKeys.length,
    }
  }

  return NextResponse.json({
    date: today.toISOString().slice(0, 10),
    bookings: { count: bookingCount, next: bookings },
    orders: { count: orderAgg._count._all, total: orderAgg._sum.totalAmount ?? 0, next: orders },
    events,
    hsAlertsOpen: hsAlerts,
    clockedIn,
    training: training ? { summary: training.summary, onShiftActionNeeded: training.staff.filter((s) => s.onShift && s.level !== 'GREEN').length } : null,
    parkingHealth,
    swiftPosHealth,
    swiftPosLocationOptions,
    ...(swiftPosSalesHealth ? { swiftPosSalesHealth } : {}),
    ...(dataHealth ? { dataHealth } : {}),
    weather,
    tips,
    ...(backupHealth ? { backupHealth } : {}),
    ...(licenceWarnings ? { licenceWarnings } : {}),
    ...(managerChangeWarnings ? { managerChangeWarnings } : {}),
    ...(workerPermissionReview ? { workerPermissionReview } : {}),
    roomClashes,
  })
}
