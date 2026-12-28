import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { localDateKey } from '@/lib/weather'
import { WORKER_PERMISSION_KEYS } from '@/lib/worker-permissions/registry'

const {
  prisma,
  getServerSession,
  canAccess,
  canAccessAtVenue,
  trainingStatusForVenue,
  parkingHealthForVenue,
  ftpHealthForVenue,
  worstFtpHealth,
  getVenueWeather,
  listRoomClashes,
  swiftPosDataHealthForVenue,
  swiftPosSalesHealthForVenue,
} = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn(), findMany: vi.fn() },
    booking: { findMany: vi.fn(), count: vi.fn() },
    wooOrder: { findMany: vi.fn(), aggregate: vi.fn() },
    event: { findMany: vi.fn() },
    hsAlert: { count: vi.fn() },
    timeClock: { count: vi.fn() },
    tipsPeriod: { findFirst: vi.fn() },
    backupSettings: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    staffLicence: { findMany: vi.fn() },
    publicHoliday: { findMany: vi.fn() },
    dutyManagerChange: { findMany: vi.fn() },
  },
  getServerSession: vi.fn(),
  canAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  trainingStatusForVenue: vi.fn(),
  parkingHealthForVenue: vi.fn(),
  ftpHealthForVenue: vi.fn(),
  worstFtpHealth: vi.fn(),
  getVenueWeather: vi.fn(),
  listRoomClashes: vi.fn(),
  swiftPosDataHealthForVenue: vi.fn(),
  swiftPosSalesHealthForVenue: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), canAccess, canAccessAtVenue }))
vi.mock('@/lib/training-status.server', () => ({ trainingStatusForVenue }))
vi.mock('@/lib/parking-health.server', () => ({ parkingHealthForVenue }))
vi.mock('@/lib/ftp-health-state.server', () => ({ ftpHealthForVenue, worstFtpHealth }))
vi.mock('@/lib/weather.server', () => ({ getVenueWeather }))
vi.mock('@/lib/room-clashes.server', () => ({ listRoomClashes }))
vi.mock('@/lib/data-health.server', () => ({ swiftPosDataHealthForVenue }))
vi.mock('@/lib/swiftpos-sales-pull.server', () => ({ swiftPosSalesHealthForVenue }))

const { resolveFtpContext } = vi.hoisted(() => ({ resolveFtpContext: vi.fn() }))
vi.mock('@/lib/ftp-source.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ftp-source.server')>()
  return { ...actual, resolveFtpContext }
})

function ownFtpContext(venueId: string) {
  return {
    consumerVenueId: venueId,
    consumerVenueName: venueId,
    effectiveVenueId: venueId,
    effectiveVenueName: venueId,
    shared: false,
    sourceVenueId: null,
    sourceVenueName: null,
    sourceVenue: null,
    timezone: 'Pacific/Auckland',
    sharedFrom: null,
  }
}

import { GET } from './route'

const req = () =>
  ({
    url: 'http://localhost/api/admin/dashboard/widgets',
    nextUrl: new URL('http://localhost/api/admin/dashboard/widgets'),
  }) as NextRequest

const FORBIDDEN = [
  'amount',
  'cash',
  'cashCounts',
  'pos',
  'posTotal',
  'pool',
  'poolTotal',
  'totalTips',
  'value',
  'shareWeight',
  'hours',
  'shares',
]

function allKeys(value: unknown, keys: string[] = []): string[] {
  if (!value || typeof value !== 'object') return keys
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, keys)
    return keys
  }
  for (const [key, child] of Object.entries(value)) {
    keys.push(key)
    allKeys(child, keys)
  }
  return keys
}

