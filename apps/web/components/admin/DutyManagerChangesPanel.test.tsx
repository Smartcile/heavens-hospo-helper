import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

const nav = vi.hoisted(() => ({ params: new URLSearchParams() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => nav.params,
}))

import { DutyManagerChangesPanel } from '@/components/admin/DutyManagerChangesPanel'

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'c1',
    venueId: 'v1',
    staffId: 's1',
    staffName: 'JANE DOE',
    staffActive: true,
    kind: 'NEW_CERTIFICATE_HOLDER',
    effectiveFrom: '2026-12-10',
    effectiveTo: null,
    replacedStaffId: null,
    replacedStaffName: null,
    replacesName: null,
    reason: null,
    licenceId: null,
    certificateNumber: 'DM-1',
    certificateExpiry: '2027-06-05',
    notes: null,
    recordedByName: 'MAX MANAGER',
    createdAt: '2026-12-10T00:00:00.000Z',
    notifications: [
      {
        recipient: 'DLC',
        notifiedAt: '2026-12-10T01:00:00.000Z',
        notifiedByName: 'MAX MANAGER',
        method: 'EMAIL',
        reference: 'REF-1',
        note: null,
      },
    ],
    outstanding: ['POLICE'],
    deadline: '2026-12-14',
    deadlineStatus: 'OVERDUE',
    deadlineLabel: 'OVERDUE — DUE 14-12-2026',
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as Response
}

const STAFF = [
  { id: 's1', name: 'JANE DOE' },
  { id: 's2', name: 'BEN SMITH' },
]
const LICENCES = [{ id: 'l1', staffId: 's1', label: 'NZ MANAGERS CERTIFICATE — DM-1 — expires 05-06-2027' }]

function mockApi(items: unknown[], options: { noticeResponse?: Response } = {}) {
  const state = { items }
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.includes('/notice.pdf')) {
      return options.noticeResponse ?? jsonResponse({})
    }
    if (url.includes('/notify') && method === 'POST') {
      const body = JSON.parse(String(init?.body))
      const updated = row({
        notifications: [
          ...row().notifications,
          {
            recipient: body.recipient,
            notifiedAt: '2026-12-16T02:00:00.000Z',
            notifiedByName: 'MAX MANAGER',
            method: body.method,
            reference: body.reference,
            note: body.note,
          },
        ],
        outstanding: [],
        deadlineStatus: 'MET',
        deadlineLabel: 'NOTIFICATIONS MET',
      })
      state.items = [updated]
      return jsonResponse({ change: updated })
    }
    if (url.startsWith('/api/admin/manager-changes/c1') && method === 'GET') {
      return jsonResponse({
        change: { ...row(), dateOfBirth: '1990-01-01', residentialAddress: '42 SECRET ROAD' },
      })
    }
    if (url.startsWith('/api/admin/manager-changes/c1') && method === 'PUT') {
      return jsonResponse({ change: row({ notes: 'updated' }) })
    }
    if (url.startsWith('/api/admin/manager-changes/c1') && method === 'DELETE') {
      state.items = []
      return jsonResponse({ ok: true })
    }
    if (url.startsWith('/api/admin/manager-changes') && method === 'POST') {
      return jsonResponse({ change: { ...row(), id: 'c-new' } }, 201)
    }
    if (url.startsWith('/api/admin/manager-changes') && method === 'GET') {
      return jsonResponse({
        items: state.items,
        canEdit: true,
        today: '2026-12-16',
        timezone: 'Pacific/Auckland',
        staffOptions: STAFF,
        licenceOptions: LICENCES,
        notificationEmails: { dlc: 'dlc@example.org', police: null },
        venue: { name: 'TEST VENUE', address: '1 Example Street' },
      })
    }
    return jsonResponse({})
  })
}

async function renderPanel(canEdit = true) {
  render(
    <DutyManagerChangesPanel role="ADMIN" sessionVenueId="v1" canEdit={canEdit} />,
  )
  await screen.findByText('CHANGE HISTORY')
}

afterEach(() => {
  vi.restoreAllMocks()
  nav.params = new URLSearchParams()
})

