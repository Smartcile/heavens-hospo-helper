import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import { StaffLicencesModal } from '@/components/admin/StaffLicencesModal'

const TYPES = [
  { id: 't1', name: 'LCQ', category: 'ALCOHOL', requiresExpiry: true, reminderDays: 30, isActive: true, licenceCount: 1 },
]

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'l1', venueId: 'v1', staffId: 's1', staffName: 'JANE DOE', staffActive: true,
    licenceTypeId: 't1', typeName: 'LCQ', typeCategory: 'ALCOHOL', requiresExpiry: true, reminderDays: 30,
    licenceNumber: 'LCQ-123', issuedOn: '2025-01-01', expiresOn: '2026-12-24', daysLeft: 10,
    status: 'EXPIRING', filePath: 'licences/v1/l1/a.pdf', fileName: 'a.pdf', notes: null,
    verifiedByName: 'MAX MANAGER', verifiedAt: '2026-01-01T00:00:00.000Z', createdAt: '2026-01-01T00:00:00.000Z',
    writable: true,
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response
}

function mockApi(items: unknown[]) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/manager-changes')) {
      return jsonResponse({
        items: [],
        canEdit: true,
        today: '2026-12-14',
        staffOptions: [],
        licenceOptions: [],
        notificationEmails: { dlc: null, police: null },
        venue: { name: null, address: null },
      })
    }
    if (url.startsWith('/api/admin/licences') && method === 'POST') {
      return jsonResponse({ licence: { id: 'l9' } }, 201)
    }
    if (url.startsWith('/api/admin/licences')) {
      return jsonResponse({
        items,
        summary: { total: items.length, expired: 0, expiresToday: 0, expiring: items.length, valid: 0, noExpiry: 0, needsAttention: items.length },
        typeOptions: TYPES,
        staffOptions: [{ id: 's1', name: 'JANE DOE' }],
        canEdit: true,
        today: '2026-12-14',
        timezone: 'Pacific/Auckland',
      })
    }
    return jsonResponse({})
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('StaffLicencesModal', () => {
  it('lists the person’s licences with status, PDF and a delete only where writable', async () => {
    globalThis.fetch = mockApi([
      row(),
      row({ id: 'l2', venueId: 'v2', licenceNumber: 'OTHER-9', writable: false, filePath: null }),
    ]) as unknown as typeof fetch

    render(
      <StaffLicencesModal
        staffId="s1"
        staffName="JANE DOE"
        role="ADMIN"
        sessionVenueId="v1"
        canEdit
        onClose={() => {}}
      />,
    )

    await screen.findByText(/LCQ-123/)
    expect(screen.getAllByText('EXPIRING')).toHaveLength(2)
    expect(screen.getByText('OTHER VENUE')).toBeTruthy()
    expect(screen.getAllByText('OPEN PDF ↗')).toHaveLength(1)
    expect(screen.getAllByText('DELETE')).toHaveLength(1)
  })

  it('scopes the fetch to the staff member and the acting venue', async () => {
    const fetchMock = mockApi([])
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(
      <StaffLicencesModal
        staffId="s1"
        staffName="JANE DOE"
        role="ADMIN"
        sessionVenueId="v1"
        canEdit
        onClose={() => {}}
      />,
    )

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const [url] = fetchMock.mock.calls[0]
    const parsed = new URL(String(url), 'http://localhost')
    expect(parsed.searchParams.get('staffId')).toBe('s1')
    expect(parsed.searchParams.get('venueId')).toBe('v1')
  })

  it('records a new licence for the person', async () => {
    const fetchMock = mockApi([])
    globalThis.fetch = fetchMock as unknown as typeof fetch

    render(
      <StaffLicencesModal
        staffId="s1"
        staffName="JANE DOE"
        role="ADMIN"
        sessionVenueId="v1"
        canEdit
        onClose={() => {}}
      />,
    )

    await screen.findByText('NO LICENCES RECORDED FOR THIS PERSON.')
    fireEvent.click(screen.getByText('+ ADD LICENCE'))
    fireEvent.change(screen.getByLabelText('Licence type'), { target: { value: 't1' } })
    fireEvent.change(screen.getByLabelText('Expires on'), { target: { value: '2027-01-10' } })
    fireEvent.click(screen.getByText('SAVE LICENCE'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) => String(url) === '/api/admin/licences' && (init as RequestInit)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse(String((post?.[1] as RequestInit).body))
      expect(body).toMatchObject({ venueId: 'v1', staffId: 's1', licenceTypeId: 't1', expiresOn: '2027-01-10' })
    })
    await screen.findByText('LICENCE RECORDED')
  })

  it('reports a load failure', async () => {
    globalThis.fetch = vi.fn(async () => jsonResponse({ error: 'Forbidden' }, 403)) as unknown as typeof fetch
    render(
      <StaffLicencesModal
        staffId="s1"
        staffName="JANE DOE"
        role="ADMIN"
        sessionVenueId="v1"
        canEdit={false}
        onClose={() => {}}
      />,
    )
    await screen.findByText('YOU DO NOT HAVE ACCESS TO LICENCES')
  })
})
