import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  getWorkerSession: vi.fn(),
  workerPageAllowed: vi.fn(),
}))

vi.mock('@/lib/worker-session', () => ({ getWorkerSession: mocks.getWorkerSession }))
vi.mock('@/lib/worker-access.server', () => ({ workerPageAllowed: mocks.workerPageAllowed }))
vi.mock('@/components/worker/WorkerInventoryClient', () => ({
  WorkerInventoryClient: () => <div>INVENTORY CLIENT</div>,
}))

import InventoryPage from './page'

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

describe('worker inventory page gate (#703)', () => {
  it('renders ACCESS DENIED when the worker profile excludes worker.inventory.view', async () => {
    mocks.workerPageAllowed.mockResolvedValueOnce(false)
    const element = await InventoryPage()
    render(element)
    expect(screen.getByText('INVENTORY')).toBeTruthy()
    expect(screen.getByText(/ACCESS DENIED/)).toBeTruthy()
    expect(screen.queryByText('INVENTORY CLIENT')).toBeNull()
  })

  it('renders the page when allowed', async () => {
    const element = await InventoryPage()
    render(element)
    expect(screen.getByText('INVENTORY CLIENT')).toBeTruthy()
    expect(mocks.workerPageAllowed).toHaveBeenCalledWith(
      expect.objectContaining({ staffId: 's1' }),
      'worker.inventory.view',
    )
  })
})
