import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ReviewRequestsPanel } from '@/components/admin/ReviewRequestsPanel'
import { buildReviewRequestReport } from '@/lib/review-requests-report'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

const REQUEST = {
  id: 'r1',
  venueId: 'v1',
  customerId: 'c1',
  eventId: null,
  bookingId: null,
  feedbackItemId: null,
  templateId: null,
  templateName: 'NEUTRAL DEFAULT',
  recipientName: 'Jane Doe',
  recipientEmail: 'jane@example.com',
  recipientKey: 'email:jane@example.com',
  subject: 'Thank you for visiting Harbour',
  renderedSubject: 'Thank you for visiting Harbour',
  renderedBody: 'Hi Jane Doe, thank you for visiting Harbour: https://g.page/r/harbour',
  channel: 'EMAIL',
  status: 'REQUESTED',
  suppressionKey: 'email:jane@example.com',
  cooldownUntil: '2026-12-31T00:00:00.000Z',
  sentAt: null,
  openedAt: null,
  reviewedAt: null,
  declinedAt: null,
  voucherGiftCardId: null,
  voucher: null,
  remindersSent: 0,
  createdById: 'u1',
  createdByName: 'Admin',
  history: [{ at: '2026-12-01T00:00:00.000Z', type: 'CREATED', byName: 'Admin', note: 'REQUEST LOGGED' }],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  deletedAt: null,
  links: { customer: { id: 'c1', label: 'Jane Doe' }, event: null, booking: null, feedbackItem: null },
}

const OPT_OUT = {
  id: 'o1',
  venueId: 'v1',
  recipientKey: 'phone:0215551234',
  customerId: null,
  customerName: null,
  reason: 'ASKED',
  createdById: 'u1',
  createdByName: 'Admin',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
}

const REPORT = buildReviewRequestReport([
  { status: 'REQUESTED', channel: 'EMAIL', createdAt: '2026-12-01T00:00:00.000Z' },
  { status: 'SENT', channel: 'EMAIL', createdAt: '2026-12-01T00:00:00.000Z', sentAt: '2026-12-02T00:00:00.000Z' },
])

