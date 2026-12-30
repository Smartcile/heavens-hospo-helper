import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    staff: { findFirst: vi.fn(), findUnique: vi.fn() },
    staffCall: { create: vi.fn(), findMany: vi.fn() },
  },
  staffShareSourceVenueIds: vi.fn(),
  staffVenueAccessWhere: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/staff-venues.server', () => ({
  staffShareSourceVenueIds: mocks.staffShareSourceVenueIds,
  staffVenueAccessWhere: mocks.staffVenueAccessWhere,
}))

import { createStaffCall, listStaffCallsForVenue } from './staff-calls.server'

const NOW = new Date('2026-12-18T10:00:00.000Z')
const CALLED_AT = new Date('2026-12-18T09:30:00.000Z')

beforeEach(() => {
  vi.clearAllMocks()
  mocks.staffShareSourceVenueIds.mockResolvedValue([])
  mocks.staffVenueAccessWhere.mockReturnValue({ OR: [{ venueId: { in: ['v1'] } }] })
  mocks.prisma.staff.findFirst.mockResolvedValue({ id: 'target', venueId: 'v1' })
  mocks.prisma.staff.findUnique.mockResolvedValue({ firstName: 'CALLER', lastName: 'ONE' })
  mocks.prisma.staffCall.create.mockResolvedValue({
    id: 'c1',
    staffId: 'target',
    calledById: 'caller',
    calledAt: CALLED_AT,
    note: 'Left a voicemail',
  })
  mocks.prisma.staffCall.findMany.mockResolvedValue([])
})

describe('createStaffCall', () => {
  it('stores venue + caller from the session input and returns a shaped call', async () => {
    const result = await createStaffCall({
      venueId: 'v1',
      staffId: 'target',
      calledById: 'caller',
      calledAt: '2026-12-18T09:30:00.000Z',
      note: '  Left a voicemail  ',
      now: NOW,
    })
    expect(result).toEqual({
      ok: true,
      call: {
        id: 'c1',
        staffId: 'target',
        calledById: 'caller',
        calledByName: 'CALLER ONE',
        calledAt: '2026-12-18T09:30:00.000Z',
        note: 'Left a voicemail',
      },
    })
    expect(mocks.staffVenueAccessWhere).toHaveBeenCalledWith(['v1'], [])
    expect(mocks.prisma.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: 'target',
          deletedAt: null,
          NOT: { id: 'caller' },
          workProfile: 'OPERATIONAL',
          OR: [{ venueId: { in: ['v1'] } }],
        },
      }),
    )
    expect(mocks.prisma.staffCall.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          venueId: 'v1',
          staffId: 'target',
          calledById: 'caller',
          calledAt: new Date('2026-12-18T09:30:00.000Z'),
          note: 'Left a voicemail',
        },
      }),
    )
  })

  it('defaults calledAt to now and note to null', async () => {
    mocks.prisma.staffCall.create.mockResolvedValue({
      id: 'c2',
      staffId: 'target',
      calledById: 'caller',
      calledAt: NOW,
      note: null,
    })
    const result = await createStaffCall({
      venueId: 'v1',
      staffId: 'target',
      calledById: 'caller',
      now: NOW,
    })
    expect(result.ok).toBe(true)
    expect(mocks.prisma.staffCall.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ calledAt: NOW, note: null }),
      }),
    )
  })

  it('rejects out-of-scope targets, ADMIN_ONLY/deleted scope and self', async () => {
    mocks.prisma.staff.findFirst.mockResolvedValue(null)
    expect(
      await createStaffCall({ venueId: 'v1', staffId: 'other', calledById: 'caller', now: NOW }),
    ).toEqual({ ok: false, status: 404, error: 'STAFF NOT FOUND' })
    expect(mocks.prisma.staffCall.create).not.toHaveBeenCalled()

    mocks.prisma.staff.findFirst.mockClear()
    expect(
      await createStaffCall({ venueId: 'v1', staffId: 'caller', calledById: 'caller', now: NOW }),
    ).toEqual({ ok: false, status: 404, error: 'STAFF NOT FOUND' })
    expect(mocks.prisma.staff.findFirst).not.toHaveBeenCalled()
    expect(mocks.prisma.staffCall.create).not.toHaveBeenCalled()
  })

  it('rejects invalid dates/notes before any lookup and missing callers', async () => {
    expect(
      await createStaffCall({
        venueId: 'v1',
        staffId: 'target',
        calledById: 'caller',
        calledAt: 'nope',
        now: NOW,
      }),
    ).toEqual({ ok: false, status: 422, error: 'CALL TIME IS INVALID' })
    expect(
      await createStaffCall({
        venueId: 'v1',
        staffId: 'target',
        calledById: 'caller',
        calledAt: '2026-12-18T12:00:00.000Z',
        now: NOW,
      }),
    ).toEqual({ ok: false, status: 422, error: 'CALL TIME CANNOT BE IN THE FUTURE' })
    expect(
      await createStaffCall({
        venueId: 'v1',
        staffId: 'target',
        calledById: 'caller',
        note: 'x'.repeat(501),
        now: NOW,
      }),
    ).toEqual({ ok: false, status: 422, error: 'NOTE MUST BE 500 CHARACTERS OR LESS' })
    expect(mocks.prisma.staff.findFirst).not.toHaveBeenCalled()

    mocks.prisma.staff.findUnique.mockResolvedValue(null)
    expect(
      await createStaffCall({ venueId: 'v1', staffId: 'target', calledById: 'caller', now: NOW }),
    ).toEqual({ ok: false, status: 422, error: 'CALLER NOT FOUND' })
    expect(mocks.prisma.staffCall.create).not.toHaveBeenCalled()
  })
})

describe('listStaffCallsForVenue', () => {
  it('lists only venue-scoped non-deleted calls newest first with caller names', async () => {
    mocks.prisma.staffCall.findMany.mockResolvedValue([
      {
        id: 'c1',
        staffId: 's1',
        calledById: 'caller',
        calledAt: CALLED_AT,
        note: 'Note',
        calledBy: { firstName: 'CALLER', lastName: 'ONE' },
      },
    ])
    const calls = await listStaffCallsForVenue('v1', 's1', 10)
    expect(mocks.prisma.staffCall.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', staffId: 's1', deletedAt: null },
        orderBy: { calledAt: 'desc' },
        take: 10,
      }),
    )
    expect(calls).toEqual([
      {
        id: 'c1',
        staffId: 's1',
        calledById: 'caller',
        calledByName: 'CALLER ONE',
        calledAt: '2026-12-18T09:30:00.000Z',
        note: 'Note',
      },
    ])
  })
})
