import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  workerPageAllowed: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({ workerPageAllowed: mocks.workerPageAllowed }))
vi.mock('@/components/worker/WorkerKitchenClient', () => ({
  WorkerKitchenClient: () => <div>KITCHEN CLIENT</div>,
}))

import KitchenPage from './page'

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getWorkerSession.mockResolvedValue({
    staffId: 's1',
    venueId: 'v1',
    departmentId: null,
    firstName: 'ALEX',
    role: 'STAFF',
    expiresAt: 0,
  })
  mocks.workerPageAllowed.mockResolvedValue(true)
})

describe('worker page gate (#450)', () => {
  it('renders ACCESS DENIED when the worker profile excludes the page', async () => {
    mocks.workerPageAllowed.mockResolvedValueOnce(false)
    const element = await KitchenPage()
    render(element)
    expect(screen.getByText('KITCHEN')).toBeTruthy()
    expect(screen.getByText(/ACCESS DENIED/)).toBeTruthy()
    expect(screen.queryByText('KITCHEN CLIENT')).toBeNull()
  })

  it('renders the page when allowed', async () => {
    const element = await KitchenPage()
    render(element)
    expect(screen.getByText('KITCHEN CLIENT')).toBeTruthy()
    expect(mocks.workerPageAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 's1' }),
      'worker.kitchen.view',
    )
  })
})
