import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, liveSharedSwiftPosFamilyVenueIds } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    staffVenue: { findMany: vi.fn() },
    shift: { findMany: vi.fn() },
  },
  liveSharedSwiftPosFamilyVenueIds: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/clock-transfer.server', () => ({ liveSharedSwiftPosFamilyVenueIds }))

import { loadClockRosterWarnings } from './clock-roster.server'

const clockIn = new Date('2026-12-15T19:00:00.000Z') // 16 Dec 08:00 NZDT
const clockOut = new Date('2026-12-16T03:00:00.000Z')

function staffRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    venueId: 'v1',
    workProfile: 'OPERATIONAL',
    deletedAt: null,
    venue: {
      id: 'v1',
      isActive: true,
      deletedAt: null,
      sharingEnabled: true,
      sharingScopes: null,
    },
    ...over,
  }
}

function shiftRow(over: Record<string, unknown> = {}) {
  return {
    staffId: 's1',
    venueId: 'v2',
    date: new Date('2026-12-16T00:00:00.000Z'),
    startTime: '09:00',
    endTime: '17:00',
    status: 'PUBLISHED',
    position: { name: 'BARTENDER' },
    venue: { name: 'Events', timezone: 'Pacific/Auckland' },
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findUnique.mockResolvedValue({ name: 'Eatery', timezone: 'Pacific/Auckland' })
  prisma.staff.findMany.mockResolvedValue([staffRow('s1')])
  prisma.staffVenue.findMany.mockResolvedValue([{ staffId: 's1', venueId: 'v2' }])
  prisma.shift.findMany.mockResolvedValue([shiftRow()])
  liveSharedSwiftPosFamilyVenueIds.mockResolvedValue(['v1'])
})

