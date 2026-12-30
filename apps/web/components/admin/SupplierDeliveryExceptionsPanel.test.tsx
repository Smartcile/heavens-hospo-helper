import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SupplierDeliveryExceptionsPanel } from '@/components/admin/SupplierDeliveryExceptionsPanel'

interface MockException {
  id: string
  venueId?: string
  supplierId: string
  date: string
  kind: 'NO_DELIVERY' | 'SPECIAL_DELIVERY' | 'CHANGED_TIME'
  timeFrom: string | null
  timeTo: string | null
  replacementDate: string | null
  note: string | null
  source: 'MANUAL' | 'ICS' | 'PUBLIC_HOLIDAY'
}

const SUPPLIERS = [
  {
    id: 's1',
    name: 'BIDFOOD',
    isActive: true,
    deliveryDays: [1, 4],
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
  },
]

function defaultException(): MockException {
  return {
    id: 'e1',
    supplierId: 's1',
    date: '2026-12-25',
    kind: 'NO_DELIVERY',
    timeFrom: null,
    timeTo: null,
    replacementDate: null,
    note: 'CHRISTMAS',
    source: 'PUBLIC_HOLIDAY',
  }
}

const ICS_CANDIDATES = [
  {
    date: '2026-12-01',
    kind: 'SPECIAL_DELIVERY',
    timeFrom: '06:00',
    timeTo: '07:00',
    note: 'EXTRA DROP',
    title: 'EXTRA DROP',
    allDay: false,
    existing: false,
  },
  {
    date: '2026-12-03',
    kind: 'NO_DELIVERY',
    timeFrom: null,
    timeTo: null,
    note: 'CLOSED',
    title: 'CLOSED',
    allDay: true,
    existing: true,
  },
]

