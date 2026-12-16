import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    position: { findUnique: vi.fn() },
    positionSection: { findMany: vi.fn() },
    positionGuideRequirement: { findMany: vi.fn() },
    positionPermission: { findMany: vi.fn() },
    staffPosition: { findMany: vi.fn() },
    guideAudience: { findMany: vi.fn() },
    guideCompletion: { findMany: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { readinessForPosition } from './position-requirements.server'

beforeEach(() => {
  vi.clearAllMocks()
  prisma.position.findUnique.mockResolvedValue({ venueId: 'v1' })
  prisma.positionSection.findMany.mockResolvedValue([])
  prisma.positionGuideRequirement.findMany.mockResolvedValue([])
  prisma.positionPermission.findMany.mockResolvedValue([])
  prisma.staffPosition.findMany.mockResolvedValue([])
  prisma.guideAudience.findMany.mockResolvedValue([])
  prisma.guideCompletion.findMany.mockResolvedValue([])
})

describe('readinessForPosition (#421)', () => {
  it('only counts OPERATIONAL staff holders', async () => {
    await readinessForPosition('p1')
    expect(prisma.staffPosition.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          positionId: 'p1',
          staff: expect.objectContaining({ deletedAt: null, workProfile: 'OPERATIONAL' }),
        }),
      }),
    )
  })
})
