import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({ useWorkerImmersive: vi.fn() }))

vi.mock('@/components/worker/useWorkerImmersive', () => ({
  useWorkerImmersive: mocks.useWorkerImmersive,
}))

import { WorkerFoodSafetyClient } from '@/components/worker/WorkerFoodSafetyClient'

const GET_DATA = {
  records: [
    {
      id: 'r1',
      type: 'FRIDGE_TEMP',
      recordDate: '2026-12-14',
      recordTime: '08:00',
      title: 'FRIDGE / CHILLER TEMPERATURE CHECK',
      summary: 'FRIDGE 1 · 3°C',
      result: 'PASS',
      recordedByName: 'ALEX CHEN',
    },
  ],
  types: ['FRIDGE_TEMP', 'OPENING_CHECK'],
  today: '2026-12-15',
  options: {
    suppliers: [{ id: 's1', name: 'BIDFOOD' }],
    staff: [],
    menuItems: [],
    inventoryItems: [],
    methods: [],
  },
  temperaturePicker: { defaultC: 4.5, minC: 0, maxC: 10, stepC: 0.5 },
}

function json(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  } as unknown as Response
}

function installFetch(
  opts: {
    post?: { status?: number; body: unknown }
    getStatus?: number
    getBody?: unknown
  } = {},
) {
  let getCalls = 0
  const calls: { url: string; method: string; body: unknown }[] = []
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url === '/api/worker/food-safety/records' && method === 'POST') {
      calls.push({ url, method, body: JSON.parse(String(init?.body)) })
      const res = opts.post ?? { status: 201, body: { record: {} } }
      return json(res.body, res.status ?? 201)
    }
    if (url === '/api/worker/food-safety/records' && method === 'GET') {
      getCalls += 1
      calls.push({ url, method, body: null })
      if (opts.getStatus && opts.getStatus >= 400) {
        return json(opts.getBody ?? { error: 'LOAD FAILED' }, opts.getStatus)
      }
      return json(opts.getBody ?? GET_DATA)
    }
    return json({})
  })
  vi.spyOn(global, 'fetch').mockImplementation(fetchMock as unknown as typeof fetch)
  return { fetchMock, calls, getCalls: () => getCalls }
}