/** The day after a `YYYY-MM-DD` key (calendar arithmetic, no tz/time maths). */
function nextDayKey(key: string): string {
  const [year, month, day] = key.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'MANAGER', venueId: 'v1' } })
  canAccess.mockResolvedValue(true)
  canAccessAtVenue.mockResolvedValue(true)
  prisma.venue.findUnique.mockResolvedValue({ timezone: 'Pacific/Auckland' })
  prisma.venue.findMany.mockResolvedValue([])
  prisma.booking.findMany.mockResolvedValue([])
  prisma.booking.count.mockResolvedValue(0)
  prisma.wooOrder.findMany.mockResolvedValue([])
  prisma.wooOrder.aggregate.mockResolvedValue({ _count: { _all: 0 }, _sum: { totalAmount: null } })
  prisma.event.findMany.mockResolvedValue([])
  prisma.hsAlert.count.mockResolvedValue(0)
  prisma.timeClock.count.mockResolvedValue(0)
  trainingStatusForVenue.mockResolvedValue(null)
  resolveFtpContext.mockImplementation(async (venueId: string) => ({
    ok: true,
    context: ownFtpContext(venueId),
  }))
  parkingHealthForVenue.mockResolvedValue({ message: 'NOT CONFIGURED' })
  ftpHealthForVenue.mockResolvedValue([])
  worstFtpHealth.mockReturnValue(null)
  getVenueWeather.mockResolvedValue({ configured: false })
  listRoomClashes.mockResolvedValue({
    count: 0,
    unacknowledged: 0,
    truncated: false,
    items: [],
  })
  swiftPosDataHealthForVenue.mockResolvedValue(null)
  swiftPosSalesHealthForVenue.mockResolvedValue(null)
  prisma.tipsPeriod.findFirst.mockResolvedValue({
    label: 'FEBRUARY 2026',
    fromDate: new Date('2026-02-01T00:00:00.000Z'),
    toDate: new Date('2026-02-28T00:00:00.000Z'),
    shares: [{ status: 'PLANNED' }, { status: 'APPROVED' }, { status: 'ISSUED' }],
  })
  prisma.backupSettings.findUnique.mockResolvedValue(null)
  prisma.staff.findMany.mockResolvedValue([])
  prisma.staffLicence.findMany.mockResolvedValue([])
  prisma.publicHoliday.findMany.mockResolvedValue([])
  prisma.dutyManagerChange.findMany.mockResolvedValue([])
})

describe('GET /api/admin/dashboard/widgets weather projection', () => {
  it('returns today + tomorrow verdicts when the venue has weather configured', async () => {
    const timezone = 'Pacific/Auckland'
    const todayKey = localDateKey(Date.now(), timezone)
    const tomorrowKey = nextDayKey(todayKey)
    getVenueWeather.mockResolvedValue({
      configured: true,
      stale: false,
      venue: { timezone },
      days: [
        {
          day: { date: todayKey, conditionLabel: 'CLOUDY', tempMaxC: 21, windSpeedMaxKph: 38, windDirection: 'SW' },
          verdict: 'BAD',
        },
        {
          day: { date: tomorrowKey, conditionLabel: 'CLEAR', tempMaxC: 24, windSpeedMaxKph: 12, windDirection: 'NE' },
          verdict: 'GOOD',
        },
      ],
    })
    const res = await GET(req())
    const body = await res.json()
    expect(body.weather).toMatchObject({
      stale: false,
      today: { date: todayKey, verdict: 'BAD' },
      tomorrow: { date: tomorrowKey, verdict: 'GOOD' },
    })
  })

  it('omits weather when nothing is configured or the fetch fails', async () => {
    getVenueWeather.mockRejectedValueOnce(new Error('offline'))
    const body = await (await GET(req())).json()
    expect(body.weather).toBeNull()
  })
})

