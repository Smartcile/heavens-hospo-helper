import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => nav.params,
}))

import { LicenceRegisterClient } from '@/components/admin/LicenceRegisterClient'

const TYPES = [
  { id: 't1', name: 'LCQ', category: 'ALCOHOL', requiresExpiry: true, reminderDays: 30, isActive: true, licenceCount: 1 },
  { id: 't2', name: 'FOOD SAFETY CERTIFICATE', category: 'FOOD_SAFETY', requiresExpiry: true, reminderDays: 30, isActive: true, licenceCount: 0 },
]

const ROWS = [
  {
    id: 'l1', venueId: 'v1', staffId: 's1', staffName: 'JANE DOE', staffActive: true,
    licenceTypeId: 't1', typeName: 'LCQ', typeCategory: 'ALCOHOL', requiresExpiry: true, reminderDays: 30,
    licenceNumber: 'LCQ-123', issuedOn: '2025-01-01', expiresOn: '2026-12-01', daysLeft: -13,
    status: 'EXPIRED', filePath: 'licences/v1/l1/a.pdf', fileName: 'a.pdf', notes: null,
    verifiedByName: 'MAX MANAGER', verifiedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', writable: true,
  },
  {
    id: 'l2', venueId: 'v1', staffId: 's2', staffName: 'BEN SMITH', staffActive: true,
    licenceTypeId: 't1', typeName: 'LCQ', typeCategory: 'ALCOHOL', requiresExpiry: true, reminderDays: 30,
    licenceNumber: 'LCQ-999', issuedOn: '2025-02-01', expiresOn: '2026-12-24', daysLeft: 10,
    status: 'EXPIRING', filePath: null, fileName: null, notes: null,
    verifiedByName: 'MAX MANAGER', verifiedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z', writable: false,
  },
  {
    id: 'l3', venueId: 'v1', staffId: 's3', staffName: 'AMY TAUTAU', staffActive: true,
    licenceTypeId: 't2', typeName: 'FOOD SAFETY CERTIFICATE', typeCategory: 'FOOD_SAFETY', requiresExpiry: true, reminderDays: 30,
    licenceNumber: 'FS-1', issuedOn: '2025-03-01', expiresOn: '2027-12-24', daysLeft: 375,
    status: 'VALID', filePath: null, fileName: null, notes: null,
    verifiedByName: null, verifiedAt: null, createdAt: '2026-01-01T00:00:00.000Z', writable: true,
  },
]

const SUMMARY = {
  total: 3, expired: 1, expiresToday: 0, expiring: 1, valid: 1, noExpiry: 0, needsAttention: 2,
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response
}

function mockApi() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/licence-types')) {
      if (method === 'POST') return jsonResponse({ type: { id: 't9' } }, 201)
      return jsonResponse({ items: TYPES, canEdit: true })
    }
    if (url.startsWith('/api/admin/licences')) {
      if (method === 'POST') return jsonResponse({ licence: { id: 'l9' } }, 201)
      return jsonResponse({
        items: ROWS,
        summary: SUMMARY,
        typeOptions: TYPES,
        staffOptions: [
          { id: 's1', name: 'JANE DOE' },
          { id: 's2', name: 'BEN SMITH' },
          { id: 's3', name: 'AMY TAUTAU' },
        ],
        canEdit: true,
        today: '2026-12-14',
        timezone: 'Pacific/Auckland',
      })
    }
    return jsonResponse({})
  })
}

function dataRowNames(): string[] {
  const rows = screen.getAllByRole('row').slice(1)
  return rows.map((row) => row.querySelector('td')?.textContent?.trim() ?? '')
}

afterEach(() => {
  vi.restoreAllMocks()
  nav.params = new URLSearchParams()
})