async function openFridgeForm() {
  fireEvent.click(screen.getByRole('button', { name: '+ LOG A CHECK' }))
  fireEvent.click(screen.getByRole('button', { name: 'FRIDGE / CHILLER TEMPERATURE CHECK' }))
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('WorkerFoodSafetyClient (#406)', () => {
  it('loads the records and lists only the allow-listed types', async () => {
    installFetch()
    render(<WorkerFoodSafetyClient />)

    expect(mocks.useWorkerImmersive).toHaveBeenCalledWith(false)
    await waitFor(() => expect(screen.getByText('FRIDGE 1 · 3°C')).toBeDefined())
    expect(screen.getByText('RECORDED BY ALEX CHEN')).toBeDefined()
    expect(screen.getByText('PASS')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '+ LOG A CHECK' }))
    expect(mocks.useWorkerImmersive).toHaveBeenLastCalledWith(true)

    expect(screen.getByRole('button', { name: 'FRIDGE / CHILLER TEMPERATURE CHECK' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'OPENING CHECK' })).toBeDefined()
    expect(screen.queryByText('INTERNAL AUDIT / VERIFICATION')).toBeNull()
    expect(screen.queryByText('COOKING CHECKS (POULTRY, MINCE, LIVER)')).toBeNull()
  })

  it('updates the live verdict as fields change and posts a clean payload without actor or venue fields', async () => {
    const { calls, getCalls } = installFetch({
      post: { status: 201, body: { record: { id: 'r3' } } },
    })
    render(<WorkerFoodSafetyClient />)
    await waitFor(() => expect(screen.getByText('FRIDGE 1 · 3°C')).toBeDefined())

    await openFridgeForm()
    expect((screen.getByLabelText('DATE') as HTMLInputElement).value).toBe('2026-12-15')

    fireEvent.change(screen.getByLabelText('FRIDGE / FREEZER'), { target: { value: 'FRIDGE 1' } })
    fireEvent.change(screen.getByLabelText('TYPE'), { target: { value: 'CHILLED' } })
    fireEvent.change(screen.getByLabelText('TEMPERATURE'), { target: { value: '3' } })

    const live = () => screen.getByText('LIVE VERDICT').parentElement as HTMLElement
    expect(live().textContent).toContain('PASS')
    expect(live().textContent).toContain('FRIDGE 1 · 3°C')

    fireEvent.change(screen.getByLabelText('TEMPERATURE'), { target: { value: '9' } })
    expect(live().textContent).toContain('FAIL')
    expect(live().textContent).toContain('FRIDGE 1 · 9°C')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHECK' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true))
    const post = calls.find((call) => call.method === 'POST')
    expect(post?.body).toEqual({
      type: 'FRIDGE_TEMP',
      recordDate: '2026-12-15',
      recordTime: null,
      notes: null,
      data: { fridgeName: 'FRIDGE 1', storageKind: 'CHILLED', temperatureC: 9 },
      methodId: null,
      supplierId: null,
      staffId: null,
      menuItemId: null,
      inventoryItemId: null,
    })
    const body = post?.body as Record<string, unknown>
    expect(body).not.toHaveProperty('venueId')
    expect(body).not.toHaveProperty('recordedById')
    expect(body).not.toHaveProperty('recordedByName')
    expect(body).not.toHaveProperty('isProof')

    await waitFor(() => expect(getCalls()).toBe(2))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'SAVE CHECK' })).toBeNull())
  })

  it('shows a server save error inline and keeps the form open', async () => {
    const { getCalls } = installFetch({
      post: { status: 422, body: { error: 'CHOOSE A RECORD DATE' } },
    })
    render(<WorkerFoodSafetyClient />)
    await waitFor(() => expect(screen.getByText('FRIDGE 1 · 3°C')).toBeDefined())

    await openFridgeForm()
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHECK' }))

    expect(await screen.findByText('CHOOSE A RECORD DATE')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'SAVE CHECK' })).toBeDefined()
    expect(getCalls()).toBe(1)
  })

  it('shows the server load error when the venue has not enabled the screen', async () => {
    installFetch({
      getStatus: 403,
      getBody: { error: 'FOOD SAFETY RECORDS ARE NOT ENABLED FOR THIS VENUE' },
    })
    render(<WorkerFoodSafetyClient />)

    expect(
      await screen.findByText('FOOD SAFETY RECORDS ARE NOT ENABLED FOR THIS VENUE'),
    ).toBeTruthy()
  })
})