describe('DutyManagerChangesPanel', () => {
  it('renders the derived duty manager state, change history, outstanding badges and deadline', async () => {
    globalThis.fetch = mockApi([
      row(),
      row({
        id: 'c2',
        staffId: 's2',
        staffName: 'BEN SMITH',
        kind: 'NEW_CERTIFICATE_HOLDER',
        effectiveFrom: '2026-01-01',
        notifications: [
          { recipient: 'DLC', notifiedAt: '2026-01-01T00:00:00.000Z', notifiedByName: 'MAX MANAGER', method: 'EMAIL', reference: null, note: null },
          { recipient: 'POLICE', notifiedAt: '2026-01-01T00:00:00.000Z', notifiedByName: 'MAX MANAGER', method: 'EMAIL', reference: null, note: null },
        ],
        outstanding: [],
        deadlineStatus: 'MET',
        deadlineLabel: 'NOTIFICATIONS MET',
      }),
    ]) as unknown as typeof fetch

    await renderPanel()

    await screen.findAllByText('JANE DOE')
    expect(screen.getAllByText('JANE DOE').length).toBeGreaterThan(0)
    expect(screen.getAllByText('CURRENT — CERTIFICATE HOLDER').length).toBe(2)
    expect(screen.getAllByText('STILL EMPLOYED AS DUTY MANAGER').length).toBe(2)
    expect(screen.getAllByText('DLC NOTIFIED').length).toBeGreaterThan(0)
    expect(screen.getAllByText('POLICE OUTSTANDING').length).toBeGreaterThan(0)
    expect(screen.getAllByText('OVERDUE — DUE 14-12-2026').length).toBeGreaterThan(0)
    expect(screen.getByText('NOTIFICATIONS MET')).toBeTruthy()
  })

  it('filters to outstanding notifications and overdue deadlines', async () => {
    globalThis.fetch = mockApi([
      row(),
      row({
        id: 'c2',
        staffId: 's2',
        staffName: 'BEN SMITH',
        effectiveFrom: '2026-12-16',
        outstanding: ['DLC', 'POLICE'],
        notifications: [],
        deadlineStatus: 'DUE',
        deadlineLabel: 'DUE 18-12-2026',
      }),
      row({
        id: 'c3',
        staffId: 's3',
        staffName: 'AMY TAUTAU',
        kind: 'TEMPORARY_MANAGER',
        effectiveFrom: '2026-12-17',
        effectiveTo: '2026-12-20',
        outstanding: [],
        notifications: [
          { recipient: 'DLC', notifiedAt: '2026-12-17T00:00:00.000Z', notifiedByName: 'MAX MANAGER', method: 'EMAIL', reference: null, note: null },
          { recipient: 'POLICE', notifiedAt: '2026-12-17T00:00:00.000Z', notifiedByName: 'MAX MANAGER', method: 'EMAIL', reference: null, note: null },
        ],
        deadlineStatus: 'MET',
        deadlineLabel: 'NOTIFICATIONS MET',
      }),
    ]) as unknown as typeof fetch
    await renderPanel()
    await screen.findAllByText('JANE DOE')
    expect(screen.getByText('3 CHANGES')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Change filter'), { target: { value: 'OVERDUE' } })
    await waitFor(() => expect(screen.getByText('1 CHANGE')).toBeTruthy())
    expect(screen.queryByText('DUE 18-12-2026')).toBeNull()
    expect(screen.queryByText('NOTIFICATIONS MET')).toBeNull()

    fireEvent.change(screen.getByLabelText('Change filter'), { target: { value: 'OUTSTANDING' } })
    await waitFor(() => expect(screen.getByText('2 CHANGES')).toBeTruthy())
    expect(screen.queryByText('NOTIFICATIONS MET')).toBeNull()
  })

  it('records a new temporary manager change without sending sensitive fields', async () => {
    const fetchMock = mockApi([])
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await renderPanel()

    fireEvent.click(screen.getByText('+ NEW CHANGE'))
    fireEvent.change(screen.getByLabelText('Change type'), { target: { value: 'TEMPORARY_MANAGER' } })
    fireEvent.change(screen.getByLabelText('Staff member'), { target: { value: 's1' } })
    fireEvent.change(screen.getByLabelText('Effective from'), { target: { value: '2026-12-18' } })
    fireEvent.change(screen.getByLabelText('Effective to'), { target: { value: '2026-12-20' } })
    fireEvent.change(screen.getByLabelText('Replacing name'), { target: { value: 'BEN SMITH' } })
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Annual leave' } })
    fireEvent.change(screen.getByLabelText('Certificate number'), { target: { value: 'DM-9' } })
    fireEvent.click(screen.getByText('SAVE CHANGE'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/manager-changes' && (init as RequestInit)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse(String((post?.[1] as RequestInit).body))
      expect(body).toMatchObject({
        venueId: 'v1',
        kind: 'TEMPORARY_MANAGER',
        staffId: 's1',
        effectiveFrom: '2026-12-18',
        effectiveTo: '2026-12-20',
        replacesName: 'BEN SMITH',
        reason: 'Annual leave',
        certificateNumber: 'DM-9',
      })
      expect(body).not.toHaveProperty('dateOfBirth')
      expect(body).not.toHaveProperty('residentialAddress')
    })
    expect(await screen.findByText('CHANGE RECORDED')).toBeTruthy()
  })

  it('marks a recipient notified with method, reference and note', async () => {
    const fetchMock = mockApi([row()])
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await renderPanel()

    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    await screen.findByText('DLC / POLICE NOTIFICATIONS')
    fireEvent.click(screen.getByRole('button', { name: 'MARK POLICE NOTIFIED' }))
    fireEvent.change(screen.getByLabelText('Email reference'), { target: { value: 'POL-REF-2' } })
    fireEvent.change(screen.getByLabelText('Notification note'), { target: { value: 'emailed form' } })
    fireEvent.click(screen.getByText('CONFIRM NOTIFIED'))

    await waitFor(() => {
      const post = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/manager-changes/c1/notify' &&
          (init as RequestInit)?.method === 'POST',
      )
      expect(post).toBeTruthy()
      const body = JSON.parse(String((post?.[1] as RequestInit).body))
      expect(body).toMatchObject({
        venueId: 'v1',
        recipient: 'POLICE',
        method: 'EMAIL',
        reference: 'POL-REF-2',
        note: 'emailed form',
      })
    })
    expect((await screen.findAllByText('POLICE NOTIFIED')).length).toBeGreaterThan(0)
  })

  it('shows the copyable email template with venue settings and default fallbacks', async () => {
    const copyMock = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: copyMock },
      configurable: true,
    })
    globalThis.fetch = mockApi([row()]) as unknown as typeof fetch
    await renderPanel()

    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    await screen.findByText('EMAIL TEMPLATE')
    expect(screen.getByText('dlc@example.org')).toBeTruthy()
    const subject = screen.getByLabelText('Manager change email subject') as HTMLTextAreaElement
    expect(subject.value).toBe(
      'DLC notice of management change: JANE DOE — NEW CERTIFICATE HOLDER MANAGER',
    )
    const body = screen.getByLabelText('Manager change email body') as HTMLTextAreaElement
    expect(body.value).toContain('Manager: JANE DOE')
    expect(body.value).toContain('Effective from: 10-12-2026')
    expect(body.value).toContain('Venue: TEST VENUE')
    const mailto = screen.getByRole('link', { name: 'MAILTO' }) as HTMLAnchorElement
    expect(mailto.getAttribute('href')).toMatch(/^mailto:dlc@example\.org\?subject=/)

    fireEvent.click(screen.getByRole('button', { name: 'POLICE' }))
    expect(screen.getByText('TMAlcoholAdmin@police.govt.nz')).toBeTruthy()
    fireEvent.click(screen.getByText('COPY SUBJECT'))
    await waitFor(() => expect(copyMock).toHaveBeenCalledWith(expect.stringContaining('POLICE notice')))
    // Let the 1.5 s COPIED reset timer fire while the test env is still alive.
    expect(await screen.findByText('COPY SUBJECT', {}, { timeout: 4000 })).toBeTruthy()
  })

  it('loads the edit-gated detail and posts the sensitive fields only on edit', async () => {
    const fetchMock = mockApi([row()])
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await renderPanel()

    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    fireEvent.click(await screen.findByRole('button', { name: 'EDIT' }))
    const dob = (await screen.findByLabelText('Date of birth')) as HTMLInputElement
    expect(dob.value).toBe('1990-01-01')
    const address = screen.getByLabelText('Residential address') as HTMLInputElement
    expect(address.value).toBe('42 SECRET ROAD')

    fireEvent.change(address, { target: { value: '99 New Road' } })
    fireEvent.click(screen.getByText('SAVE CHANGE'))

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url) === '/api/admin/manager-changes/c1' && (init as RequestInit)?.method === 'PUT',
      )
      expect(put).toBeTruthy()
      const body = JSON.parse(String((put?.[1] as RequestInit).body))
      expect(body).toMatchObject({
        venueId: 'v1',
        effectiveFrom: '2026-12-10',
        dateOfBirth: '1990-01-01',
        residentialAddress: '99 New Road',
      })
    })
    expect(await screen.findByText('CHANGE UPDATED')).toBeTruthy()
  })

  it('confirms and deletes a change', async () => {
    const fetchMock = mockApi([row()])
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await renderPanel()

    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    fireEvent.click(await screen.findByRole('button', { name: 'DELETE' }))
    fireEvent.click(screen.getByText('YES, DELETE'))

    await waitFor(() => {
      const del = fetchMock.mock.calls.find(
        ([url, init]) =>
          String(url).startsWith('/api/admin/manager-changes/c1?') &&
          (init as RequestInit)?.method === 'DELETE',
      )
      expect(del).toBeTruthy()
      expect(String(del?.[0])).toContain('venueId=v1')
    })
    expect(await screen.findByText('CHANGE DELETED')).toBeTruthy()
  })

  it('hides write actions from a view-only manager but keeps the council form download', async () => {
    globalThis.fetch = mockApi([row()]) as unknown as typeof fetch
    await renderPanel(false)

    await screen.findAllByText('JANE DOE')
    expect(screen.queryByText('+ NEW CHANGE')).toBeNull()
    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    await screen.findByText('DLC / POLICE NOTIFICATIONS')
    expect(screen.queryByRole('button', { name: 'MARK POLICE NOTIFIED' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    expect(screen.getByText('EMAIL TEMPLATE')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'DOWNLOAD COUNCIL FORM' })).toBeTruthy()
  })

  it('downloads the council form PDF using the filename from Content-Disposition', async () => {
    const blob = new Blob(['%PDF-1.4 test'], { type: 'application/pdf' })
    const noticeResponse = {
      ok: true,
      status: 200,
      blob: async () => blob,
      headers: {
        get: (name: string) =>
          name === 'Content-Disposition'
            ? 'attachment; filename="notice-of-management-change-jane-doe-2026-12-10.pdf"'
            : null,
      },
    } as unknown as Response
    const fetchMock = mockApi([row()], { noticeResponse })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    Object.defineProperty(URL, 'createObjectURL', {
      value: vi.fn(() => 'blob:council'),
      configurable: true,
      writable: true,
    })
    Object.defineProperty(URL, 'revokeObjectURL', { value: vi.fn(), configurable: true, writable: true })
    const downloads: string[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push(this.download)
    })

    await renderPanel()
    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    await screen.findByText('COUNCIL FORM')
    fireEvent.click(screen.getByRole('button', { name: 'DOWNLOAD COUNCIL FORM' }))

    expect(await screen.findByText('COUNCIL FORM DOWNLOADED')).toBeTruthy()
    const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/notice.pdf'))
    expect(call).toBeTruthy()
    expect(String(call?.[0])).toBe('/api/admin/manager-changes/c1/notice.pdf?venueId=v1')
    expect(downloads).toContain('notice-of-management-change-jane-doe-2026-12-10.pdf')
    expect(URL.createObjectURL).toHaveBeenCalledWith(blob)
  })

  it('shows the missing fields list inline when the council form cannot be generated', async () => {
    const noticeResponse = jsonResponse(
      { error: 'MISSING FORM FIELDS', missing: ['CONTACT PHONE', 'SIGNATORY NAME'] },
      422,
    )
    const fetchMock = mockApi([row()], { noticeResponse })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    const createObjectURL = vi.fn(() => 'blob:should-not-create')
    Object.defineProperty(URL, 'createObjectURL', {
      value: createObjectURL,
      configurable: true,
      writable: true,
    })

    await renderPanel()
    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    await screen.findByText('COUNCIL FORM')
    fireEvent.click(screen.getByRole('button', { name: 'DOWNLOAD COUNCIL FORM' }))

    expect(
      await screen.findByText('MISSING FORM FIELDS — COMPLETE THESE BEFORE DOWNLOADING:'),
    ).toBeTruthy()
    expect(screen.getByText('· CONTACT PHONE')).toBeTruthy()
    expect(screen.getByText('· SIGNATORY NAME')).toBeTruthy()
    expect(createObjectURL).not.toHaveBeenCalled()
  })

  it('notes that the downloaded council form must be attached manually and in the email body', async () => {
    globalThis.fetch = mockApi([row()]) as unknown as typeof fetch
    await renderPanel()
    fireEvent.click(await screen.findByRole('cell', { name: 'JANE DOE' }))
    await screen.findByText('EMAIL TEMPLATE')

    expect(screen.getByText(/ATTACH THE DOWNLOADED COUNCIL FORM MANUALLY/)).toBeTruthy()
    const body = screen.getByLabelText('Manager change email body') as HTMLTextAreaElement
    expect(body.value).toContain(
      'Attach the completed Notice of Management Change (council form) to this email before sending.',
    )
  })
})

