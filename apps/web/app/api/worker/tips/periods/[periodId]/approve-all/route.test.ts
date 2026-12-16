import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerTipsAccess, approveAllTipsShares } = vi.hoisted(() => ({
  prisma: {
    tipsPeriod: { findFirst: vi.fn() },
    tipsShare: { updateMany: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerTipsAccess: vi.fn(),
  approveAllTipsShares: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-tips-access.server', () => ({ workerTipsAccess }))
vi.mock('@/lib/tips.server', () => ({ approveAllTipsShares }))

import { POST } from './route'

const req = (body: unknown = {}) => ({ json: async () => body } as unknown as NextRequest)
const params = { params: { periodId: 'p1' } }

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerTipsAccess.mockResolvedValue({ allowed: true, canApprove: true, canIssue: false })
  prisma.tipsPeriod.findFirst.mockResolvedValue({ id: 'p1', venueId: 'v1' })
  approveAllTipsShares.mockResolvedValue({ locked: false, approved: 2, skipped: 1 })
})

describe('POST /api/worker/tips/periods/[periodId]/approve-all', () => {
  it('refuses a restricted manager without performance.tips.approve', async () => {
    workerTipsAccess.mockResolvedValue({ allowed: true, canApprove: false, canIssue: true })
    const res = await POST(req(), params)
    expect(res.status).toBe(403)
    expect(approveAllTipsShares).not.toHaveBeenCalled()
  })

  it('404s for a period outside the worker venue', async () => {
    prisma.tipsPeriod.findFirst.mockResolvedValue({ id: 'p1', venueId: 'v2' })
    const res = await POST(req(), params)
    expect(res.status).toBe(404)
    expect(approveAllTipsShares).not.toHaveBeenCalled()
  })

  it('409s PERIOD IS LOCKED once any payout exists', async () => {
    approveAllTipsShares.mockResolvedValue({ locked: true, approved: 0, skipped: 0 })
    const res = await POST(req(), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('PERIOD IS LOCKED')
  })

  it('returns the approved and skipped counts', async () => {
    const res = await POST(req(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ approved: 2, skipped: 1 })
  })

  it('is idempotent on a double tap — 200 with everything skipped', async () => {
    approveAllTipsShares.mockResolvedValue({ locked: false, approved: 0, skipped: 2 })
    const res = await POST(req(), params)
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ approved: 0, skipped: 2 })
  })

  it('trims the bulk note and caps it at 500 characters', async () => {
    await POST(req({ note: `  ${'x'.repeat(600)}  ` }), params)
    expect(approveAllTipsShares).toHaveBeenCalledWith({
      tipsPeriodId: 'p1',
      approvedById: 's1',
      note: 'x'.repeat(500),
    })
  })

  it('never writes issued rows directly — the shared helper owns the transition', async () => {
    await POST(req({ note: 'BULK' }), params)
    expect(prisma.tipsShare.updateMany).not.toHaveBeenCalled()
    expect(approveAllTipsShares).toHaveBeenCalledWith(
      expect.objectContaining({ tipsPeriodId: 'p1', approvedById: 's1', note: 'BULK' }),
    )
  })
})
