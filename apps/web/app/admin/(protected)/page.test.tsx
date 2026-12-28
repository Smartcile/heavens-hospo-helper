import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  canAccessAtVenue: vi.fn(),
  cookieValue: undefined as string | undefined,
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('next/headers', () => ({
  cookies: () => ({
    get: () => (mocks.cookieValue === undefined ? undefined : { value: mocks.cookieValue }),
  }),
}))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), canAccessAtVenue: mocks.canAccessAtVenue }))
vi.mock('@/components/admin/DashboardClient', () => ({
  DashboardClient: (props: { role: string; unavailableWidgetIds?: string[] }) => (
    <div
      data-testid="dashboard"
      data-role={props.role}
      data-unavailable={(props.unavailableWidgetIds ?? []).join(',')}
    />
  ),
}))

import AdminDashboardPage from './page'

describe('AdminDashboardPage widget gating', () => {
  beforeEach(() => {
    mocks.getServerSession.mockResolvedValue({
      user: { id: 'a1', role: 'ADMIN', systemAccess: true, venueId: 'home', availableVenueIds: ['home', 'v2'] },
    })
    mocks.canAccessAtVenue.mockResolvedValue(true)
    mocks.cookieValue = 'v2'
  })

  it('hides nothing when ops.inventory.view is granted at the active venue', async () => {
    render(await AdminDashboardPage())
    const node = document.querySelector('[data-testid="dashboard"]')
    expect(node?.getAttribute('data-role')).toBe('ADMIN')
    expect(node?.getAttribute('data-unavailable')).toBe('')
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), 'v2', 'ops.inventory.view')
  })

  it('hides SWIFTPOS_SALES, SALES_PACE and COVERS without ops.inventory.view', async () => {
    mocks.canAccessAtVenue.mockResolvedValue(false)
    render(await AdminDashboardPage())
    expect(
      document.querySelector('[data-testid="dashboard"]')?.getAttribute('data-unavailable')
    ).toBe('SWIFTPOS_SALES,SALES_PACE,COVERS')
  })

  it('under ADMIN ALL VENUES passes a null venue for the grant check', async () => {
    mocks.cookieValue = 'all'
    render(await AdminDashboardPage())
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), null, 'ops.inventory.view')
    expect(
      document.querySelector('[data-testid="dashboard"]')?.getAttribute('data-unavailable')
    ).toBe('')
  })
})
