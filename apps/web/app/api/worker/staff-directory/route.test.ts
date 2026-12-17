import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  requireWorkerKey: vi.fn(),
  staffDirectoryForVenue: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-route-guard', () => ({ requireWorkerKey: mocks.requireWorkerKey }))
vi.mock('@/lib/staff-directory.server', () => ({
  staffDirectoryForVenue: mocks.staffDirectoryForVenue,
}))

import { GET } from './route'

const payload = {
  venueId: 'v1',
  venueName: 'MAIN',
  count: 1,
  staff: [],
  positions: [],
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue({ staffId: 'm1', venueId: 'v1', role: 'MANAGER', firstName: 'M' })
  mocks.requireWorkerKey.mockResolvedValue(null)
  mocks.staffDirectoryForVenue.mockResolvedValue(payload)
})

describe('GET /api/worker/staff-directory', () => {
  it('requires a worker session (401)', async () => {
    mocks.getWorkerSession.mockResolvedValue(null)
    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    )
    const res = await GET()
    expect(res.status).toBe(401)
    expect(mocks.requireWorkerKey).toHaveBeenCalledWith(null, 'worker.team.view')
  })

  it('returns the guard response when the key is missing (403)', async () => {
    mocks.requireWorkerKey.mockResolvedValue(
      NextResponse.json({ error: 'ACCESS DENIED', requiredKey: 'worker.team.view' }, { status: 403 }),
    )
    const res = await GET()
    expect(res.status).toBe(403)
    expect(mocks.staffDirectoryForVenue).not.toHaveBeenCalled()
  })

  it('never grants the directory to floor STAFF even when the guard allows', async () => {
    mocks.getWorkerSession.mockResolvedValue({ staffId: 's1', venueId: 'v1', role: 'STAFF', firstName: 'S' })
    const res = await GET()
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: 'ACCESS DENIED' })
    expect(mocks.staffDirectoryForVenue).not.toHaveBeenCalled()
  })

  it('returns the session-venue directory with no-store', async () => {
    const res = await GET()
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual(payload)
    expect(mocks.staffDirectoryForVenue).toHaveBeenCalledWith('v1')
  })

  it('404s when the venue is missing', async () => {
    mocks.staffDirectoryForVenue.mockResolvedValue(null)
    const res = await GET()
    expect(res.status).toBe(404)
  })
})