describe('WorkerFoodSafetyClient — quick temperature picker (#498)', () => {
  const tempInput = () => screen.getByLabelText('TEMPERATURE') as HTMLInputElement
  const liveVerdict = () => screen.getByText('LIVE VERDICT').parentElement as HTMLElement

  async function renderAndOpenFridge(opts: Parameters<typeof installFetch>[0] = {}) {
    const tools = installFetch(opts)
    render(<WorkerFoodSafetyClient />)
    await waitFor(() => expect(screen.getByText('FRIDGE 1 · 3°C')).toBeDefined())
    await openFridgeForm()
    return tools
  }

  it('seeds a new FRIDGE_TEMP with the 4.5 default so SAVE is one tap', async () => {
    const { calls } = await renderAndOpenFridge()

    expect(tempInput().value).toBe('4.5')
    expect(screen.getByRole('button', { name: '4.5' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '0' })).toBeDefined()
    expect(screen.getByRole('button', { name: '9.5' })).toBeDefined()
    expect(screen.getByRole('button', { name: '10' })).toBeDefined()
    expect(liveVerdict().textContent).toContain('PASS')

    fireEvent.change(screen.getByLabelText('FRIDGE / FREEZER'), { target: { value: 'FRIDGE 1' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHECK' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true))
    const post = calls.find((call) => call.method === 'POST')
    expect(post?.body).toEqual({
      type: 'FRIDGE_TEMP',
      recordDate: '2026-12-15',
      recordTime: null,
      notes: null,
      data: { fridgeName: 'FRIDGE 1', temperatureC: 4.5 },
      methodId: null,
      supplierId: null,
      staffId: null,
      menuItemId: null,
      inventoryItemId: null,
    })
  })

  it('tapping a chip updates the numeric input and live verdict; typing an off-step value still saves', async () => {
    const { calls } = await renderAndOpenFridge()
    fireEvent.change(screen.getByLabelText('FRIDGE / FREEZER'), { target: { value: 'FRIDGE 1' } })

    fireEvent.click(screen.getByRole('button', { name: '7.5' }))
    expect(tempInput().value).toBe('7.5')
    expect(screen.getByRole('button', { name: '7.5' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '4.5' }).getAttribute('aria-pressed')).toBe('false')
    expect(liveVerdict().textContent).toContain('FAIL')

    // Free typing is never blocked — an off-step value still saves.
    fireEvent.change(tempInput(), { target: { value: '6.3' } })
    expect(screen.getByRole('button', { name: '6.5' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.change(tempInput(), { target: { value: '3.3' } })
    expect(liveVerdict().textContent).toContain('PASS')
    const chipGroup = screen.getByRole('group', { name: 'Quick temperature values' })
    expect(chipGroup.querySelectorAll('button[aria-pressed="true"]')).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHECK' }))
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true))
    const post = calls.find((call) => call.method === 'POST')
    expect((post?.body as { data: Record<string, unknown> }).data).toEqual({
      fridgeName: 'FRIDGE 1',
      temperatureC: 3.3,
    })
  })

  it('steps by 0.5 with the − and + buttons', async () => {
    await renderAndOpenFridge()

    fireEvent.click(screen.getByRole('button', { name: 'Increase temperature' }))
    expect(tempInput().value).toBe('5')
    fireEvent.click(screen.getByRole('button', { name: 'Decrease temperature' }))
    expect(tempInput().value).toBe('4.5')
    fireEvent.click(screen.getByRole('button', { name: 'Decrease temperature' }))
    expect(tempInput().value).toBe('4')
  })

  it('CHILLED ↔ FREEZER swaps the default/range only while the value is untouched', async () => {
    await renderAndOpenFridge()
    const typeSelect = screen.getByLabelText('TYPE')

    fireEvent.change(typeSelect, { target: { value: 'CHILLED' } })
    expect(tempInput().value).toBe('4.5')
    fireEvent.change(typeSelect, { target: { value: 'FREEZER' } })
    expect(tempInput().value).toBe('-18')
    expect(screen.getByRole('button', { name: '-18' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '-25' })).toBeDefined()
    expect(screen.getByRole('button', { name: '-15' })).toBeDefined()
    expect(screen.queryByRole('button', { name: '4.5' })).toBeNull()
    expect(liveVerdict().textContent).toContain('PASS')

    fireEvent.change(typeSelect, { target: { value: 'CHILLED' } })
    expect(tempInput().value).toBe('4.5')

    // A value the user typed is never overwritten by a type switch.
    fireEvent.change(tempInput(), { target: { value: '3' } })
    fireEvent.change(typeSelect, { target: { value: 'FREEZER' } })
    expect(tempInput().value).toBe('3')
    expect(liveVerdict().textContent).toContain('FAIL')
  })

  it('uses the venue picker block from the worker GET instead of a local default', async () => {
    await renderAndOpenFridge({
      getBody: {
        ...GET_DATA,
        temperaturePicker: { defaultC: 2.5, minC: 1, maxC: 5, stepC: 0.25 },
      },
    })

    expect(tempInput().value).toBe('2.5')
    expect(screen.getByRole('button', { name: '2.5' }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '1' })).toBeDefined()
    expect(screen.getByRole('button', { name: '5' })).toBeDefined()
    expect(screen.queryByRole('button', { name: '0' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Increase temperature' }))
    expect(tempInput().value).toBe('2.75')
  })
})
