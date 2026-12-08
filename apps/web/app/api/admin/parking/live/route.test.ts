import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, loadParkingLiveBoard } = vi.hoisted(
  () => ({
    getServerSession: vi.fn(),
    guardAccess: vi.fn(),
    resolveScopedVenueId: vi.fn(),
    loadParkingLiveBoard: vi.fn(),
  }),
)

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({ guardAccess }))
vi.mock('@/lib/venue-scope', () => ({ resolveScopedVenueId }))
vi.mock('@/lib/parking-live.server', () => ({ loadParkingLiveBoard }))

import { GET } from './route'

const SESSION = { user: { id: 'u1', role: 'ADMIN', venueId: 'v1' } }

const BOARD = {
  generatedAt: '2026-11-29T10:00:00.000Z',
  timezone: 'Pacific/Auckland',
  types: [],
  totals: {
    types: 0,
    parked: 0,
    starting: 0,
    capacity: null,
    remaining: null,
    fullTypes: 0,
    softHitsToday: 0,
    hardHitsToday: 0,
  },
}

function get() {
  return new NextRequest('http://localhost/api/admin/parking/live')
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue(SESSION)
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  loadParkingLiveBoard.mockResolvedValue(BOARD)
})

describe('GET /api/admin/parking/live', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(get())).status).toBe(401)
    expect(loadParkingLiveBoard).not.toHaveBeenCalled()
  })

  it('guards the parking view permission', async () => {
    guardAccess.mockResolvedValue(new Response(null, { status: 403 }))
    expect((await GET(get())).status).toBe(403)
    expect(loadParkingLiveBoard).not.toHaveBeenCalled()
  })

  it('rejects a venue the session cannot access', async () => {
    resolveScopedVenueId.mockReturnValue({ error: 'Forbidden' })
    expect((await GET(get())).status).toBe(403)
    expect(loadParkingLiveBoard).not.toHaveBeenCalled()
  })

  it('loads the scoped venue and answers no-store', async () => {
    const res = await GET(get())

    expect(res.status).toBe(200)
    expect(loadParkingLiveBoard).toHaveBeenCalledWith({ venueId: 'v1' })
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual(BOARD)
  })
})
