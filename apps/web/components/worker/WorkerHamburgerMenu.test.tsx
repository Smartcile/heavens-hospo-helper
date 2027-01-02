import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const pushMock = vi.fn()
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock }),
}))

import { WorkerHamburgerMenu } from './WorkerHamburgerMenu'

function json(data: unknown): Response {
  return { ok: true, status: 200, json: async () => data } as unknown as Response
}

function mockApi(allowedKeys: string[]) {
  vi.spyOn(global, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === '/api/worker/notices') return json({ unackedRequired: 0 })
    if (url === '/api/worker/giftcards/access') return json({ allowed: false })
    if (url === '/api/worker/access') return json({ allowedKeys })
    return json({})
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  pushMock.mockClear()
})

describe('WorkerHamburgerMenu inventory entry (#703)', () => {
  it('shows INVENTORY and opens /w/inventory when the worker holds worker.inventory.view', async () => {
    mockApi(['worker.tasks.view', 'worker.inventory.view'])
    render(<WorkerHamburgerMenu firstName="ALEX" />)

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    await waitFor(() => expect(screen.getByText('INVENTORY')).toBeTruthy())
    expect(screen.getByText('SCAN & LOOK UP PRODUCTS')).toBeTruthy()
    expect(global.fetch).toHaveBeenCalledWith('/api/worker/access')

    fireEvent.click(screen.getByText('INVENTORY'))
    expect(pushMock).toHaveBeenCalledWith('/w/inventory')
  })

  it('hides INVENTORY when the access map does not include worker.inventory.view', async () => {
    mockApi(['worker.tasks.view', 'worker.notices.view'])
    render(<WorkerHamburgerMenu firstName="ALEX" />)

    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    await waitFor(() => expect(screen.getByText('DASHBOARD')).toBeTruthy())
    // Let the access fetch resolve before checking absence.
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/worker/access'))
    expect(screen.queryByText('INVENTORY')).toBeNull()
  })
})
