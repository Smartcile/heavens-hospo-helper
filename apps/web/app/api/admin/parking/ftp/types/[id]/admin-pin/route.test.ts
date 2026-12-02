import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const {
  getServerSession,
  resolveScopedVenueId,
  findFirst,
  update,
  hashAdminPin,
  generateAdminPin,
  encryptSecret,
} = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  findFirst: vi.fn(),
  update: vi.fn(),
  hashAdminPin: vi.fn(),
  generateAdminPin: vi.fn(),
  encryptSecret: vi.fn(() => 'v1:encrypted'),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@hospo-ops/db', () => ({
  prisma: { ftpParkingType: { findFirst, update } },
}))
vi.mock('@/lib/ftp-credentials.server', () => ({ hashAdminPin, generateAdminPin }))
vi.mock('@/lib/secret-encryption.server', () => ({ encryptSecret }))

import { POST } from './route'

function req(body: Record<string, unknown> = {}) {
  return new NextRequest('http://localhost/api/admin/parking/ftp/types/t1/admin-pin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { role: 'ADMIN' } })
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  findFirst.mockResolvedValue({ id: 't1' })
  update.mockResolvedValue({})
  hashAdminPin.mockResolvedValue('hashed')
  generateAdminPin.mockReturnValue('654321')
})

describe('POST /api/admin/parking/ftp/types/[id]/admin-pin', () => {
  it('is admin only', async () => {
    getServerSession.mockResolvedValue({ user: { role: 'MANAGER' } })
    expect((await POST(req({ generate: true }), { params: { id: 't1' } })).status).toBe(403)
  })

  it('404s for another venue', async () => {
    findFirst.mockResolvedValue(null)
    expect((await POST(req({ generate: true }), { params: { id: 't1' } })).status).toBe(404)
  })

  it('rejects a blank PIN instead of silently generating', async () => {
    const res = await POST(req(), { params: { id: 't1' } })
    expect(res.status).toBe(422)
    expect(await res.json()).toEqual({ error: 'ENTER A PIN OR PRESS GENERATE' })
    expect(generateAdminPin).not.toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('rejects a bad PIN', async () => {
    expect((await POST(req({ pin: '12' }), { params: { id: 't1' } })).status).toBe(422)
  })

  it('sets a supplied PIN as hash + encrypted copy and returns it once', async () => {
    const res = await POST(req({ pin: '1234' }), { params: { id: 't1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ pin: '1234', hint: '34' })
    expect(hashAdminPin).toHaveBeenCalledWith('1234')
    expect(encryptSecret).toHaveBeenCalledWith('1234')
    expect(update).toHaveBeenCalledWith({
      where: { id: 't1' },
      data: {
        adminPinHash: 'hashed',
        adminPinHint: '34',
        adminPinEncrypted: 'v1:encrypted',
      },
    })
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })

  it('generates a PIN only when asked', async () => {
    const res = await POST(req({ generate: true }), { params: { id: 't1' } })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ pin: '654321', hint: '21' })
    expect(generateAdminPin).toHaveBeenCalledWith(6)
    expect(encryptSecret).toHaveBeenCalledWith('654321')
  })
})
