import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import {
  SupplierDeliveryExceptionModal,
  type SupplierDeliveryExceptionRow,
} from '@/components/admin/SupplierDeliveryExceptionModal'

const SUPPLIERS = [
  {
    id: 's1',
    name: 'BIDFOOD',
    deliveryDays: [1, 4],
    deliveryWindowFrom: '06:00',
    deliveryWindowTo: '12:00',
  },
  { id: 's2', name: 'NEW WORLD', deliveryDays: [2], deliveryWindowFrom: null, deliveryWindowTo: null },
]

function mockFetch(options: { status?: number; body?: unknown } = {}) {
  const calls: { url: string; init?: RequestInit }[] = []
  const spy = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init })
    const status = options.status ?? 200
    return {
      ok: status < 400,
      status,
      json: async () => options.body ?? { ok: true, exceptions: [{ id: 'e1' }] },
    } as Response
  })
  return { spy, calls }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('SupplierDeliveryExceptionModal - quick reschedule', () => {
  it('moves a regular delivery (NO_DELIVERY + replacementDate)', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const onSaved = vi.fn()
    render(
      <SupplierDeliveryExceptionModal
        venueId="v1"
        suppliers={SUPPLIERS}
        supplierId="s1"
        date="2026-11-16"
        quick
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    const moveButton = screen.getByRole('button', { name: 'MOVE TO DATE' })
    fireEvent.click(moveButton)
    expect(await screen.findByText('PICK A NEW DATE TO MOVE TO')).toBeInTheDocument()
    expect(calls).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('MOVE TO DATE'), { target: { value: '2026-11-18' } })
    fireEvent.change(screen.getByLabelText('NOTE'), { target: { value: 'MOVED FOR EVENT' } })
    fireEvent.click(moveButton)

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(calls[0].url).toBe('/api/admin/supplier-delivery-exceptions')
    expect(calls[0].init?.method).toBe('POST')
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      dates: ['2026-11-16'],
      kind: 'NO_DELIVERY',
      replacementDate: '2026-11-18',
      note: 'MOVED FOR EVENT',
    })
  })

  it('changes the delivery time window (CHANGED_TIME)', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const onSaved = vi.fn()
    render(
      <SupplierDeliveryExceptionModal
        venueId="v1"
        suppliers={SUPPLIERS}
        supplierId="s1"
        date="2026-11-16"
        quick
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'CHANGE TIME' }))
    expect(await screen.findByText('CHANGED TIME NEEDS A START AND AN END TIME')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('FROM'), { target: { value: '14:00' } })
    fireEvent.change(screen.getByLabelText('TO'), { target: { value: '15:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'CHANGE TIME' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      dates: ['2026-11-16'],
      kind: 'CHANGED_TIME',
      timeFrom: '14:00',
      timeTo: '15:00',
      note: '',
    })
  })

  it('marks no delivery and supports cancel without saving', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const onSaved = vi.fn()
    const onClose = vi.fn()
    render(
      <SupplierDeliveryExceptionModal
        venueId="v1"
        suppliers={SUPPLIERS}
        supplierId="s1"
        date="2026-11-16"
        quick
        onClose={onClose}
        onSaved={onSaved}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'CANCEL' }))
    expect(onClose).toHaveBeenCalled()
    expect(calls).toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: 'NO DELIVERY' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      venueId: 'v1',
      supplierId: 's1',
      dates: ['2026-11-16'],
      kind: 'NO_DELIVERY',
      note: '',
    })
  })
})

