import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHash } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'

const { prisma, getServerSession, guardAccess, staffHasPermission } = vi.hoisted(() => ({
  prisma: { supplier: { findFirst: vi.fn(), update: vi.fn() } },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  staffHasPermission: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma }))
vi.mock('@/lib/permissions', () => ({ guardAccess, staffHasPermission }))

import { DELETE, POST } from './route'

const params = { params: { id: 's1' } }

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function postRequest(body: Record<string, unknown> = {}, cookie?: string) {
  return new NextRequest('http://localhost/api/admin/suppliers/s1/portal-link', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  })
}

function deleteRequest(qs = '', cookie?: string) {
  return new NextRequest(
    `http://localhost/api/admin/suppliers/s1/portal-link${qs ? `?${qs}` : ''}`,
    {
      method: 'DELETE',
      headers: cookie ? { cookie } : undefined,
    },
  )
}

function tokenFromUrl(url: unknown): string {
  const match = /\/s\/([0-9a-f]{48})$/.exec(String(url))
  expect(match).toBeTruthy()
  return match![1]
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'))
  vi.stubEnv('APP_URL', 'https://hospo.example.com')
  vi.stubEnv('NEXTAUTH_URL', '')
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  guardAccess.mockResolvedValue(null)
  staffHasPermission.mockResolvedValue(true)
  prisma.supplier.findFirst.mockResolvedValue({ id: 's1', venueId: 'v1' })
  prisma.supplier.update.mockResolvedValue({ id: 's1' })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('POST /api/admin/suppliers/[id]/portal-link', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    const res = await POST(postRequest({ venueId: 'v1' }), params)
    expect(res.status).toBe(401)
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('requires the edit guard and edit permission', async () => {
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const denied = await POST(postRequest({ venueId: 'v1' }), params)
    expect(denied.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(false)
    const noGrant = await POST(postRequest({ venueId: 'v1' }), params)
    expect(noGrant.status).toBe(403)
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('applies the strict venue gate (foreign venue 403, ALL VENUES 400)', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    const foreign = await POST(postRequest({ venueId: 'v2' }), params)
    expect(foreign.status).toBe(403)
    expect(prisma.supplier.findFirst).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    const aggregate = await POST(postRequest({}, 'admin-active-venue=all'), params)
    expect(aggregate.status).toBe(400)
    expect((await aggregate.json()).code).toBe('VENUE_REQUIRED')
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('returns 404 when the supplier is missing/deleted or outside the scoped venue', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)
    const res = await POST(postRequest({ venueId: 'v1' }), params)
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(prisma.supplier.findFirst).toHaveBeenCalledWith({
      where: { id: 's1', venueId: 'v1', deletedAt: null },
      select: { id: true, venueId: true },
    })
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('stores only the sha256 hash, returns the one-time /s/<token> URL and is no-store', async () => {
    const res = await POST(postRequest({ venueId: 'v1' }), params)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')

    const body = await res.json()
    expect(Object.keys(body).sort()).toEqual(['portalEnabled', 'portalSharedAt', 'portalUrl'])
    expect(body.portalEnabled).toBe(true)
    expect(body.portalSharedAt).toBe('2026-12-01T10:00:00.000Z')
    expect(body.portalUrl).toMatch(/^https:\/\/hospo\.example\.com\/s\/[0-9a-f]{48}$/)

    const token = tokenFromUrl(body.portalUrl)
    const update = prisma.supplier.update.mock.calls[0][0]
    expect(update.where).toEqual({ id: 's1' })
    expect(update.data.portalShareEnabled).toBe(true)
    expect(update.data.portalShareCreatedAt).toEqual(new Date('2026-12-01T10:00:00.000Z'))
    expect(update.data.portalShareTokenHash).toBe(sha256(token))
    expect(update.data.portalShareTokenHash).not.toBe(token)
    expect(update.data.portalShareTokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(String(update.data.portalShareTokenHash)).not.toContain(token)
    expect(body).not.toHaveProperty('portalShareTokenHash')
    expect(body).not.toHaveProperty('token')
  })

  it('rotates the hash on regenerate so the old token no longer matches', async () => {
    const first = await (await POST(postRequest({ venueId: 'v1' }), params)).json()
    const second = await (await POST(postRequest({ venueId: 'v1' }), params)).json()
    expect(first.portalUrl).not.toBe(second.portalUrl)

    const oldToken = tokenFromUrl(first.portalUrl)
    const newToken = tokenFromUrl(second.portalUrl)
    const hashes = prisma.supplier.update.mock.calls.map((call) => call[0].data.portalShareTokenHash)
    expect(hashes).toHaveLength(2)
    expect(hashes[0]).toBe(sha256(oldToken))
    expect(hashes[1]).toBe(sha256(newToken))
    expect(hashes[0]).not.toBe(hashes[1])
    expect(prisma.supplier.update).toHaveBeenCalledTimes(2)
  })
})

describe('DELETE /api/admin/suppliers/[id]/portal-link', () => {
  it('requires a session, edit guard and venue permission', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await DELETE(deleteRequest('venueId=v1'), params)).status).toBe(401)
    expect(prisma.supplier.update).not.toHaveBeenCalled()

    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    const guarded = await DELETE(deleteRequest('venueId=v1'), params)
    expect(guarded.status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'ops.inventory.edit')

    guardAccess.mockResolvedValue(null)
    staffHasPermission.mockResolvedValue(false)
    const noGrant = await DELETE(deleteRequest('venueId=v1'), params)
    expect(noGrant.status).toBe(403)
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('404s for a supplier outside the scoped venue', async () => {
    prisma.supplier.findFirst.mockResolvedValue(null)
    const res = await DELETE(deleteRequest('venueId=v2'), params)
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(prisma.supplier.update).not.toHaveBeenCalled()
  })

  it('revokes by clearing the hash, enabled flag and mint timestamp', async () => {
    const res = await DELETE(deleteRequest('venueId=v1'), params)
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ portalUrl: null, portalEnabled: false })
    expect(prisma.supplier.update).toHaveBeenCalledWith({
      where: { id: 's1' },
      data: {
        portalShareTokenHash: null,
        portalShareEnabled: false,
        portalShareCreatedAt: null,
      },
    })
  })
})
