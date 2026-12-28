import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const {
  prisma,
  getServerSession,
  guardAccess,
  canAccessAtVenue,
  liveSharedVenueIdsForStaff,
  liveSharedSwiftPosFamilyVenueIds,
  resolveClockPosition,
} = vi.hoisted(() => ({
  prisma: {
    timeClock: { findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
    timeClockEdit: { create: vi.fn() },
    venue: { findUnique: vi.fn() },
    position: { findUnique: vi.fn() },
    payPeriod: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  liveSharedVenueIdsForStaff: vi.fn(),
  liveSharedSwiftPosFamilyVenueIds: vi.fn(),
  resolveClockPosition: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess, canAccessAtVenue }))
vi.mock('@/lib/staff-venues.server', () => ({ liveSharedVenueIdsForStaff }))
vi.mock('@/lib/clock-transfer.server', () => ({ liveSharedSwiftPosFamilyVenueIds }))
vi.mock('@/lib/clock-position.server', () => ({ resolveClockPosition }))

import { POST } from './route'

const params = { params: { id: 'tc1' } }

const MANAGER = {
  user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const ADMIN = {
  user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2', 'v3'] },
}

const VENUES: Record<string, Record<string, unknown>> = {
  v1: {
    id: 'v1',
    name: 'Eatery',
    isActive: true,
    deletedAt: null,
    timezone: 'Pacific/Auckland',
  },
  v2: {
    id: 'v2',
    name: 'Events',
    isActive: true,
    deletedAt: null,
    timezone: 'Pacific/Auckland',
  },
  v3: {
    id: 'v3',
    name: 'Rooms',
    isActive: true,
    deletedAt: null,
    timezone: 'Pacific/Auckland',
  },
}

let clockRow: Record<string, unknown>

function existing(over: Record<string, unknown> = {}) {
  return {
    id: 'tc1',
    staffId: 's1',
    venueId: 'v1',
    positionId: 'p1',
    clockIn: new Date('2026-12-15T19:00:00.000Z'),
    clockOut: new Date('2026-12-16T03:00:00.000Z'),
    isActive: false,
    breaksMinutes: 30,
    note: 'NOTE',
    source: 'WORKER',
    swiftPosClockId: null,
    swiftPosLocationId: null,
    swiftPosLocationName: null,
    approvalStatus: 'PENDING',
    approvedById: null,
    approvedAt: null,
    rejectedReason: null,
    deletedAt: null,
    staff: {
      id: 's1',
      venueId: 'v1',
      deletedAt: null,
      workProfile: 'OPERATIONAL',
      isActive: true,
    },
    ...over,
  }
}

function post(body: Record<string, unknown>, cookie?: string) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (cookie) headers.cookie = cookie
  return new NextRequest('http://localhost/api/admin/timeclock/tc1/transfer', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  })
}

function editCalls() {
  return prisma.timeClockEdit.create.mock.calls.map(([args]) => args.data)
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  canAccessAtVenue.mockResolvedValue(true)
  clockRow = existing()
  prisma.timeClock.findUnique.mockImplementation(async () => clockRow)
  prisma.timeClock.findFirst.mockResolvedValue(null)
  prisma.timeClock.updateMany.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => {
      clockRow = { ...clockRow, ...data }
      return { count: 1 }
    },
  )
  prisma.timeClockEdit.create.mockResolvedValue({})
  prisma.venue.findUnique.mockImplementation(
    async ({ where: { id } }: { where: { id: string } }) => VENUES[id] ?? null,
  )
  prisma.position.findUnique.mockImplementation(
    async ({ where: { id } }: { where: { id: string } }) => {
      if (id === 'p3') {
        return { id: 'p3', venueId: 'v2', isActive: true, deletedAt: null }
      }
      if (id === 'p-deleted') {
        return { id, venueId: 'v2', isActive: true, deletedAt: new Date() }
      }
      if (id === 'p-inactive') {
        return { id, venueId: 'v2', isActive: false, deletedAt: null }
      }
      if (id === 'p-other-venue') {
        return { id, venueId: 'v1', isActive: true, deletedAt: null }
      }
      return null
    },
  )
  prisma.payPeriod.findFirst.mockResolvedValue(null)
  prisma.$transaction.mockImplementation(
    async (fn: (tx: typeof prisma) => unknown) => fn(prisma),
  )
  liveSharedVenueIdsForStaff.mockResolvedValue(['v2'])
  liveSharedSwiftPosFamilyVenueIds.mockResolvedValue(['v1', 'v2'])
  resolveClockPosition.mockResolvedValue('p2')
})

