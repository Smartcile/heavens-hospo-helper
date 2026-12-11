import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }))

import { MenusClient } from './MenusClient'

function json(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

describe('MenusClient — ALL VENUES', () => {
  afterEach(() => vi.restoreAllMocks())

  it('disables IMPORT MENU and + NEW MENU without an active venue', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.startsWith('/api/admin/menus/options')) return json({ products: [], inventory: [] })
      return json([])
    })

    render(<MenusClient role="ADMIN" sessionVenueId="home" defaultVenueId="" />)

    const importButton = await screen.findByRole('button', { name: '⬆ IMPORT MENU' })
    expect((importButton as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: '+ NEW MENU' }) as HTMLButtonElement).disabled).toBe(true)
  })
})