describe('GET /api/admin/dashboard/widgets tips projection', () => {
  it('returns status counts + percent only — never a monetary key', async () => {
    const res = await GET(req())
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(body.tips).toEqual({
      label: 'FEBRUARY 2026',
      total: 3,
      planned: 1,
      approved: 1,
      issued: 1,
      fullyIssued: 0,
      percent: 33,
      stage: 'ISSUED',
    })
    const keys = allKeys(body.tips)
    for (const forbidden of FORBIDDEN) expect(keys).not.toContain(forbidden)
  })

  it('is permission-gated', async () => {
    canAccess.mockResolvedValue(false)
    const res = await GET(req())
    expect((await res.json()).tips).toBeNull()
    expect(prisma.tipsPeriod.findFirst).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/dashboard/widgets backup health (#296)', () => {
  it('returns the install-wide backup state to an ADMIN', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'a1', role: 'ADMIN', venueId: 'v1' } })
    prisma.backupSettings.findUnique.mockResolvedValue({
      enabled: true,
      lastRunAt: new Date(Date.now() - 40 * 3_600_000),
      lastStatus: 'FAILED',
      lastError: 'ENOSPC: no space left on device',
    })

    const body = await (await GET(req())).json()

    expect(prisma.backupSettings.findUnique).toHaveBeenCalledWith({ where: { id: 'global' } })
    expect(body.backupHealth).toMatchObject({
      enabled: true,
      lastStatus: 'FAILED',
      lastError: 'ENOSPC: no space left on device',
      stale: true,
      daysSince: 1,
    })
    expect(typeof body.backupHealth.lastRunAt).toBe('string')
  })

  it('never sends the field without settings.backups.view', async () => {
    canAccess.mockImplementation(async (_session: unknown, _req: unknown, key: string) =>
      key !== 'settings.backups.view',
    )
    const body = await (await GET(req())).json()

    expect(body).not.toHaveProperty('backupHealth')
    expect(prisma.backupSettings.findUnique).not.toHaveBeenCalled()
    expect(canAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'settings.backups.view')
  })

  it('returns disabled defaults to an admin before the first save', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'a1', role: 'ADMIN', venueId: 'v1' } })
    prisma.backupSettings.findUnique.mockResolvedValue(null)

    const body = await (await GET(req())).json()

    expect(body.backupHealth).toEqual({
      enabled: false,
      lastRunAt: null,
      lastStatus: null,
      lastError: null,
      stale: false,
      daysSince: null,
    })
  })

  it('flags a RUNNING row older than the reclaim window as stale', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'a1', role: 'ADMIN', venueId: 'v1' } })
    prisma.backupSettings.findUnique.mockResolvedValue({
      enabled: true,
      lastRunAt: new Date(Date.now() - 3 * 3_600_000),
      lastStatus: 'RUNNING',
      lastError: null,
    })

    const body = await (await GET(req())).json()

    expect(body.backupHealth).toMatchObject({
      enabled: true,
      lastStatus: 'RUNNING',
      stale: true,
      daysSince: 0,
    })
  })
})

describe('GET /api/admin/dashboard/widgets shared FTP health (#424)', () => {
  it('reads parking/FTP health at the shared source venue', async () => {
    resolveFtpContext.mockResolvedValue({
      ok: true,
      context: {
        ...ownFtpContext('v1'),
        effectiveVenueId: 'SRC',
        effectiveVenueName: 'SOURCE VENUE',
        shared: true,
        sourceVenueId: 'SRC',
        sourceVenueName: 'SOURCE VENUE',
        sharedFrom: { venueId: 'SRC', venueName: 'SOURCE VENUE' },
      },
    })
    await GET(req())
    expect(parkingHealthForVenue).toHaveBeenCalledWith('SRC')
    expect(ftpHealthForVenue).toHaveBeenCalledWith('SRC')
  })

  it('fails closed (no source health read) when the shared link is broken', async () => {
    resolveFtpContext.mockResolvedValue({
      ok: false,
      status: 409,
      error: 'SHARING IS OFF',
    })
    const res = await GET(req())
    expect(res.status).toBe(200)
    expect(parkingHealthForVenue).not.toHaveBeenCalled()
    expect(ftpHealthForVenue).not.toHaveBeenCalled()
  })
})

