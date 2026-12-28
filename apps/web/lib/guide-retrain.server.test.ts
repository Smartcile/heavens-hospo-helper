import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    guide: { updateMany: vi.fn() },
    guideRetrainRequest: { createMany: vi.fn() },
    notice: { create: vi.fn() },
    noticeRecipient: { createMany: vi.fn() },
  }
  const prisma = {
    guide: { findFirst: vi.fn() },
    staff: { findUnique: vi.fn(), findMany: vi.fn() },
    guideAssignment: { findMany: vi.fn() },
    guideCompletion: { findMany: vi.fn() },
    guideRetrainRequest: { findMany: vi.fn() },
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
  }
  return { prisma, tx }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { previewGuideRetrain, scheduleGuideRetrain } from '@/lib/guide-retrain.server'

const guide = (over: Record<string, unknown> = {}) => ({
  id: 'g1',
  title: 'COFFEE MENU',
  status: 'PUBLISHED',
  isTracked: true,
  version: 3,
  isOnboarding: false,
  departmentId: null,
  lastContentChangeAt: new Date('2026-11-01T00:00:00Z'),
  updatedAt: new Date('2026-11-02T00:00:00Z'),
  audiences: [],
  ...over,
})

const person = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  firstName: 'JANE',
  lastName: 'SMITH',
  departmentId: null,
  sections: [],
  positions: [],
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  prisma.guide.findFirst.mockResolvedValue(guide())
  prisma.staff.findMany.mockResolvedValue([])
  prisma.guideAssignment.findMany.mockResolvedValue([])
  prisma.guideCompletion.findMany.mockResolvedValue([])
  prisma.guideRetrainRequest.findMany.mockResolvedValue([])
  tx.guide.updateMany.mockResolvedValue({ count: 1 })
  tx.notice.create.mockResolvedValue({ id: 'n1' })
})

describe('previewGuideRetrain — who it applies to', () => {
  it('unions assignments, onboarding, section, position, department and the legacy column', async () => {
    prisma.guide.findFirst.mockResolvedValue(
      guide({
        isOnboarding: false,
        departmentId: 'old-dept',
        audiences: [
          { kind: 'SECTION', targetId: 'bar' },
          { kind: 'POSITION', targetId: 'duty-manager' },
          { kind: 'DEPARTMENT', targetId: 'kitchen' },
        ],
      }),
    )
    prisma.guideAssignment.findMany.mockResolvedValue([{ staffId: 'assigned' }])
    prisma.staff.findMany.mockResolvedValue([
      person('assigned', { departmentId: 'other' }),
      person('section', { sections: [{ sectionId: 'bar' }] }),
      person('position', { positions: [{ positionId: 'duty-manager' }] }),
      person('department', { departmentId: 'kitchen' }),
      person('legacy', { departmentId: 'old-dept' }),
      person('unrelated', { departmentId: 'floor', sections: [{ sectionId: 'garden' }] }),
    ])

    const preview = await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(preview).not.toBeNull()
    expect(preview!.people.map((p) => p.staffId).sort()).toEqual([
      'assigned',
      'department',
      'legacy',
      'position',
      'section',
    ])
    expect(preview!.people.find((p) => p.staffId === 'assigned')!.source).toBe('ASSIGNED')
    expect(preview!.people.find((p) => p.staffId === 'section')!.source).toBe('SECTION')
    expect(preview!.people.find((p) => p.staffId === 'position')!.source).toBe('POSITION')
    expect(preview!.people.find((p) => p.staffId === 'department')!.source).toBe('DEPARTMENT')
    expect(preview!.people.find((p) => p.staffId === 'legacy')!.source).toBe('DEPARTMENT')
    expect(preview!.willAsk).toBe(5)
    expect(preview!.canSchedule).toBe(true)
  })

  it('includes onboarding staff and only active, venue-scoped people', async () => {
    prisma.guide.findFirst.mockResolvedValue(guide({ isOnboarding: true }))
    prisma.staff.findMany.mockResolvedValue([person('s1'), person('s2')])

    await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(prisma.staff.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId: 'v1', deletedAt: null, isActive: true, workProfile: 'OPERATIONAL' },
      }),
    )
    expect(prisma.guideAssignment.findMany).toHaveBeenCalledWith({
      where: { guideId: 'g1', deletedAt: null },
      select: { staffId: true },
    })
  })

  it('skips people already current or already requested', async () => {
    prisma.guide.findFirst.mockResolvedValue(guide({ isOnboarding: true }))
    prisma.staff.findMany.mockResolvedValue([person('current'), person('pending'), person('ask')])
    prisma.guideCompletion.findMany.mockResolvedValue([
      { staffId: 'current', completedAt: new Date('2026-11-01T00:00:00Z') },
      { staffId: 'ask', completedAt: new Date('2026-10-01T00:00:00Z') },
    ])
    prisma.guideRetrainRequest.findMany.mockResolvedValue([{ staffId: 'pending' }])

    const preview = await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(
      preview!.people
        .map((p) => [p.staffId, p.status] as const)
        .sort((a, b) => a[0].localeCompare(b[0])),
    ).toEqual([
      ['ask', 'ASK'],
      ['current', 'ALREADY_COMPLETED'],
      ['pending', 'ALREADY_REQUESTED'],
    ])
    expect(preview!.willAsk).toBe(1)
    expect(preview!.alreadyCompleted).toBe(1)
    expect(preview!.alreadyRequested).toBe(1)
  })

  it('falls back to updatedAt when no content change was ever stamped', async () => {
    prisma.guide.findFirst.mockResolvedValue(guide({ lastContentChangeAt: null }))
    const preview = await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(preview!.changeAt).toBe('2026-11-02T00:00:00.000Z')
  })

  it('blocks scheduling for a draft, an untracked guide or an untargeted guide', async () => {
    prisma.guide.findFirst.mockResolvedValue(guide({ status: 'DRAFT' }))
    let preview = await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(preview!.canSchedule).toBe(false)
    expect(preview!.blockedReason).toContain('PUBLISH')

    prisma.guide.findFirst.mockResolvedValue(guide({ isTracked: false }))
    preview = await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(preview!.canSchedule).toBe(false)
    expect(preview!.blockedReason).toContain('REFERENCE')

    prisma.guide.findFirst.mockResolvedValue(guide())
    preview = await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(preview!.canSchedule).toBe(false)
    expect(preview!.blockedReason).toContain('NOBODY')
  })

  it('returns null for a guide outside the venue', async () => {
    prisma.guide.findFirst.mockResolvedValue(null)
    expect(await previewGuideRetrain({ venueId: 'v1', guideId: 'g1' })).toBeNull()
  })
})

