import { describe, it, expect, vi, beforeEach } from 'vitest'

const mocks = vi.hoisted(() => ({ redirect: vi.fn() }))

vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    mocks.redirect(url)
    throw new Error(`NEXT_REDIRECT:${url}`)
  },
}))

import UomsPage from './page'

describe('UomsPage redirect', () => {
  beforeEach(() => {
    mocks.redirect.mockReset()
  })

  it('redirects /admin/uoms to Ops → Inventory & Stocktake → UNITS OF MEASURE keeping extra params', () => {
    expect(() =>
      UomsPage({ searchParams: { venueId: 'v1', date: '2026-01-01' } }),
    ).toThrow('NEXT_REDIRECT:/admin/ops?tab=inventory&sub=uoms&venueId=v1&date=2026-01-01')
    expect(mocks.redirect).toHaveBeenCalledWith(
      '/admin/ops?tab=inventory&sub=uoms&venueId=v1&date=2026-01-01',
    )
  })
})
