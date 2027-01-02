import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({
  redirect: vi.fn(),
  getServerSession: vi.fn(),
  sessionGrantedAreas: vi.fn(),
  canManageFtp: vi.fn(),
  canManageVenueSharing: vi.fn(),
  uiAccessRole: vi.fn(() => 'ADMIN'),
}))

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    mocks.redirect(url)
    throw new Error(`NEXT_REDIRECT:${url}`)
  },
}))
vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('next/headers', () => ({
  cookies: () => ({ get: () => ({ value: 'v2' }) }),
}))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionGrantedAreas: mocks.sessionGrantedAreas,
  canManageFtp: mocks.canManageFtp,
  canManageVenueSharing: mocks.canManageVenueSharing,
}))
vi.mock('@/lib/access-tier.server', () => ({ uiAccessRole: mocks.uiAccessRole }))
vi.mock('@/components/admin/SettingsClient', () => ({ SettingsClient: () => null }))

import SettingsPage from './page'

describe('SettingsPage legacy tab redirects', () => {
  beforeEach(() => {
    mocks.redirect.mockReset()
    mocks.getServerSession.mockResolvedValue({
      user: {
        id: 'a1',
        role: 'ADMIN',
        venueId: 'home',
        defaultVenueId: null,
        availableVenueIds: ['home', 'v2'],
        venueIsDemo: false,
      },
    })
    mocks.sessionGrantedAreas.mockResolvedValue(['ops'])
    mocks.canManageFtp.mockResolvedValue(true)
    mocks.canManageVenueSharing.mockResolvedValue(true)
  })

  it('redirects ?tab=suppliers to Ops inventory SUPPLIERS before reading the session', async () => {
    await expect(
      SettingsPage({ searchParams: { tab: 'suppliers', venueId: 'v2', guide: 'abc' } }),
    ).rejects.toThrow('NEXT_REDIRECT:/admin/ops?tab=inventory&sub=suppliers&venueId=v2&guide=abc')
    expect(mocks.redirect).toHaveBeenCalledWith(
      '/admin/ops?tab=inventory&sub=suppliers&venueId=v2&guide=abc',
    )
    expect(mocks.getServerSession).not.toHaveBeenCalled()
  })

  it('redirects ?tab=uoms to Ops inventory UNITS OF MEASURE before reading the session', async () => {
    await expect(
      SettingsPage({ searchParams: { tab: 'uoms', venueId: 'v2', guide: 'abc' } }),
    ).rejects.toThrow('NEXT_REDIRECT:/admin/ops?tab=inventory&sub=uoms&venueId=v2&guide=abc')
    expect(mocks.redirect).toHaveBeenCalledWith(
      '/admin/ops?tab=inventory&sub=uoms&venueId=v2&guide=abc',
    )
    expect(mocks.getServerSession).not.toHaveBeenCalled()
  })

  it('ignores an array ?tab= value (strict string compare)', async () => {
    await SettingsPage({ searchParams: { tab: ['suppliers', 'uoms'] } })
    expect(mocks.redirect).not.toHaveBeenCalled()
    expect(mocks.getServerSession).toHaveBeenCalled()
  })
})