describe('GET /api/admin/dashboard/widgets room clashes (#306)', () => {
  const WIDGET = {
    count: 1,
    unacknowledged: 1,
    truncated: false,
    items: [
      {
        id: 'c1',
        roomName: 'RESTAURANT',
        ivvy: {
          title: 'SMITH WEDDING',
          startsAt: '2026-12-12 18:00',
          endsAt: '2026-12-12 23:00',
          allDay: false,
          areaName: 'RESTAURANT',
          href: '/admin/calendar?month=2026-12&day=2026-12-12',
        },
        local: {
          kind: 'BOOKING',
          title: 'JONES',
          startsAt: '2026-12-12 19:00',
          endsAt: '2026-12-12 21:00',
          allDay: false,
          areaName: 'MAIN DINING',
          venueName: 'VENUE ONE',
          canOpen: true,
          href: '/admin/ops?tab=bookings&date=2026-12-12',
        },
        detectedAt: '2026-12-01T00:00:00.000Z',
        acknowledgedAt: null,
      },
    ],
  }

  it('projects the venue widget and passes the accessible venues', async () => {
    listRoomClashes.mockResolvedValue(WIDGET)
    const body = await (await GET(req())).json()
    expect(body.roomClashes).toEqual(WIDGET)
    expect(listRoomClashes).toHaveBeenCalledWith('v1', {
      accessibleVenueIds: ['v1'],
    })
  })

  it('locks a manager to their own venue and lets an admin pick one', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    await GET(new NextRequest('http://localhost/api/admin/dashboard/widgets?venueId=v2'))
    expect(listRoomClashes).toHaveBeenLastCalledWith('v2', {
      accessibleVenueIds: ['v1', 'v2'],
    })
  })

  it('omits the widget when revalidation fails, never the dashboard', async () => {
    listRoomClashes.mockRejectedValue(new Error('db down'))
    const res = await GET(req())
    expect(res.status).toBe(200)
    expect((await res.json()).roomClashes).toBeNull()
  })
})

describe('GET /api/admin/dashboard/widgets SwiftPOS data health (#373)', () => {
  const VIEW = {
    configured: true,
    tone: 'OK',
    identityStatus: 'OK',
    authMode: 'TOKEN',
    authConfigured: true,
    lastCheckAt: '2026-11-12T15:55:00.000Z',
    lastCheckClock: '04:55',
    lastCheckAge: '5 MIN AGO',
    stale: false,
    failed: false,
    neverChecked: false,
    source: 'HEALTH',
    sources: [{ name: 'RAW', state: 'FRESH', expected: true, ageLabel: '4 MIN AGO' }],
    warehouseAge: '4 MIN AGO',
    degraded: false,
    unreadable: false,
    warnings: [],
  }

  it('returns the cached dataHealth view for the resolved venue', async () => {
    swiftPosDataHealthForVenue.mockResolvedValue(VIEW)
    const body = await (await GET(req())).json()
    expect(body.dataHealth).toEqual(VIEW)
    expect(swiftPosDataHealthForVenue).toHaveBeenCalledWith('v1')
  })

  it('omits dataHealth when unconfigured and keeps swiftPosHealth unchanged', async () => {
    swiftPosDataHealthForVenue.mockResolvedValue(null)
    const body = await (await GET(req())).json()
    expect(body).not.toHaveProperty('dataHealth')
    expect(body).toHaveProperty('swiftPosHealth')
  })

  it('omits the field when the aggregator throws, never the dashboard', async () => {
    swiftPosDataHealthForVenue.mockRejectedValue(new Error('db down'))
    const res = await GET(req())
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).not.toHaveProperty('dataHealth')
    expect(body.roomClashes).toBeDefined()
  })

  it('never leaks token, hint, base URL or vendor error text', async () => {
    swiftPosDataHealthForVenue.mockResolvedValue(VIEW)
    const body = await (await GET(req())).json()
    const serialised = JSON.stringify(body.dataHealth)
    expect(serialised).not.toContain('authHint')
    expect(serialised).not.toContain('baseUrl')
    expect(serialised).not.toContain('lastError')
    expect(serialised).not.toContain('swiftPosAuthToken')
  })
})

