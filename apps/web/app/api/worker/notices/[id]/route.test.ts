import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: vi.fn(async () => null) }))
import { NextRequest } from 'next/server'

const { prisma, getWorkerSession, workerNoticeAccess, validateNoticeTargets } = vi.hoisted(() => ({
  prisma: {
    notice: { findFirst: vi.fn(), update: vi.fn() },
  },
  getWorkerSession: vi.fn(),
  workerNoticeAccess: vi.fn(),
  validateNoticeTargets: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/worker-session', () => ({ getWorkerSession }))
vi.mock('@/lib/worker-notice-access.server', () => ({ workerNoticeAccess }))
vi.mock('@/lib/notice-audiences.server', () => ({ validateNoticeTargets }))

import { DELETE, PUT } from './route'

const params = { params: { id: 'n1' } }
const postAccess = { canView: true, canPost: true, canDelete: false }
const deleteAccess = { canView: true, canPost: false, canDelete: true }

function putReq(body: unknown) {
  return {
    json: async () => body,
  } as unknown as NextRequest
}

const existing = { id: 'n1', departmentId: null, priority: 'INFO', staffEventId: null }

beforeEach(() => {
  vi.clearAllMocks()
  getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'MANAGER' })
  workerNoticeAccess.mockResolvedValue(postAccess)
  validateNoticeTargets.mockResolvedValue(null)
  prisma.notice.findFirst.mockResolvedValue(existing)
  prisma.notice.update.mockResolvedValue({ id: 'n1' })
})

describe('PUT /api/worker/notices/[id]', () => {
  it('401s without a worker session', async () => {
    getWorkerSession.mockResolvedValue(null)
    expect((await PUT(putReq({ title: 'T' }), params)).status).toBe(401)
  })

  it('requires the post grant', async () => {
    workerNoticeAccess.mockResolvedValue({ canView: true, canPost: false, canDelete: true })
    expect((await PUT(putReq({ title: 'T' }), params)).status).toBe(403)
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('only finds notices in the session venue (cross-venue is a 404)', async () => {
    prisma.notice.findFirst.mockResolvedValue(null)
    expect((await PUT(putReq({ title: 'T' }), params)).status).toBe(404)
    expect(prisma.notice.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ venueId: 'v1' }) }),
    )
  })

  it('refuses to clobber a generated staff-event notice', async () => {
    prisma.notice.findFirst.mockResolvedValue({ ...existing, staffEventId: 'e1' })
    const res = await PUT(putReq({ title: 'NEW TITLE' }), params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('MANAGE IN THE EVENT')
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('updates fields, cleans audiences and validates the venue targets', async () => {
    const res = await PUT(
      putReq({
        title: ' NEW TITLE ',
        body: ' NEW BODY ',
        priority: 'IMPORTANT',
        pinned: true,
        requiresAck: true,
        isActive: false,
        audiences: [{ kind: 'POSITION', targetId: 'bartender' }],
      }),
      params,
    )
    expect(res.status).toBe(200)
    expect(validateNoticeTargets).toHaveBeenCalledWith('v1', null, [
      { kind: 'POSITION', targetId: 'bartender' },
    ])
    expect(prisma.notice.update).toHaveBeenCalledWith({
      where: { id: 'n1' },
      data: {
        title: 'NEW TITLE',
        body: 'NEW BODY',
        priority: 'IMPORTANT',
        pinned: true,
        requiresAck: true,
        isActive: false,
        audiences: { deleteMany: {}, create: [{ kind: 'POSITION', targetId: 'bartender' }] },
      },
    })
  })

  it('rejects a blank title or body', async () => {
    expect((await PUT(putReq({ title: '   ' }), params)).status).toBe(400)
    expect((await PUT(putReq({ body: '   ' }), params)).status).toBe(400)
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('rejects a target from another venue', async () => {
    validateNoticeTargets.mockResolvedValue('A TARGETED SECTION DOES NOT BELONG TO THIS VENUE')
    const res = await PUT(
      putReq({ audiences: [{ kind: 'SECTION', targetId: 'elsewhere' }] }),
      params,
    )
    expect(res.status).toBe(422)
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('preserves a legacy department target when the client omits it', async () => {
    prisma.notice.findFirst.mockResolvedValue({ ...existing, departmentId: 'legacy-dept' })
    await PUT(putReq({ title: 'NEW TITLE' }), params)
    const data = prisma.notice.update.mock.calls[0][0].data
    expect(data).not.toHaveProperty('departmentId')
    expect(validateNoticeTargets).not.toHaveBeenCalled()
  })

  it('only clears a legacy department target when explicitly sent null', async () => {
    prisma.notice.findFirst.mockResolvedValue({ ...existing, departmentId: 'legacy-dept' })
    await PUT(putReq({ departmentId: null }), params)
    expect(validateNoticeTargets).toHaveBeenCalledWith('v1', null, [])
    expect(prisma.notice.update).toHaveBeenCalledWith({
      where: { id: 'n1' },
      data: { departmentId: null },
    })
  })
})

describe('DELETE /api/worker/notices/[id]', () => {
  it('requires the delete grant', async () => {
    workerNoticeAccess.mockResolvedValue(postAccess)
    expect((await DELETE({} as never, params)).status).toBe(403)
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('only deletes within the session venue', async () => {
    workerNoticeAccess.mockResolvedValue(deleteAccess)
    prisma.notice.findFirst.mockResolvedValue(null)
    expect((await DELETE({} as never, params)).status).toBe(404)
  })

  it('refuses to delete a generated staff-event notice', async () => {
    workerNoticeAccess.mockResolvedValue(deleteAccess)
    prisma.notice.findFirst.mockResolvedValue({ id: 'n1', staffEventId: 'e1' })
    const res = await DELETE({} as never, params)
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('DELETE THE EVENT INSTEAD')
    expect(prisma.notice.update).not.toHaveBeenCalled()
  })

  it('soft-deletes and deactivates the notice', async () => {
    workerNoticeAccess.mockResolvedValue(deleteAccess)
    const res = await DELETE({} as never, params)
    expect(res.status).toBe(200)
    expect(prisma.notice.update).toHaveBeenCalledWith({
      where: { id: 'n1' },
      data: { deletedAt: expect.any(Date), isActive: false },
    })
  })
})