describe('SupplierDeliveryExceptionModal - edit and revert', () => {
  const EXISTING: SupplierDeliveryExceptionRow = {
    id: 'e1',
    supplierId: 's1',
    date: '2026-11-16',
    kind: 'NO_DELIVERY',
    timeFrom: null,
    timeTo: null,
    replacementDate: '2026-11-18',
    note: 'OLD NOTE',
    source: 'MANUAL',
  }

  it('reverts an exception to the regular pattern (DELETE)', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const onSaved = vi.fn()
    render(
      <SupplierDeliveryExceptionModal
        venueId="v1"
        suppliers={SUPPLIERS}
        exception={EXISTING}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    expect(screen.getByDisplayValue('2026-11-18')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'REVERT TO REGULAR' }))
    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(calls[0].url).toBe('/api/admin/supplier-delivery-exceptions/e1?venueId=v1')
    expect(calls[0].init?.method).toBe('DELETE')
  })

  it('saves an edited exception (PUT) and shows server errors', async () => {
    const { spy, calls } = mockFetch()
    globalThis.fetch = spy as unknown as typeof fetch
    const onSaved = vi.fn()
    render(
      <SupplierDeliveryExceptionModal
        venueId="v1"
        suppliers={SUPPLIERS}
        exception={EXISTING}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    fireEvent.change(screen.getByLabelText('KIND'), { target: { value: 'SPECIAL_DELIVERY' } })
    fireEvent.change(screen.getByLabelText('FROM'), { target: { value: '07:00' } })
    fireEvent.change(screen.getByLabelText('TO'), { target: { value: '08:30' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHANGES' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(calls[0].url).toBe('/api/admin/supplier-delivery-exceptions/e1')
    expect(calls[0].init?.method).toBe('PUT')
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      venueId: 'v1',
      kind: 'SPECIAL_DELIVERY',
      timeFrom: '07:00',
      timeTo: '08:30',
      replacementDate: null,
      note: 'OLD NOTE',
    })

    // Server error surfaces inline.
    const failure = mockFetch({ status: 422, body: { error: 'CHANGED TIME NEEDS A START AND AN END TIME' } })
    globalThis.fetch = failure.spy as unknown as typeof fetch
    fireEvent.change(screen.getByLabelText('KIND'), { target: { value: 'CHANGED_TIME' } })
    fireEvent.change(screen.getByLabelText('FROM'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('TO'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE CHANGES' }))
    expect(
      await screen.findByText('CHANGED TIME NEEDS A START AND AN END TIME'),
    ).toBeInTheDocument()
  })
})

describe('SupplierDeliveryExceptionModal - new exception', () => {
  it('adds a special delivery with supplier picker and multiple dates', async () => {
    const { spy, calls } = mockFetch({ status: 201, body: { exceptions: [{ id: 'e1' }] } })
    globalThis.fetch = spy as unknown as typeof fetch
    const onSaved = vi.fn()
    render(
      <SupplierDeliveryExceptionModal
        venueId="v1"
        suppliers={SUPPLIERS}
        date="2026-12-01"
        allowMultiDate
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'ADD EXCEPTION' }))
    expect(await screen.findByText('PICK A SUPPLIER')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('SUPPLIER'), { target: { value: 's2' } })
    fireEvent.click(screen.getByRole('button', { name: '+ ADD ANOTHER DATE' }))
    fireEvent.change(screen.getByLabelText('DATE 2'), { target: { value: '2026-12-03' } })
    fireEvent.change(screen.getByLabelText('FROM'), { target: { value: '05:00' } })
    fireEvent.change(screen.getByLabelText('TO'), { target: { value: '06:00' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD EXCEPTION' }))

    await waitFor(() => expect(onSaved).toHaveBeenCalled())
    expect(calls[0].url).toBe('/api/admin/supplier-delivery-exceptions')
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      venueId: 'v1',
      supplierId: 's2',
      dates: ['2026-12-01', '2026-12-03'],
      kind: 'SPECIAL_DELIVERY',
      timeFrom: '05:00',
      timeTo: '06:00',
      replacementDate: null,
      note: null,
      source: 'MANUAL',
    })
  })

  it('validates client-side and surfaces a 409 conflict message', async () => {
    const failure = mockFetch({
      status: 409,
      body: { error: 'EXCEPTION ALREADY EXISTS FOR 2026-12-01', conflicts: ['2026-12-01'] },
    })
    globalThis.fetch = failure.spy as unknown as typeof fetch
    const onSaved = vi.fn()
    render(
      <SupplierDeliveryExceptionModal
        venueId="v1"
        suppliers={SUPPLIERS}
        supplierId="s1"
        date="2026-12-01"
        defaultKind="NO_DELIVERY"
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    )

    // Replacement date equal to the exception date is rejected before fetch.
    fireEvent.change(screen.getByLabelText('REPLACEMENT DATE'), {
      target: { value: '2026-12-01' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'ADD EXCEPTION' }))
    expect(await screen.findByText('REPLACEMENT DATE MUST BE A DIFFERENT DAY')).toBeInTheDocument()
    expect(failure.calls).toHaveLength(0)

    fireEvent.change(screen.getByLabelText('REPLACEMENT DATE'), { target: { value: '' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD EXCEPTION' }))
    expect(
      await screen.findByText('EXCEPTION ALREADY EXISTS FOR 2026-12-01 (2026-12-01)'),
    ).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
  })
})
