import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => nav.params,
}))

import { VenueLicencePanel } from '@/components/admin/VenueLicencePanel'

const CURRENT = {
  id: 'vl1',
  venueId: 'v1',
  licenceType: 'ON-LICENCE',
  licenceNumber: 'on-2026/001',
  licenseeName: 'TEST VENUE LTD',
  premisesName: 'TEST VENUE',
  premisesAddress: '1 Example Street',
  issuedOn: '2025-01-01',
  expiresOn: '2027-01-01',
  daysLeft: 18,
  status: 'VALID',
  reminderDays: 30,
  filePath: 'venue-licences/v1/vl1/licence.pdf',
  fileName: 'licence.pdf',
  notes: null,
  verifiedByName: 'MAX MANAGER',
  verifiedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
}

const HISTORY = {
  ...CURRENT,
  id: 'vl2',
  licenceType: 'OFF-LICENCE',
  licenceNumber: 'off-2024/009',
  expiresOn: '2025-12-31',
  daysLeft: -348,
  status: 'EXPIRED',
  filePath: null,
  fileName: null,
  createdAt: '2024-01-01T00:00:00.000Z',
}

const SUMMARY = {
  total: 2,
  expired: 1,
  expiresToday: 0,
  expiring: 0,
  valid: 1,
  noExpiry: 0,
  needsAttention: 1,
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response
}

function mockApi(options: {
  sellsAlcohol: boolean
  items?: unknown[]
  canEdit?: boolean
}) {
  const items = options.items ?? [CURRENT, HISTORY]
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/venue-licences') && method === 'GET') {
      return jsonResponse({
        items,
        summary: SUMMARY,
        canEdit: options.canEdit ?? true,
        today: '2026-12-14',
        timezone: 'Pacific/Auckland',
        venue: {
          name: 'TEST VENUE',
          address: '1 Example Street',
          sellsAlcohol: options.sellsAlcohol,
        },
      })
    }
    if (url === '/api/admin/venue-licences' && method === 'POST') {
      return jsonResponse({ licence: { id: 'vl9' } }, 201)
    }
    if (url.startsWith('/api/admin/venue-licences/') && method === 'PUT') {
      const body = JSON.parse(String(init?.body))
      return jsonResponse({ licence: { ...CURRENT, ...body } })
    }
    if (url.startsWith('/api/admin/venue-licences/') && method === 'DELETE') {
      return jsonResponse({ ok: true })
    }
    if (url.includes('/attachment') && method === 'POST') {
      return jsonResponse({ filePath: 'venue-licences/v1/vl1/new.pdf', fileName: 'new.pdf' }, 201)
    }
    return jsonResponse({})
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  nav.params = new URLSearchParams()
})