describe('GET /api/admin/dashboard/widgets SwiftPOS sales pull health (#123)', () => {
  const HEALTH = {
    tone: 'DANGER' as const,
    message: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
    tradingDay: '2026-12-15',
    lastRunStatus: 'FAILED',
    lastRunAt: '2026-12-15T17:05:00.000Z',
    lastError: 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN',
  }

  it('returns the DB-only sales health state for the resolved venue', async () => {
    swiftPosSalesHealthForVenue.mockResolvedValue(HEALTH)
    const body = await (await GET(req())).json()
    expect(body.swiftPosSalesHealth).toEqual(HEALTH)
    expect(swiftPosSalesHealthForVenue).toHaveBeenCalledWith('v1')
  })

  it('omits the field when quiet and never breaks the dashboard on failure', async () => {
    const quiet = await (await GET(req())).json()
    expect(quiet).not.toHaveProperty('swiftPosSalesHealth')

    swiftPosSalesHealthForVenue.mockRejectedValue(new Error('db down'))
    const res = await GET(req())
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).not.toHaveProperty('swiftPosSalesHealth')
    expect(body.roomClashes).toBeDefined()
  })
})

describe('GET /api/admin/dashboard/widgets licence warnings (#341)', () => {
  it('counts expired + expiring licences for a viewer with the grant', async () => {
    prisma.staffLicence.findMany.mockResolvedValue([
      {
        expiresOn: new Date('2000-01-01T00:00:00Z'),
        staff: { firstName: 'JANE', lastName: 'DOE' },
        licenceType: { name: 'LCQ', reminderDays: 30, deletedAt: null },
      },
      {
        expiresOn: new Date(Date.now() + 3 * 86_400_000),
        staff: { firstName: 'BEN', lastName: 'SMITH' },
        licenceType: { name: 'FOOD SAFETY CERTIFICATE', reminderDays: 30, deletedAt: null },
      },
    ])

    const body = await (await GET(req())).json()

    expect(body.licenceWarnings.expired).toBe(1)
    expect(body.licenceWarnings.expiring).toBe(1)
    expect(body.licenceWarnings.nearest.typeName).toBe('FOOD SAFETY CERTIFICATE')
  })

  it('omits the field entirely without team.licences.view', async () => {
    canAccessAtVenue.mockResolvedValue(false)

    const body = await (await GET(req())).json()

    expect(body).not.toHaveProperty('licenceWarnings')
    expect(body).not.toHaveProperty('managerChangeWarnings')
    expect(prisma.staffLicence.findMany).not.toHaveBeenCalled()
    expect(prisma.dutyManagerChange.findMany).not.toHaveBeenCalled()
  })

  it('adds managerChangeWarnings counts for a viewer with the grant (#418)', async () => {
    prisma.dutyManagerChange.findMany.mockResolvedValue([
      {
        id: 'c1',
        venueId: 'v1',
        staffId: 's1',
        kind: 'NEW_CERTIFICATE_HOLDER',
        effectiveFrom: new Date('2000-01-01T00:00:00.000Z'),
        effectiveTo: null,
        replacedStaffId: null,
        replacesName: null,
        reason: null,
        licenceId: null,
        certificateNumber: null,
        certificateExpiry: null,
        dateOfBirth: null,
        residentialAddress: null,
        notes: null,
        recordedById: 'u1',
        createdAt: new Date('2000-01-01T00:00:00.000Z'),
        updatedAt: new Date('2000-01-01T00:00:00.000Z'),
        deletedAt: null,
        staff: { firstName: 'JANE', lastName: 'DOE', isActive: true, deletedAt: null },
        replacedStaff: null,
        recordedBy: { firstName: 'MAX', lastName: 'MANAGER' },
        notifications: [],
      },
      {
        id: 'c2',
        venueId: 'v1',
        staffId: 's2',
        kind: 'NEW_CERTIFICATE_HOLDER',
        effectiveFrom: new Date('2000-01-01T00:00:00.000Z'),
        effectiveTo: null,
        replacedStaffId: null,
        replacesName: null,
        reason: null,
        licenceId: null,
        certificateNumber: null,
        certificateExpiry: null,
        dateOfBirth: null,
        residentialAddress: null,
        notes: null,
        recordedById: 'u1',
        createdAt: new Date('2000-01-01T00:00:00.000Z'),
        updatedAt: new Date('2000-01-01T00:00:00.000Z'),
        deletedAt: null,
        staff: { firstName: 'BEN', lastName: 'SMITH', isActive: true, deletedAt: null },
        replacedStaff: null,
        recordedBy: { firstName: 'MAX', lastName: 'MANAGER' },
        notifications: [
          {
            id: 'n1',
            recipient: 'DLC',
            notifiedAt: new Date('2026-01-01T00:00:00.000Z'),
            notifiedById: 'u1',
            method: 'EMAIL',
            reference: null,
            note: null,
            notifiedBy: { firstName: 'MAX', lastName: 'MANAGER' },
          },
          {
            id: 'n2',
            recipient: 'POLICE',
            notifiedAt: new Date('2026-01-01T00:00:00.000Z'),
            notifiedById: 'u1',
            method: 'EMAIL',
            reference: null,
            note: null,
            notifiedBy: { firstName: 'MAX', lastName: 'MANAGER' },
          },
        ],
      },
    ])

    const body = await (await GET(req())).json()

    expect(body.managerChangeWarnings).toMatchObject({
      outstandingChanges: 1,
      outstandingRecipients: 2,
      overdueChanges: 1,
      dlcOutstanding: 1,
      policeOutstanding: 1,
    })
    expect(body.managerChangeWarnings.nearestDeadline).toBeTruthy()
  })

  it('omits managerChangeWarnings on a failure without breaking the dashboard', async () => {
    prisma.staffLicence.findMany.mockRejectedValue(new Error('db down'))
    prisma.dutyManagerChange.findMany.mockRejectedValue(new Error('db down'))
    const res = await GET(req())
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).not.toHaveProperty('licenceWarnings')
    expect(body).not.toHaveProperty('managerChangeWarnings')
  })

  it('checks the grant at the venue whose dashboard data is returned', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })

    // #631: a multi-venue manager may open the requested accessible venue, so
    // the per-venue grant is read from the venue whose data is returned (v2).
    await GET(new NextRequest('http://localhost/api/admin/dashboard/widgets?venueId=v2'))

    expect(canAccessAtVenue).toHaveBeenCalledWith(
      expect.objectContaining({ user: expect.objectContaining({ id: 'm1' }) }),
      'v2',
      'team.licences.view',
    )
  })
})

