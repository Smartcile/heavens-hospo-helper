import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  requireWorkerKey: vi.fn(),
  staffSummaryForVenue: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: mocks.requireWorkerKey }))
vi.mock('@/lib/staff-directory.server', () => ({
  staffSummaryForVenue: mocks.staffSummaryForVenue,
}))

import { GET } from './route'

const summary = {
  venueId: 'v1',
  venueName: 'MAIN',
  today: '2026-12-18',
  generatedAt: '2026-12-18T00:00:00.000Z',
  person: { id: 's1', firstName: 'JANE', lastName: 'SMITH', name: 'JANE SMITH', role: 'STAFF' },
  boxes: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue({ staffId: 'm1', venueId: 'v1', role: 'MANAGER', firstName: 'M' })
  mocks.requireWorkerKey.mockResolvedValue(null)
  mocks.staffSummaryForVenue.mockResolvedValue(summary)
})

describe('GET /api/worker/staff-directory/[id]', () => {
  it('401s without a session', async () => {
    mocks.getWorkerSession.mockResolvedValue(null)
    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    )
    const res = await GET(new Request('http://x'), { params: { id: 's1' } })
    expect(res.status).toBe(401)
  })

  it('403s when the key is excluded by the profile', async () => {
    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'ACCESS DENIED', requiredKey: 'worker.team.view' }, { status: 403 }),
    )
    const res = await GET(new Request('http://x'), { params: { id: 's1' } })
    expect(res.status).toBe(403)
    expect(mocks.staffSummaryForVenue).not.toHaveBeenCalled()
  })

  it('lets the key guard decide; the legacy role string is ignored', async () => {
    mocks.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF', firstName: 'S' })
    const res = await GET(new Request('http://x'), { params: { id: 's2' } })
    expect(res.status).toBe(200)
    expect(mocks.staffSummaryForVenue).toHaveBeenCalledWith('v1', 's2', { staffId: 's1' })
  })

  it('404s for a cross-venue / unknown person', async () => {
    mocks.staffSummaryForVenue.mockResolvedValue(null)
    const res = await GET(new Request('http://x'), { params: { id: 'other' } })
    expect(res.status).toBe(404)
    expect(res.headers.get('cache-control')).toBe('no-store')
  })

  it('returns the summary for the session venue with no-store', async () => {
    const res = await GET(new Request('http://x'), { params: { id: 's1' } })
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual(summary)
    expect(mocks.staffSummaryForVenue).toHaveBeenCalledWith('v1', 's1', {
      staffId: 'm1',
    })
  })
})