describe('POST /api/admin/timeclock/[id]/transfer', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(401)
    expect(prisma.timeClock.findUnique).not.toHaveBeenCalled()
  })

  it('guards team.clocks.transfer', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(403)
    expect(guardAccess.mock.calls[0][2]).toBe('team.clocks.transfer')
    expect(prisma.timeClock.findUnique).not.toHaveBeenCalled()
  })

  it('400s without a destination venue', async () => {
    const res = await POST(post({}), params)
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBe('TRANSFER VENUE IS REQUIRED')
    expect(prisma.timeClock.findUnique).not.toHaveBeenCalled()
  })

  it('404s a missing or deleted clock', async () => {
    clockRow = { ...existing(), deletedAt: new Date() }
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(404)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('locks a single-venue manager to their own source venue', async () => {
    getServerSession.mockResolvedValue({
      ...MANAGER,
      user: { ...MANAGER.user, availableVenueIds: ['v1'] },
    })
    clockRow = existing({ venueId: 'v2' })
    const res = await POST(post({ toVenueId: 'v2' }, 'admin-active-venue=v1'), params)
    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('requires manager access and the transfer grant at both venues', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const notAccessible = await POST(
      post({ toVenueId: 'v3' }, 'admin-active-venue=v1'),
      params,
    )
    expect(notAccessible.status).toBe(403)
    expect((await notAccessible.json()).error).toBe('VENUE NOT AVAILABLE TO THIS SESSION')

    canAccessAtVenue.mockImplementation(
      async (_session: unknown, venueId: string) => venueId === 'v1',
    )
    const noDestinationGrant = await POST(
      post({ toVenueId: 'v2' }, 'admin-active-venue=v1'),
      params,
    )
    expect(noDestinationGrant.status).toBe(403)
    expect((await noDestinationGrant.json()).error).toBe(
      'TRANSFER ACCESS IS REQUIRED AT THE DESTINATION VENUE',
    )

    canAccessAtVenue.mockResolvedValue(false)
    const noSourceGrant = await POST(
      post({ toVenueId: 'v2' }, 'admin-active-venue=v1'),
      params,
    )
    expect(noSourceGrant.status).toBe(403)
    expect((await noSourceGrant.json()).error).toBe(
      'TRANSFER ACCESS IS REQUIRED AT THE SOURCE VENUE',
    )
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('lets a manager transfer between their active venue and an accessible destination with grant', async () => {
    getServerSession.mockResolvedValue(MANAGER)
    const res = await POST(
      post({ toVenueId: 'v2', reason: 'WRONG VENUE' }, 'admin-active-venue=v1'),
      params,
    )
    expect(res.status).toBe(200)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
  })

  it('refuses an admin venue they cannot access', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const res = await POST(post({ toVenueId: 'v3' }), params)
    expect(res.status).toBe(403)
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('moves the venue and re-resolved position in one transaction, preserving all other fields', async () => {
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(200)
    expect(resolveClockPosition).toHaveBeenCalledWith('s1', 'v2', clockRow.clockIn)
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.timeClock.updateMany).toHaveBeenCalledWith({
      where: { id: 'tc1', venueId: 'v1', deletedAt: null },
      data: { venueId: 'v2', positionId: 'p2' },
    })
    expect(editCalls()).toEqual(
      expect.arrayContaining([
        {
          timeClockId: 'tc1',
          editedById: 'a1',
          field: 'venueId',
          oldValue: 'v1',
          newValue: 'v2',
        },
        {
          timeClockId: 'tc1',
          editedById: 'a1',
          field: 'positionId',
          oldValue: 'p1',
          newValue: 'p2',
        },
      ]),
    )
    expect(editCalls()).toHaveLength(2)
    const body = await res.json()
    expect(body).toMatchObject({
      id: 'tc1',
      venueId: 'v2',
      positionId: 'p2',
      staffId: 's1',
      clockIn: '2026-12-15T19:00:00.000Z',
      clockOut: '2026-12-16T03:00:00.000Z',
      breaksMinutes: 30,
      note: 'NOTE',
      source: 'WORKER',
      approvalStatus: 'PENDING',
    })
  })

  it('resets APPROVED/REJECTED to PENDING, clears approver fields, falls back to no position and audits the reason', async () => {
    clockRow = existing({
      approvalStatus: 'APPROVED',
      approvedById: 'm1',
      approvedAt: new Date('2026-12-16T04:00:00.000Z'),
    })
    resolveClockPosition.mockResolvedValue(null)
    const res = await POST(post({ toVenueId: 'v2', reason: '  MOVED TO EVENTS  ' }), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.updateMany).toHaveBeenCalledWith({
      where: { id: 'tc1', venueId: 'v1', deletedAt: null },
      data: {
        venueId: 'v2',
        positionId: null,
        approvalStatus: 'PENDING',
        approvedById: null,
        approvedAt: null,
        rejectedReason: null,
      },
    })
    expect(editCalls()).toEqual([
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'venueId',
        oldValue: 'v1',
        newValue: 'v2',
      },
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'positionId',
        oldValue: 'p1',
        newValue: '',
      },
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'approvalStatus',
        oldValue: 'APPROVED',
        newValue: 'PENDING',
      },
      {
        timeClockId: 'tc1',
        editedById: 'a1',
        field: 'venueTransferReason',
        oldValue: null,
        newValue: 'MOVED TO EVENTS',
      },
    ])
  })

  it('keeps the SwiftPOS location snapshot unchanged and checks destination duplicates including soft-deleted rows', async () => {
    clockRow = existing({
      source: 'SWIFTPOS',
      swiftPosClockId: 'guid-1',
      swiftPosLocationId: '9',
      swiftPosLocationName: 'MAIN BAR',
    })
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(200)
    expect(prisma.timeClock.findFirst).toHaveBeenCalledWith({
      where: { venueId: 'v2', swiftPosClockId: 'guid-1', id: { not: 'tc1' } },
      select: { id: true },
    })
    expect(prisma.timeClock.updateMany).toHaveBeenCalledWith({
      where: { id: 'tc1', venueId: 'v1', deletedAt: null },
      data: { venueId: 'v2', positionId: 'p2' },
    })
    const body = await res.json()
    expect(body).toMatchObject({
      source: 'SWIFTPOS',
      swiftPosClockId: 'guid-1',
      swiftPosLocationId: '9',
      swiftPosLocationName: 'MAIN BAR',
    })
  })

  it('accepts an explicit destination positionId instead of the roster role, audits it and keeps the SwiftPOS snapshot (#580)', async () => {
    clockRow = existing({
      source: 'SWIFTPOS',
      swiftPosClockId: 'guid-1',
      swiftPosLocationId: '9',
      swiftPosLocationName: 'MAIN BAR',
    })
    const res = await POST(post({ toVenueId: 'v2', positionId: 'p3' }), params)
    expect(res.status).toBe(200)
    expect(resolveClockPosition).not.toHaveBeenCalled()
    expect(prisma.position.findUnique).toHaveBeenCalledWith({
      where: { id: 'p3' },
      select: { id: true, venueId: true, isActive: true, deletedAt: true },
    })
    expect(prisma.timeClock.updateMany).toHaveBeenCalledWith({
      where: { id: 'tc1', venueId: 'v1', deletedAt: null },
      data: { venueId: 'v2', positionId: 'p3' },
    })
    expect(editCalls()).toEqual([
      { timeClockId: 'tc1', editedById: 'a1', field: 'venueId', oldValue: 'v1', newValue: 'v2' },
      { timeClockId: 'tc1', editedById: 'a1', field: 'positionId', oldValue: 'p1', newValue: 'p3' },
    ])
    const body = await res.json()
    expect(body).toMatchObject({
      venueId: 'v2',
      positionId: 'p3',
      source: 'SWIFTPOS',
      swiftPosClockId: 'guid-1',
      swiftPosLocationId: '9',
      swiftPosLocationName: 'MAIN BAR',
    })
  })

  it('accepts an explicit null positionId to transfer with no role (base rate) (#580)', async () => {
    const res = await POST(post({ toVenueId: 'v2', positionId: null }), params)
    expect(res.status).toBe(200)
    expect(resolveClockPosition).not.toHaveBeenCalled()
    expect(prisma.timeClock.updateMany).toHaveBeenCalledWith({
      where: { id: 'tc1', venueId: 'v1', deletedAt: null },
      data: { venueId: 'v2', positionId: null },
    })
    expect(editCalls()).toEqual([
      { timeClockId: 'tc1', editedById: 'a1', field: 'venueId', oldValue: 'v1', newValue: 'v2' },
      { timeClockId: 'tc1', editedById: 'a1', field: 'positionId', oldValue: 'p1', newValue: '' },
    ])
  })

  it('400s an explicit position that is missing, deleted, inactive or at another venue (#580)', async () => {
    for (const positionId of ['missing', 'p-deleted', 'p-inactive', 'p-other-venue']) {
      const res = await POST(post({ toVenueId: 'v2', positionId }), params)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({
        error: 'SELECTED ROLE IS NOT AVAILABLE AT THE DESTINATION VENUE',
        code: 'POSITION_NOT_AVAILABLE_AT_VENUE',
      })
    }
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(resolveClockPosition).not.toHaveBeenCalled()
  })

  it('400s a non-string positionId selection (#580)', async () => {
    const res = await POST(post({ toVenueId: 'v2', positionId: 42 }), params)
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'INVALID ROLE SELECTION',
      code: 'INVALID_POSITION',
    })
    expect(prisma.position.findUnique).not.toHaveBeenCalled()
  })

  it('blocks an active or open clock session', async () => {
    clockRow = existing({ isActive: true })
    const active = await POST(post({ toVenueId: 'v2' }), params)
    expect(active.status).toBe(409)
    expect(await active.json()).toEqual(
      expect.objectContaining({ code: 'SESSION_NOT_COMPLETED' }),
    )

    clockRow = existing({ clockOut: null })
    const open = await POST(post({ toVenueId: 'v2' }), params)
    expect(open.status).toBe(409)
    expect((await open.json()).code).toBe('SESSION_NOT_COMPLETED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks deleted and ADMIN_ONLY staff', async () => {
    clockRow = existing({
      staff: { ...existing().staff, deletedAt: new Date() },
    })
    const deleted = await POST(post({ toVenueId: 'v2' }), params)
    expect(deleted.status).toBe(409)
    expect((await deleted.json()).code).toBe('STAFF_DELETED')

    clockRow = existing({
      staff: { ...existing().staff, workProfile: 'ADMIN_ONLY' },
    })
    const adminOnly = await POST(post({ toVenueId: 'v2' }), params)
    expect(adminOnly.status).toBe(409)
    expect((await adminOnly.json()).code).toBe('STAFF_NOT_OPERATIONAL')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks same, inactive or deleted destinations', async () => {
    const same = await POST(post({ toVenueId: 'v1' }), params)
    expect(same.status).toBe(409)
    expect((await same.json()).code).toBe('DESTINATION_SAME_AS_SOURCE')

    prisma.venue.findUnique.mockImplementation(
      async ({ where: { id } }: { where: { id: string } }) =>
        id === 'v2' ? { ...VENUES.v2, isActive: false } : VENUES[id] ?? null,
    )
    const inactive = await POST(post({ toVenueId: 'v2' }), params)
    expect(inactive.status).toBe(409)
    expect((await inactive.json()).code).toBe('DESTINATION_NOT_LIVE')

    prisma.venue.findUnique.mockImplementation(
      async ({ where: { id } }: { where: { id: string } }) =>
        id === 'v2' ? { ...VENUES.v2, deletedAt: new Date() } : VENUES[id] ?? null,
    )
    const deleted = await POST(post({ toVenueId: 'v2' }), params)
    expect(deleted.status).toBe(409)
    expect((await deleted.json()).code).toBe('DESTINATION_NOT_LIVE')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks an unlinked destination', async () => {
    liveSharedSwiftPosFamilyVenueIds.mockResolvedValue(['v1'])
    liveSharedVenueIdsForStaff.mockResolvedValue([])
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('DESTINATION_NOT_LINKED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks when the staff member has no live access at the destination', async () => {
    liveSharedVenueIdsForStaff.mockResolvedValue([])
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('STAFF_NO_DESTINATION_ACCESS')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks SwiftPOS transfers outside the same live shared SwiftPOS family', async () => {
    clockRow = existing({ source: 'SWIFTPOS', swiftPosClockId: 'guid-1' })
    liveSharedSwiftPosFamilyVenueIds.mockResolvedValue(['v1'])
    liveSharedVenueIdsForStaff.mockResolvedValue(['v2'])
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).code).toBe('SWIFTPOS_CROSS_FAMILY')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('blocks a duplicate SwiftPOS key at the destination (soft-deleted rows included)', async () => {
    clockRow = existing({ source: 'SWIFTPOS', swiftPosClockId: 'guid-1' })
    prisma.timeClock.findFirst.mockResolvedValue({ id: 'other', deletedAt: new Date() })
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'CLOCK ALREADY EXISTS AT EVENTS',
      code: 'DUPLICATE_CLOCK',
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('409s without auditing when a concurrent transfer already changed the clock (#564)', async () => {
    prisma.timeClock.updateMany.mockResolvedValueOnce({ count: 0 })
    const res = await POST(post({ toVenueId: 'v2', reason: 'RACE' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'THIS CLOCK WAS ALREADY TRANSFERRED OR CHANGED — RELOAD AND TRY AGAIN',
      code: 'TRANSFER_CONFLICT',
    })
    expect(prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(prisma.timeClockEdit.create).not.toHaveBeenCalled()
  })

  it('maps a P2002 unique constraint race to a duplicate clock 409 (#564)', async () => {
    prisma.timeClock.updateMany.mockRejectedValueOnce({ code: 'P2002' })
    const res = await POST(post({ toVenueId: 'v2' }), params)
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: 'CLOCK ALREADY EXISTS AT EVENTS',
      code: 'DUPLICATE_CLOCK',
    })
    expect(prisma.timeClockEdit.create).not.toHaveBeenCalled()
  })

  it('blocks when the source or destination pay period is CLOSED (including PAID)', async () => {
    const sessionDate = new Date('2026-12-16T00:00:00.000Z')
    let closedVenue: string | null = 'v1'
    prisma.payPeriod.findFirst.mockImplementation(
      async ({ where }: { where: { venueId: string } }) =>
        where.venueId === closedVenue ? { id: 'pp1' } : null,
    )
    const sourceClosed = await POST(post({ toVenueId: 'v2' }), params)
    expect(sourceClosed.status).toBe(409)
    expect(await sourceClosed.json()).toEqual({
      error: 'PAY PERIOD IS CLOSED AT EATERY — THIS CLOCK CANNOT BE TRANSFERRED',
      code: 'PAY_PERIOD_CLOSED',
    })
    expect(prisma.payPeriod.findFirst).toHaveBeenCalledWith({
      where: {
        venueId: 'v1',
        status: 'CLOSED',
        deletedAt: null,
        startDate: { lte: sessionDate },
        endDate: { gte: sessionDate },
      },
      select: { id: true },
    })

    closedVenue = 'v2'
    const destinationClosed = await POST(post({ toVenueId: 'v2' }), params)
    expect(destinationClosed.status).toBe(409)
    expect(await destinationClosed.json()).toEqual({
      error: 'PAY PERIOD IS CLOSED AT EVENTS — THIS CLOCK CANNOT BE TRANSFERRED',
      code: 'PAY_PERIOD_CLOSED',
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })
})