describe('loadClockRosterWarnings (#542)', () => {
  it('returns an empty map for no sessions without querying', async () => {
    const result = await loadClockRosterWarnings({ venueId: 'v1', sessions: [] })
    expect(result.size).toBe(0)
    expect(prisma.staff.findMany).not.toHaveBeenCalled()
  })

  it('batches shifts once across clock + linked venues and maps warnings', async () => {
    prisma.staff.findMany.mockResolvedValue([
      staffRow('s1'),
      staffRow('s2'),
      staffRow('s3', {
        venue: {
          id: 'v1',
          isActive: true,
          deletedAt: null,
          sharingEnabled: false,
          sharingScopes: null,
        },
      }),
    ])
    prisma.staffVenue.findMany.mockResolvedValue([
      { staffId: 's1', venueId: 'v2' },
      { staffId: 's3', venueId: 'v2' },
    ])
    liveSharedSwiftPosFamilyVenueIds.mockResolvedValue(['v1', 'v3'])
    prisma.shift.findMany.mockResolvedValue([
      shiftRow({ staffId: 's1', venueId: 'v2' }),
      shiftRow({ staffId: 's1', venueId: 'v9', venue: { name: 'Unlinked', timezone: 'UTC' } }),
    ])

    const result = await loadClockRosterWarnings({
      venueId: 'v1',
      sessions: [
        { id: 'tc1', staffId: 's1', clockIn, clockOut },
        { id: 'tc2', staffId: 's2', clockIn, clockOut },
        { id: 'tc3', staffId: 's3', clockIn, clockOut },
      ],
    })

    expect(prisma.shift.findMany).toHaveBeenCalledTimes(1)
    expect(prisma.shift.findMany).toHaveBeenCalledWith({
      where: {
        staffId: { in: ['s1', 's2', 's3'] },
        status: 'PUBLISHED',
        deletedAt: null,
        date: {
          in: [
            new Date('2026-12-15T00:00:00.000Z'),
            new Date('2026-12-16T00:00:00.000Z'),
          ],
        },
        venueId: { in: ['v1', 'v2', 'v3'] },
      },
      select: {
        staffId: true,
        venueId: true,
        date: true,
        startTime: true,
        endTime: true,
        status: true,
        position: { select: { name: true } },
        venue: { select: { name: true, timezone: true } },
      },
    })
    expect(result.get('tc1')).toEqual({
      status: 'SCHEDULED_AT_OTHER_VENUE',
      scheduled: [
        {
          venueId: 'v2',
          venueName: 'Events',
          date: '2026-12-16',
          startTime: '09:00',
          endTime: '17:00',
          positionName: 'BARTENDER',
        },
      ],
    })
    // s2 has no staff-share link (home only) and no shift → NOT_ROSTERED.
    expect(result.get('tc2')).toEqual({ status: 'NOT_ROSTERED', scheduled: [] })
    // s3's home venue does not share STAFF, so v2 is not linked → NOT_ROSTERED.
    expect(result.get('tc3')).toEqual({ status: 'NOT_ROSTERED', scheduled: [] })
  })

  it('suppresses ADMIN_ONLY and deleted staff and skips shift queries when none are eligible', async () => {
    prisma.staff.findMany.mockResolvedValue([
      staffRow('s1', { workProfile: 'ADMIN_ONLY' }),
      staffRow('s2', { deletedAt: new Date() }),
    ])
    const result = await loadClockRosterWarnings({
      venueId: 'v1',
      sessions: [
        { id: 'tc1', staffId: 's1', clockIn, clockOut },
        { id: 'tc2', staffId: 's2', clockIn, clockOut },
        { id: 'tc3', staffId: 'missing', clockIn, clockOut },
      ],
    })
    expect(result.get('tc1')).toBeNull()
    expect(result.get('tc2')).toBeNull()
    expect(result.get('tc3')).toBeNull()
    expect(prisma.shift.findMany).not.toHaveBeenCalled()
  })

  it('marks an on-venue published shift OK', async () => {
    prisma.staffVenue.findMany.mockResolvedValue([])
    prisma.shift.findMany.mockResolvedValue([
      shiftRow({ staffId: 's1', venueId: 'v1', startTime: '08:00', endTime: '16:00' }),
    ])
    const result = await loadClockRosterWarnings({
      venueId: 'v1',
      sessions: [{ id: 'tc1', staffId: 's1', clockIn, clockOut }],
    })
    expect(result.get('tc1')?.status).toBe('OK')
  })

  it('queries the previous local day and matches an overnight shift after midnight (#564)', async () => {
    prisma.staffVenue.findMany.mockResolvedValue([])
    prisma.shift.findMany.mockResolvedValue([
      shiftRow({
        staffId: 's1',
        venueId: 'v1',
        startTime: '22:00',
        endTime: '06:00',
        venue: { name: 'Eatery', timezone: 'Pacific/Auckland' },
      }),
    ])
    const result = await loadClockRosterWarnings({
      venueId: 'v1',
      sessions: [
        {
          id: 'tc1',
          staffId: 's1',
          clockIn: new Date('2026-12-16T11:30:00.000Z'), // 17 Dec 00:30 NZDT
          clockOut: new Date('2026-12-16T17:00:00.000Z'), // 17 Dec 06:00 NZDT
        },
      ],
    })
    expect(prisma.shift.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          date: {
            in: [
              new Date('2026-12-16T00:00:00.000Z'),
              new Date('2026-12-17T00:00:00.000Z'),
            ],
          },
        }),
      }),
    )
    expect(result.get('tc1')).toEqual({
      status: 'OK',
      scheduled: [
        {
          venueId: 'v1',
          venueName: 'Eatery',
          date: '2026-12-16',
          startTime: '22:00',
          endTime: '06:00',
          positionName: 'BARTENDER',
        },
      ],
    })
  })

  it('honours DEFAULT_TIMEZONE when venue timezones are absent', async () => {
    const previous = process.env.DEFAULT_TIMEZONE
    process.env.DEFAULT_TIMEZONE = 'UTC'
    try {
      prisma.venue.findUnique.mockResolvedValue({ name: 'Eatery', timezone: null })
      prisma.staffVenue.findMany.mockResolvedValue([])
      prisma.shift.findMany.mockResolvedValue([
        shiftRow({
          staffId: 's1',
          venueId: 'v1',
          startTime: '09:00',
          endTime: '17:00',
          venue: { name: 'Eatery', timezone: null },
        }),
      ])
      const result = await loadClockRosterWarnings({
        venueId: 'v1',
        sessions: [
          {
            id: 'tc1',
            staffId: 's1',
            clockIn: new Date('2026-12-16T09:00:00.000Z'),
            clockOut: new Date('2026-12-16T17:00:00.000Z'),
          },
        ],
      })
      expect(result.get('tc1')?.status).toBe('OK')
    } finally {
      if (previous === undefined) delete process.env.DEFAULT_TIMEZONE
      else process.env.DEFAULT_TIMEZONE = previous
    }
  })
})