function installFetch(options: {
  canManage?: boolean
  requests?: unknown[]
  optOuts?: unknown[]
} = {}) {
  const calls: { url: string; method: string; body?: unknown }[] = []
  const canManage = options.canManage !== false
  vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ url, method, body })
    if (url.startsWith('/api/admin/feedback/review-requests?') && method === 'GET') {
      return json({
        venueId: url.includes('venueId=all') ? null : 'v1',
        venueIds: ['v1'],
        venue: url.includes('venueId=all')
          ? null
          : { id: 'v1', name: 'Harbour', googleReviewUrl: 'https://g.page/r/harbour', cooldownDays: 30 },
        requests: options.requests ?? [REQUEST],
        report: REPORT,
        permissions: { canManage, canViewGiftCards: true, canIssueGiftCards: true },
      })
    }
    if (url.startsWith('/api/admin/feedback/review-request-opt-outs?') && method === 'GET') {
      return json({
        venueId: 'v1',
        optOuts: options.optOuts ?? [OPT_OUT],
        permissions: { canManage },
      })
    }
    if (url.startsWith('/api/admin/feedback/review-request-templates?') && method === 'GET') {
      return json({ venueId: 'v1', templates: [], permissions: { canManage } })
    }
    if (url.startsWith('/api/admin/feedback/review-request-qr?') && method === 'GET') {
      return json({
        venueId: 'v1',
        url: 'https://g.page/r/harbour',
        qrDataUrl: 'data:image/png;base64,AAAA',
      })
    }
    if (url === '/api/admin/feedback/review-requests/r1' && method === 'PATCH') {
      return json({ request: { ...REQUEST, status: 'DECLINED' } })
    }
    if (url === '/api/admin/feedback/review-request-opt-outs' && method === 'POST') {
      return json({ optOuts: [OPT_OUT] }, 201)
    }
    if (url === '/api/admin/feedback/review-request-opt-outs' && method === 'DELETE') {
      return json({ ok: true })
    }
    return json({ ok: true })
  })
  return calls
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ReviewRequestsPanel', () => {
  it('renders progress charts, history rows and opt-outs with sample sizes', async () => {
    installFetch()
    render(<ReviewRequestsPanel venueId="v1" venues={[{ id: 'v1', name: 'Harbour' }]} />)

    const row = await screen.findByTestId('review-request-row-r1')
    expect(row.textContent).toContain('REQUESTED')
    expect(row.textContent).toContain('EMAIL')
    expect(row.textContent).toContain('Jane Doe')
    expect(row.textContent).toContain('COOLDOWN UNTIL 2026-12-31')
    expect(screen.getByTestId('review-request-progress').textContent).toContain('n=2')
    expect(screen.getByTestId('review-request-outcome-chart')).toBeTruthy()
    expect(screen.getByTestId('review-request-opt-out-o1').textContent).toContain(
      'phone:0215551234',
    )
    expect(screen.queryByRole('button', { name: '+ NEW REQUEST' })).toBeNull()
    expect(screen.getByText(/START A REQUEST FROM A CUSTOMER, EVENT OR FEEDBACK RECORD/)).toBeTruthy()
  })

  it('marks a request DECLINED via PATCH (server auto-creates the opt-out)', async () => {
    const calls = installFetch()
    render(<ReviewRequestsPanel venueId="v1" />)
    const row = await screen.findByTestId('review-request-row-r1')
    fireEvent.click(within(row).getByRole('button', { name: 'MARK DECLINED' }))
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url === '/api/admin/feedback/review-requests/r1' &&
            call.method === 'PATCH' &&
            (call.body as { status?: string })?.status === 'DECLINED',
        ),
      ).toBe(true),
    )
    expect(await screen.findByRole('status')).toHaveProperty(
      'textContent',
      'MARKED DECLINED - OPT-OUT RECORDED',
    )
  })

  it('adds and removes opt-outs', async () => {
    const calls = installFetch()
    render(<ReviewRequestsPanel venueId="v1" />)
    await screen.findByTestId('review-request-opt-out-o1')

    fireEvent.change(screen.getByLabelText('OPT-OUT EMAIL'), {
      target: { value: 'new@example.com' },
    })
    fireEvent.change(screen.getByLabelText('OPT-OUT REASON'), {
      target: { value: 'Asked' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'ADD OPT-OUT' }))
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url === '/api/admin/feedback/review-request-opt-outs' &&
            call.method === 'POST' &&
            (call.body as { email?: string; reason?: string })?.email === 'new@example.com',
        ),
      ).toBe(true),
    )

    const optOutRow = screen.getByTestId('review-request-opt-out-o1')
    fireEvent.click(within(optOutRow).getByRole('button', { name: 'REMOVE' }))
    fireEvent.click(within(optOutRow).getByRole('button', { name: 'CONFIRM REMOVE' }))
    await waitFor(() =>
      expect(
        calls.some(
          (call) =>
            call.url === '/api/admin/feedback/review-request-opt-outs' &&
            call.method === 'DELETE',
        ),
      ).toBe(true),
    )
  })

  it('is read-only in the aggregate view and without the manage grant', async () => {
    const calls = installFetch({ canManage: false })
    const { unmount } = render(<ReviewRequestsPanel venueId="all" />)
    await screen.findByTestId('review-request-row-r1')
    expect(screen.getAllByText(/SELECT A SINGLE VENUE/).length).toBeGreaterThan(0)
    expect(screen.getByTestId('review-kit-select-venue')).toBeTruthy()
    expect(
      calls.some((call) => call.url.startsWith('/api/admin/feedback/review-request-qr')),
    ).toBe(false)
    expect(screen.queryByRole('button', { name: '+ NEW REQUEST' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'MARK DECLINED' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'REMOVE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'ADD OPT-OUT' })).toBeNull()
    unmount()
  })

  it('mounts the read-only review kit and loads the venue QR', async () => {
    const calls = installFetch()
    render(<ReviewRequestsPanel venueId="v1" venues={[{ id: 'v1', name: 'Harbour' }]} />)
    const kit = await screen.findByTestId('review-request-kit-panel')
    expect(kit.textContent).toContain('REVIEW KIT')
    expect(await screen.findByAltText('GOOGLE REVIEW QR CODE FOR Harbour')).toBeTruthy()
    expect(
      calls.some((call) => call.url === '/api/admin/feedback/review-request-qr?venueId=v1'),
    ).toBe(true)
    expect(kit.textContent).toContain('Thank you for visiting Harbour')
  })

  it('does not offer a manual bare-recipient composer (only qualifying records can be used)', async () => {
    installFetch()
    render(<ReviewRequestsPanel venueId="v1" venues={[{ id: 'v1', name: 'Harbour' }]} />)
    await screen.findByTestId('review-request-row-r1')
    expect(screen.queryByRole('button', { name: '+ NEW REQUEST' })).toBeNull()
    expect(screen.queryByTestId('review-request-modal')).toBeNull()
  })
})
