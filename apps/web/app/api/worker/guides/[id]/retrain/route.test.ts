import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getWorkerSession, workerGuideAccess, workerMayAssignTraining, previewGuideRetrain, scheduleGuideRetrain } =
  vi.hoisted(() => ({
    getWorkerSession: vi.fn(),
    workerGuideAccess: vi.fn(),
    workerMayAssignTraining: vi.fn(),
    previewGuideRetrain: vi.fn(),
    scheduleGuideRetrain: vi.fn(),
  }))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-guide-access', () => ({ workerGuideAccess, workerMayAssignTraining }))
vi.mock('@/lib/guide-retrain.server', () => ({ previewGuideRetrain, scheduleGuideRetrain }))

import { GET, POST } from './route'

const req = (body: unknown = {}) => ({ json: async () => body } as unknown as NextRequest)

const preview = {
  guideId: 'g1',
  guideTitle: 'COFFEE MENU',
  guideStatus: 'PUBLISHED',
  isTracked: true,
  guideVersion: 2,
  changeAt: '2026-11-01T00:00:00.000Z',
  people: [],
  applicable: 3,
  willAsk: 1,
  alreadyCompleted: 2,
  alreadyRequested: 0,
  canSchedule: true,
  blockedReason: null,
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 'staff1', venueId: 'venue1', role: 'MANAGER', firstName: 'ALEX' })
  workerGuideAccess.mockResolvedValue({ canEdit: true, canPublish: true })
  workerMayAssignTraining.mockResolvedValue(true)
  previewGuideRetrain.mockResolvedValue(preview)
  scheduleGuideRetrain.mockResolvedValue({
    ok: true,
    scheduled: 1,
    noticeId: 'n1',
    alreadyCompleted: 2,
    alreadyRequested: 0,
    message: null,
  })
})

describe('worker retrain route', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 'g1' } })).status).toBe(401)
    expect((await POST(req(), { params: { id: 'g1' } })).status).toBe(401)
  })

  it('403s the preview for someone who cannot edit guides', async () => {
    workerGuideAccess.mockResolvedValue({ canEdit: false, canPublish: false })
    expect((await GET(req(), { params: { id: 'g1' } })).status).toBe(403)
    expect(previewGuideRetrain).not.toHaveBeenCalled()
  })

  it('passes the session venue and reports the assign flag', async () => {
    const res = await GET(req(), { params: { id: 'g1' } })
    expect(res.status).toBe(200)
    expect(previewGuideRetrain).toHaveBeenCalledWith({ venueId: 'venue1', guideId: 'g1' })
    expect(await res.json()).toMatchObject({ willAsk: 1, canAssign: true })
  })

  it('404s a guide outside the venue', async () => {
    previewGuideRetrain.mockResolvedValue(null)
    expect((await GET(req(), { params: { id: 'g1' } })).status).toBe(404)
  })

  it('403s scheduling without the assign grant', async () => {
    workerMayAssignTraining.mockResolvedValue(false)
    const res = await POST(req({}), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(scheduleGuideRetrain).not.toHaveBeenCalled()
  })

  it('schedules with the worker as the requester', async () => {
    const res = await POST(req({ summary: 'NEW STEP' }), { params: { id: 'g1' } })
    expect(res.status).toBe(200)
    expect(scheduleGuideRetrain).toHaveBeenCalledWith({
      venueId: 'venue1',
      guideId: 'g1',
      requestedById: 'staff1',
      summary: 'NEW STEP',
    })
    expect(await res.json()).toMatchObject({ ok: true, scheduled: 1 })
  })

  it('passes a refusal through with its status', async () => {
    scheduleGuideRetrain.mockResolvedValue({ ok: false, status: 409, error: 'THIS GUIDE CHANGED WHILE SCHEDULING — TRY AGAIN' })
    const res = await POST(req({}), { params: { id: 'g1' } })
    expect(res.status).toBe(409)
  })
})
