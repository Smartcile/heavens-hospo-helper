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

const IMPORT_REFS = {
  staff: [
    { id: 's1', name: 'JANE DOE' },
    { id: 's2', name: 'BEN SMITH' },
  ],
  licenceTypes: [
    { id: 't1', name: 'LCQ', requiresExpiry: true, isActive: true },
    { id: 't2', name: 'FOOD SAFETY CERTIFICATE', requiresExpiry: true, isActive: true },
  ],
  licences: [],
}

function mockApi() {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/licences/extract')) {
      return jsonResponse({ extraction: EXTRACTION })
    }
    if (url.startsWith('/api/admin/import/licences')) {
      if (method === 'POST') return jsonResponse({ created: 1, updated: 0, revived: 0, skipped: 0, warnings: [] }, 201)
      return jsonResponse(IMPORT_REFS)
    }
    if (url.startsWith('/api/admin/licence-types')) {
      if (method === 'POST') return jsonResponse({ type: { id: 't9' } }, 201)
      return jsonResponse({ items: TYPES, canEdit: true })
    }
    if (url.startsWith('/api/admin/venue-licences')) {
      if (method === 'POST') return jsonResponse({ licence: { id: 'vl9' } }, 201)
      return jsonResponse({
        items: [],
        summary: { total: 0, expired: 0, expiresToday: 0, expiring: 0, valid: 0, noExpiry: 0, needsAttention: 0 },
        canEdit: true,
        today: '2026-12-14',
        timezone: 'Pacific/Auckland',
        venue: { name: 'TEST VENUE', address: '1 Example Street', sellsAlcohol: false },
      })
    }
    if (url.startsWith('/api/admin/manager-changes')) {
      if (method === 'POST') return jsonResponse({ change: { id: 'c9' } }, 201)
      return jsonResponse({
        items: [],
        canEdit: true,
        today: '2026-12-14',
        timezone: 'Pacific/Auckland',
        staffOptions: [
          { id: 's1', name: 'JANE DOE' },
          { id: 's2', name: 'BEN SMITH' },
        ],
        licenceOptions: [],
        notificationEmails: { dlc: null, police: null },
        venue: { name: 'TEST VENUE', address: '1 Example Street' },
      })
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
        notificationEmails: { dlc: 'dlc@example.org', police: null },
        venue: { name: 'TEST VENUE', address: '1 Example Street' },
      })
    }
    return jsonResponse({})
  })
}

