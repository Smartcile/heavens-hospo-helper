import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FeedbackDetail } from '@/components/admin/FeedbackDetail'
import type { FeedbackItemView } from '@/lib/feedback'
import type { LinkSuggestion } from '@/lib/feedback-links'

const reviewModalMocks = vi.hoisted(() => ({ calls: [] as Record<string, unknown>[] }))
vi.mock('@/components/admin/ReviewRequestModal', () => ({
  ReviewRequestModal: (props: Record<string, unknown>) => {
    reviewModalMocks.calls.push(props)
    return null
  },
}))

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
    authorEmail: 'jane@example.com',
    authorPhone: null,
    rating: 1,
    ratingScale: 5,
    subscores: { Food: 2 },
    body: 'Cold food and I felt ill',
    receivedAt: '2026-12-01T00:00:00.000Z',
    receivedDay: '2026-12-01',
    serviceDate: '2026-11-30',
    sourceUrl: 'https://maps.example/r/1',
    payload: null,
    status: 'NEW',
    riskFlag: true,
    riskReason: 'CUSTOMER ALLEGATION - RISK WORDING "ILL" (NOT CONFIRMED)',
    assigneeId: null,
    assigneeName: null,
    dueAt: null,
    history: [
      { at: '2026-12-01T00:00:00.000Z', type: 'CREATED', by: 'u1', byName: 'Admin User', note: 'CAPTURED MANUALLY' },
    ],
    openFollowUps: [
      {
        id: 'f-up-1',
        note: 'Call the guest',
        dueAt: '2026-12-05',
        createdAt: '2026-12-02T00:00:00.000Z',
        createdBy: 'Ana Lee',
      },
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

const SUGGESTION: LinkSuggestion = {
  kind: 'CUSTOMER',
  id: 'c1',
  label: 'Jane Smith',
  meta: 'CUSTOMER',
  method: 'EMAIL',
  confidence: 'HIGH',
}

function detailPayload(
  item: FeedbackItemView = makeItem(),
  overrides: Partial<{
    suggestions: LinkSuggestion[]
    assignees: { id: string; name: string }[]
    transitions: string[]
    permissions: { canTriage: boolean; canRespond: boolean; canManageRequests?: boolean }
  }> = {},
) {
  return {
    item,
    suggestions: overrides.suggestions ?? [SUGGESTION],
    assignees: overrides.assignees ?? [{ id: 's1', name: 'Ana Lee' }],
    transitions: overrides.transitions ?? ['NEW', 'TRIAGED', 'NEEDS_RESPONSE', 'RESPONDED', 'RESOLVED', 'ARCHIVED'],
    permissions: overrides.permissions ?? { canTriage: true, canRespond: true },
  }
}

function mockDetailFetch(detail = detailPayload()) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url === '/api/admin/feedback/f1' && method === 'GET') return json(detail)
    if (url === '/api/admin/feedback/f1' && method === 'PATCH') return json({ item: detail.item })
    if (url === '/api/admin/feedback/f1/link' && method === 'POST') return json({ item: detail.item })
    if (url === '/api/admin/feedback/f1' && method === 'DELETE') return json({ ok: true })
    return json({ error: 'UNEXPECTED' }, 404)
  })
}

function callsWithMethod(fetchMock: ReturnType<typeof mockDetailFetch>, method: string) {
  return fetchMock.mock.calls.filter((call) => ((call[1] as RequestInit | undefined)?.method ?? 'GET') === method)
}

