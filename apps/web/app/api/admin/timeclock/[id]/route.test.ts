import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, loadVenueLocationScope } = vi.hoisted(() => ({
  prisma: {
    timeClock: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    timeClockEdit: { create: vi.fn() },
    position: { findUnique: vi.fn() },
    venue: { findUnique: vi.fn() },
    payPeriod: { findFirst: vi.fn() },
    $transaction: vi.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  loadVenueLocationScope: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/swiftpos-venue-locations.server', () => ({ loadVenueLocationScope }))

import { PUT, DELETE } from './route'

const params = { params: { id: 'tc1' } }

const MANAGER = { user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }
const ADMIN = { user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] } }

const SINGLE_SCOPE = {
  mode: 'SINGLE',
  ownVenueId: 'v1',
  configured: [],
  ownership: {
    byLocation: new Map([
      ['1', { venueId: 'v1', venueName: 'Eatery' }],
      ['2', { venueId: 'v1', venueName: 'Eatery' }],
    ]),
    conflicts: [],
    venueIds: ['v1'],
  },
  lookupLocations: [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'UPSTAIRS' },
  ],
  venueNames: { v1: 'Eatery' },
  view: {
    mode: 'SINGLE',
    configured: [],
    ownLocations: [],
    conflicts: [],
    warnings: [],
  },
}

const SHARED_SCOPE = {
  mode: 'SHARED',
  ownVenueId: 'v1',
  configured: ['1'],
  ownership: {
    byLocation: new Map([
      ['1', { venueId: 'v1', venueName: 'Eatery' }],
      ['2', { venueId: 'v2', venueName: 'Events' }],
    ]),
    conflicts: [],
    venueIds: ['v1', 'v2'],
  },
  lookupLocations: [
    { id: '1', name: 'MAIN BAR' },
    { id: '2', name: 'EVENTS BAR' },
  ],
  venueNames: { v1: 'Eatery', v2: 'Events' },
  view: {
    mode: 'SHARED',
    configured: ['1'],
    ownLocations: [{ id: '1', name: 'MAIN BAR' }],
    conflicts: [],
    warnings: [],
  },
}

function existing(over: Record<string, unknown> = {}) {
  const clockIn = new Date('2026-12-14T09:00:00Z')
  return {
    id: 'tc1',
    venueId: 'v1',
    staffId: 's1',
    positionId: 'p1',
    clockIn,
    clockOut: new Date('2026-12-14T17:00:00Z'),
    isActive: false,
    breaksMinutes: 30,
    note: null,
    source: 'WORKER',
    swiftPosClockId: null,
    swiftPosLocationId: null,
    swiftPosLocationName: null,
    approvalStatus: 'APPROVED',
    deletedAt: null,
    ...over,
  }
}

function put(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock/tc1', {
    method: 'PUT',
    headers,
    body: JSON.stringify(body),
  })
}

function del(cookie?: string) {
  const headers: Record<string, string> = {}
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock/tc1', { method: 'DELETE', headers })
}

function editCalls() {
  return prisma.timeClockEdit.create.mock.calls.map(([args]) => args.data)
}

function lastUpdate() {
  const calls = prisma.timeClock.update.mock.calls
  return calls[calls.length - 1]?.[0]
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  prisma.timeClock.findUnique.mockResolvedValue(existing())
  prisma.timeClock.findFirst.mockResolvedValue(null)
  prisma.timeClock.update.mockResolvedValue(existing())
  prisma.timeClockEdit.create.mockResolvedValue({})
  prisma.position.findUnique.mockImplementation(
    async ({ where: { id } }: { where: { id: string } }) => {
      if (id === 'p2') return { id: 'p2', venueId: 'v1', isActive: true, deletedAt: null }
      if (id === 'p-deleted') return { id, venueId: 'v1', isActive: true, deletedAt: new Date() }
      if (id === 'p-inactive') return { id, venueId: 'v1', isActive: false, deletedAt: null }
      if (id === 'p-other-venue') return { id, venueId: 'v2', isActive: true, deletedAt: null }
      return null
    },
  )
  prisma.venue.findUnique.mockResolvedValue({
    name: 'Eatery',
    timezone: 'Pacific/Auckland',
  })
  prisma.payPeriod.findFirst.mockResolvedValue(null)
  loadVenueLocationScope.mockResolvedValue(SINGLE_SCOPE)
})