describe('VenueLicencePanel', () => {
  it('shows the off-state notice and keeps existing rows when sellsAlcohol is off', async () => {
    globalThis.fetch = mockApi({ sellsAlcohol: false }) as unknown as typeof fetch
    render(<VenueLicencePanel role="ADMIN" sessionVenueId="v1" canEdit />)

    expect(
      await screen.findByText('ALCOHOL LICENCE TRACKING IS OFF — TURN ON IN SETTINGS'),
    ).toBeTruthy()
    expect(screen.getByText('CURRENT LICENCE')).toBeTruthy()
    expect(screen.queryByText('+ NEW VENUE LICENCE')).toBeNull()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'DELETE' })).toBeNull()
  })

  it('shows the four types, the current licence, history and the PDF link when on', async () => {
    globalThis.fetch = mockApi({ sellsAlcohol: true }) as unknown as typeof fetch
    render(<VenueLicencePanel role="ADMIN" sessionVenueId="v1" canEdit />)

    await screen.findByText('CURRENT LICENCE')
    const filter = screen.getByLabelText('Venue licence type filter') as HTMLSelectElement
    const optionLabels = within(filter)
      .getAllByRole('option')
      .map((option) => option.textContent)
    expect(optionLabels).toEqual([
      'ALL VENUE LICENCES',
      'ON-LICENCE',
      'OFF-LICENCE',
      'CLUB LICENCE',
      'SPECIAL LICENCE',
    ])
    expect(screen.getByText('+ NEW VENUE LICENCE')).toBeTruthy()
    expect(screen.getByText('on-2026/001')).toBeTruthy()
    expect(screen.getByText('HISTORY')).toBeTruthy()
    expect(screen.getByRole('cell', { name: 'OFF-LICENCE' })).toBeTruthy()
    const pdfLink = screen.getByRole('link', { name: 'Open venue licence PDF' })
    expect(pdfLink).toHaveAttribute(
      'href',
      '/api/admin/venue-licences/vl1/file?venueId=v1&inline=1',
    )
  })

  it('records a new venue licence against the acting venue', async () => {
    const fetchMock = mockApi({ sellsAlcohol: true, items: [] })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<VenueLicencePanel role="ADMIN" sessionVenueId="v1" canEdit />)

    await screen.findByText('VENUE LICENCE')
    fireEvent.click(await screen.findByText('+ NEW VENUE LICENCE'))
    fireEvent.change(screen.getByLabelText('Venue licence type'), {
      target: { value: 'ON-LICENCE' },
    })
    fireEvent.change(screen.getByLabelText('Licence number'), { target: { value: 'on-9' } })
    fireEvent.change(screen.getByLabelText('Licensee name'), {
      target: { value: 'Test Venue Ltd' },
    })
    fireEvent.change(screen.getByLabelText('Expires on'), { target: { value: '2027-01-10' } })
    fireEvent.click(screen.getByText('SAVE VENUE LICENCE'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venue-licences' &&
          (init as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String((post?.[1] as RequestInit).body))).toMatchObject({
        venueId: 'v1',
        licenceType: 'ON-LICENCE',
        licenceNumber: 'on-9',
        licenseeName: 'Test Venue Ltd',
        expiresOn: '2027-01-10',
      })
    })
    expect(await screen.findByText('VENUE LICENCE RECORDED')).toBeTruthy()
  })

  it('edits and deletes a venue licence', async () => {
    const fetchMock = mockApi({ sellsAlcohol: true })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<VenueLicencePanel role="ADMIN" sessionVenueId="v1" canEdit />)
    await screen.findByText('CURRENT LICENCE')

    fireEvent.click(screen.getByRole('button', { name: 'EDIT' }))
    fireEvent.change(screen.getByLabelText('Licence number'), { target: { value: 'on-2' } })
    fireEvent.click(screen.getByText('SAVE VENUE LICENCE'))
    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/venue-licences/vl1' &&
          (init as RequestInit | undefined)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      expect(JSON.parse(String((put?.[1] as RequestInit).body))).toMatchObject({
        venueId: 'v1',
        licenceNumber: 'on-2',
        licenceType: 'ON-LICENCE',
      })
    })
    expect(await screen.findByText('VENUE LICENCE UPDATED')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'CLOSE' }))
    await waitFor(() => expect(screen.queryByText('SAVE VENUE LICENCE')).toBeNull())
    fireEvent.click(screen.getByRole('button', { name: 'DELETE' }))
    fireEvent.click(await screen.findByText('YES, DELETE'))
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.some(
          ([url, init]) =>
            String(url) === '/api/admin/venue-licences/vl1?venueId=v1' &&
            (init as RequestInit | undefined)?.method === 'DELETE',
        ),
      ).toBe(true)
    })
    expect(await screen.findByText('VENUE LICENCE DELETED')).toBeTruthy()
  })

  it('opens the deep-linked venue licence once and does not reopen it after a reload', async () => {
    nav.params = new URLSearchParams('venueLicence=vl2')
    const fetchMock = mockApi({ sellsAlcohol: true })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<VenueLicencePanel role="ADMIN" sessionVenueId="v1" canEdit />)

    await screen.findByText('VERIFIED BY')
    expect(screen.getAllByText('off-2024/009').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByRole('button', { name: 'CLOSE' }))
    await waitFor(() => expect(screen.queryByText('VERIFIED BY')).toBeNull())

    // Saving a new licence reloads the list — the closed deep link must stay shut.
    fireEvent.click(screen.getByText('+ NEW VENUE LICENCE'))
    fireEvent.change(screen.getByLabelText('Venue licence type'), {
      target: { value: 'CLUB LICENCE' },
    })
    fireEvent.click(screen.getByText('SAVE VENUE LICENCE'))
    expect(await screen.findByText('VENUE LICENCE RECORDED')).toBeTruthy()
    expect(screen.queryByText('VERIFIED BY')).toBeNull()
  })

  it('hides write actions from a view-only manager', async () => {
    globalThis.fetch = mockApi({ sellsAlcohol: true, canEdit: false }) as unknown as typeof fetch
    render(<VenueLicencePanel role="ADMIN" sessionVenueId="v1" canEdit={false} />)
    await screen.findByText('CURRENT LICENCE')
    expect(screen.queryByText('+ NEW VENUE LICENCE')).toBeNull()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'DELETE' })).toBeNull()
  })
})
