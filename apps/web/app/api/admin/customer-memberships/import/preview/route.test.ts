import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { getServerSession, guardAccess, resolveScopedVenueId, loadExistingForGroup } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  resolveScopedVenueId: vi.fn(),
  loadExistingForGroup: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; }, resolveScopedVenueId }))
vi.mock('@/lib/customer-memberships.server', () => ({ loadExistingForGroup }))

import { POST } from './route'

function requestWithForm(form: FormData): NextRequest {
  return {
    formData: async () => form,
    nextUrl: new URL('http://localhost/api/admin/customer-memberships/import/preview'),
  } as unknown as NextRequest
}

beforeEach(() => {
  vi.clearAllMocks()
  getServerSession.mockResolvedValue({ user: { id: 'u1', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] } })
  guardAccess.mockResolvedValue(null)
  resolveScopedVenueId.mockReturnValue({ venueId: 'v1' })
  loadExistingForGroup.mockResolvedValue({ existing: {}, previousPrimaryName: {} })
})

describe('POST /api/admin/customer-memberships/import/preview', () => {
  it('parses the uploaded CSV without writing anything', async () => {
    const form = new FormData()
    form.append('venueId', 'v1')
    form.append('groupId', 'g1')
    form.append(
      'file',
      new File(
        ['First Name,Last Name,Membership Number ,Member Status\nALICE,SMITH,101,Current\nBOB,JONES,102,Resigned'],
        'members.csv',
        { type: 'text/csv' },
      ),
    )
    const res = await POST(requestWithForm(form))
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body.preview.rows).toHaveLength(2)
    expect(body.preview.rows[0].firstName).toBe('Alice')
    expect(body.preview.rows[1].isActive).toBe(false)
    expect(loadExistingForGroup).toHaveBeenCalledWith('v1', 'g1')
  })

  it('rejects a request without a file', async () => {
    const form = new FormData()
    form.append('venueId', 'v1')
    form.append('groupId', 'g1')
    const res = await POST(requestWithForm(form))
    expect(res.status).toBe(400)
  })
})
