import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: { guide: { findUnique: vi.fn(), update: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { DELETE, POST } from './route'

function request() {
  return new NextRequest('http://localhost/api/admin/guides/g1/share', { method: 'POST' })
}

const guide = {
  id: 'g1',
  venueId: 'v1',
  deletedAt: null as Date | null,
  status: 'PUBLISHED',
  guideType: 'SUPPLIER_INFO',
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.guide.findUnique.mockResolvedValue(guide)
  prisma.guide.update.mockResolvedValue({ id: 'g1' })
})

describe('POST /api/admin/guides/[id]/share', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(401)
    expect(prisma.guide.findUnique).not.toHaveBeenCalled()
  })

  it('requires the edit guard', async () => {
    guardAccess.mockResolvedValue(new Response('Forbidden', { status: 403 }))
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'training.playbook.edit')
    expect(prisma.guide.findUnique).not.toHaveBeenCalled()
  })

  it('returns 404 for a missing or deleted guide', async () => {
    prisma.guide.findUnique.mockResolvedValue({ ...guide, deletedAt: new Date() })
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(404)
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })

  it('forbids a guide outside the caller venue', async () => {
    getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v2' } })
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })

  it('requires the venue edit permission', async () => {
    staffHasPermission.mockResolvedValue(false)
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })

  it('refuses to share a DRAFT guide with 409 PUBLISH THE GUIDE BEFORE SHARING', async () => {
    prisma.guide.findUnique.mockResolvedValue({ ...guide, status: 'DRAFT' })
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(409)
    expect((await res.json()).error).toBe('PUBLISH THE GUIDE BEFORE SHARING')
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })

  it('refuses to share a non-SUPPLIER_INFO guide with 409', async () => {
    prisma.guide.findUnique.mockResolvedValue({ ...guide, guideType: 'HOW_TO' })
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(409)
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })

  it('mints a token and returns only shareUrl and shareEnabled', async () => {
    const res = await POST(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(200)
    const body = await res.json()

    expect(Object.keys(body).sort()).toEqual(['shareEnabled', 'shareUrl'])
    expect(body.shareEnabled).toBe(true)
    expect(body).not.toHaveProperty('shareToken')
    expect(body).not.toHaveProperty('token')

    const data = prisma.guide.update.mock.calls[0][0].data
    expect(data.shareEnabled).toBe(true)
    expect(data.shareToken).toMatch(/^[0-9a-f]{48}$/)
    expect(body.shareUrl.endsWith(`/g/${data.shareToken}`)).toBe(true)
  })

  it('rotates the token on a second POST so the old link stops matching', async () => {
    await POST(request(), { params: { id: 'g1' } })
    await POST(request(), { params: { id: 'g1' } })

    const tokens = prisma.guide.update.mock.calls.map((call) => call[0].data.shareToken)
    expect(tokens).toHaveLength(2)
    expect(tokens[0]).not.toBe(tokens[1])
    expect(prisma.guide.update).toHaveBeenCalledTimes(2)
  })
})

describe('DELETE /api/admin/guides/[id]/share', () => {
  it('revokes the link by clearing the token and enabled flag', async () => {
    const res = await DELETE(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(200)
    expect(prisma.guide.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: { shareEnabled: false, shareToken: null },
    })
    const body = await res.json()
    expect(body).toEqual({ shareUrl: null, shareEnabled: false })
  })

  it('requires a session and edit permission', async () => {
    staffHasPermission.mockResolvedValue(false)
    const res = await DELETE(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(403)
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })

  it('returns 404 for a missing guide', async () => {
    prisma.guide.findUnique.mockResolvedValue(null)
    const res = await DELETE(request(), { params: { id: 'g1' } })
    expect(res.status).toBe(404)
    expect(prisma.guide.update).not.toHaveBeenCalled()
  })
})
