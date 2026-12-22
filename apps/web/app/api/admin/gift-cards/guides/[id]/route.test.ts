import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    guideAreaLink: { deleteMany: vi.fn() },
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess: mocks.guardAccess }))

import { DELETE } from './route'

function session(role: 'ADMIN' | 'MANAGER', homeVenueId: string, availableVenueIds: string[]) {
  return { user: { id: 'staff-1', role, venueId: homeVenueId, availableVenueIds } }
}

function delReq(path: string) {
  return new NextRequest(`http://localhost${path}`, { method: 'DELETE' })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A', 'B']))
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.guideAreaLink.deleteMany.mockResolvedValue({ count: 1 })
})

describe('DELETE /api/admin/gift-cards/guides/[id] (#568 Phase 1)', () => {
  it('requires a session and training.playbook.edit', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect(
      (await DELETE(delReq('/api/admin/gift-cards/guides/link-1'), { params: { id: 'link-1' } }))
        .status,
    ).toBe(401)

    mocks.getServerSession.mockResolvedValue(session('ADMIN', 'A', ['A']))
    mocks.guardAccess.mockResolvedValue(
      NextResponse.json({ error: 'Forbidden' }, { status: 403 }),
    )
    const denied = await DELETE(delReq('/api/admin/gift-cards/guides/link-1'), {
      params: { id: 'link-1' },
    })
    expect(denied.status).toBe(403)
    expect(mocks.prisma.guideAreaLink.deleteMany).not.toHaveBeenCalled()
  })

  it('deletes the link for the scoped venue and area only', async () => {
    const res = await DELETE(
      delReq('/api/admin/gift-cards/guides/link-1?venueId=B'),
      { params: { id: 'link-1' } },
    )
    expect(res.status).toBe(200)
    expect(mocks.prisma.guideAreaLink.deleteMany).toHaveBeenCalledWith({
      where: { id: 'link-1', venueId: 'B', area: 'GIFT_CARDS' },
    })
  })

  it('returns 404 when the link is missing or belongs to another venue', async () => {
    mocks.prisma.guideAreaLink.deleteMany.mockResolvedValue({ count: 0 })
    const res = await DELETE(
      delReq('/api/admin/gift-cards/guides/link-x?venueId=A'),
      { params: { id: 'link-x' } },
    )
    expect(res.status).toBe(404)
  })

  it('refuses a manager requesting another venue', async () => {
    mocks.getServerSession.mockResolvedValue(session('MANAGER', 'A', ['A', 'B']))
    const res = await DELETE(
      delReq('/api/admin/gift-cards/guides/link-1?venueId=B'),
      { params: { id: 'link-1' } },
    )
    expect(res.status).toBe(403)
    expect(mocks.prisma.guideAreaLink.deleteMany).not.toHaveBeenCalled()
  })
})