function bodyOf(call: unknown[]): Record<string, unknown> {
  return JSON.parse(String((call[1] as RequestInit).body)) as Record<string, unknown>
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('FeedbackDetail', () => {
  it('shows email metadata from the stored payload', async () => {
    const item = makeItem({
      source: 'EMAIL',
      payload: {
        subject: 'Cold food complaint',
        fromName: 'Jane',
        fromEmail: 'jane@example.com',
        dateHeader: 'Mon, 21 Dec 2026 10:00:00 +1300',
        messageId: '<abc@example.com>',
      },
    })
    mockDetailFetch(detailPayload(item))
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')
    const metadata = screen.getByTestId('feedback-email-metadata')
    expect(metadata.textContent).toContain('SUBJECT')
    expect(metadata.textContent).toContain('Cold food complaint')
    expect(metadata.textContent).toContain('jane@example.com')
    expect(metadata.textContent).toContain('Mon, 21 Dec 2026 10:00:00 +1300')
  })

  it('shows a deleted banner and restores a soft-deleted item', async () => {
    const deletedItem = makeItem({ deletedAt: '2026-12-02T00:00:00.000Z' })
    const fetchMock = mockDetailFetch(detailPayload(deletedItem))
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    expect(await screen.findByTestId('deleted-banner')).toBeTruthy()
    expect(screen.queryByText('TRIAGE')).toBeNull()
    expect(screen.queryByRole('button', { name: 'DELETE FEEDBACK' })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'RESTORE FEEDBACK' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1))
    expect(bodyOf(callsWithMethod(fetchMock, 'PATCH')[0])).toEqual({ action: 'RESTORE' })
    expect(await screen.findByText('FEEDBACK RESTORED')).toBeTruthy()
  })

  it('disables SAVE RISK until the risk flag or reason changes', async () => {
    mockDetailFetch(detailPayload(makeItem({ riskFlag: false, riskReason: null })))
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')
    const saveRisk = screen.getByRole('button', { name: 'SAVE RISK' }) as HTMLButtonElement
    expect(saveRisk.disabled).toBe(true)
    fireEvent.click(screen.getByLabelText('RISK FLAG'))
    expect(saveRisk.disabled).toBe(false)
  })

  it('keeps note, follow-up and response drafts when a PATCH fails', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url === '/api/admin/feedback/f1' && method === 'GET') return json(detailPayload())
      if (url === '/api/admin/feedback/f1' && method === 'PATCH') return json({ error: 'SAVE FAILED' }, 500)
      return json({}, 404)
    })
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    fireEvent.change(screen.getByLabelText('ADD NOTE'), { target: { value: 'Keep this note' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD NOTE' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1))
    expect(await screen.findByText('SAVE FAILED')).toBeTruthy()
    expect((screen.getByLabelText('ADD NOTE') as HTMLTextAreaElement).value).toBe('Keep this note')

    fireEvent.change(screen.getByLabelText('FOLLOW-UP NOTE'), { target: { value: 'Keep this follow-up' } })
    fireEvent.click(screen.getByRole('button', { name: 'RAISE FOLLOW-UP' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(2))
    expect((screen.getByLabelText('FOLLOW-UP NOTE') as HTMLTextAreaElement).value).toBe('Keep this follow-up')

    fireEvent.change(screen.getByLabelText('RESPONSE'), { target: { value: 'Keep this response' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOG RESPONSE' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(3))
    expect((screen.getByLabelText('RESPONSE') as HTMLTextAreaElement).value).toBe('Keep this response')
  })

  it('renders the feedback, risk allegation banner, suggestions and history', async () => {
    mockDetailFetch()
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)

    expect(await screen.findByTestId('feedback-detail')).toBeTruthy()
    expect(screen.getByText('Cold food and I felt ill')).toBeTruthy()
    expect(screen.getByText('RISK FLAG - CUSTOMER ALLEGATION (NOT CONFIRMED)')).toBeTruthy()
    expect(screen.getByText(/RISK WORDING "ILL"/)).toBeTruthy()
    expect(screen.getByText('CUSTOMER ALLEGATION - NOT CONFIRMED')).toBeTruthy()
    expect(screen.getByText('Food: 2')).toBeTruthy()
    expect(screen.getByText('CUSTOMER FEEDBACK')).toBeTruthy()
    expect(screen.getByTestId('risk-banner')).toBeTruthy()
    expect(screen.getByText('CUSTOMER · Jane Smith · MATCHED BY EMAIL (HIGH)')).toBeTruthy()
  })

  it('shows stars beside the numeric rating in the detail metadata', async () => {
    mockDetailFetch()
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    expect(screen.getByText('RATING 1/5')).toBeTruthy()
    const stars = screen.getByRole('img', { name: '1 out of 5 stars' })
    expect(stars.getAttribute('data-testid')).toBe('feedback-stars')
    expect(Array.from(stars.querySelectorAll('[data-star]')).map((slot) => slot.getAttribute('data-star'))).toEqual([
      'full',
      'empty',
      'empty',
      'empty',
      'empty',
    ])
  })

  it('omits stars in the detail metadata when the item has no rating', async () => {
    mockDetailFetch(detailPayload(makeItem({ rating: null, ratingScale: null })))
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    expect(screen.getByText('RATING NO RATING')).toBeTruthy()
    expect(screen.queryByTestId('feedback-stars')).toBeNull()
  })

  it('shows a placeholder and keeps the rating/stars for a rating-only item', async () => {
    mockDetailFetch(
      detailPayload(
        makeItem({ body: '', rating: 3, ratingScale: 5, riskFlag: false, riskReason: null }),
      ),
    )
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    expect(screen.getByText('RATING ONLY - NO REVIEW TEXT')).toBeTruthy()
    expect(screen.getByText('RATING 3/5')).toBeTruthy()
    const stars = screen.getByRole('img', { name: '3 out of 5 stars' })
    expect(Array.from(stars.querySelectorAll('[data-star]')).map((slot) => slot.getAttribute('data-star'))).toEqual([
      'full',
      'full',
      'full',
      'empty',
      'empty',
    ])
  })

  it('confirms link suggestions and unlinks existing records', async () => {
    const item = makeItem({
      customerId: 'c1',
      linkMethod: 'EMAIL',
      links: { customer: { id: 'c1', label: 'Jane Smith' }, booking: null, event: null, wooOrder: null },
    })
    const fetchMock = mockDetailFetch(detailPayload(item))
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    expect(screen.getByText('CUSTOMER: Jane Smith')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'LINK CUSTOMER Jane Smith' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(1))
    const linkCall = callsWithMethod(fetchMock, 'POST')[0]
    expect(String(linkCall[0])).toBe('/api/admin/feedback/f1/link')
    expect(bodyOf(linkCall)).toEqual({ customerId: 'c1', method: 'EMAIL' })
    expect(await screen.findByText('LINK CONFIRMED')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'UNLINK CUSTOMER' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'POST')).toHaveLength(2))
    expect(bodyOf(callsWithMethod(fetchMock, 'POST')[1])).toEqual({ customerId: null })
    expect(await screen.findByText('LINK CLEARED')).toBeTruthy()
  })

  it('patches status, assignee, risk, notes and follow-ups', async () => {
    const fetchMock = mockDetailFetch()
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    fireEvent.click(screen.getByRole('button', { name: 'MARK TRIAGED' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1))
    expect(bodyOf(callsWithMethod(fetchMock, 'PATCH')[0])).toEqual({ status: 'TRIAGED' })
    expect(await screen.findByText('STATUS SET TO TRIAGED')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('ASSIGNEE'), { target: { value: 's1' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE ASSIGNEE' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(2))
    expect(bodyOf(callsWithMethod(fetchMock, 'PATCH')[1])).toEqual({ assigneeId: 's1' })
    expect(await screen.findByText('ASSIGNEE UPDATED')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('ADD NOTE'), { target: { value: 'Called the guest' } })
    fireEvent.click(screen.getByRole('button', { name: 'ADD NOTE' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(3))
    expect(bodyOf(callsWithMethod(fetchMock, 'PATCH')[2])).toEqual({ note: 'Called the guest' })
    expect(await screen.findByText('NOTE ADDED')).toBeTruthy()

    fireEvent.change(screen.getByLabelText('FOLLOW-UP NOTE'), { target: { value: 'Check the kitchen' } })
    fireEvent.click(screen.getByRole('button', { name: 'RAISE FOLLOW-UP' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(4))
    expect(bodyOf(callsWithMethod(fetchMock, 'PATCH')[3])).toEqual({
      followUp: { note: 'Check the kitchen', dueAt: null },
    })
    expect(await screen.findByText('FOLLOW-UP RAISED')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'CLOSE FOLLOW-UP f-up-1' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(5))
    expect(bodyOf(callsWithMethod(fetchMock, 'PATCH')[4])).toEqual({ closeFollowUpId: 'f-up-1' })
    expect(await screen.findByText('FOLLOW-UP CLOSED')).toBeTruthy()
  })

  it('clears the risk flag when unchecked', async () => {
    const fetchMock = mockDetailFetch()
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    fireEvent.click(screen.getByLabelText('RISK FLAG'))
    fireEvent.click(screen.getByRole('button', { name: 'SAVE RISK' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1))
    expect(bodyOf(callsWithMethod(fetchMock, 'PATCH')[0])).toEqual({ riskFlag: false, riskReason: null })
  })

  it('logs a response posted elsewhere without any public posting call', async () => {
    const fetchMock = mockDetailFetch()
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    expect(screen.getByText('RECORDS A RESPONSE POSTED ELSEWHERE - THE APP NEVER POSTS PUBLICLY.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('RESPONSE'), { target: { value: 'Thanks for the feedback' } })
    fireEvent.click(screen.getByRole('button', { name: 'LOG RESPONSE' }))

    await waitFor(() => expect(callsWithMethod(fetchMock, 'PATCH')).toHaveLength(1))
    const patch = callsWithMethod(fetchMock, 'PATCH')[0]
    expect(String(patch[0])).toBe('/api/admin/feedback/f1')
    expect(bodyOf(patch)).toEqual({ response: 'Thanks for the feedback' })
    expect(await screen.findByText('RESPONSE LOGGED')).toBeTruthy()
    // Only the local admin route is called; nothing is sent to a review platform.
    for (const call of fetchMock.mock.calls) {
      expect(String(call[0])).toMatch(/^\/api\/admin\/feedback\/f1/)
    }
  })

  it('hides triage controls and response logging without the matching grants', async () => {
    mockDetailFetch(detailPayload(makeItem(), { permissions: { canTriage: false, canRespond: false } }))
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    expect(screen.getByText('TRIAGE PERMISSION REQUIRED TO CHANGE STATUS')).toBeTruthy()
    expect(screen.getByText('LOG RESPONSES GRANT REQUIRED TO RECORD A RESPONSE POSTED ELSEWHERE.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'MARK TRIAGED' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'LOG RESPONSE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'LINK CUSTOMER Jane Smith' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'DELETE FEEDBACK' })).toBeNull()
  })

  it('navigates back and confirms a soft delete', async () => {
    const onBack = vi.fn()
    const fetchMock = mockDetailFetch()
    render(<FeedbackDetail itemId="f1" onBack={onBack} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    fireEvent.click(screen.getByRole('button', { name: 'DELETE FEEDBACK' }))
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRM DELETE' }))
    await waitFor(() => expect(callsWithMethod(fetchMock, 'DELETE')).toHaveLength(1))
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1))
  })

  it('offers REVIEW REQUEST for a 1-star item when feedback.requests.manage is granted', async () => {
    reviewModalMocks.calls.length = 0
    mockDetailFetch(
      detailPayload(makeItem({ rating: 1, ratingScale: 5, customerId: 'c1' }), {
        permissions: { canTriage: true, canRespond: true, canManageRequests: true },
      }),
    )
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')

    const button = screen.getByRole('button', { name: 'REVIEW REQUEST' })
    fireEvent.click(button)
    const open = reviewModalMocks.calls.find((call) => call.isOpen === true)
    expect(open).toBeTruthy()
    expect(open?.subject).toMatchObject({
      venueId: 'v1',
      feedbackItemId: 'f1',
      customerId: 'c1',
      name: 'Jane Doe',
      email: 'jane@example.com',
      visitDate: '2026-11-30',
    })
  })

  it('hides REVIEW REQUEST without the manage grant', async () => {
    mockDetailFetch(
      detailPayload(makeItem(), {
        permissions: { canTriage: true, canRespond: true, canManageRequests: false },
      }),
    )
    render(<FeedbackDetail itemId="f1" onBack={() => {}} onChanged={() => {}} />)
    await screen.findByTestId('feedback-detail')
    expect(screen.queryByRole('button', { name: 'REVIEW REQUEST' })).toBeNull()
  })
})