describe('GET /api/admin/dashboard/widgets SwiftPOS location options (#443)', () => {
  const SNAPSHOT = {
    options: {
      locations: [
        { id: '1', name: 'AKARANA EATERY' },
        { id: '2', name: 'EVENTS' },
        { id: '3', name: 'UPSTAIRS' },
      ],
      terminals: [],
    },
  }

  it('returns all cached lookup locations in lookup order when unconfigured', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: SNAPSHOT,
      swiftPosLocationIds: [],
    })
    const res = await GET(req())
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.swiftPosLocationOptions).toEqual([
      { id: '1', name: 'AKARANA EATERY' },
      { id: '2', name: 'EVENTS' },
      { id: '3', name: 'UPSTAIRS' },
    ])
  })

  it('limits the option list to the venue configured locations', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: SNAPSHOT,
      swiftPosLocationIds: ['3', '1'],
    })
    const res = await GET(req())
    const body = await res.json()
    expect(body.swiftPosLocationOptions).toEqual([
      { id: '1', name: 'AKARANA EATERY' },
      { id: '3', name: 'UPSTAIRS' },
    ])
  })

  it('returns an empty option list when no lookup snapshot is cached', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: null,
      swiftPosLocationIds: [],
    })
    const res = await GET(req())
    const body = await res.json()
    expect(body.swiftPosLocationOptions).toEqual([])
  })

  it('unions the accessible venues configured location options under ADMIN ALL VENUES (#494)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: SNAPSHOT,
      swiftPosLocationIds: ['1'],
    })
    prisma.venue.findMany.mockResolvedValueOnce([
      {
        id: 'v1',
        name: 'VENUE 1',
        swiftPosLastCheck: {
          options: {
            locations: [
              { id: '1', name: 'MAIN BAR' },
              { id: '2', name: '' },
            ],
            terminals: [],
          },
        },
        swiftPosLocationIds: ['1', '2'],
      },
      {
        id: 'v2',
        name: 'VENUE 2',
        swiftPosLastCheck: {
          options: {
            locations: [
              { id: '02', name: 'EVENTS' },
              { id: '3', name: 'UPSTAIRS' },
            ],
            terminals: [],
          },
        },
        swiftPosLocationIds: ['2', '3', '1'],
      },
    ])
    const res = await GET(
      new NextRequest('http://localhost/api/admin/dashboard/widgets', {
        headers: { cookie: 'admin-active-venue=all' },
      }),
    )
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.swiftPosLocationOptions).toEqual([
      { id: '1', name: 'MAIN BAR' },
      { id: '2', name: 'EVENTS' },
      { id: '3', name: 'UPSTAIRS' },
    ])
    expect(prisma.venue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['v1', 'v2'] } }),
      }),
    )
  })

  it('keeps the home venue location options for a single-venue manager with an ALL cookie', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: SNAPSHOT,
      swiftPosLocationIds: ['2'],
    })
    const res = await GET(
      new NextRequest('http://localhost/api/admin/dashboard/widgets', {
        headers: { cookie: 'admin-active-venue=all' },
      }),
    )
    const body = await res.json()
    expect(body.swiftPosLocationOptions).toEqual([{ id: '2', name: 'EVENTS' }])
    expect(prisma.venue.findMany).not.toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: ['v1', 'v2'] } }),
      }),
    )
  })
})

