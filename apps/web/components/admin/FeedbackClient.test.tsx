import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { FeedbackClient } from '@/components/admin/FeedbackClient'
import type { FeedbackCounts, FeedbackItemView } from '@/lib/feedback'
import { buildFeedbackReports } from '@/lib/feedback-reports'
import { analyseFeedbackThemes } from '@/lib/feedback-themes'
import { buildReviewRequestReport } from '@/lib/review-requests-report'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

function makeItem(overrides: Partial<FeedbackItemView> = {}): FeedbackItemView {
  return {
    id: 'f1',
    venueId: 'v1',
    source: 'GOOGLE',
    externalId: null,
    idempotencyKey: 'GOOGLE:h:abc',
    authorLabel: 'Jane Doe',
    authorEmail: null,
    authorPhone: null,
    rating: 5,
    ratingScale: 5,
    subscores: null,
    body: 'Lovely view and fresh fish',
    receivedAt: '2026-12-01T00:00:00.000Z',
    receivedDay: '2026-12-01',
    serviceDate: null,
    sourceUrl: null,
    payload: null,
    status: 'NEW',
    riskFlag: true,
    riskReason: 'CUSTOMER ALLEGATION - RISK WORDING "ILL" (NOT CONFIRMED)',
    assigneeId: null,
    assigneeName: null,
    dueAt: null,
    history: [],
    openFollowUps: [
      { id: 'fu1', note: 'Call guest', dueAt: '2026-12-05', createdAt: '2026-12-02T00:00:00.000Z', createdBy: 'Ana' },
    ],
    hasResponse: false,
    customerId: null,
    bookingId: null,
    eventId: null,
    wooOrderId: null,
    linkMethod: null,
    links: { customer: null, booking: null, event: null, wooOrder: null },
    createdAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-01T00:00:00.000Z',
    deletedAt: null,
    ...overrides,
  }
}

const COUNTS: FeedbackCounts = {
  total: 1,
  new: 1,
  needsResponse: 0,
  open: 1,
  risk: 1,
  responded: 0,
  resolved: 0,
  archived: 0,
}

function inboxPayload(
  item: FeedbackItemView,
  permissions: {
    canTriage: boolean
    canImport: boolean
    canRespond: boolean
    canViewRequests?: boolean
    canManageRequests?: boolean
  } = { canTriage: true, canImport: true, canRespond: false },
) {
  return {
    venueId: 'v1',
    venueIds: ['v1'],
    items: [item],
    counts: COUNTS,
    total: 1,
    returned: 1,
    truncated: false,
    permissions,
  }
}

function emptyReports() {
  return {
    venueId: 'v1',
    venueIds: ['v1'],
    venues: [{ id: 'v1', name: 'Demo' }],
    reports: buildFeedbackReports([]),
    analysis: analyseFeedbackThemes([]),
    prompt: 'PROMPT TEXT',
    generatedAt: '2026-12-21T00:00:00.000Z',
  }
}

const VENUES = [
  { id: 'v1', name: 'Demo' },
  { id: 'v2', name: 'Other' },
]

afterEach(() => {
  vi.restoreAllMocks()
})

