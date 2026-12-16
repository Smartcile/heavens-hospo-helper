import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { WorkerKitchenClient } from '@/components/worker/WorkerKitchenClient'

type LineOverrides = Partial<{
  id: string
  orderRef: string
  name: string
  dietaryInfo: string | null
  qty: number
  kitchenStatus: string
  kitchenStatusAt: string | null
  byName: string | null
}>

function line(overrides: LineOverrides = {}) {
  return {
    id: 'l1',
    orderRef: 'W-1',
    name: 'FISH & CHIPS',
    dietaryInfo: null,
    qty: 1,
    kitchenStatus: 'PENDING',
    kitchenStatusAt: null,
    byName: null,
    ...overrides,
  }
}

function payload(tables: { tableNumber: string; items: ReturnType<typeof line>[] }[], unassigned: ReturnType<typeof line>[] = []) {
  return {
    tables,
    unassigned,
    itemTotals: [{ name: 'FISH & CHIPS', qty: 1, dietaryInfo: null }],
    counts: { pending: 0, cooking: 0, ready: 0, served: 0, outstanding: 0 },
    kitchenStatuses: ['PENDING', 'COOKING', 'READY', 'SERVED'],
  }
}

function ok(body: unknown): Response {
  return { ok: true, status: 200, json: async () => body } as unknown as Response
}

function fail(status = 500): Response {
  return { ok: false, status, json: async () => ({ error: 'NOPE' }) } as unknown as Response
}

function mockFetch(
  getBody: unknown,
  patch?: (url: string, body: { status: string }) => Promise<Response>,
) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    if ((init?.method ?? 'GET') === 'PATCH') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { status: string }
      return patch ? patch(url, body) : ok({ id: 'l1', kitchenStatus: body.status, kitchenStatusAt: new Date().toISOString(), byName: 'JANE DOE' })
    }
    return ok(getBody)
  })
}

