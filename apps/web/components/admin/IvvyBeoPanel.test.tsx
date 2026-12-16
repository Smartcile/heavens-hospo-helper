import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

vi.mock('@/components/ui/PdfViewerModal', () => ({
  PdfViewerModal: () => null,
}))

import { IvvyBeoPanel } from './IvvyBeoPanel'

interface Call {
  url: string
  method: string
  body: Record<string, unknown> | null
}

const PANEL = {
  booking: {
    id: 55,
    name: 'SMITH WEDDING',
    code: 'ABC123',
    status: 'CONFIRMED',
    contact: 'JANE SMITH',
    pax: 120,
    date: '2026-12-12',
    startTime: '18:00',
    endTime: '23:00',
    areaName: 'BALLROOM',
    beoNumbers: ['BEO-001'],
  },
  beos: [
    {
      id: 'b1',
      beoNumber: 'BEO-001',
      beoType: 'Banquet',
      templateName: 'Standard',
      status: 5,
      statusLabel: 'SENT',
      version: '2',
      filename: 'BEO-001.pdf',
      downloadedAt: '2026-12-02T03:00:00.000Z',
    },
  ],
  importedEventId: null,
  canImport: true,
  canRefresh: true,
}

function setup(handler?: (call: Call) => { status?: number; body: unknown }) {
  const calls: Call[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
      const call = { url, method, body }
      calls.push(call)
      const result = handler
        ? handler(call)
        : call.url.startsWith('/api/admin/venues')
          ? { body: [{ id: 'v1', name: 'VENUE ONE' }, { id: 'v2', name: 'VENUE TWO' }] }
          : { body: PANEL }
      return new Response(JSON.stringify(result.body), {
        status: result.status ?? 200,
        headers: { 'content-type': 'application/json' },
      })
    }),
  )
  return calls
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('IvvyBeoPanel', () => {
  it('shows the booking summary and cached documents', async () => {
    setup()
    render(<IvvyBeoPanel role="ADMIN" venueId="v1" bookingId={55} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('ABC123')).toBeTruthy())
    expect(screen.getByText('CONFIRMED')).toBeTruthy()
    expect(screen.getByText('120')).toBeTruthy()
    expect(screen.getByText('JANE SMITH · BALLROOM')).toBeTruthy()
    expect(screen.getByText('BEO-001 · Banquet · SENT')).toBeTruthy()
    expect(screen.getByText('OPEN PDF')).toBeTruthy()
  })

  it('imports into the chosen destination and reports the result', async () => {
    const calls = setup((call) => {
      if (call.url === '/api/admin/ivvy/import') {
        return { body: { ok: true, eventId: 'e1', created: true, pdfAttached: true, venueId: 'v2' } }
      }
      if (call.url.startsWith('/api/admin/venues')) {
        return { body: [{ id: 'v1', name: 'VENUE ONE' }, { id: 'v2', name: 'VENUE TWO' }] }
      }
      return { body: PANEL }
    })
    render(<IvvyBeoPanel role="ADMIN" venueId="v1" bookingId={55} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('IMPORT TO BEO PLANNER')).toBeTruthy())
    fireEvent.click(screen.getByText('IMPORT TO BEO PLANNER'))
    await waitFor(() => expect(screen.getByTestId('ivvy-import-form')).toBeTruthy())
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'v2' } })
    fireEvent.click(screen.getByText('IMPORT'))
    await waitFor(() =>
      expect(screen.getByText('CREATED IN THE BEO PLANNER · PDF ATTACHED')).toBeTruthy(),
    )
    const post = calls.find((c) => c.url === '/api/admin/ivvy/import')
    expect(post?.body).toEqual({ bookingId: 55, venueId: 'v2' })
  })

  it('refreshes a single booking from iVvy', async () => {
    const calls = setup()
    render(<IvvyBeoPanel role="ADMIN" venueId="v1" bookingId={55} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('REFRESH FROM IVVY')).toBeTruthy())
    fireEvent.click(screen.getByText('REFRESH FROM IVVY'))
    await waitFor(() =>
      expect(calls.some((c) => c.url.includes('refresh=1'))).toBe(true),
    )
  })

  it('hides import for a read-only caller', async () => {
    setup(() => ({ body: { ...PANEL, canImport: false, canRefresh: false } }))
    render(<IvvyBeoPanel role="ADMIN" venueId="v1" bookingId={55} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('BEO-001 · Banquet · SENT')).toBeTruthy())
    expect(screen.queryByText('IMPORT TO BEO PLANNER')).toBeNull()
    expect(screen.queryByText('REFRESH FROM IVVY')).toBeNull()
  })

  it('shows a shared-room booking read-only with the owner cached PDFs and import allowed (#456)', async () => {
    setup(() => ({
      body: {
        ...PANEL,
        sharedRoom: true,
        canRefresh: false,
        canImport: true,
        booking: { ...PANEL.booking, contact: 'RESERVED' },
      },
    }))
    render(<IvvyBeoPanel role="MANAGER" venueId="v1" bookingId={55} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('OPEN PDF')).toBeTruthy())
    expect(screen.getByText(/SHARED ROOM — SHOWING THE OWNER/)).toBeTruthy()
    expect(screen.getByText('RESERVED · BALLROOM')).toBeTruthy()
    expect(screen.queryByText('REFRESH FROM IVVY')).toBeNull()
    expect(screen.getByText('IMPORT TO BEO PLANNER')).toBeTruthy()
  })

  it('locks a manager to their own venue (no destination picker)', async () => {
    const calls = setup((call) => {
      if (call.url === '/api/admin/ivvy/import') {
        return { body: { ok: true, eventId: 'e1', created: true, pdfAttached: false, venueId: 'v1' } }
      }
      if (call.url.startsWith('/api/admin/venues')) {
        return { body: [{ id: 'v1', name: 'VENUE ONE' }, { id: 'v2', name: 'VENUE TWO' }] }
      }
      return { body: PANEL }
    })
    render(<IvvyBeoPanel role="MANAGER" venueId="v1" bookingId={55} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('IMPORT TO BEO PLANNER')).toBeTruthy())
    fireEvent.click(screen.getByText('IMPORT TO BEO PLANNER'))
    await waitFor(() => expect(screen.getByTestId('ivvy-import-form')).toBeTruthy())
    // A manager gets the effective venue shown, never a picker.
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByText('VENUE ONE')).toBeTruthy()
    fireEvent.click(screen.getByText('IMPORT'))
    await waitFor(() =>
      expect(screen.getByText('CREATED IN THE BEO PLANNER')).toBeTruthy(),
    )
    const post = calls.find((c) => c.url === '/api/admin/ivvy/import')
    expect(post?.body).toEqual({ bookingId: 55, venueId: 'v1' })
  })
})
