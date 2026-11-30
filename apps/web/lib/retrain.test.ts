import { describe, it, expect, vi, beforeEach } from 'vitest'

const { mockNoticeCreate, mockRecipientCreateMany, mockTransaction } = vi.hoisted(() => {
  const mockNoticeCreate = vi.fn()
  const mockRecipientCreateMany = vi.fn()
  const prisma = {
    notice: { create: mockNoticeCreate },
    noticeRecipient: { createMany: mockRecipientCreateMany },
    $transaction: vi.fn(),
  }
  prisma.$transaction.mockImplementation(async (fn: (t: typeof prisma) => unknown) => fn(prisma))
  return { mockNoticeCreate, mockRecipientCreateMany, mockTransaction: prisma.$transaction }
})

vi.mock('@hospo-ops/db', () => ({
  prisma: {
    notice: { create: mockNoticeCreate },
    noticeRecipient: { createMany: mockRecipientCreateMany },
    $transaction: mockTransaction,
  },
}))

import {
  cleanRecipientIds,
  postRetrainNotice,
  retrainNoticeBody,
  retrainRecipientRows,
} from '@/lib/retrain'

describe('postRetrainNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockNoticeCreate.mockResolvedValue({ id: 'n1' })
  })

  it('creates a notice with title prefixed RE-TRAIN', async () => {
    await postRetrainNotice({ venueId: 'v1', departmentId: null, title: 'BAR OPEN', summary: 'Updated step 3' })
    expect(mockNoticeCreate).toHaveBeenCalledTimes(1)
    const call = mockNoticeCreate.mock.calls[0][0]
    expect(call.data.title).toContain('RE-TRAIN')
    expect(call.data.requiresAck).toBe(true)
  })

  it('provides a default body when no summary', async () => {
    await postRetrainNotice({ venueId: 'v1', departmentId: 'd1', title: 'COFFEE CLEAN' })
    expect(mockNoticeCreate).toHaveBeenCalled()
  })

  it('writes the supplied audiences as NoticeAudience rows', async () => {
    await postRetrainNotice({
      venueId: 'v1',
      departmentId: null,
      title: 'BAR OPEN',
      audiences: [
        { kind: 'SECTION', targetId: 's1' },
        { kind: 'POSITION', targetId: 'p1' },
      ],
    })

    const call = mockNoticeCreate.mock.calls[0][0]
    expect(call.data.departmentId).toBeNull()
    expect(call.data.audiences).toEqual({
      create: [
        { kind: 'SECTION', targetId: 's1' },
        { kind: 'POSITION', targetId: 'p1' },
      ],
    })
  })

  it('drops unknown / duplicate audiences and omits the relation when empty', async () => {
    await postRetrainNotice({
      venueId: 'v1',
      departmentId: 'd1',
      title: 'COFFEE CLEAN',
      audiences: [
        { kind: 'SECTION', targetId: 's1' },
        { kind: 'SECTION', targetId: 's1' },
        { kind: 'BOGUS', targetId: 'x1' },
      ],
    })

    const call = mockNoticeCreate.mock.calls[0][0]
    expect(call.data.departmentId).toBe('d1')
    expect(call.data.audiences).toEqual({ create: [{ kind: 'SECTION', targetId: 's1' }] })

    mockNoticeCreate.mockClear()
    await postRetrainNotice({ venueId: 'v1', departmentId: null, title: 'BAR OPEN' })
    expect(mockNoticeCreate.mock.calls[0][0].data).not.toHaveProperty('audiences')
  })

  it('writes one recipient row per person and narrows the notice to them', async () => {
    await postRetrainNotice({
      venueId: 'v1',
      departmentId: null,
      title: 'BAR OPEN',
      summary: 'New rinse step',
      staffIds: ['s1', 's2', 's1', '  '],
    })

    expect(mockNoticeCreate.mock.calls[0][0].data).not.toHaveProperty('audiences')
    expect(mockRecipientCreateMany).toHaveBeenCalledWith({
      data: [
        { noticeId: 'n1', staffId: 's1' },
        { noticeId: 'n1', staffId: 's2' },
      ],
    })
    // The notice and its recipients land in the same transaction, so a failure
    // can never leave a recipient-less (whole-venue) notice behind.
    expect(mockTransaction).toHaveBeenCalledTimes(1)
  })

  it('does not touch recipients on the task path (no staffIds)', async () => {
    await postRetrainNotice({ venueId: 'v1', departmentId: 'd1', title: 'COFFEE CLEAN' })
    expect(mockRecipientCreateMany).not.toHaveBeenCalled()
    expect(mockTransaction).not.toHaveBeenCalled()
  })

  it('rolls the notice back when writing recipients fails', async () => {
    mockRecipientCreateMany.mockRejectedValueOnce(new Error('recipient write failed'))

    await expect(
      postRetrainNotice({ venueId: 'v1', departmentId: null, title: 'BAR OPEN', staffIds: ['s1'] }),
    ).rejects.toThrow('recipient write failed')
    // A transactional write means the caller never sees a committed notice that
    // lost its per-person targeting.
    expect(mockTransaction).toHaveBeenCalledTimes(1)
  })
})

describe('retrain helpers', () => {
  it('builds the shared body copy', () => {
    expect(retrainNoticeBody('BAR OPEN', '  Updated step 3 ')).toBe(
      "WHAT CHANGED: Updated step 3\n\nReview the update, then tap GOT IT to confirm you're across it.",
    )
    expect(retrainNoticeBody('BAR OPEN')).toContain('"BAR OPEN" was updated')
  })

  it('cleans and de-dupes recipient ids', () => {
    expect(cleanRecipientIds(['a', 'a', ' b ', '', null, 3])).toEqual(['a', 'b'])
    expect(cleanRecipientIds(null)).toEqual([])
    expect(retrainRecipientRows('n1', ['a', 'a', 'b'])).toEqual([
      { noticeId: 'n1', staffId: 'a' },
      { noticeId: 'n1', staffId: 'b' },
    ])
  })
})
