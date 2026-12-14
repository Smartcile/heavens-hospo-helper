import { beforeEach, describe, expect, it, vi } from 'vitest'

const { prisma, tx } = vi.hoisted(() => {
  const tx = {
    automationChange: { update: vi.fn() },
    automationAuditEvent: { create: vi.fn() },
    automationChangeSet: { update: vi.fn() },
  }
  const prisma = {
    automationChangeSet: { findFirst: vi.fn() },
    $transaction: vi.fn(),
  }
  return { prisma, tx }
})

vi.mock('@hospo-ops/db', () => ({ prisma }))

import { approveChangeSet } from './approval.server'

type ChangeStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'APPLIED' | 'FAILED'

interface ChangeFixture {
  id: string
  status: ChangeStatus
  parentChangeId: string | null
  exceptionCode: string | null
}

function change(overrides: Partial<ChangeFixture> & { id: string }): ChangeFixture {
  return { status: 'PENDING', parentChangeId: null, exceptionCode: null, ...overrides }
}

function set(status: string, changes: ChangeFixture[]) {
  return { id: 'cs1', venueId: 'v1', status, changes }
}

function auditPayloads(): { action: string; changeId?: string | null; note?: string | null }[] {
  return tx.automationAuditEvent.create.mock.calls.map(
    (call) => (call[0] as { data: { action: string; changeId?: string | null; note?: string | null } }).data,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  prisma.$transaction.mockImplementation(async (fn: (client: typeof tx) => unknown) => fn(tx))
  tx.automationChange.update.mockResolvedValue({})
  tx.automationAuditEvent.create.mockResolvedValue({})
  tx.automationChangeSet.update.mockResolvedValue({})
})