const EXTRACTION = {
  layout: 'DUTY_MANAGER',
  licenceNumber: 'DM-2026/00417',
  issuedOn: '2026-06-05',
  expiresOn: '2027-06-05',
  holderName: 'jane doe',
  licenceTypeName: 'lcq',
  issuingAuthority: 'AUCKLAND COUNCIL',
  warnings: [],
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

  it('extracts details from a chosen PDF and prefills only still-empty fields', async () => {
    let resolveExtract: (value: Response) => void = () => {}
    const pending = new Promise<Response>((resolve) => {
      resolveExtract = resolve
    })
    const base = mockApi()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/admin/licences/extract')) return pending
      return base(input, init)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByText('+ NEW LICENCE'))
    // Values typed while the PDF is being read must never be overwritten.
    fireEvent.change(screen.getByLabelText('Licence number'), { target: { value: 'TYPED-1' } })
    fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: 's2' } })
    fireEvent.change(screen.getByLabelText('Certificate PDF'), {
      target: { files: [new File(['x'], 'cert.pdf', { type: 'application/pdf' })] },
    })

    await waitFor(() => {
      const call = fetchMock.mock.calls.find(([url]) => String(url).startsWith('/api/admin/licences/extract'))
      expect(call).toBeTruthy()
      expect(String(call?.[0])).toContain('/api/admin/licences/extract?venueId=v1')
      expect((call?.[1] as RequestInit).method).toBe('POST')
      expect((call?.[1] as RequestInit).body).toBeInstanceOf(FormData)
    })

    resolveExtract(jsonResponse({ extraction: EXTRACTION }))
    expect(await screen.findByText('READ FROM PDF — CHECK BEFORE SAVING')).toBeTruthy()
    expect((screen.getByLabelText('Licence number') as HTMLInputElement).value).toBe('TYPED-1')
    expect((screen.getByLabelText('Staff member') as HTMLSelectElement).value).toBe('s2')
    expect((screen.getByLabelText('Licence type') as HTMLSelectElement).value).toBe('t1')
    expect((screen.getByLabelText('Issued on') as HTMLInputElement).value).toBe('2026-06-05')
    expect((screen.getByLabelText('Expires on') as HTMLInputElement).value).toBe('2027-06-05')
  })

  it('shows an extraction error notice and leaves the form blank', async () => {
    const base = mockApi()
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith('/api/admin/licences/extract')) {
        return jsonResponse({ error: 'NO TEXT WAS FOUND IN THE PDF - ENTER THE DETAILS MANUALLY' }, 422)
      }
      return base(input, init)
    }) as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByText('+ NEW LICENCE'))
    fireEvent.change(screen.getByLabelText('Certificate PDF'), {
      target: { files: [new File(['x'], 'scan.pdf', { type: 'application/pdf' })] },
    })
    expect(await screen.findByText('NO TEXT WAS FOUND IN THE PDF - ENTER THE DETAILS MANUALLY')).toBeTruthy()
    expect(screen.queryByText('READ FROM PDF — CHECK BEFORE SAVING')).toBeNull()
    expect((screen.getByLabelText('Licence number') as HTMLInputElement).value).toBe('')
  })

  it('opens the importer and posts reviewed rows to /api/admin/import/licences', async () => {
    const fetchMock = mockApi()
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByRole('button', { name: '⬆ IMPORT' }))
    await screen.findByText('IMPORT STAFF LICENCES')
    expect(
      fetchMock.mock.calls.some(([url]) => String(url) === '/api/admin/import/licences?venueId=v1'),
    ).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: 'NEXT' }))
    fireEvent.change(screen.getByPlaceholderText('PASTE THE JSON ANSWER HERE...'), {
      target: {
        value: JSON.stringify({
          licences: [
            {
              staffName: 'Jane Doe',
              licenceTypeName: 'LCQ',
              licenceNumber: ' X-1 ',
              issuedOn: '2026-01-01',
              expiresOn: '2027-01-01',
            },
          ],
        }),
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))
    expect(await screen.findByText('Jane Doe - LCQ')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT SELECTED' }))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/import/licences' && (init as RequestInit | undefined)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse(String((post?.[1] as RequestInit).body))
      expect(body.venueId).toBe('v1')
      expect(body.rows).toHaveLength(1)
      expect(body.rows[0]).toMatchObject({
        action: 'CREATE',
        values: {
          staffName: 'Jane Doe',
          licenceTypeName: 'LCQ',
          licenceNumber: 'X-1',
          issuedOn: '2026-01-01',
          expiresOn: '2027-01-01',
        },
      })
    })
    expect(await screen.findByText('IMPORT COMPLETE')).toBeTruthy()
  })

  it('renders a PDF download link carrying the current filters', async () => {
    globalThis.fetch = mockApi() as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    const link = screen.getByRole('link', { name: '⬇ PDF' }) as HTMLAnchorElement
    expect(link.getAttribute('download')).not.toBeNull()
    expect(link.getAttribute('target')).toBeNull()
    expect(link.getAttribute('href')).toBe('/api/admin/licences/report/pdf?venueId=v1')

    fireEvent.change(screen.getByLabelText('Status filter'), { target: { value: 'EXPIRED' } })
    fireEvent.change(screen.getByLabelText('Person filter'), { target: { value: 's2' } })
    fireEvent.change(screen.getByLabelText('Type filter'), { target: { value: 't1' } })
    await waitFor(() => {
      const href = (screen.getByRole('link', { name: '⬇ PDF' }) as HTMLAnchorElement).getAttribute('href') ?? ''
      const params = new URL(href, 'http://localhost').searchParams
      expect(params.get('venueId')).toBe('v1')
      expect(params.get('status')).toBe('EXPIRED')
      expect(params.get('staffId')).toBe('s2')
      expect(params.get('licenceTypeId')).toBe('t1')
    })
  })

  it('opens the DLC / police email template from the detail modal', async () => {
    globalThis.fetch = mockApi() as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.click(screen.getByRole('cell', { name: 'JANE DOE' }))
    await screen.findByText('VERIFIED BY')
    fireEvent.click(screen.getByRole('button', { name: 'EMAIL TEMPLATE' }))
    const subject = (await screen.findByLabelText('Email subject')) as HTMLTextAreaElement
    expect(subject.value).toBe('DLC notification: JANE DOE — LCQ')
    const mailto = screen.getByRole('link', { name: 'MAILTO' }) as HTMLAnchorElement
    expect(mailto.getAttribute('href')).toMatch(/^mailto:dlc@example\.org\?subject=/)

    fireEvent.click(screen.getByRole('button', { name: 'POLICE' }))
    expect(screen.getByText('SET IN SETTINGS')).toBeTruthy()
    expect((screen.getByLabelText('Email body') as HTMLTextAreaElement).value).toContain(
      'To: NEW ZEALAND POLICE',
    )
  })

  it('adds the venue licence type facet to the report PDF link (#431)', async () => {
    globalThis.fetch = mockApi() as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })

    fireEvent.change(screen.getByLabelText('Venue licence type filter'), {
      target: { value: 'ON-LICENCE' },
    })
    await waitFor(() => {
      const href =
        (screen.getByRole('link', { name: '⬇ PDF' }) as HTMLAnchorElement).getAttribute('href') ?? ''
      expect(new URL(href, 'http://localhost').searchParams.get('venueLicenceType')).toBe(
        'ON-LICENCE',
      )
    })
  })

  it('hides the write actions from a view-only manager', async () => {
    globalThis.fetch = mockApi() as unknown as typeof fetch
    render(<LicenceRegisterClient role="MANAGER" sessionVenueId="v1" canView canEdit={false} />)
    await screen.findByRole('cell', { name: 'JANE DOE' })
    expect(screen.queryByRole('button', { name: '⬆ IMPORT' })).toBeNull()
    expect(screen.queryByText('+ NEW LICENCE')).toBeNull()
    expect(screen.getByRole('link', { name: '⬇ PDF' })).toBeTruthy()
  })

  it('renders the duty manager changes section from the new endpoint (#418)', async () => {
    const fetchMock = mockApi()
    globalThis.fetch = fetchMock as unknown as typeof fetch
    render(<LicenceRegisterClient role="ADMIN" sessionVenueId="v1" canView canEdit />)
    await screen.findByRole('cell', { name: 'JANE DOE' })
    expect(await screen.findByText('DUTY MANAGERS / CHANGES')).toBeTruthy()
    expect(
      fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/admin/manager-changes?venueId=v1')),
    ).toBe(true)
  })
})