describe('GET /api/admin/dashboard/widgets worker permission review (#450)', () => {
  it('returns the per-venue unreviewed diff when the viewer may manage staff access', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: null,
      swiftPosLocationIds: [],
      workerPermissionsReviewedKeys: ['worker.tasks.view'],
    })
    const res = await GET(req())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.workerPermissionReview.unreviewedKeys).toContain('worker.kitchen.view')
    expect(body.workerPermissionReview.unreviewedKeys).not.toContain('worker.tasks.view')
    expect(body.workerPermissionReview.unreviewedCount).toBe(
      body.workerPermissionReview.unreviewedKeys.length,
    )
  })

  it('returns an empty review list once every current key is reviewed', async () => {
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: null,
      swiftPosLocationIds: [],
      workerPermissionsReviewedKeys: [...WORKER_PERMISSION_KEYS],
    })
    const res = await GET(req())
    const body = await res.json()
    expect(body.workerPermissionReview).toEqual({ unreviewedKeys: [], unreviewedCount: 0 })
  })

  it('omits the field for a viewer without team.staff.access', async () => {
    canAccessAtVenue.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    prisma.venue.findUnique.mockResolvedValueOnce({
      timezone: 'Pacific/Auckland',
      swiftPosLastCheck: null,
      swiftPosLocationIds: [],
      workerPermissionsReviewedKeys: [],
    })
    const res = await GET(req())
    const body = await res.json()
    expect(body.workerPermissionReview).toBeUndefined()
  })
})