function mockFetch(options: {
  exceptions?: MockException[]
  canEdit?: boolean
  postStatus?: number
  postError?: string
  icsError?: string
} = {}) {
  const calls: { url: string; method: string; body?: unknown }[] = []
  const exceptions = options.exceptions ?? [defaultException()]
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    let parsed: unknown
    if (init?.body) {
      try {
        parsed = JSON.parse(String(init.body))
      } catch {
        parsed = init.body
      }
    }
    calls.push({ url, method, body: parsed })
    const json = (data: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => data }) as Response

    if (url.startsWith('/api/admin/supplier-delivery-exceptions/holidays?')) {
      return json({
        holidays: [
          { date: '2026-11-26', name: 'THANKSGIVING', isRegional: false },
          { date: '2026-11-17', name: 'NOT A DELIVERY DAY', isRegional: false },
        ],
      })
    }
    if (url.startsWith('/api/admin/supplier-delivery-exceptions/ics')) {
      if (options.icsError) return json({ error: options.icsError }, 400)
      return json({ candidates: ICS_CANDIDATES })
    }
    if (url.startsWith('/api/admin/supplier-delivery-exceptions?')) {
      return json({
        canEdit: options.canEdit ?? true,
        suppliers: SUPPLIERS,
        exceptions,
        deliveriesByDay: {},
        holidays: [],
      })
    }
    if (url.startsWith('/api/admin/supplier-delivery-exceptions/') && method === 'DELETE') {
      return json({ ok: true })
    }
    if (url === '/api/admin/supplier-delivery-exceptions' && method === 'POST') {
      if (options.postStatus && options.postStatus >= 400) {
        return json({ error: options.postError ?? 'CONFLICT' }, options.postStatus)
      }
      return json({ exceptions: [{ id: 'new' }] }, 201)
    }
    return json({})
  })
  return { spy, calls }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'))
  vi.spyOn(window, 'confirm').mockReturnValue(true)
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('SupplierDeliveryExceptionsPanel', () => {
  it('lists upcoming exceptions with kind, window, source, note and actions', async () => {
    const { spy } = mockFetch({
      exceptions: [
        {
          ...defaultException(),
          id: 'e-special',
          date: '2026-12-07',
          kind: 'CHANGED_TIME',
          timeFrom: '14:00',
          timeTo: '15:00',
          source: 'MANUAL',
          note: 'AFTER LUNCH',
        },
      ],
    })
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SupplierDeliveryExceptionsPanel venueId="v1" supplierId="s1" />)

    expect(await screen.findByText(/CHANGED TIME/)).toBeInTheDocument()
    expect(screen.getByText(/14:00–15:00/)).toBeInTheDocument()
    expect(screen.getByText(/SOURCE: MANUAL · AFTER LUNCH/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '+ ADD EXCEPTION' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'APPLY PUBLIC HOLIDAYS' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'IMPORT .ICS' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'EDIT' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'DEL' }))
    await waitFor(() =>
      expect(
        spy.mock.calls.some(
          (call) =>
            String(call[0]).startsWith('/api/admin/supplier-delivery-exceptions/e-special?venueId=v1') &&
            (call[1] as RequestInit | undefined)?.method === 'DELETE',
        ),
      ).toBe(true),
    )
  })

  it('hides edit controls for read-only users', async () => {
    const { spy } = mockFetch({ canEdit: false })
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SupplierDeliveryExceptionsPanel venueId="v1" supplierId="s1" />)

    expect(await screen.findByText(/NO DELIVERY/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '+ ADD EXCEPTION' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'EDIT' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'DEL' })).not.toBeInTheDocument()
  })

  it('adds a new exception via the modal and reloads', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SupplierDeliveryExceptionsPanel venueId="v1" supplierId="s1" />)

    await screen.findByRole('button', { name: '+ ADD EXCEPTION' })
    fireEvent.click(screen.getByRole('button', { name: '+ ADD EXCEPTION' }))
    expect(await screen.findByLabelText('DATE')).toHaveValue('2026-11-15')

    fireEvent.change(screen.getByLabelText('DATE'), { target: { value: '2026-12-07' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD EXCEPTION' }))

    await waitFor(() =>
      expect(calls.some((call) => call.method === 'POST')).toBe(true),
    )
    const post = calls.find((call) => call.method === 'POST')
    expect(post?.url).toBe('/api/admin/supplier-delivery-exceptions')
    expect(post?.body).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      dates: ['2026-12-07'],
      kind: 'SPECIAL_DELIVERY',
      timeFrom: null,
      timeTo: null,
      replacementDate: null,
      note: null,
      source: 'MANUAL',
    })
    // Reload after save.
    await waitFor(() =>
      expect(
        calls.filter((call) => call.url.startsWith('/api/admin/supplier-delivery-exceptions?')).length,
      ).toBeGreaterThanOrEqual(2),
    )
  })

  it('applies public holidays for the supplier delivery weekdays only', async () => {
    const { spy, calls } = mockFetch({ exceptions: [] })
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SupplierDeliveryExceptionsPanel venueId="v1" supplierId="s1" />)

    await screen.findByRole('button', { name: 'APPLY PUBLIC HOLIDAYS' })
    fireEvent.click(screen.getByRole('button', { name: 'APPLY PUBLIC HOLIDAYS' }))

    // Thursday 2026-11-26 is a delivery day; Tuesday 2026-11-17 is not.
    expect(await screen.findByText(/2026-11-26 · THANKSGIVING/)).toBeInTheDocument()
    expect(screen.queryByText(/NOT A DELIVERY DAY/)).not.toBeInTheDocument()
    expect(screen.getByLabelText('HOLIDAY 2026-11-26')).toBeChecked()

    fireEvent.click(screen.getByRole('button', { name: 'APPLY SELECTED' }))
    await waitFor(() => expect(calls.some((call) => call.method === 'POST')).toBe(true))
    const post = calls.find((call) => call.method === 'POST')
    expect(post?.body).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      dates: ['2026-11-26'],
      kind: 'NO_DELIVERY',
      source: 'PUBLIC_HOLIDAY',
    })
  })

  it('previews .ics candidates, flags existing dates and commits selected rows with source ICS', async () => {
    const { spy, calls } = mockFetch({ exceptions: [] })
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SupplierDeliveryExceptionsPanel venueId="v1" supplierId="s1" />)

    await screen.findByRole('button', { name: 'IMPORT .ICS' })
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT .ICS' }))
    fireEvent.change(screen.getByLabelText('ICS TEXT'), {
      target: { value: 'BEGIN:VCALENDAR\nEND:VCALENDAR' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))

    expect(await screen.findByText(/EXTRA DROP/)).toBeInTheDocument()
    expect(screen.getByText('ALREADY HAS EXCEPTION')).toBeInTheDocument()
    expect(screen.getByLabelText('SELECT 2026-12-03')).toBeDisabled()
    expect(screen.getByLabelText('SELECT 2026-12-01')).toBeChecked()

    // Edit the kind and window on the first candidate before committing.
    fireEvent.change(screen.getByLabelText('KIND 2026-12-01'), {
      target: { value: 'CHANGED_TIME' },
    })
    fireEvent.change(screen.getByLabelText('FROM 2026-12-01'), {
      target: { value: '08:00' },
    })
    fireEvent.change(screen.getByLabelText('TO 2026-12-01'), {
      target: { value: '09:00' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'COMMIT SELECTED' }))

    await waitFor(() => expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/supplier-delivery-exceptions'))).toBe(true))
    const icsCall = calls.find((call) => call.url.endsWith('/supplier-delivery-exceptions/ics'))
    expect(icsCall?.body).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      icsText: 'BEGIN:VCALENDAR\nEND:VCALENDAR',
    })
    const posts = calls.filter(
      (call) => call.method === 'POST' && call.url.endsWith('/supplier-delivery-exceptions'),
    )
    expect(posts).toHaveLength(1)
    expect(posts[0].body).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      dates: ['2026-12-01'],
      kind: 'CHANGED_TIME',
      timeFrom: '08:00',
      timeTo: '09:00',
      note: 'EXTRA DROP',
      source: 'ICS',
    })
  })

  it('shows the .ics preview error inline', async () => {
    const { spy } = mockFetch({ icsError: 'NOT AN ICAL FEED (MISSING BEGIN:VCALENDAR)' })
    globalThis.fetch = spy as unknown as typeof fetch
    render(<SupplierDeliveryExceptionsPanel venueId="v1" supplierId="s1" />)

    await screen.findByRole('button', { name: 'IMPORT .ICS' })
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT .ICS' }))
    fireEvent.change(screen.getByLabelText('ICS TEXT'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))
    expect(
      await screen.findByText('NOT AN ICAL FEED (MISSING BEGIN:VCALENDAR)'),
    ).toBeInTheDocument()
  })
})