describe('FeedbackClient (inbox)', () => {
  it('renders inbox rows, counts, badges and sends filters to the API', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback/reports')) return json(emptyReports())
      if (url.startsWith('/api/admin/feedback?')) return json(inboxPayload(makeItem()))
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )

    const body = await screen.findByText('Lovely view and fresh fish')
    expect(body).toBeTruthy()
    expect(screen.getByTestId('feedback-counts').textContent).toContain('TOTAL 1')
    const row = screen.getByTestId('feedback-row-f1')
    expect(within(row).getByText('GOOGLE')).toBeTruthy()
    expect(within(row).getByText('NEW')).toBeTruthy()
    expect(within(row).getByText('RISK ALLEGATION - NOT CONFIRMED')).toBeTruthy()
    expect(within(row).getByText('1 FOLLOW-UP OPEN')).toBeTruthy()
    expect(within(row).getByText('5/5')).toBeTruthy()
    const rowStars = within(row).getByRole('img', { name: '5 out of 5 stars' })
    expect(rowStars.getAttribute('data-testid')).toBe('feedback-stars')
    expect(rowStars.querySelectorAll('[data-star="full"]')).toHaveLength(5)
    expect(screen.getByRole('button', { name: '+ ADD FEEDBACK' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'IMPORT CSV' })).toBeTruthy()

    const firstUrl = String(fetchMock.mock.calls[0][0])
    expect(firstUrl).toContain('/api/admin/feedback?')
    expect(firstUrl).toContain('venueId=v1')

    fireEvent.change(screen.getByLabelText('SOURCE FILTER'), { target: { value: 'GOOGLE' } })
    fireEvent.change(screen.getByLabelText('STATUS FILTER'), { target: { value: 'NEW' } })
    fireEvent.change(screen.getByLabelText('RISK FILTER'), { target: { value: 'risk' } })
    fireEvent.change(screen.getByLabelText('LINKED FILTER'), { target: { value: 'unlinked' } })

    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((call) => String(call[0]))
      const filtered = urls.filter((url) => url.startsWith('/api/admin/feedback?'))
      expect(filtered.some((url) => url.includes('source=GOOGLE') && url.includes('status=NEW'))).toBe(true)
      expect(filtered.some((url) => url.includes('risk=risk') && url.includes('linked=unlinked'))).toBe(true)
    })

    fireEvent.change(screen.getByLabelText('VENUE FILTER'), { target: { value: 'all' } })
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((call) => String(call[0]))
      expect(urls.some((url) => url.includes('venueId=all'))).toBe(true)
    })
  })

  it('shows stars beside the numeric rating in the inbox and omits them for NO RATING', async () => {
    const rated = makeItem({ id: 'f-rated', rating: 4, ratingScale: 5, body: 'Rated review' })
    const unrated = makeItem({ id: 'f-unrated', rating: null, ratingScale: 5, body: 'Unrated review' })
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback?')) {
        return json({ ...inboxPayload(rated), items: [rated, unrated], total: 2, returned: 2 })
      }
      return json({}, 404)
    })
    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Rated review')
    const ratedRow = screen.getByTestId('feedback-row-f-rated')
    expect(within(ratedRow).getByText('4/5')).toBeTruthy()
    const stars = within(ratedRow).getByRole('img', { name: '4 out of 5 stars' })
    expect(Array.from(stars.querySelectorAll('[data-star]')).map((slot) => slot.getAttribute('data-star'))).toEqual([
      'full',
      'full',
      'full',
      'full',
      'empty',
    ])
    const unratedRow = screen.getByTestId('feedback-row-f-unrated')
    expect(within(unratedRow).getByText('NO RATING')).toBeTruthy()
    expect(within(unratedRow).queryByRole('img')).toBeNull()
  })

  it('shows a placeholder and keeps the rating/stars for a rating-only inbox row', async () => {
    const ratingOnly = makeItem({
      id: 'f-rating-only',
      body: '',
      rating: 4,
      ratingScale: 5,
      riskFlag: false,
      riskReason: null,
    })
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback?')) return json(inboxPayload(ratingOnly))
      return json({}, 404)
    })
    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )

    const row = await screen.findByTestId('feedback-row-f-rating-only')
    expect(within(row).getByText('RATING ONLY - NO REVIEW TEXT')).toBeTruthy()
    expect(within(row).getByText('4/5')).toBeTruthy()
    expect(within(row).getByText('2026-12-01')).toBeTruthy()
    const stars = within(row).getByRole('img', { name: '4 out of 5 stars' })
    expect(Array.from(stars.querySelectorAll('[data-star]')).map((slot) => slot.getAttribute('data-star'))).toEqual([
      'full',
      'full',
      'full',
      'full',
      'empty',
    ])
  })

  it('offers scale-aware rating filter options and sends rating plus scale', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback?')) return json(inboxPayload(makeItem()))
      return json({}, 404)
    })
    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')
    const ratingSelect = screen.getByLabelText('RATING FILTER') as HTMLSelectElement
    const labels = Array.from(ratingSelect.options).map((option) => option.label)
    expect(labels).toContain('5/5')
    expect(labels).toContain('5/10')
    expect(labels).toContain('10/10')
    expect(labels).not.toContain('5 STAR')

    fireEvent.change(ratingSelect, { target: { value: '5|10' } })
    await waitFor(() => {
      const urls = fetchMock.mock.calls.map((call) => String(call[0]))
      expect(urls.some((url) => url.includes('rating=5') && url.includes('ratingScale=10'))).toBe(true)
    })
  })

  it('shows soft-deleted items with SHOW DELETED and restores them from the inbox', async () => {
    let includeDeletedRequested = false
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/admin/feedback/f1' && method === 'PATCH') {
        return json({ item: makeItem({ deletedAt: null }) })
      }
      if (url.startsWith('/api/admin/feedback?')) {
        if (url.includes('includeDeleted=1')) {
          includeDeletedRequested = true
          return json(inboxPayload(makeItem({ deletedAt: '2026-12-02T00:00:00.000Z' })))
        }
        return json(inboxPayload(makeItem()))
      }
      return json({}, 404)
    })
    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')

    fireEvent.click(screen.getByLabelText('SHOW DELETED'))
    await waitFor(() => expect(includeDeletedRequested).toBe(true))
    const rowWrap = await screen.findByTestId('feedback-row-wrap-f1')
    expect(within(rowWrap).getByText('DELETED')).toBeTruthy()
    fireEvent.click(within(rowWrap).getByRole('button', { name: 'RESTORE FEEDBACK f1' }))

    await waitFor(() => {
      const patchCall = fetchMock.mock.calls.find(
        (call) => String(call[0]) === '/api/admin/feedback/f1' && (call[1] as RequestInit)?.method === 'PATCH',
      )
      expect(patchCall).toBeTruthy()
      expect(JSON.parse(String((patchCall![1] as RequestInit).body))).toEqual({ action: 'RESTORE' })
    })
  })

  it('ignores an older inbox response when filters change rapidly', async () => {
    let resolveStale: ((value: Response) => void) | null = null
    vi.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback?')) {
        if (url.includes('source=GOOGLE')) {
          return new Promise<Response>((resolve) => {
            resolveStale = resolve
          })
        }
        if (url.includes('source=OTHER')) {
          return Promise.resolve(json(inboxPayload(makeItem({ id: 'newer', body: 'NEWER RESULT' }))))
        }
        return Promise.resolve(json(inboxPayload(makeItem())))
      }
      return Promise.resolve(json({}, 404))
    })
    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')

    fireEvent.change(screen.getByLabelText('SOURCE FILTER'), { target: { value: 'GOOGLE' } })
    await waitFor(() => expect(resolveStale).not.toBeNull())
    fireEvent.change(screen.getByLabelText('SOURCE FILTER'), { target: { value: 'OTHER' } })
    expect(await screen.findByText('NEWER RESULT')).toBeTruthy()

    resolveStale!(json(inboxPayload(makeItem({ id: 'stale', body: 'STALE RESULT' }))))
    await waitFor(() => expect(screen.queryByText('STALE RESULT')).toBeNull())
    expect(screen.getByText('NEWER RESULT')).toBeTruthy()
    expect(screen.queryByText('Lovely view and fresh fish')).toBeNull()
  })

  it('opens the detail view when a row is clicked', async () => {
    const item = makeItem()
    vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/admin/feedback/f1') {
        return json({
          item,
          suggestions: [],
          assignees: [],
          transitions: ['NEW', 'TRIAGED'],
          permissions: { canTriage: true, canRespond: false },
        })
      }
      if (url.startsWith('/api/admin/feedback?')) return json(inboxPayload(item))
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )

    fireEvent.click(await screen.findByTestId('feedback-row-f1'))
    expect(await screen.findByTestId('feedback-detail')).toBeTruthy()
    expect(screen.getByText('CUSTOMER FEEDBACK')).toBeTruthy()
    expect(screen.getByText('Lovely view and fresh fish')).toBeTruthy()
  })

  it('switches to the reports tab inside the feedback area', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback/reports')) return json(emptyReports())
      if (url.startsWith('/api/admin/feedback?')) return json(inboxPayload(makeItem()))
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')

    fireEvent.click(screen.getByRole('button', { name: 'REPORTS' }))
    expect(
      await screen.findByText('NO FEEDBACK YET - REPORTS APPEAR ONCE FEEDBACK IS ADDED OR IMPORTED.'),
    ).toBeTruthy()
    const reportCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).startsWith('/api/admin/feedback/reports'),
    )
    expect(String(reportCall?.[0])).toContain('venueId=v1')
  })

  it('locks a MANAGER to their venue and hides write buttons without grants', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback?')) {
        return json(inboxPayload(makeItem(), { canTriage: false, canImport: false, canRespond: false }))
      }
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="MANAGER"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')
    expect(screen.queryByLabelText('VENUE FILTER')).toBeNull()
    expect(screen.queryByRole('button', { name: '+ ADD FEEDBACK' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'IMPORT CSV' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'SOURCES' })).toBeNull()
    expect(String(fetchMock.mock.calls[0][0])).toContain('venueId=v1')
  })

  it('keeps a MANAGER import summary visible after the parent inbox reloads', async () => {
    let inboxCalls = 0
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/import?') && method === 'GET') {
        return json({ venueId: 'v1', items: [], existing: [], presets: [] })
      }
      if (url === '/api/admin/feedback/import' && method === 'POST') {
        return json({ created: 1, updated: 0, revived: 0, skipped: 0, warnings: [] }, 201)
      }
      if (url.startsWith('/api/admin/feedback?')) {
        inboxCalls += 1
        return json(inboxPayload(makeItem(), { canTriage: false, canImport: true, canRespond: false }))
      }
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="MANAGER"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')

    fireEvent.click(screen.getByRole('button', { name: 'IMPORT CSV' }))
    await screen.findByLabelText('CSV TEXT')
    fireEvent.change(screen.getByLabelText('CSV TEXT'), {
      target: {
        value: [
          'Reviewer Name,Star Rating,Review Text,Review Date',
          'Jane Doe,5,Great meal,2026-12-01',
        ].join('\n'),
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'PREVIEW' }))
    expect(await screen.findByText('Jane Doe · 5/5')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'IMPORT SELECTED' }))

    expect(await screen.findByTestId('feedback-import-summary')).toBeTruthy()
    // onImported() triggers a parent inbox reload; wait for that re-render.
    await waitFor(() => expect(inboxCalls).toBeGreaterThanOrEqual(2))
    expect(screen.getByTestId('feedback-import-summary').textContent).toContain(
      'IMPORTED 1 · SKIPPED 0 · WARNINGS 0',
    )
    expect(screen.getByRole('button', { name: 'DONE' })).toBeTruthy()
    expect(screen.queryByLabelText('CSV TEXT')).toBeNull()
    expect(
      fetchMock.mock.calls.filter(
        (call) => String(call[0]) === '/api/admin/feedback/import' && (call[1] as RequestInit).method === 'POST',
      ),
    ).toHaveLength(1)
  })

  it('switches to the SOURCES tab and loads the feedback connectors panel', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback/connectors?')) {
        return json({
          venueId: 'v1',
          canEdit: true,
          notice: 'UNOFFICIAL AUTO-IMPORT - EXISTING FEEDBACK IS NEVER DELETED.',
          resdiary: { csvOnly: true, note: 'RESDIARY STAYS CSV-ONLY.' },
          connectors: [],
          recentRuns: [],
        })
      }
      if (url.startsWith('/api/admin/feedback?')) return json(inboxPayload(makeItem()))
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')

    fireEvent.click(screen.getByRole('button', { name: 'SOURCES' }))
    expect(await screen.findByTestId('feedback-connector-DISHCULT')).toBeTruthy()
    expect(screen.getByTestId('feedback-connectors-notice').textContent).toContain('UNOFFICIAL AUTO-IMPORT')
    expect(screen.getByTestId('feedback-connector-resdiary').textContent).toContain('RESDIARY')
    const connectorsCall = fetchMock.mock.calls.find((call) =>
      String(call[0]).startsWith('/api/admin/feedback/connectors?'),
    )
    expect(String(connectorsCall?.[0])).toContain('venueId=v1')
  })

  it('opens the SOURCES tab directly from the initialTab param', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback/connectors?')) {
        return json({
          venueId: 'v1',
          connectors: [],
          resdiary: { csvOnly: true, note: 'RESDIARY STAYS CSV-ONLY.' },
          recentRuns: [],
        })
      }
      if (url.startsWith('/api/admin/feedback?')) return json(inboxPayload(makeItem()))
      return json({}, 404)
    })
    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="sources"
      />,
    )
    expect(await screen.findByTestId('feedback-connector-DISHCULT')).toBeTruthy()
  })

  it('keeps a MANAGER capture draft when the inbox reloads in the background', async () => {
    let inboxCalls = 0
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback?')) {
        inboxCalls += 1
        return json(inboxPayload(makeItem(), { canTriage: true, canImport: false, canRespond: false }))
      }
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="MANAGER"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')

    fireEvent.click(screen.getByRole('button', { name: '+ ADD FEEDBACK' }))
    await screen.findByLabelText('AUTHOR')
    fireEvent.change(screen.getByLabelText('AUTHOR'), { target: { value: 'Jane Manager Draft' } })
    fireEvent.change(screen.getByLabelText('FEEDBACK TEXT'), {
      target: { value: 'Draft that must survive a background reload' },
    })

    // Changing a filter reloads the parent inbox while the capture modal stays open.
    fireEvent.change(screen.getByLabelText('SOURCE FILTER'), { target: { value: 'GOOGLE' } })
    await waitFor(() => expect(inboxCalls).toBeGreaterThanOrEqual(2))

    expect((screen.getByLabelText('AUTHOR') as HTMLInputElement).value).toBe('Jane Manager Draft')
    expect((screen.getByLabelText('FEEDBACK TEXT') as HTMLTextAreaElement).value).toBe(
      'Draft that must survive a background reload',
    )
  })

  it('shows the REQUESTS tab only with feedback.requests.view and mounts the panel', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback/review-requests?')) {
        return json({
          venueId: 'v1',
          venueIds: ['v1'],
          venue: { id: 'v1', name: 'Demo', googleReviewUrl: 'https://g.page/r/x', cooldownDays: 30 },
          requests: [],
          report: buildReviewRequestReport([]),
          permissions: { canManage: true, canViewGiftCards: true, canIssueGiftCards: true },
        })
      }
      if (url.startsWith('/api/admin/feedback/review-request-opt-outs?')) {
        return json({ venueId: 'v1', optOuts: [], permissions: { canManage: true } })
      }
      if (url.startsWith('/api/admin/feedback/review-request-templates?')) {
        return json({ venueId: 'v1', templates: [], permissions: { canManage: true } })
      }
      if (url.startsWith('/api/admin/feedback/review-request-qr?')) {
        return json({
          venueId: 'v1',
          url: 'https://g.page/r/x',
          qrDataUrl: 'data:image/png;base64,AAAA',
        })
      }
      if (url.startsWith('/api/admin/feedback?')) {
        return json(
          inboxPayload(makeItem(), {
            canTriage: true,
            canImport: false,
            canRespond: false,
            canViewRequests: true,
            canManageRequests: true,
          }),
        )
      }
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="ADMIN"
        initialTab="inbox"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')
    fireEvent.click(screen.getByRole('button', { name: 'REQUESTS' }))
    expect(await screen.findByTestId('review-requests-panel')).toBeTruthy()
    expect(
      fetchMock.mock.calls.some((call) =>
        String(call[0]).startsWith('/api/admin/feedback/review-requests?venueId=v1'),
      ),
    ).toBe(true)
  })

  it('shows the REQUESTS tab for a requests-only manager (no inbox grant) and a clear notice when the inbox is denied', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback/review-requests?')) {
        return json({
          venueId: 'v1',
          venueIds: ['v1'],
          venue: { id: 'v1', name: 'Demo', googleReviewUrl: 'https://g.page/r/x', cooldownDays: 30 },
          requests: [],
          report: buildReviewRequestReport([]),
          permissions: { canManage: true, canViewGiftCards: true, canIssueGiftCards: true },
        })
      }
      if (url.startsWith('/api/admin/feedback/review-request-opt-outs?')) {
        return json({ venueId: 'v1', optOuts: [], permissions: { canManage: true } })
      }
      if (url.startsWith('/api/admin/feedback/review-request-templates?')) {
        return json({ venueId: 'v1', templates: [], permissions: { canManage: true } })
      }
      if (url.startsWith('/api/admin/feedback/review-request-qr?')) {
        return json({
          venueId: 'v1',
          url: 'https://g.page/r/x',
          qrDataUrl: 'data:image/png;base64,AAAA',
        })
      }
      if (url.startsWith('/api/admin/feedback?')) {
        return json({ error: 'Forbidden' }, 403)
      }
      return json({}, 404)
    })

    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="MANAGER"
        initialTab="requests"
        initialCanViewRequests
        initialCanManageRequests
      />,
    )
    expect(await screen.findByTestId('review-requests-panel')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'REQUESTS' })).toBeTruthy()
    expect(screen.queryByText('FEEDBACK INBOX REQUIRES THE feedback.inbox.view GRANT')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'INBOX' }))
    expect(
      await screen.findByText('FEEDBACK INBOX REQUIRES THE feedback.inbox.view GRANT'),
    ).toBeTruthy()
  })

  it('hides the REQUESTS tab without the view grant and falls back to the inbox', async () => {
    vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.startsWith('/api/admin/feedback?')) {
        return json(inboxPayload(makeItem(), { canTriage: true, canImport: false, canRespond: false }))
      }
      return json({}, 404)
    })
    render(
      <FeedbackClient
        venueId="v1"
        venues={VENUES}
        today="2026-12-21"
        role="MANAGER"
        initialTab="requests"
      />,
    )
    await screen.findByText('Lovely view and fresh fish')
    expect(screen.queryByRole('button', { name: 'REQUESTS' })).toBeNull()
    expect(screen.queryByTestId('review-requests-panel')).toBeNull()
  })
})
