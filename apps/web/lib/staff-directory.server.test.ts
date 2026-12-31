import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const prisma = {
    venue: { findFirst: vi.fn(), findMany: vi.fn() },
    staff: { findMany: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    position: { findMany: vi.fn() },
    ftpSettings: { findUnique: vi.fn() },
    shift: { findMany: vi.fn() },
    openShiftClaim: { findMany: vi.fn() },
    staffAvailability: { findMany: vi.fn() },
    availabilityEditRequest: { count: vi.fn() },
    taskCompletion: { count: vi.fn() },
    guideCompletion: { count: vi.fn() },
    noticeAck: { count: vi.fn() },
    timeClock: { findMany: vi.fn() },
    staffParkingPlate: { findMany: vi.fn() },
    staffParkingPlateRequest: { findMany: vi.fn() },
    staffCall: { findMany: vi.fn() },
  }
  return {
    prisma,
    staffShareSourceVenueIds: vi.fn(),
    staffVenueAccessWhere: vi.fn(),
    liveSharedVenueIdsForStaff: vi.fn(),
    effectiveGrants: vi.fn(),
    resolveFtpContext: vi.fn(),
    trainingStatusForVenue: vi.fn(),
    guideWarningsForVenue: vi.fn(),
    mapAvailabilityEntry: vi.fn(),
    listStaffBreaches: vi.fn(),
    listLicences: vi.fn(),
    getTodayDate: vi.fn(),
  }
})

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/staff-venues.server', () => ({
  staffShareSourceVenueIds: mocks.staffShareSourceVenueIds,
  staffVenueAccessWhere: mocks.staffVenueAccessWhere,
  liveSharedVenueIdsForStaff: mocks.liveSharedVenueIdsForStaff,
}))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), effectiveGrants: mocks.effectiveGrants }))
vi.mock('@/lib/ftp-source.server', () => ({ resolveFtpContext: mocks.resolveFtpContext }))
vi.mock('@/lib/training-status.server', () => ({ trainingStatusForVenue: mocks.trainingStatusForVenue }))
vi.mock('@/lib/guide-warnings.server', () => ({ guideWarningsForVenue: mocks.guideWarningsForVenue }))
vi.mock('@/lib/availability.server', () => ({ mapAvailabilityEntry: mocks.mapAvailabilityEntry }))
vi.mock('@/lib/staff-breach.server', () => ({ listStaffBreaches: mocks.listStaffBreaches }))
vi.mock('@/lib/licences.server', () => ({ listLicences: mocks.listLicences }))
vi.mock('@/lib/utils', () => ({ getTodayDate: mocks.getTodayDate }))

import { staffDirectoryForVenue, staffSummaryForVenue } from './staff-directory.server'

const TODAY = new Date('2026-12-18T00:00:00.000Z')

const targetRow = {
  id: 's1',
  firstName: 'JANE',
  lastName: 'SMITH',
  role: 'STAFF',
  workProfile: 'OPERATIONAL',
  isActive: true,
  venueId: 'v1',
  venue: { name: 'MAIN' },
  positions: [{ position: { id: 'p1', name: 'BAR', colour: '#F00' } }],
}

const ftpSharedContext = {
  consumerVenueId: 'v1',
  consumerVenueName: 'MAIN',
  effectiveVenueId: 'source-v',
  effectiveVenueName: 'SOURCE',
  shared: true,
  sourceVenueId: 'source-v',
  sourceVenueName: 'SOURCE',
  sourceVenue: null,
  timezone: 'Pacific/Auckland',
  sharedFrom: { venueId: 'source-v', venueName: 'SOURCE' },
}