describe('approveChangeSet', () => {
  it('404s a change set outside the venue', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(null)

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      approve: ['p'],
    })

    expect(result).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(prisma.automationChangeSet.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'cs1', venueId: 'v1', deletedAt: null },
      }),
    )
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('409s a set that is not PENDING_APPROVAL and writes nothing', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(set('APPROVED', [change({ id: 'p' })]))

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      approve: ['p'],
    })

    expect(result).toMatchObject({ ok: false, code: 'NOT_PENDING' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('rejects an empty decision batch', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(set('PENDING_APPROVAL', [change({ id: 'p' })]))

    const result = await approveChangeSet({ venueId: 'v1', changeSetId: 'cs1', actorId: 'u1' })

    expect(result).toMatchObject({ ok: false, code: 'NOTHING_TO_DECIDE' })
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('never approves an exception row', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      set('PENDING_APPROVAL', [change({ id: 'x', exceptionCode: 'POSSIBLE_DUPLICATE' })]),
    )

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      approve: ['x'],
    })

    expect(result).toMatchObject({ ok: false, code: 'INVALID' })
    expect(result.ok === false ? result.errors : []).toEqual(['CHANGE x HAS AN EXCEPTION'])
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('refuses a child unless its parent is approved in the same batch', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      set('PENDING_APPROVAL', [change({ id: 'p' }), change({ id: 'c', parentChangeId: 'p' })]),
    )

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      approve: ['c'],
    })

    expect(result).toMatchObject({ ok: false, code: 'INVALID' })
    expect(result.ok === false ? result.errors : []).toContain('CHANGE c NEEDS ITS PARENT APPROVED FIRST')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('approves and rejects changes with one audit event per decision plus the set', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      set('PENDING_APPROVAL', [
        change({ id: 'p' }),
        change({ id: 'c', parentChangeId: 'p' }),
        change({ id: 's' }),
      ]),
    )

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      approve: ['p', 'c'],
      reject: ['s'],
      note: 'CHECKED AGAINST THE DOCUMENT',
    })

    expect(result).toEqual({
      ok: true,
      status: 'PARTIALLY_APPROVED',
      approved: ['p', 'c'],
      rejected: ['s'],
    })

    const updates = tx.automationChange.update.mock.calls.map(
      (call) => call[0] as { where: { id: string }; data: Record<string, unknown> },
    )
    const byId = new Map(updates.map((update) => [update.where.id, update.data]))
    expect(byId.get('p')).toMatchObject({ status: 'APPROVED', approvedById: 'u1' })
    expect(byId.get('c')).toMatchObject({ status: 'APPROVED', approvedById: 'u1' })
    expect(byId.get('s')).toEqual({ status: 'REJECTED' })
    expect(byId.get('p')?.approvedAt).toBeInstanceOf(Date)
    expect(byId.get('p')?.approvedAt).toBe(byId.get('c')?.approvedAt)

    const setData = (tx.automationChangeSet.update.mock.calls[0][0] as {
      where: { id: string }
      data: Record<string, unknown>
    })
    expect(setData.where).toEqual({ id: 'cs1' })
    expect(setData.data).toMatchObject({
      status: 'PARTIALLY_APPROVED',
      approvedById: 'u1',
      rejectedAt: null,
      rejectedById: null,
    })
    expect(setData.data.approvedAt).toBeInstanceOf(Date)

    const actions = auditPayloads()
    expect(actions.filter((event) => event.action === 'CHANGE_APPROVED')).toHaveLength(2)
    expect(actions.filter((event) => event.action === 'CHANGE_REJECTED')).toHaveLength(1)
    expect(actions).toContainEqual(
      expect.objectContaining({ action: 'CHANGE_SET_PARTIALLY_APPROVED', note: 'CHECKED AGAINST THE DOCUMENT' }),
    )
  })

  it('stamps APPROVED when every change is approved', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      set('PENDING_APPROVAL', [change({ id: 'p' }), change({ id: 'c', parentChangeId: 'p' })]),
    )

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u7',
      approve: ['p', 'c'],
    })

    expect(result).toMatchObject({ ok: true, status: 'APPROVED' })
    const setData = (tx.automationChangeSet.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(setData).toMatchObject({ status: 'APPROVED', approvedById: 'u7', rejectedAt: null })
    expect(auditPayloads().map((event) => event.action)).toContain('CHANGE_SET_APPROVED')
  })

  it('rejects a parent and every unsettled descendant', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      set('PENDING_APPROVAL', [change({ id: 'p' }), change({ id: 'c', parentChangeId: 'p' })]),
    )

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      reject: ['p'],
    })

    expect(result).toMatchObject({ ok: true, status: 'REJECTED', rejected: ['p', 'c'] })
    const setData = (tx.automationChangeSet.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(setData).toMatchObject({ status: 'REJECTED', rejectedById: 'u1', approvedAt: null })
    expect(setData.rejectedAt).toBeInstanceOf(Date)
    expect(auditPayloads().filter((event) => event.action === 'CHANGE_REJECTED')).toHaveLength(2)
    expect(auditPayloads().map((event) => event.action)).toContain('CHANGE_SET_REJECTED')
  })

  it('rejects a batch that approves and rejects the same change', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      set('PENDING_APPROVAL', [change({ id: 'p' })]),
    )

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      approve: ['p'],
      reject: ['p'],
    })

    expect(result).toMatchObject({ ok: false, code: 'INVALID' })
    expect(result.ok === false ? result.errors : []).toContain('CHANGE p CANNOT BE APPROVED AND REJECTED')
    expect(prisma.$transaction).not.toHaveBeenCalled()
  })

  it('keeps the set PENDING_APPROVAL when a rejection leaves other changes open', async () => {
    prisma.automationChangeSet.findFirst.mockResolvedValue(
      set('PENDING_APPROVAL', [change({ id: 'p' }), change({ id: 's' })]),
    )

    const result = await approveChangeSet({
      venueId: 'v1',
      changeSetId: 'cs1',
      actorId: 'u1',
      reject: ['s'],
    })

    expect(result).toMatchObject({ ok: true, status: 'PENDING_APPROVAL', rejected: ['s'] })
    const setData = (tx.automationChangeSet.update.mock.calls[0][0] as { data: Record<string, unknown> }).data
    expect(setData).toMatchObject({ status: 'PENDING_APPROVAL', approvedAt: null, rejectedAt: null })
    expect(auditPayloads().map((event) => event.action)).toContain('CHANGE_SET_PARTIALLY_REVIEWED')
  })
})
