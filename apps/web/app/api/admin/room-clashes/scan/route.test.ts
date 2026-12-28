import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, scanRoomClashes, listRoomClashes } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  scanRoomClashes: vi.fn(),
  listRoomClashes: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/room-clashes.server', () => ({ scanRoomClashes, listRoomClashes }))
vi.mock('@/lib/permissions', () => ({ staffHasPermission: vi.fn(async () => true) }))

import { POST } from './route'
import { staffHasPermission } from '@/lib/permissions'

const WIDGET = { count: 1, unacknowledged: 0, truncated: false, items: [] }

function request(query = ''): NextRequest {
  return new NextRequest(`http://localhost/api/admin/room-clashes/scan${query}`, {
    method: 'POST',
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(staffHasPermission).mockResolvedValue(true)
  getServerSession.mockResolvedValue({
    user: { id: 'u1', role: 'MANAGER', venueId: 'v1', availableVenueIds: ['v1'] },
  })
  scanRoomClashes.mockResolvedValue({ open: 1, created: 1, resolved: 0 })
  listRoomClashes.mockResolvedValue(WIDGET)
})

describe('POST /api/admin/room-clashes/scan', () => {
  it('requires a session', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await POST(request())).status).toBe(401)
  })

  it('rescans the manager venue with both kinds and returns the widget', async () => {
    const res = await POST(request('?venueId=v2'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(WIDGET)
    expect(scanRoomClashes).toHaveBeenCalledWith('v1', {
      reliableKinds: ['SESSION', 'BLOCKOUT'],
    })
    expect(listRoomClashes).toHaveBeenCalledWith('v1', { accessibleVenueIds: ['v1'] })
  })

  it('lets an admin rescan an inaccessible venue? no — 403', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    expect((await POST(request('?venueId=v9'))).status).toBe(403)
    expect(scanRoomClashes).not.toHaveBeenCalled()

    vi.mocked(staffHasPermission).mockImplementation(async (_staffId, venueId) => venueId === 'v2')
    const ok = await POST(request('?venueId=v2'))
    expect(ok.status).toBe(200)
    expect(scanRoomClashes).toHaveBeenCalledWith('v2', {
      reliableKinds: ['SESSION', 'BLOCKOUT'],
    })
  })

  it('refuses a venue where the caller lacks both bookings and events view', async () => {
    getServerSession.mockResolvedValue({
      user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
    })
    vi.mocked(staffHasPermission).mockResolvedValue(false)
    const res = await POST(request('?venueId=v2'))
    expect(res.status).toBe(403)
    expect(scanRoomClashes).not.toHaveBeenCalled()
  })
})
