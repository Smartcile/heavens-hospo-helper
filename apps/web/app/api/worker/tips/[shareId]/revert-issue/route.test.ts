import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerTipsAccess, revertTipsShareIssue } = vi.hoisted(() => ({
  prisma: {
    tipsShare: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerTipsAccess: vi.fn(),
  revertTipsShareIssue: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-tips-access.server', () => ({ workerTipsAccess }))
vi.mock('@/lib/tips.server', () => ({ revertTipsShareIssue }))

import { POST } from './route'

const req = (body: unknown = {}) => ({ json: async () => body } as unknown as NextRequest)
const params = { params: { shareId: 'r1' } }

const share = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  status: 'ISSUED',
  tipsPeriod: { id: 'p1', venueId: 'v1', deletedAt: null },
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerTipsAccess.mockResolvedValue({ allowed: true, canApprove: true, canIssue: true })
  prisma.tipsShare.findFirst.mockResolvedValue(share())
  prisma.tipsShare.findUnique.mockResolvedValue({ id: 'r1', status: 'APPROVED', issueNote: null })
  revertTipsShareIssue.mockResolvedValue('REVERTED')
})

describe('POST /api/worker/tips/[shareId]/revert-issue', () => {
  it('refuses floor staff', async () => {
    workerTipsAccess.mockResolvedValue({ allowed: false, canApprove: false, canIssue: false })
    const res = await POST(req({ reason: 'WHOOPS' }), params)
    expect(res.status).toBe(403)
    expect(revertTipsShareIssue).not.toHaveBeenCalled()
  })

  it('refuses a manager with approve but not issue', async () => {
    workerTipsAccess.mockResolvedValue({ allowed: true, canApprove: true, canIssue: false })
    const res = await POST(req({ reason: 'WHOOPS' }), params)
    expect(res.status).toBe(403)
    expect(revertTipsShareIssue).not.toHaveBeenCalled()
  })

  it('404s for a share outside the worker venue', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ tipsPeriod: { id: 'p1', venueId: 'v2', deletedAt: null } }),
    )
    const res = await POST(req({ reason: 'WHOOPS' }), params)
    expect(res.status).toBe(404)
    expect(revertTipsShareIssue).not.toHaveBeenCalled()
  })

  it('404s for a share on a deleted period', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ tipsPeriod: { id: 'p1', venueId: 'v1', deletedAt: new Date() } }),
    )
    const res = await POST(req({ reason: 'WHOOPS' }), params)
    expect(res.status).toBe(404)
  })

  it('requires a reason', async () => {
    const res = await POST(req({ reason: '   ' }), params)
    expect(res.status).toBe(400)
    expect(revertTipsShareIssue).not.toHaveBeenCalled()
  })

  it('409s a share that is not issued', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(share({ status: 'APPROVED' }))
    const res = await POST(req({ reason: 'WHOOPS' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('SHARE IS NOT ISSUED')
    expect(revertTipsShareIssue).not.toHaveBeenCalled()
  })

  it('409s a concurrent revert / lost race', async () => {
    revertTipsShareIssue.mockResolvedValue('NOT_ISSUED')
    const res = await POST(req({ reason: 'WHOOPS' }), params)
    expect(res.status).toBe(409)
  })

  it('reverts an issued share with a trimmed reason and returns the saved row', async () => {
    const res = await POST(req({ reason: '  MARKED BY MISTAKE  ' }), params)
    expect(res.status).toBe(200)
    expect(revertTipsShareIssue).toHaveBeenCalledWith({
      tipsPeriodId: 'p1',
      shareId: 'r1',
      actionById: 's1',
      reason: 'MARKED BY MISTAKE',
    })
    expect(prisma.tipsShare.findUnique).toHaveBeenCalledWith({ where: { id: 'r1' } })
    expect(await res.json()).toMatchObject({ share: { id: 'r1', status: 'APPROVED' } })
  })

  it('reverts a FULLY_ISSUED share too', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(share({ status: 'FULLY_ISSUED' }))
    const res = await POST(req({ reason: 'WRONG TAP' }), params)
    expect(res.status).toBe(200)
    expect(revertTipsShareIssue).toHaveBeenCalledTimes(1)
  })
})
