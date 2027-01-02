import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({ redirect: vi.fn() }))

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    mocks.redirect(url)
    throw new Error(`NEXT_REDIRECT:${url}`)
  },
}))

import SuppliersPage from './page'

describe('SuppliersPage redirect', () => {
  beforeEach(() => {
    mocks.redirect.mockReset()
  })

  it('redirects /admin/suppliers to Ops → Inventory & Stocktake → SUPPLIERS keeping extra params', () => {
    expect(() =>
      SuppliersPage({ searchParams: { venueId: 'v1', date: '2026-01-01' } }),
    ).toThrow('NEXT_REDIRECT:/admin/ops?tab=inventory&sub=suppliers&venueId=v1&date=2026-01-01')
    expect(mocks.redirect).toHaveBeenCalledWith(
      '/admin/ops?tab=inventory&sub=suppliers&venueId=v1&date=2026-01-01',
    )
  })
})