describe('WorkerKitchenClient', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('shows the counts and a COOK / READY / SERVED control for every line', async () => {
    mockFetch(
      payload([
        { tableNumber: '1', items: [line({ id: 'l1', kitchenStatus: 'READY', qty: 2 })] },
        { tableNumber: '2', items: [line({ id: 'l2', name: 'STEAK', kitchenStatus: 'COOKING', qty: 3 })] },
      ]),
    )

    render(<WorkerKitchenClient />)

    expect(await screen.findByText(/OUTSTANDING 3 · READY 2 · SERVED 0/)).toBeDefined()
    expect(screen.getByText('PREP TOTALS')).toBeDefined()
    expect(screen.getAllByText('COOK')).toHaveLength(2)
    expect(screen.getAllByText('READY')).toHaveLength(2)
    expect(screen.getAllByText('SERVED')).toHaveLength(2)
  })

  it('posts the new status and highlights the segment while the write is in flight', async () => {
    const bodies: { status: string }[] = []
    let resolvePatch: (response: Response) => void = () => {}
    const pending = new Promise<Response>((resolve) => {
      resolvePatch = resolve
    })
    mockFetch(payload([{ tableNumber: '1', items: [line()] }]), (_url, body) => {
      bodies.push(body)
      return pending
    })

    render(<WorkerKitchenClient />)

    const control = await screen.findByRole('group', { name: 'STATUS FISH & CHIPS' })
    const cook = within(control).getByText('COOK')
    fireEvent.click(cook)

    expect(cook.getAttribute('aria-pressed')).toBe('true')
    expect(bodies).toEqual([{ status: 'COOKING' }])

    resolvePatch(ok({ id: 'l1', kitchenStatus: 'COOKING', kitchenStatusAt: new Date().toISOString(), byName: 'JANE DOE' }))
    expect(await screen.findByText('BY JANE DOE')).toBeDefined()
  })

  it('rolls back to the server status and reports a failed write', async () => {
    mockFetch(
      payload([
        {
          tableNumber: '1',
          items: [line({ kitchenStatus: 'READY', kitchenStatusAt: new Date(Date.now() - 60_000).toISOString() })],
        },
      ]),
      async () => fail(),
    )

    render(<WorkerKitchenClient />)

    const control = await screen.findByRole('group', { name: 'STATUS FISH & CHIPS' })
    fireEvent.click(within(control).getByText('SERVED'))

    expect(await screen.findByText(/COULD NOT UPDATE/)).toBeDefined()
    expect(within(control).getByText('SERVED').getAttribute('aria-pressed')).toBe('false')
    expect(within(control).getByText('READY').getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps a served line on the pass', async () => {
    mockFetch(payload([{ tableNumber: '1', items: [line({ kitchenStatus: 'SERVED', byName: 'JANE DOE' })] }]))

    render(<WorkerKitchenClient />)

    const control = await screen.findByRole('group', { name: 'STATUS FISH & CHIPS' })
    expect(within(control).getByText('SERVED').getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByText('BY JANE DOE')).toBeDefined()
  })

  it('only flags a line as waiting once it is past the threshold', async () => {
    mockFetch(
      payload([
        {
          tableNumber: '1',
          items: [
            line({ id: 'l1', kitchenStatus: 'READY', kitchenStatusAt: new Date(Date.now() - 7 * 60_000).toISOString() }),
            line({ id: 'l2', name: 'STEAK', kitchenStatus: 'READY', kitchenStatusAt: new Date(Date.now() - 2 * 60_000).toISOString() }),
          ],
        },
      ]),
    )

    render(<WorkerKitchenClient />)

    expect(await screen.findByText('WAITING 7M')).toBeDefined()
    expect(screen.queryByText('WAITING 2M')).toBeNull()
  })

  it('applies one status to the same line on every table card', async () => {
    const shared = line({ id: 'l1' })
    mockFetch(payload([
      { tableNumber: '1', items: [shared] },
      { tableNumber: '2', items: [shared] },
    ]))

    render(<WorkerKitchenClient />)

    const groups = await screen.findAllByRole('group', { name: 'STATUS FISH & CHIPS' })
    expect(groups).toHaveLength(2)
    fireEvent.click(within(groups[0]).getByText('READY'))

    await waitFor(() => {
      expect(within(groups[0]).getByText('READY').getAttribute('aria-pressed')).toBe('true')
      expect(within(groups[1]).getByText('READY').getAttribute('aria-pressed')).toBe('true')
    })
  })

  it('ignores a stale poll for a line with a write in flight', async () => {
    let resolvePatch: (response: Response) => void = () => {}
    const pending = new Promise<Response>((resolve) => {
      resolvePatch = resolve
    })
    const fetchMock = mockFetch(payload([{ tableNumber: '1', items: [line()] }]), () => pending)

    render(<WorkerKitchenClient />)

    const control = await screen.findByRole('group', { name: 'STATUS FISH & CHIPS' })
    fireEvent.click(within(control).getByText('COOK'))
    expect(within(control).getByText('COOK').getAttribute('aria-pressed')).toBe('true')

    const getsBefore = fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === 'GET').length
    // A focus refresh returns the old PENDING payload while the PATCH is open.
    fireEvent.focus(window)
    await waitFor(() => {
      const getsAfter = fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === 'GET').length
      expect(getsAfter).toBeGreaterThan(getsBefore)
    })
    expect(within(control).getByText('COOK').getAttribute('aria-pressed')).toBe('true')

    resolvePatch(ok({ id: 'l1', kitchenStatus: 'COOKING', kitchenStatusAt: new Date().toISOString(), byName: 'JANE DOE' }))
    expect(await screen.findByText('BY JANE DOE')).toBeDefined()
  })

  it('shows the empty state on a day with no orders', async () => {
    mockFetch(payload([]))

    render(<WorkerKitchenClient />)

    expect(await screen.findByText('NO ORDERS FOR TODAY')).toBeDefined()
  })
})
