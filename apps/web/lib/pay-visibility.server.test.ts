import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  staffHasPermission: vi.fn(),
}))

vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  staffHasPermission: mocks.staffHasPermission,
}))

import { canViewHiddenPay, hasHiddenPayGrant } from './pay-visibility.server'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.staffHasPermission.mockResolvedValue(false)
})

describe('hidden pay grant helper (#453/#631)', () => {
  it('checks the team.payroll.viewhidden key on the live Access Role at the venue', async () => {
    mocks.staffHasPermission.mockResolvedValue(true)
    await expect(hasHiddenPayGrant('m1', 'v1')).resolves.toBe(true)
    expect(mocks.staffHasPermission).toHaveBeenCalledWith('m1', 'v1', 'team.payroll.viewhidden')
  })

  it('returns false without the key and fails closed without a venue', async () => {
    await expect(hasHiddenPayGrant('m1', 'v1')).resolves.toBe(false)
    expect(mocks.staffHasPermission).toHaveBeenCalledTimes(1)
    await expect(hasHiddenPayGrant('m1', null)).resolves.toBe(false)
    expect(mocks.staffHasPermission).toHaveBeenCalledTimes(1)
  })
})

describe('canViewHiddenPay', () => {
  const session = { user: { id: 'm1', venueId: 'v1', availableVenueIds: ['v1'] } }

  it('requires the key — no role-label bypass', async () => {
    await expect(canViewHiddenPay(session as never, 'v1')).resolves.toBe(false)
    mocks.staffHasPermission.mockResolvedValue(true)
    await expect(canViewHiddenPay(session as never, 'v1')).resolves.toBe(true)
  })

  it('fails closed for a missing session or venue', async () => {
    mocks.staffHasPermission.mockResolvedValue(true)
    await expect(canViewHiddenPay(null, 'v1')).resolves.toBe(false)
    await expect(canViewHiddenPay(session as never, null)).resolves.toBe(false)
  })
})
