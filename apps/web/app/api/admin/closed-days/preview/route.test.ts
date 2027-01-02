import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, staffHasPermission, previewClosureImpact } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  staffHasPermission: vi.fn(),
  previewClosureImpact: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ staffHasPermission }))
vi.mock('@/lib/closed-days.server', () => ({ previewClosureImpact }))

import { GET } from './route'

const PREVIEW = {
  closure: null,
  impact: {
    date: '2026-12-25',
    tasksDue: 2,
    shifts: 3,
    publishedShifts: 2,
    openShifts: 1,
    budgetDay: { exists: true, revenue: 2500, pinnedAmount: null, year: 2026, month: 12 },
  },
}

function getReq(query: string) {
  return new NextRequest(`http://localhost/api/admin/closed-days/preview${query}`)
}

let allowed: Set<string>

beforeEach(() => {
  vi.clearAllMocks()
  allowed = new Set(['calendar.calendar.view', 'team.roster.view', 'performance.budget.view'])
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
  })
  staffHasPermission.mockImplementation(async (_id: string, _venue: string, key: string) => allowed.has(key))
  previewClosureImpact.mockResolvedValue(PREVIEW)
})

describe('GET /api/admin/closed-days/preview', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(getReq('?venueId=v1&date=2026-12-25'))).status).toBe(401)
  })

  it('returns the closure + impact preview', async () => {
    const res = await GET(getReq('?venueId=v1&date=2026-12-25'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(PREVIEW)
    expect(previewClosureImpact).toHaveBeenCalledWith('v1', '2026-12-25')
  })

  it('allows any read grant and rejects no grant', async () => {
    allowed = new Set(['performance.budget.view'])
    expect((await GET(getReq('?venueId=v1&date=2026-12-25'))).status).toBe(200)
    allowed = new Set()
    expect((await GET(getReq('?venueId=v1&date=2026-12-25'))).status).toBe(403)
  })

  it('403s a venue the session cannot access', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'm1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    expect((await GET(getReq('?venueId=v3&date=2026-12-25'))).status).toBe(403)
    expect(previewClosureImpact).not.toHaveBeenCalled()
  })

  it('400s a missing or invalid date', async () => {
    expect((await GET(getReq('?venueId=v1'))).status).toBe(400)
    expect((await GET(getReq('?venueId=v1&date=2026-02-30'))).status).toBe(400)
    expect(previewClosureImpact).not.toHaveBeenCalled()
  })
})
