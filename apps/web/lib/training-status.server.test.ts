import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    venue: { findUnique: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    shift: { findMany: vi.fn() },
    guide: { findMany: vi.fn() },
    guideAssignment: { findMany: vi.fn() },
    guideCompletion: { findMany: vi.fn() },
    followUp: { findMany: vi.fn() },
    position: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { trainingStatusForVenue } from './training-status.server'

beforeEach(() => {
  vi.clearAllMocks()
  prisma.venue.findUnique.mockResolvedValue({ name: 'VENUE', timezone: 'Pacific/Auckland' })
  prisma.staff.findMany.mockResolvedValue([])
  prisma.shift.findMany.mockResolvedValue([])
  prisma.guide.findMany.mockResolvedValue([])
  prisma.guideAssignment.findMany.mockResolvedValue([])
  prisma.guideCompletion.findMany.mockResolvedValue([])
  prisma.followUp.findMany.mockResolvedValue([])
  prisma.position.findMany.mockResolvedValue([])
})

describe('trainingStatusForVenue (#421)', () => {
  it('only loads OPERATIONAL profiles', async () => {
    const out = await trainingStatusForVenue('v1')
    expect(out).not.toBeNull()
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          venueId: 'v1',
          deletedAt: null,
          isActive: true,
          workProfile: 'OPERATIONAL',
        }),
      }),
    )
  })

  it('follows the custom staff order (sortOrder nulls last, then first name) (#452)', async () => {
    const out = await trainingStatusForVenue('v1')
    expect(out).not.toBeNull()
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [
          { sortOrder: { sort: 'asc', nulls: 'last' } },
          { firstName: 'asc' },
          { lastName: 'asc' },
        ],
      }),
    )
  })

  it('keeps the returned staff order within an on-shift/urgency bucket (#452)', async () => {
    // Both staff are off-shift and GREEN. Old last-name alphabetical tiebreak
    // would put ADAMS first; the custom order (BLACK ranked first) must win.
    prisma.staff.findMany.mockResolvedValue([
      { id: 's2', firstName: 'AMY', lastName: 'BLACK', departmentId: null, positions: [], sections: [] },
      { id: 's1', firstName: 'ZOE', lastName: 'ADAMS', departmentId: null, positions: [], sections: [] },
    ])
    const out = await trainingStatusForVenue('v1')
    expect(out).not.toBeNull()
    expect(out!.staff.map((r) => r.id)).toEqual(['s2', 's1'])
  })
})
