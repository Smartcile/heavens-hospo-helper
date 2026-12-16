import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerTipsAccess, approveTipsShareRow } = vi.hoisted(() => ({
  prisma: {
    tipsShare: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerTipsAccess: vi.fn(),
  approveTipsShareRow: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({
  prisma,
  TipsShareStatus: { PLANNED: 'PLANNED', APPROVED: 'APPROVED' },
}))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-tips-access.server', () => ({ workerTipsAccess }))
vi.mock('@/lib/tips.server', () => ({ approveTipsShareRow }))

import { POST } from './route'

const req = (body: unknown = {}) => ({ json: async () => body } as unknown as NextRequest)
const params = { params: { shareId: 'r1' } }

const share = (over: Record<string, unknown> = {}) => ({
  id: 'r1',
  tipsPeriodId: 'p1',
  status: 'PLANNED',
  tipsPeriod: { id: 'p1', venueId: 'v1', deletedAt: null },
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerTipsAccess.mockResolvedValue({ allowed: true, canApprove: true, canIssue: false })
  prisma.tipsShare.findFirst.mockResolvedValue(share())
  prisma.tipsShare.findUnique.mockResolvedValue({ id: 'r1', status: 'APPROVED' })
  approveTipsShareRow.mockResolvedValue('APPROVED')
})

describe('POST /api/worker/tips/[shareId]/approve', () => {
  it('refuses floor staff', async () => {
    workerTipsAccess.mockResolvedValue({ allowed: false, canApprove: false, canIssue: false })
    const res = await POST(req(), params)
    expect(res.status).toBe(403)
    expect(approveTipsShareRow).not.toHaveBeenCalled()
  })

  it('refuses a restricted manager without performance.tips.approve', async () => {
    workerTipsAccess.mockResolvedValue({ allowed: true, canApprove: false, canIssue: true })
    const res = await POST(req(), params)
    expect(res.status).toBe(403)
    expect(approveTipsShareRow).not.toHaveBeenCalled()
  })

  it('404s for a share outside the worker venue', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(
      share({ tipsPeriod: { id: 'p1', venueId: 'v2', deletedAt: null } }),
    )
    const res = await POST(req(), params)
    expect(res.status).toBe(404)
    expect(approveTipsShareRow).not.toHaveBeenCalled()
  })

  it('409s a share that is not PLANNED', async () => {
    prisma.tipsShare.findFirst.mockResolvedValue(share({ status: 'APPROVED' }))
    const res = await POST(req(), params)
    expect(res.status).toBe(409)
    expect(approveTipsShareRow).not.toHaveBeenCalled()
  })

  it('409s a concurrent double tap', async () => {
    approveTipsShareRow.mockResolvedValue('NOT_PLANNED')
    const res = await POST(req(), params)
    expect(res.status).toBe(409)
  })

  it('409s PERIOD IS LOCKED once any payout exists', async () => {
    approveTipsShareRow.mockResolvedValue('LOCKED')
    const res = await POST(req(), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('PERIOD IS LOCKED')
  })

  it('trims the note and stamps the session staff member', async () => {
    const res = await POST(req({ note: '  CASH CHECKED  ' }), params)
    expect(res.status).toBe(200)
    expect(approveTipsShareRow).toHaveBeenCalledWith({
      tipsPeriodId: 'p1',
      shareId: 'r1',
      approvedById: 's1',
      note: 'CASH CHECKED',
    })
    expect((await res.json()).share).toMatchObject({ id: 'r1', status: 'APPROVED' })
  })

  it('caps the note at 500 characters', async () => {
    await POST(req({ note: 'x'.repeat(600) }), params)
    const note = approveTipsShareRow.mock.calls[0][0].note as string
    expect(note).toHaveLength(500)
  })
})
