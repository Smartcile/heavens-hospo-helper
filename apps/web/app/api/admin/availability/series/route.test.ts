import { mockFullStaffAccess } from '@/test-helpers/access'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { existsSync } from 'fs'
import { join } from 'path'

const { db, getServerSession } = vi.hoisted(() => ({
  db: {
    staff: { findFirst: vi.fn(), findUnique: vi.fn() },
    staffAvailability: { findMany: vi.fn(), findFirst: vi.fn() },
  },
  getServerSession: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: db }))

import { GET } from './route'

function makeReq(url: string): NextRequest {
  return {
    nextUrl: new URL(url),
    cookies: { get: () => undefined },
  } as unknown as NextRequest
}

const getUrl = 'http://localhost/api/admin/availability/series?staffId=st1&seriesId=s1&venueId=v1'

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v3'] },
  })
  db.staff.findFirst.mockResolvedValue({ id: 'st1' })
  db.staff.findUnique.mockResolvedValue(mockFullStaffAccess())
  db.staffAvailability.findMany.mockResolvedValue([])
})

describe('GET /api/admin/availability/series', () => {
  it('lists every series date with its lock state', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { date: new Date('2026-10-01T00:00:00Z'), lockedAt: new Date('2026-10-02T01:00:00Z'), lockedReason: 'CONFIRMED' },
      { date: new Date('2026-10-08T00:00:00Z'), lockedAt: null, lockedReason: null },
    ])

    const res = await GET(makeReq(getUrl))
    const json = await res.json()

    expect(res.status).toBe(200)
    expect(json).toMatchObject({ staffId: 'st1', seriesId: 's1', total: 2, lockedCount: 1 })
    expect(json.dates).toEqual([
      { date: '2026-10-01', locked: true, lockedAt: '2026-10-02T01:00:00.000Z', lockedReason: 'CONFIRMED' },
      { date: '2026-10-08', locked: false, lockedAt: null, lockedReason: null },
    ])
  })

  it('locks a manager to their own venue regardless of the query', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
    })
    db.staffAvailability.findMany.mockResolvedValueOnce([
      { date: new Date('2026-10-01T00:00:00Z'), lockedAt: null, lockedReason: null },
    ])

    const res = await GET(makeReq('http://localhost/api/admin/availability/series?staffId=st1&seriesId=s1&venueId=v2'))
    expect(res.status).toBe(200)
    expect(db.staff.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'st1', venueId: 'v1', deletedAt: null } }),
    )
  })

  it('returns 400 without a series id', async () => {
    const res = await GET(makeReq('http://localhost/api/admin/availability/series?staffId=st1'))
    expect(res.status).toBe(400)
  })

  it('returns 404 when the staff member is not in the venue', async () => {
    db.staff.findFirst.mockResolvedValueOnce(null)
    const res = await GET(makeReq(getUrl))
    expect(res.status).toBe(404)
  })

  it('returns 404 when the series has no rows', async () => {
    db.staffAvailability.findMany.mockResolvedValueOnce([])
    const res = await GET(makeReq(getUrl))
    expect(res.status).toBe(404)
  })

  it('rejects an ADMIN_ONLY target with a 400 (#421)', async () => {
    db.staff.findFirst.mockResolvedValueOnce({ id: 'st1', workProfile: 'ADMIN_ONLY' })
    const res = await GET(makeReq(getUrl))
    expect(res.status).toBe(400)
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()
  })

  it('forbids an ADMIN from a venue they cannot access', async () => {
    const res = await GET(makeReq(
      'http://localhost/api/admin/availability/series?staffId=st1&seriesId=s1&venueId=v2',
    ))
    expect(res.status).toBe(403)
    expect(db.staffAvailability.findMany).not.toHaveBeenCalled()
  })

  it('has no series-wide unlock route left (#264 PR 2)', () => {
    expect(existsSync(join(process.cwd(), 'app/api/admin/availability/unlock-series'))).toBe(false)
  })
})