describe('scheduleGuideRetrain', () => {
  beforeEach(() => {
    prisma.guide.findFirst.mockResolvedValue(guide({ isOnboarding: true }))
    prisma.staff.findMany.mockResolvedValue([person('s1'), person('s2'), person('s3')])
    prisma.guideCompletion.findMany.mockResolvedValue([
      { staffId: 's2', completedAt: new Date('2026-11-05T00:00:00Z') },
    ])
    prisma.guideRetrainRequest.findMany.mockResolvedValue([{ staffId: 's3' }])
  })

  it('bumps the version, stamps the significant change, creates requests and one recipient notice', async () => {
    const result = await scheduleGuideRetrain({
      venueId: 'v1',
      guideId: 'g1',
      requestedById: 'mgr',
      summary: '  NEW RINSE STEP ',
    })

    expect(result).toMatchObject({ ok: true, scheduled: 1, noticeId: 'n1', message: null })
    expect(tx.guide.updateMany).toHaveBeenCalledWith({
      where: {
        id: 'g1',
        deletedAt: null,
        version: 3,
        lastContentChangeAt: new Date('2026-11-01T00:00:00Z'),
        updatedAt: new Date('2026-11-02T00:00:00Z'),
      },
      data: { version: { increment: 1 }, lastSignificantChangeAt: new Date('2026-11-01T00:00:00Z') },
    })
    expect(tx.guideRetrainRequest.createMany).toHaveBeenCalledWith({
      data: [
        {
          venueId: 'v1',
          staffId: 's1',
          guideId: 'g1',
          reason: 'NEW RINSE STEP',
          requestedById: 'mgr',
        },
      ],
    })
    expect(tx.notice.create.mock.calls[0][0].data.title).toBe('RE-TRAIN: COFFEE MENU')
    expect(tx.notice.create.mock.calls[0][0].data.departmentId).toBeNull()
    expect(tx.noticeRecipient.createMany).toHaveBeenCalledWith({
      data: [{ noticeId: 'n1', staffId: 's1' }],
    })
  })

  it('defaults the request reason when no summary is given', async () => {
    await scheduleGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(tx.guideRetrainRequest.createMany.mock.calls[0][0].data[0].reason).toBe(
      'SIGNIFICANT GUIDE CHANGE',
    )
  })

  it('writes nothing when nobody needs asking', async () => {
    prisma.staff.findMany.mockResolvedValue([person('s2')])
    const result = await scheduleGuideRetrain({ venueId: 'v1', guideId: 'g1' })

    expect(result).toMatchObject({
      ok: true,
      scheduled: 0,
      noticeId: null,
      message: 'EVERYONE IS ALREADY CURRENT — NOTHING WAS SCHEDULED',
    })
    expect(prisma.$transaction).not.toHaveBeenCalled()
    expect(tx.guide.updateMany).not.toHaveBeenCalled()
  })

  it('409s a lost version race and creates no request or notice', async () => {
    tx.guide.updateMany.mockResolvedValue({ count: 0 })
    const result = await scheduleGuideRetrain({ venueId: 'v1', guideId: 'g1' })

    expect(result).toEqual({
      ok: false,
      status: 409,
      error: 'THIS GUIDE CHANGED WHILE SCHEDULING — TRY AGAIN',
    })
    expect(tx.guideRetrainRequest.createMany).not.toHaveBeenCalled()
    expect(tx.notice.create).not.toHaveBeenCalled()
  })

  it('guards a legacy guide with a null content stamp (matches NULL, not version alone)', async () => {
    prisma.guide.findFirst.mockResolvedValue(guide({ isOnboarding: true, lastContentChangeAt: null }))
    await scheduleGuideRetrain({ venueId: 'v1', guideId: 'g1' })

    expect(tx.guide.updateMany.mock.calls[0][0].where).toEqual({
      id: 'g1',
      deletedAt: null,
      version: 3,
      lastContentChangeAt: null,
      updatedAt: new Date('2026-11-02T00:00:00Z'),
    })
  })

  it('422s a draft guide before touching the database', async () => {
    prisma.guide.findFirst.mockResolvedValue(guide({ status: 'DRAFT' }))
    const result = await scheduleGuideRetrain({ venueId: 'v1', guideId: 'g1' })
    expect(result).toMatchObject({ ok: false, status: 422 })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('404s a guide that is not in the venue', async () => {
    prisma.guide.findFirst.mockResolvedValue(null)
    expect(await scheduleGuideRetrain({ venueId: 'v1', guideId: 'g1' })).toEqual({
      ok: false,
      status: 404,
      error: 'GUIDE NOT FOUND',
    })
  })
})