describe('LicenceRegisterClient', () => {
  it('renders the summary strip and the register rows EXPIRING-SOONEST', async () => {
    globalThis.fetch = mockApi() as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)

    await screen.findByRole('cell', { name: 'JANE DOE' })
    // Summary strip buckets are present (the labels also appear in the filter).
    expect(screen.getAllByText('EXPIRED').length).toBeGreaterThan(0)
    expect(screen.getAllByText('EXPIRING').length).toBeGreaterThan(0)
    expect(screen.getAllByText('VALID').length).toBeGreaterThan(0)
    // Expiry order: expired first, then expiring, then valid.
    expect(dataRowNames()).toEqual(['JANE DOE', 'BEN SMITH', 'AMY TAUTAU'])
    // A PDF action only exists for a row with a certificate.
    expect(screen.getAllByRole('link', { name: /Open certificate PDF/ })).toHaveLength(1)
    expect(screen.getByText(/OTHER VENUE/)).toBeTruthy()
  })

  it('filters the list by status and person without reloading', async () => {
    globalThis.fetch = mockApi() as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.change(screen.getByLabelText('Status filter'), { target: { value: 'EXPIRED' } })
    await waitFor(() => expect(dataRowNames()).toEqual(['JANE DOE']))

    fireEvent.change(screen.getByLabelText('Status filter'), { target: { value: 'ALL' } })
    fireEvent.change(screen.getByLabelText('Person filter'), { target: { value: 's2' } })
    await waitFor(() => expect(dataRowNames()).toEqual(['BEN SMITH']))
  })

  it('records a new licence against the acting venue', async () => {
    const fetchMock = mockApi()
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByText('+ NEW LICENCE'))
    fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: 's2' } })
    fireEvent.change(screen.getByLabelText('Licence type'), { target: { value: 't1' } })
    fireEvent.change(screen.getByLabelText('Licence number'), { target: { value: 'lcq-777' } })
    fireEvent.change(screen.getByLabelText('Expires on'), { target: { value: '2027-01-10' } })
    fireEvent.click(screen.getByText('SAVE LICENCE'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/licences' && (init as RequestInit)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse(String((post?.[1] as RequestInit).body))
      expect(body).toMatchObject({
        venueId: 'v1',
        staffId: 's2',
        licenceTypeId: 't1',
        licenceNumber: 'lcq-777',
        expiresOn: '2027-01-10',
      })
    })
    await screen.findByText('LICENCE RECORDED')
  })

  it('adds the missing suggested types from MANAGE TYPES and reports the counts', async () => {
    const fetchMock = mockApi()
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByText('MANAGE TYPES'))
    await screen.findByText('MANAGE LICENCE TYPES')
    fireEvent.click(screen.getByText('ADD SUGGESTED TYPES'))

    await waitFor(() => {
      const posted = fetchMock.mock.calls
        .filter(
          ([url, init]) =>
            String(url) === '/api/admin/licence-types' && (init as RequestInit)?.method === 'POST',
        )
        .map(([, init]) => JSON.parse(String((init as RequestInit).body)).name)
      expect(posted).toContain('FIRST AID CERTIFICATE')
      expect(posted).toContain('NZ MANAGERS CERTIFICATE')
      // Types already in the catalogue are skipped.
      expect(posted).not.toContain('LCQ')
      expect(posted).not.toContain('FOOD SAFETY CERTIFICATE')
    })
    // Two missing types added, two already present skipped.
    expect(await screen.findByText('ADDED 2 / SKIPPED 2')).toBeTruthy()
  })

  it('surfaces a suggested-type failure instead of continuing silently', async () => {
    const base = mockApi()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/admin/licence-types' && init?.method === 'POST') {
        const body = JSON.parse(String(init.body)) as { name: string }
        if (body.name === 'NZ MANAGERS CERTIFICATE') {
          return jsonResponse({ error: 'A LICENCE TYPE WITH THIS NAME ALREADY EXISTS' }, 409)
        }
      }
      return base(input, init)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByText('MANAGE TYPES'))
    await screen.findByText('MANAGE LICENCE TYPES')
    fireEvent.click(screen.getByText('ADD SUGGESTED TYPES'))

    expect(await screen.findByText('ADDED 1 / SKIPPED 2 / FAILED 1')).toBeTruthy()
    expect(
      screen.getByText(/NZ MANAGERS CERTIFICATE: A LICENCE TYPE WITH THIS NAME ALREADY EXISTS/),
    ).toBeTruthy()
  })

  it('falls back to the default 30 reminder days when the field is blank', async () => {
    const fetchMock = mockApi()
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByText('MANAGE TYPES'))
    await screen.findByText('MANAGE LICENCE TYPES')
    fireEvent.change(screen.getByLabelText('Type name'), { target: { value: 'first aid' } })
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '' } })
    fireEvent.click(screen.getByText('ADD TYPE'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/licence-types' && (init as RequestInit)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      expect(JSON.parse(String((post?.[1] as RequestInit).body)).reminderDays).toBe(30)
    })
  })

  it('opens the deep-linked licence once and does not reopen it after a reload', async () => {
    nav.params = new URLSearchParams('licence=l2')
    const fetchMock = mockApi()
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)

    await screen.findByText('VERIFIED BY')
    expect(screen.getAllByText('LCQ-999').length).toBeGreaterThan(0)

    fireEvent.click(screen.getByText('[ESC]'))
    await waitFor(() => expect(screen.queryByText('VERIFIED BY')).toBeNull())

    const licenceLoads = () =>
      fetchMock.mock.calls.filter(([url, init]) => {
        if (!String(url).startsWith('/api/admin/licences')) return false
        const method = (init as RequestInit | undefined)?.method
        return !method || method === 'GET'
      }).length
    const before = licenceLoads()

    // ADD SUGGESTED TYPES calls load() again — the closed deep link must stay shut.
    fireEvent.click(screen.getByText('MANAGE TYPES'))
    await screen.findByText('MANAGE LICENCE TYPES')
    fireEvent.click(screen.getByText('ADD SUGGESTED TYPES'))
    await waitFor(() => expect(licenceLoads()).toBeGreaterThan(before))

    expect(screen.queryByText('VERIFIED BY')).toBeNull()
  })

  it('renders the no-access state without the grant', () => {
    globalThis.fetch = mockApi() as unknown as typeof fetch
    render(<LicenceRegisterClient role="MANAGER" sessionVenueId="v1" canView={false} canEdit={false} />)
    expect(screen.getByText('YOU DO NOT HAVE ACCESS TO THE STAFF LICENCE REGISTER.')).toBeTruthy()
  })
})