describe('PUT /api/admin/timeclock/[id]', () => {
  it('refuses a single-venue manager editing a clock at another venue (#326)', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await PUT(put({ note: 'FIX' }, 'admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.timeClock.update).not.toHaveBeenCalled()
  })

  it('lets a manager edit a clock at their active shared venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await PUT(put({ note: 'FIX' }, 'admin-active-venue=v2'), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.update).toHaveBeenCalled()
  })

  it('lets an admin edit an accessible venue clock', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await PUT(put({ note: 'FIX' }), params)
    expect(res.status).toBe(200)
  })

  it('refuses an admin venue they cannot access', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v9' }))
    const res = await PUT(put({ note: 'FIX' }), params)
    expect(res.status).toBe(403)
  })

  it('edits and audits a role change while keeping the approval status (#580)', async () => {
    const res = await PUT(put({ positionId: 'p2' }), params)
    expect(res.status).toBe(200)
    expect(prisma.position.findUnique).toHaveBeenCalledWith({
      where: { id: 'p2' },
      select: { id: true, venueId: true, isActive: true, deletedAt: true },
    })
    expect(lastUpdate()).toEqual({
      where: { id: 'tc1' },
      data: { positionId: 'p2' },
    })
    expect(lastUpdate().data).not.toHaveProperty('approvalStatus')
    expect(editCalls()).toEqual([
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'positionId',
        oldValue: 'p1',
        newValue: 'p2',
      },
    ])
  })

  it('clears the role (base rate) with an explicit null positionId and audits it (#580)', async () => {
    const res = await PUT(put({ positionId: null }), params)
    expect(res.status).toBe(200)
    expect(prisma.position.findUnique).not.toHaveBeenCalled()
    expect(lastUpdate().data).toEqual({ positionId: null })
    expect(editCalls()).toEqual([
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'positionId',
        oldValue: 'p1',
        newValue: '',
      },
    ])
  })

  it('writes no audit row when the role is unchanged (#580)', async () => {
    const res = await PUT(put({ positionId: 'p1' }), params)
    expect(res.status).toBe(200)
    expect(prisma.position.findUnique).not.toHaveBeenCalled()
    expect(prisma.timeClockEdit.create).not.toHaveBeenCalled()
    expect(lastUpdate().data).toEqual({})
  })

  it('400s a role from another venue, deleted, inactive or missing (#580)', async () => {
    for (const positionId of ['missing', 'p-deleted', 'p-inactive', 'p-other-venue']) {
      const res = await PUT(put({ positionId }), params)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({
        error: 'SELECTED ROLE IS NOT AVAILABLE AT THIS VENUE',
        code: 'POSITION_NOT_AVAILABLE_AT_VENUE',
      })
    }
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks time, break, note, role and location edits in a CLOSED/PAID pay period (#580)', async () => {
    prisma.payPeriod.findFirst.mockResolvedValue({ id: 'pp1' })
    const bodies: Record<string, unknown>[] = [
      { clockIn: '2026-12-14T10:00:00Z' },
      { clockOut: '2026-12-14T18:00:00Z' },
      { breaksMinutes: 45 },
      { note: 'FIX' },
      { positionId: 'p2' },
    ]
    for (const body of bodies) {
      const res = await PUT(put(body), params)
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({
        error: 'PAY PERIOD IS CLOSED AT EATERY — THIS CLOCK CANNOT BE EDITED',
        code: 'PAY_PERIOD_CLOSED',
      })
    }
    prisma.timeClock.findUnique.mockResolvedValue(
      existing({
        source: 'SWIFTPOS',
        swiftPosClockId: 'guid-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    )
    const location = await PUT(put({ swiftPosLocationId: '2' }), params)
    expect(location.status).toBe(409)
    expect((await location.json()).code).toBe('PAY_PERIOD_CLOSED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(prisma.payPeriod.findFirst).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        status: 'CLOSED',
        deletedAt: null,
        startDate: { lte: new Date('2026-12-14T00:00:00.000Z') },
        endDate: { gte: new Date('2026-12-14T00:00:00.000Z') },
      },
      select: { id: true },
    })
  })

  it('checks both the existing and the edited session day against closed periods (#580)', async () => {
    prisma.payPeriod.findFirst.mockResolvedValueOnce({ id: 'pp1' })
    const res = await PUT(put({ clockIn: '2026-12-16T09:00:00Z' }), params)
    expect(res.status).toBe(409)
    expect(prisma.payPeriod.findFirst).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        status: 'CLOSED',
        deletedAt: null,
        OR: [
          {
            startDate: { lte: new Date('2026-12-14T00:00:00.000Z') },
            endDate: { gte: new Date('2026-12-14T00:00:00.000Z') },
          },
          {
            startDate: { lte: new Date('2026-12-16T00:00:00.000Z') },
            endDate: { gte: new Date('2026-12-16T00:00:00.000Z') },
          },
        ],
      },
      select: { id: true },
    })
  })

  it('edits and audits a SwiftPOS location snapshot on a SwiftPOS clock (#580)', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(
      existing({
        source: 'SWIFTPOS',
        swiftPosClockId: 'guid-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    )
    const res = await PUT(put({ swiftPosLocationId: '2' }), params)
    expect(res.status).toBe(200)
    expect(loadVenueLocationScope).toHaveBeenCalledWith('v1')
    expect(lastUpdate().data).toEqual({
      swiftPosLocationId: '2',
      swiftPosLocationName: 'UPSTAIRS',
    })
    expect(lastUpdate().data).not.toHaveProperty('venueId')
    expect(lastUpdate().data).not.toHaveProperty('swiftPosClockId')
    expect(lastUpdate().data).not.toHaveProperty('source')
    expect(lastUpdate().data).not.toHaveProperty('approvalStatus')
    expect(editCalls()).toEqual([
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'swiftPosLocationId',
        oldValue: '1',
        newValue: '2',
      },
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'swiftPosLocationName',
        oldValue: 'MAIN BAR',
        newValue: 'UPSTAIRS',
      },
    ])
  })

  it('clears a SwiftPOS location snapshot with null and audits both fields (#580)', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(
      existing({
        source: 'SWIFTPOS',
        swiftPosClockId: 'guid-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    )
    const res = await PUT(put({ swiftPosLocationId: null }), params)
    expect(res.status).toBe(200)
    expect(loadVenueLocationScope).not.toHaveBeenCalled()
    expect(lastUpdate().data).toEqual({
      swiftPosLocationId: null,
      swiftPosLocationName: null,
    })
    expect(editCalls()).toEqual([
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'swiftPosLocationId',
        oldValue: '1',
        newValue: '',
      },
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'swiftPosLocationName',
        oldValue: 'MAIN BAR',
        newValue: '',
      },
    ])
  })

  it('writes no location audit row when the SwiftPOS location is unchanged (#580)', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(
      existing({
        source: 'SWIFTPOS',
        swiftPosClockId: 'guid-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    )
    const res = await PUT(put({ swiftPosLocationId: '1' }), params)
    expect(res.status).toBe(200)
    expect(loadVenueLocationScope).not.toHaveBeenCalled()
    expect(prisma.timeClockEdit.create).not.toHaveBeenCalled()
  })

  it('400s a SwiftPOS location edit on a non-SwiftPOS clock (#580)', async () => {
    const res = await PUT(put({ swiftPosLocationId: '2' }), params)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'ONLY SWIFTPOS CLOCKS HAVE A SWIFTPOS LOCATION',
      code: 'SWIFT_POS_LOCATION_NOT_EDITABLE',
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('400s a SwiftPOS location that is not available for the venue (#580)', async () => {
    prisma.timeClock.findUnique.mockResolvedValue(
      existing({
        source: 'SWIFTPOS',
        swiftPosClockId: 'guid-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    )
    const missing = await PUT(put({ swiftPosLocationId: '99' }), params)
    expect(missing.status).toBe(400)
    expect(await missing.json()).toEqual({
      error: 'SWIFT POS LOCATION IS NOT AVAILABLE FOR THIS VENUE',
      code: 'SWIFT_POS_LOCATION_NOT_AVAILABLE_AT_VENUE',
    })

    const badType = await PUT(put({ swiftPosLocationId: 7 }), params)
    expect(badType.status).toBe(400)
    expect((await badType.json()).code).toBe('INVALID_SWIFT_POS_LOCATION')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('allows a shared-family location owned by another venue when its SwiftPOS clock key is not duplicated (#580)', async () => {
    loadVenueLocationScope.mockResolvedValue(SHARED_SCOPE)
    prisma.timeClock.findUnique.mockResolvedValue(
      existing({
        source: 'SWIFTPOS',
        swiftPosClockId: 'guid-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    )
    const res = await PUT(put({ swiftPosLocationId: '2' }), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v2', swiftPosClockId: 'guid-1', id: { not: 'tc1' } },
      select: { id: true },
    })
    expect(lastUpdate().data).toEqual({
      swiftPosLocationId: '2',
      swiftPosLocationName: 'EVENTS BAR',
    })
  })

  it('409s a shared-family location move when the owning venue already has the same SwiftPOS clock key (#580)', async () => {
    loadVenueLocationScope.mockResolvedValue(SHARED_SCOPE)
    prisma.timeClock.findUnique.mockResolvedValue(
      existing({
        source: 'SWIFTPOS',
        swiftPosClockId: 'guid-1',
        swiftPosLocationId: '1',
        swiftPosLocationName: 'MAIN BAR',
      }),
    )
    prisma.timeClock.findFirst.mockResolvedValue({ id: 'other' })
    const res = await PUT(put({ swiftPosLocationId: '2' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'CLOCK ALREADY EXISTS AT EVENTS',
      code: 'DUPLICATE_CLOCK',
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/admin/timeclock/[id]', () => {
  it('refuses a single-venue manager deleting a clock at another venue', async () => {
    getServerSession.mockResolvedValue({ ...MANAGER, user: { ...MANAGER.user, availableVenueIds: ['v1'] } })
    prisma.timeClock.findUnique.mockResolvedValue(existing({ venueId: 'v2' }))
    const res = await DELETE(del('admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.timeClock.update).not.toHaveBeenCalled()
  })

  it('soft-deletes a clock at the manager active venue', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await DELETE(del('admin-active-venue=v1'), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'tc1' }, data: expect.objectContaining({ deletedAt: expect.any(Date) }) }),
    )
  })
})
