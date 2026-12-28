import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  prisma: {
    printProfile: {
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess: mocks.guardAccess }))

import { GET, PUT, DELETE } from './route'

const ADMIN = {
  user: { id: 's1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}
const params = { params: { id: 'p1' } }

const PROFILE = {
  id: 'p1',
  venueId: 'v1',
  name: 'A5 VOUCHER',
  paper: 'A5',
  orientation: 'LANDSCAPE',
  marginMm: 8,
  stubRatio: 0.3,
  stubSide: 'LEFT',
  remainderKind: 'ADVERT',
  blocks: [],
  isDefault: false,
}

function request(method: string, body?: unknown, query = '', cookie?: string) {
  return new NextRequest(`http://localhost/api/admin/print-profiles/p1${query}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(cookie ? { cookie } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.prisma.printProfile.findFirst.mockResolvedValue(PROFILE)
  mocks.prisma.printProfile.update.mockResolvedValue({ ...PROFILE, name: 'UPDATED' })
  mocks.prisma.printProfile.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.$transaction.mockImplementation(async (fn: (tx: typeof mocks.prisma) => unknown) =>
    fn(mocks.prisma),
  )
})

describe('GET /api/admin/print-profiles/[id]', () => {
  it('requires a session and view grant', async () => {
    mocks.getServerSession.mockResolvedValueOnce(null)
    expect((await GET(request('GET'), params)).status).toBe(401)
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(request('GET'), params)).status).toBe(403)
  })

  it('reads only the scoped venue row (404 cross-venue)', async () => {
    await GET(request('GET', undefined, '', 'admin-active-venue=v2'), params)
    expect(mocks.prisma.printProfile.findFirst).toHaveBeenCalledWith({
      where: { id: 'p1', venueId: 'v2', deletedAt: null },
    })

    mocks.prisma.printProfile.findFirst.mockResolvedValueOnce(null)
    const res = await GET(request('GET'), params)
    expect(res.status).toBe(404)
  })

  it('returns the profile', async () => {
    const res = await GET(request('GET'), params)
    expect(res.status).toBe(200)
    expect((await res.json()).id).toBe('p1')
  })
})

describe('PUT /api/admin/print-profiles/[id]', () => {
  it('requires the issue grant', async () => {
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const res = await PUT(request('PUT', { name: 'X' }), params)
    expect(res.status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'performance.giftcards.issue')
    expect(mocks.prisma.printProfile.update).not.toHaveBeenCalled()
  })

  it('404s a row that is not in the scoped venue', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValue(null)
    const res = await PUT(request('PUT', { name: 'X' }), params)
    expect(res.status).toBe(404)
  })

  it('refuses a manager writing a different venue', async () => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const res = await PUT(request('PUT', { name: 'X' }, '?venueId=v2'), params)
    expect(res.status).toBe(403)
    expect(mocks.prisma.printProfile.findFirst).not.toHaveBeenCalled()
  })

  it.each([
    [{ stubSide: 'MIDDLE' }, 'STUB SIDE MUST BE'],
    [{ blocks: [{ type: 'NOPE' }] }, 'UNKNOWN BLOCK TYPE'],
    [{ blocks: [{ type: 'URL', url: 'javascript:alert(1)' }] }, 'HTTP:// OR HTTPS://'],
    [{ marginMm: 30 }, 'MARGIN MM MUST BE BETWEEN'],
  ])('rejects invalid payload %j with 422 and writes nothing', async (body, expected) => {
    const res = await PUT(request('PUT', body), params)
    expect(res.status).toBe(422)
    expect((await res.json()).error).toContain(expected)
    expect(mocks.prisma.printProfile.update).not.toHaveBeenCalled()
  })

  it('updates only supplied fields', async () => {
    const res = await PUT(request('PUT', { name: '  UPDATED  ' }), params)
    expect(res.status).toBe(200)
    expect(mocks.prisma.printProfile.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { name: 'UPDATED' },
    })
  })

  it('stores validated blocks as JSON', async () => {
    await PUT(
      request('PUT', { blocks: [{ type: 'TEXT', text: 'Hello {{brand.name}}' }] }),
      params,
    )
    const data = mocks.prisma.printProfile.update.mock.calls[0][0].data
    expect(data.blocks).toEqual([expect.objectContaining({ type: 'TEXT', text: 'Hello {{brand.name}}' })])
  })

  it('unsets other defaults in a transaction when marking default', async () => {
    await PUT(request('PUT', { isDefault: true }), params)
    expect(mocks.prisma.$transaction).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.printProfile.updateMany).toHaveBeenCalledWith({
      where: { venueId: 'v1', deletedAt: null, isDefault: true, id: { not: 'p1' } },
      data: { isDefault: false },
    })
    expect(mocks.prisma.printProfile.update).toHaveBeenCalledWith({
      where: { id: 'p1' },
      data: { isDefault: true },
    })
  })
})

describe('DELETE /api/admin/print-profiles/[id]', () => {
  it('requires the issue grant', async () => {
    mocks.guardAccess.mockResolvedValueOnce(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await DELETE(request('DELETE'), params)).status).toBe(403)
  })

  it('soft-deletes the scoped row without promoting another default', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValue({ ...PROFILE, isDefault: true })
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(200)
    const updateCall = mocks.prisma.printProfile.update.mock.calls[0][0]
    expect(updateCall.where).toEqual({ id: 'p1' })
    expect(updateCall.data.deletedAt).toBeInstanceOf(Date)
    expect(mocks.prisma.printProfile.updateMany).not.toHaveBeenCalled()
    expect(mocks.prisma.printProfile.findMany).not.toHaveBeenCalled()
  })

  it('404s a row outside the scoped venue', async () => {
    mocks.prisma.printProfile.findFirst.mockResolvedValue(null)
    const res = await DELETE(request('DELETE'), params)
    expect(res.status).toBe(404)
    expect(mocks.prisma.printProfile.update).not.toHaveBeenCalled()
  })
})
