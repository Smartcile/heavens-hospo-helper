import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma } = vi.hoisted(() => ({
  prisma: {
    department: { count: vi.fn() },
    section: { count: vi.fn() },
    position: { count: vi.fn() },
  },
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { validateNoticeTargets } from './notice-audiences.server'

beforeEach(() => {
  vi.clearAllMocks()
  prisma.department.count.mockResolvedValue(1)
  prisma.section.count.mockResolvedValue(1)
  prisma.position.count.mockResolvedValue(1)
})

describe('validateNoticeTargets', () => {
  it('accepts in-venue department / section / position targets', async () => {
    const result = await validateNoticeTargets('v1', 'd1', [
      { kind: 'DEPARTMENT', targetId: 'd1' },
      { kind: 'SECTION', targetId: 's1' },
      { kind: 'POSITION', targetId: 'p1' },
    ])
    expect(result).toBeNull()
    expect(prisma.department.count).toHaveBeenCalledWith({
      where: { id: 'd1', venueId: 'v1', deletedAt: null },
    })
    expect(prisma.section.count).toHaveBeenCalledWith({
      where: { id: { in: ['s1'] }, venueId: 'v1', deletedAt: null },
    })
    expect(prisma.position.count).toHaveBeenCalledWith({
      where: { id: { in: ['p1'] }, venueId: 'v1', deletedAt: null },
    })
  })

  it('rejects a foreign legacy department', async () => {
    prisma.department.count.mockResolvedValueOnce(0)
    await expect(validateNoticeTargets('v1', 'other-dept', [])).resolves.toBe(
      'A TARGETED DEPARTMENT DOES NOT BELONG TO THIS VENUE',
    )
  })

  it('rejects a foreign department audience', async () => {
    prisma.department.count.mockResolvedValueOnce(0)
    await expect(
      validateNoticeTargets('v1', null, [{ kind: 'DEPARTMENT', targetId: 'other-dept' }]),
    ).resolves.toBe('A TARGETED DEPARTMENT DOES NOT BELONG TO THIS VENUE')
  })

  it('rejects a foreign section audience', async () => {
    prisma.section.count.mockResolvedValueOnce(0)
    await expect(
      validateNoticeTargets('v1', null, [{ kind: 'SECTION', targetId: 'other-section' }]),
    ).resolves.toBe('A TARGETED SECTION DOES NOT BELONG TO THIS VENUE')
  })

  it('rejects a foreign position audience', async () => {
    prisma.position.count.mockResolvedValueOnce(0)
    await expect(
      validateNoticeTargets('v1', null, [{ kind: 'POSITION', targetId: 'other-position' }]),
    ).resolves.toBe('A TARGETED POSITION DOES NOT BELONG TO THIS VENUE')
  })

  it('queries each kind once with de-duplicated target ids', async () => {
    await validateNoticeTargets('v1', null, [
      { kind: 'SECTION', targetId: 's1' },
      { kind: 'SECTION', targetId: 's1' },
      { kind: 'SECTION', targetId: 's2' },
    ])
    expect(prisma.section.count).toHaveBeenCalledTimes(1)
    expect(prisma.section.count).toHaveBeenCalledWith({
      where: { id: { in: ['s1', 's2'] }, venueId: 'v1', deletedAt: null },
    })
    expect(prisma.department.count).not.toHaveBeenCalled()
    expect(prisma.position.count).not.toHaveBeenCalled()
  })

  it('is idempotent for an empty target set', async () => {
    await expect(validateNoticeTargets('v1', null, [])).resolves.toBeNull()
    expect(prisma.department.count).not.toHaveBeenCalled()
    expect(prisma.section.count).not.toHaveBeenCalled()
    expect(prisma.position.count).not.toHaveBeenCalled()
  })
})