function resetMocks() {
  for (const group of Object.values(mocks.prisma)) {
    for (const fn of Object.values(group)) fn.mockReset()
  }
  mocks.staffShareSourceVenueIds.mockReset().mockResolvedValue([])
  mocks.staffVenueAccessWhere.mockReset().mockReturnValue({ id: { in: ['s1'] } })
  mocks.liveSharedVenueIdsForStaff.mockReset().mockResolvedValue([])
  mocks.effectiveGrants.mockReset().mockResolvedValue({
    grants: [
      'team.staff.view',
      'team.staff.access',
      'training.playbook.view',
      'team.roster.view',
      'team.availability.view',
      'performance.reports.view',
      'team.staffbreaches.view',
      'team.licences.view',
      'team.staff.contacts',
      'settings.integrations.manage',
    ],
  })
  mocks.resolveFtpContext.mockReset().mockResolvedValue({
    ok: true,
    context: { ...ftpSharedContext, shared: false, effectiveVenueId: 'v1', sourceVenueId: null, sharedFrom: null },
  })
  mocks.getTodayDate.mockReset().mockReturnValue(TODAY)
  mocks.trainingStatusForVenue.mockReset().mockResolvedValue({
    venueName: 'MAIN',
    date: '2026-12-18',
    positions: [],
    summary: { green: 1, yellow: 0, red: 0 },
    staff: [
      {
        id: 's1',
        name: 'SMITH, JANE',
        positions: ['BAR'],
        positionIds: ['p1'],
        onShift: false,
        requiredCount: 2,
        completedCount: 1,
        missingCount: 1,
        staleCount: 0,
        missingGuides: ['SAFETY'],
        staleGuides: [],
        openFollowUps: 0,
        level: 'YELLOW',
      },
    ],
  })
  mocks.guideWarningsForVenue.mockReset().mockResolvedValue({
    warnings: [
      {
        id: 'w1',
        kind: 'SIGN_OFF_PENDING',
        severity: 'WARNING',
        staffId: 's1',
        staffName: 'SMITH, JANE',
        guideId: 'g1',
        guideTitle: 'SAFETY',
        folderId: null,
        folderName: null,
        reasonText: 'WAITING FOR SIGN-OFF',
        since: null,
        due: null,
        requestId: null,
        followUpId: null,
      },
    ],
  })
  mocks.mapAvailabilityEntry.mockReset().mockImplementation((row: { date: Date; type: string; isAllDay: boolean; segments: unknown; status: string; timeOff: boolean }) => ({
    date: row.date.toISOString().slice(0, 10),
    type: row.type,
    isAllDay: row.isAllDay,
    windows: row.segments ?? [],
    status: row.status,
    timeOff: row.timeOff,
  }))
  mocks.listStaffBreaches.mockReset().mockResolvedValue([])
  mocks.listLicences.mockReset().mockResolvedValue({ items: [], summary: {} })

  mocks.prisma.venue.findFirst.mockResolvedValue({ id: 'v1', name: 'MAIN', timezone: 'Pacific/Auckland' })
  mocks.prisma.venue.findMany.mockResolvedValue([{ id: 'v1', name: 'MAIN' }])
  mocks.prisma.staff.findFirst.mockResolvedValue(targetRow)
  mocks.prisma.staff.findMany.mockResolvedValue([targetRow])
  mocks.prisma.position.findMany.mockResolvedValue([{ id: 'p1', name: 'BAR', colour: '#F00' }])
  mocks.prisma.ftpSettings.findUnique.mockResolvedValue({ staffParkingEnabled: true, deletedAt: null })
  mocks.prisma.shift.findMany.mockResolvedValue([])
  mocks.prisma.openShiftClaim.findMany.mockResolvedValue([])
  mocks.prisma.staffAvailability.findMany.mockResolvedValue([])
  mocks.prisma.availabilityEditRequest.count.mockResolvedValue(0)
  mocks.prisma.taskCompletion.count.mockResolvedValue(0)
  mocks.prisma.guideCompletion.count.mockResolvedValue(0)
  mocks.prisma.noticeAck.count.mockResolvedValue(0)
  mocks.prisma.timeClock.findMany.mockResolvedValue([])
  mocks.prisma.staffParkingPlate.findMany.mockResolvedValue([])
  mocks.prisma.staffParkingPlateRequest.findMany.mockResolvedValue([])
  mocks.prisma.staffCall.findMany.mockResolvedValue([])
  mocks.prisma.staff.findUnique.mockResolvedValue({
    role: 'STAFF',
    workProfile: 'OPERATIONAL',
    restricted: false,
    venueId: 'v1',
    phone: '021 555 0100',
    contactEmail: 'staff@example.com',
    address: '12 TEST ST',
    emergencyContactName: 'SAM PLACEHOLDER',
    emergencyContactPhone: '021 555 0101',
    emergencyContactRelationship: 'PARTNER',
    permissions: [],
    staffVenues: [],
    accessRoles: [],
    workerProfileAssignments: [],
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  resetMocks()
})

describe('staffDirectoryForVenue', () => {
  it('returns null when the venue does not exist', async () => {
    mocks.prisma.venue.findFirst.mockResolvedValue(null)
    expect(await staffDirectoryForVenue('v1')).toBeNull()
  })

  it('lists operational staff at the venue (shared-in flagged) plus ordered positions', async () => {
    mocks.prisma.staff.findMany.mockResolvedValue([
      targetRow,
      {
        ...targetRow,
        id: 's2',
        firstName: 'BEA',
        lastName: 'LEE',
        venueId: 'other-v',
        venue: { name: 'OTHER' },
      },
    ])
    const payload = await staffDirectoryForVenue('v1')
    expect(payload).not.toBeNull()
    expect(payload!.count).toBe(2)
    expect(payload!.staff[0]).toMatchObject({ id: 's1', shared: false, venueName: 'MAIN' })
    expect(payload!.staff[1]).toMatchObject({ id: 's2', shared: true, venueName: 'OTHER' })
    expect(payload!.positions).toEqual([{ id: 'p1', name: 'BAR', colour: '#F00' }])
    const staffWhere = mocks.prisma.staff.findMany.mock.calls[0][0].where
    expect(staffWhere).toMatchObject({ deletedAt: null, workProfile: 'OPERATIONAL' })
    expect(mocks.staffVenueAccessWhere).toHaveBeenCalledWith(['v1'], [])
  })
})

describe('staffSummaryForVenue', () => {
  it('returns null for an unknown venue or an out-of-scope person', async () => {
    mocks.prisma.staff.findFirst.mockResolvedValue(null)
    expect(await staffSummaryForVenue('v1', 's1', { staffId: 'a1' })).toBeNull()
    mocks.prisma.venue.findFirst.mockResolvedValue(null)
    expect(await staffSummaryForVenue('v1', 's1', { staffId: 'a1' })).toBeNull()
  })

  it('builds every box for an unrestricted ADMIN', async () => {
    mocks.prisma.shift.findMany.mockResolvedValue([
      {
        id: 'sh1',
        date: new Date('2026-12-20T00:00:00.000Z'),
        startTime: '09:00',
        endTime: '17:00',
        tag: null,
        note: null,
        position: { name: 'BAR' },
      },
    ])
    mocks.prisma.openShiftClaim.findMany.mockResolvedValue([{ status: 'PENDING' }, { status: 'APPROVED' }])
    mocks.prisma.staffAvailability.findMany.mockResolvedValue([
      // PARTIAL — free part of the day counts as available.
      {
        date: new Date('2026-12-18T00:00:00.000Z'),
        type: 'AVAILABLE',
        isAllDay: false,
        segments: [
          { type: 'AVAILABLE', startTime: '09:00', endTime: '12:00' },
          { type: 'UNAVAILABLE', startTime: '12:00', endTime: '24:00' },
        ],
        status: 'APPROVED',
        timeOff: false,
      },
    ])
    mocks.prisma.availabilityEditRequest.count.mockResolvedValue(2)
    mocks.prisma.taskCompletion.count.mockResolvedValue(7)
    mocks.prisma.guideCompletion.count.mockResolvedValue(3)
    mocks.prisma.noticeAck.count.mockResolvedValue(4)
    mocks.prisma.timeClock.findMany.mockResolvedValue([
      {
        clockIn: new Date('2026-12-10T00:00:00.000Z'),
        clockOut: new Date('2026-12-10T05:30:00.000Z'),
        breaksMinutes: 30,
      },
    ])
    mocks.listStaffBreaches.mockResolvedValue([
      {
        id: 'b1',
        kind: 'SAFETY',
        severity: 'SERIOUS',
        status: 'OPEN',
        occurredOn: '2026-12-01',
        summary: 'MISSING GLOVES',
        acknowledgedAt: null,
      },
      {
        id: 'b2',
        kind: 'UNIFORM',
        severity: 'MINOR',
        status: 'RESOLVED',
        occurredOn: '2026-11-01',
        summary: 'NO APRON',
        acknowledgedAt: '2026-11-02T00:00:00.000Z',
      },
    ])
    mocks.prisma.staffParkingPlate.findMany.mockResolvedValue([
      { id: 'pl1', plate: 'ABC123', status: 'ACTIVE', area: { name: 'BACK LOT' } },
    ])
    mocks.prisma.staffParkingPlateRequest.findMany.mockResolvedValue([])
    mocks.listLicences.mockResolvedValue({
      items: [
        { id: 'l1', typeName: 'MANAGERS CERT', licenceNumber: 'MC1', expiresOn: '2027-01-01', status: 'EXPIRING' },
      ],
      summary: {},
    })
    mocks.prisma.staffCall.findMany.mockResolvedValue([
      {
        id: 'c1',
        staffId: 's1',
        calledById: 'caller',
        calledAt: new Date('2026-12-18T09:30:00.000Z'),
        note: 'Rang about shift',
        calledBy: { firstName: 'CALLER', lastName: 'ONE' },
      },
    ])

    const summary = (await staffSummaryForVenue('v1', 's1', { staffId: 'admin' }))!
    expect(summary).not.toBeNull()
    expect(summary.person).toMatchObject({ id: 's1', name: 'JANE SMITH', shared: false })
    expect(summary.today).toBe('2026-12-18')
    for (const box of summary.boxes) expect(box.allowed).toBe(true)

    // Training counts + sign-off pending from the shared warnings builder.
    expect(summary.training).toMatchObject({ missingCount: 1, signOffPending: 1, level: 'YELLOW' })
    // Shifts: status + window filters and claim counts.
    const shiftArgs = mocks.prisma.shift.findMany.mock.calls[0][0]
    expect(shiftArgs.where).toMatchObject({ venueId: 'v1', staffId: 's1', status: 'PUBLISHED' })
    expect(shiftArgs.where.date.gte.toISOString()).toBe('2026-12-18T00:00:00.000Z')
    expect(shiftArgs.where.date.lte.toISOString()).toBe('2027-01-01T00:00:00.000Z')
    expect(summary.shifts).toMatchObject({
      pendingClaims: 1,
      approvedClaims: 1,
      items: [{ id: 'sh1', date: '2026-12-20', positionName: 'BAR' }],
    })
    // Availability: today is PARTIAL and counts as available; 8 days (today + 7).
    expect(summary.availability?.days).toHaveLength(8)
    expect(summary.availability?.today).toMatchObject({ state: 'PARTIAL', available: true })
    expect(summary.availability?.pendingRequests).toBe(2)
    // Activity: DONE-only task where + hours (5h - 30m break = 4.5h).
    const taskWhere = mocks.prisma.taskCompletion.count.mock.calls[0][0].where
    expect(taskWhere).toMatchObject({ outcome: 'DONE', staffId: 's1', task: { venueId: 'v1' } })
    expect(summary.activity).toMatchObject({
      tasksDone: 7,
      guideCompletions: 3,
      noticeAcks: 4,
      approvedClockHours: 5,
      approvedClockSessions: 1,
    })
    // Breaches.
    expect(summary.breaches).toMatchObject({ total: 2, open: 1 })
    // Parking.
    expect(summary.parking?.plates[0]).toMatchObject({ plate: 'ABC123', areaName: 'BACK LOT' })
    // Licences.
    expect(summary.licences).toMatchObject({ total: 1, expiring: 1 })
    // Access summary — includes role + worker areas.
    expect(summary.access?.venues[0]?.adminAccess).toBe(false)
    expect(summary.access?.venues[0]).toMatchObject({ venueName: 'MAIN', isHome: true })
    // Contact box + recent venue-scoped call history.
    expect(summary.contact).toMatchObject({
      phone: '021 555 0100',
      contactEmail: 'staff@example.com',
      address: '12 TEST ST',
      emergencyContactName: 'SAM PLACEHOLDER',
      emergencyContactPhone: '021 555 0101',
      emergencyContactRelationship: 'PARTNER',
      calls: [
        {
          id: 'c1',
          calledByName: 'CALLER ONE',
          calledAt: '2026-12-18T09:30:00.000Z',
          note: 'Rang about shift',
        },
      ],
    })
    expect(mocks.prisma.staffCall.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { venueId: 'v1', staffId: 's1', deletedAt: null } }),
    )
    // Admin summary path never reports call logging.
    expect(summary.canLogCall).toBe(false)
  })

  it('strips denied boxes server-side and skips their queries for a restricted manager', async () => {
    mocks.effectiveGrants.mockResolvedValue({
      grants: ['team.availability.view', 'team.staff.view'],
    })
    const summary = (await staffSummaryForVenue('v1', 's1', { staffId: 'm1' }))!
    expect(summary.boxes.find((b) => b.key === 'training')).toMatchObject({
      allowed: false,
      headline: 'NO ACCESS',
    })
    expect(summary.boxes.find((b) => b.key === 'availability')?.allowed).toBe(true)
    expect(summary.boxes.find((b) => b.key === 'parking')?.allowed).toBe(false)
    expect(summary.boxes.find((b) => b.key === 'access')?.allowed).toBe(true)
    // Denied box data is omitted entirely.
    expect(summary.training).toBeUndefined()
    expect(summary.shifts).toBeUndefined()
    expect(summary.activity).toBeUndefined()
    expect(summary.breaches).toBeUndefined()
    expect(summary.parking).toBeUndefined()
    expect(summary.licences).toBeUndefined()
    // Queries for denied boxes never ran (fixed/batched, no wasted N+1).
    expect(mocks.trainingStatusForVenue).not.toHaveBeenCalled()
    expect(mocks.prisma.shift.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.taskCompletion.count).not.toHaveBeenCalled()
    expect(mocks.listStaffBreaches).not.toHaveBeenCalled()
    expect(mocks.listLicences).not.toHaveBeenCalled()
    expect(mocks.prisma.staffParkingPlate.findMany).not.toHaveBeenCalled()
    expect(mocks.prisma.staffAvailability.findMany).toHaveBeenCalledTimes(1)
    // Contact box denied (team.staff.view alone): data omitted + queries skipped.
    expect(summary.contact).toBeUndefined()
    expect(summary.boxes.find((b) => b.key === 'contact')).toMatchObject({
      allowed: false,
      headline: 'NO ACCESS',
    })
    expect(mocks.prisma.staffCall.findMany).not.toHaveBeenCalled()
    expect(
      mocks.prisma.staff.findUnique.mock.calls.every(
        ([args]) => !(args?.select && 'phone' in args.select),
      ),
    ).toBe(true)
  })

  it('allows the contact box for worker.team.contacts, not for worker.team.call alone', async () => {
    mocks.effectiveGrants.mockResolvedValue({ grants: [] })
    mocks.prisma.staffCall.findMany.mockResolvedValue([])

    const contactsViewer = (await staffSummaryForVenue('v1', 's1', {
      staffId: 'w1',
      viewerWorkerKeys: ['worker.team.view', 'worker.team.contacts'],
    }))!
    expect(contactsViewer.boxes.find((b) => b.key === 'contact')?.allowed).toBe(true)
    expect(contactsViewer.contact).toMatchObject({ phone: '021 555 0100' })
    expect(contactsViewer.canLogCall).toBe(false)

    mocks.prisma.staffCall.findMany.mockClear()
    const callOnlyViewer = (await staffSummaryForVenue('v1', 's1', {
      staffId: 'w2',
      viewerWorkerKeys: ['worker.team.view', 'worker.team.call'],
    }))!
    expect(callOnlyViewer.boxes.find((b) => b.key === 'contact')).toMatchObject({
      allowed: false,
      headline: 'NO ACCESS',
    })
    expect(callOnlyViewer.contact).toBeUndefined()
    expect(callOnlyViewer.canLogCall).toBe(true)
    expect(mocks.prisma.staffCall.findMany).not.toHaveBeenCalled()

    const bothViewer = (await staffSummaryForVenue('v1', 's1', {
      staffId: 'w3',
      viewerWorkerKeys: ['worker.team.view', 'worker.team.contacts', 'worker.team.call'],
    }))!
    expect(bothViewer.contact).toBeDefined()
    expect(bothViewer.canLogCall).toBe(true)
  })

  it('includes ADMIN_ONLY targets only when includeAdminOnly is passed', async () => {
    mocks.staffVenueAccessWhere.mockReturnValue({ OR: [{ venueId: { in: ['v1'] } }] })
    const summary = await staffSummaryForVenue('v1', 's1', {
      staffId: 'admin',
      includeAdminOnly: true,
    })
    expect(summary).not.toBeNull()
    const where = mocks.prisma.staff.findFirst.mock.calls[0][0].where
    expect(where).toMatchObject({ id: 's1', deletedAt: null })
    expect(where).not.toHaveProperty('workProfile')
  })

  it('resolves shared FTP plates through the source venue and fails closed on a broken share', async () => {
    mocks.resolveFtpContext.mockResolvedValue({ ok: true, context: ftpSharedContext })
    mocks.prisma.staffParkingPlate.findMany.mockResolvedValue([
      { id: 'pl1', plate: 'SHR123', status: 'ACTIVE', area: { name: 'SHARED LOT' } },
    ])
    const shared = (await staffSummaryForVenue('v1', 's1', { staffId: 'admin' }))!
    expect(shared.parking?.sharedFrom).toEqual({ venueId: 'source-v', venueName: 'SOURCE' })
    expect(mocks.prisma.staffParkingPlate.findMany.mock.calls[0][0].where).toMatchObject({
      venueId: 'source-v',
      staffId: 's1',
    })
    expect(mocks.prisma.staffParkingPlateRequest.findMany.mock.calls[0][0].where).toMatchObject({
      venueId: 'source-v',
      staffId: 's1',
    })

    vi.clearAllMocks()
    resetMocks()
    mocks.resolveFtpContext.mockResolvedValue({ ok: false, status: 409, error: 'SHARED VENUE INACTIVE' })
    const broken = (await staffSummaryForVenue('v1', 's1', { staffId: 'admin' }))!
    expect(broken.boxes.find((b) => b.key === 'parking')).toMatchObject({
      allowed: false,
      headline: 'FREE THE PARKING SHARE IS BROKEN',
    })
    expect(broken.parking).toBeUndefined()
    expect(mocks.prisma.staffParkingPlate.findMany).not.toHaveBeenCalled()
  })

  it('reports staff parking disabled and never queries plates', async () => {
    mocks.prisma.ftpSettings.findUnique.mockResolvedValue({ staffParkingEnabled: false, deletedAt: null })
    const summary = (await staffSummaryForVenue('v1', 's1', { staffId: 'admin' }))!
    expect(summary.boxes.find((b) => b.key === 'parking')).toMatchObject({
      allowed: false,
      headline: 'STAFF PARKING IS NOT ENABLED',
    })
    expect(mocks.prisma.staffParkingPlate.findMany).not.toHaveBeenCalled()
  })

  it('summarises the access box with role, custom role, worker profile and venues', async () => {
    mocks.prisma.staff.findUnique.mockResolvedValue({
      workProfile: 'OPERATIONAL',
      venueId: 'v1',
      staffVenues: [{ venueId: 'v2' }],
      accessRoles: [
        {
          venueId: 'v1',
          role: {
            id: 'r1',
            name: 'ROSTER ONLY',
            deletedAt: null,
            isActive: true,
            permissions: [{ permissionKey: 'team.roster.view' }],
          },
        },
      ],
      workerProfileAssignments: [
        {
          venueId: 'v1',
          profile: {
            id: 'wp1',
            name: 'FLOOR',
            isActive: true,
            deletedAt: null,
            permissions: [{ permissionKey: 'worker.tasks.view' }],
          },
        },
      ],
    })
    mocks.liveSharedVenueIdsForStaff.mockResolvedValue(['v2'])
    mocks.prisma.venue.findMany.mockResolvedValue([
      { id: 'v1', name: 'MAIN' },
      { id: 'v2', name: 'SECOND' },
    ])

    const summary = (await staffSummaryForVenue('v1', 's1', { staffId: 'admin' }))!
    const access = summary.access!
    expect(access).toMatchObject({
      canEdit: true,
    })
    expect(access.venues.map((v) => v.venueName)).toEqual(['MAIN', 'SECOND'])
    expect(access.venues[0]).toMatchObject({
      isHome: true,
      venueAccess: 'HOME',
      customRoleName: 'ROSTER ONLY',
      workerProfileName: 'FLOOR',
      workerAreas: ['TASKS'],
    })
    expect(access.venues[1]).toMatchObject({
      isHome: false,
      venueAccess: 'SHARED STAFF',
      adminAccess: false,
      workerDenied: true,
    })
    // No secrets ever leave the builder.
    expect(JSON.stringify(summary)).not.toMatch(/password|pinEncrypted/i)
  })

  it('hides an ADMIN_ONLY person from the target lookup via the operational filter', async () => {
    mocks.prisma.staff.findFirst.mockResolvedValue(null)
    expect(await staffSummaryForVenue('v1', 'admin-only', { staffId: 'admin' })).toBeNull()
    expect(mocks.prisma.staff.findFirst.mock.calls[0][0].where).toMatchObject({
      workProfile: 'OPERATIONAL',
      deletedAt: null,
    })
  })
})