describe('DutyManagerChangesPanel - ?change= deep link (#438)', () => {
  it('opens the change detail once from ?change=<id>', async () => {
    nav.params = new URLSearchParams('change=c1')
    globalThis.fetch = mockApi([row()]) as unknown as typeof fetch
    await renderPanel()
    expect(await screen.findByText('DLC / POLICE NOTIFICATIONS')).toBeTruthy()
    expect(screen.getByRole('heading', { name: /JANE DOE/ })).toBeTruthy()
  })

  it('does not reopen after closing and a list reload', async () => {
    nav.params = new URLSearchParams('change=c1')
    const base = mockApi([row()])
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/manager-changes/c1') && method === 'DELETE') {
        return jsonResponse({ ok: true })
      }
      return base(input, init)
    })
    globalThis.fetch = fetchMock as unknown as typeof fetch
    await renderPanel()
    await screen.findByText('DLC / POLICE NOTIFICATIONS')
    fireEvent.click(screen.getByRole('button', { name: 'DELETE' }))
    fireEvent.click(screen.getByText('YES, DELETE'))
    expect(await screen.findByText('CHANGE DELETED')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('DLC / POLICE NOTIFICATIONS')).toBeNull())
    // A fresh list GET happened after the delete but the deep link did not reopen.
    expect(
      fetchMock.mock.calls.filter(
        ([url, init]) =>
          String(url).startsWith('/api/admin/manager-changes?') &&
          ((init as RequestInit | undefined)?.method ?? 'GET') === 'GET',
      ).length,
    ).toBeGreaterThanOrEqual(2)
  })

  it('opens again when the deep link changes to another change id', async () => {
    nav.params = new URLSearchParams('change=c1')
    globalThis.fetch = mockApi([
      row(),
      row({ id: 'c2', staffId: 's2', staffName: 'BEN SMITH' }),
    ]) as unknown as typeof fetch
    const { rerender } = render(
      <DutyManagerChangesPanel role="ADMIN" sessionVenueId="v1" canEdit />,
    )
    await screen.findByText('DLC / POLICE NOTIFICATIONS')
    expect(screen.getByRole('heading', { name: /JANE DOE/ })).toBeTruthy()

    nav.params = new URLSearchParams('change=c2')
    rerender(<DutyManagerChangesPanel role="ADMIN" sessionVenueId="v1" canEdit />)
    expect(await screen.findByRole('heading', { name: /BEN SMITH/ })).toBeTruthy()
  })

  it('ignores an unknown change id', async () => {
    nav.params = new URLSearchParams('change=nope')
    globalThis.fetch = mockApi([row()]) as unknown as typeof fetch
    await renderPanel()
    await screen.findAllByText('JANE DOE')
    expect(screen.queryByText('DLC / POLICE NOTIFICATIONS')).toBeNull()
  })
})
