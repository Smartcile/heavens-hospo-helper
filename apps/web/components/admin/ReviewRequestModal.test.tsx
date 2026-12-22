import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { ReviewRequestModal } from '@/components/admin/ReviewRequestModal'
import { DEFAULT_REVIEW_REQUEST_BODY } from '@/lib/review-requests'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

const SUBJECT = {
  venueId: 'v1',
  customerId: 'c1',
  name: 'Jane Doe',
  email: 'jane@example.com',
  phone: '021 555 1234',
  visitDate: '2026-12-05',
}

const VENUE_PAYLOAD = {
  venue: {
    id: 'v1',
    name: 'Harbour',
    googleReviewUrl: 'https://g.page/r/harbour',
    cooldownDays: 30,
  },
  vouchers: [
    { id: 'gc1', number: '20260001', amount: 50, status: 'SENT', customerName: 'Jane Doe' },
  ],
  permissions: { canManage: true, canViewGiftCards: true, canIssueGiftCards: true },
}

function createdFromBody(body: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
  const channel = String(body.channel ?? 'EMAIL')
  return {
    id: 'r1',
    venueId: 'v1',
    customerId: body.customerId ?? null,
    eventId: null,
    bookingId: null,
    feedbackItemId: null,
    templateId: null,
    templateName: 'NEUTRAL DEFAULT',
    recipientName: body.recipientName ?? null,
    recipientEmail: body.recipientEmail ?? null,
    recipientKey: 'email:jane@example.com',
    subject: 'Thank you for visiting Harbour',
    renderedSubject: 'Thank you for visiting Harbour',
    renderedBody:
      'Hi Jane Doe, thank you for visiting Harbour on 2026-12-05: https://g.page/r/harbour',
    channel,
    status: 'REQUESTED',
    suppressionKey: 'email:jane@example.com',
    cooldownUntil: '2027-01-04T00:00:00.000Z',
    sentAt: null,
    openedAt: null,
    reviewedAt: null,
    declinedAt: null,
    voucherGiftCardId: null,
    voucher: null,
    remindersSent: 0,
    createdById: 'u1',
    createdByName: 'Admin',
    history: [{ at: '2026-12-05T00:00:00.000Z', type: 'CREATED' }],
    createdAt: '2026-12-05T00:00:00.000Z',
    updatedAt: '2026-12-05T00:00:00.000Z',
    deletedAt: null,
    links: { customer: null, event: null, booking: null, feedbackItem: null },
    ...overrides,
  }
}

function installFetch(options: { postStatus?: number; postBody?: unknown } = {}) {
  const posts: Record<string, unknown>[] = []
  const sends: Record<string, unknown>[] = []
  const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    if (url.startsWith('/api/admin/feedback/review-requests?') && method === 'GET') {
      return json(VENUE_PAYLOAD)
    }
    if (url.startsWith('/api/admin/feedback/review-request-templates?') && method === 'GET') {
      return json({
        venueId: 'v1',
        venueIds: ['v1'],
        templates: [],
        permissions: { canManage: true },
      })
    }
    if (url === '/api/admin/feedback/review-requests' && method === 'POST') {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>
      posts.push(body)
      if (options.postStatus && options.postStatus >= 400) {
        return json(options.postBody ?? { error: 'REQUEST FAILED' }, options.postStatus)
      }
      return json(
        {
          request: createdFromBody(body, (options.postBody as Record<string, unknown>) ?? {}),
        },
        201,
      )
    }
    if (url === '/api/admin/feedback/review-requests/r1/send' && method === 'POST') {
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {}
      sends.push(body)
      return json({
        request: createdFromBody(
          { channel: url.includes('r1') ? 'EMAIL' : 'EMAIL' },
          { status: 'SENT', sentAt: '2026-12-05T01:00:00.000Z' },
        ),
      })
    }
    return json({ error: 'UNEXPECTED' }, 404)
  })
  return { fetchMock, posts, sends }
}

function renderModal(subject = SUBJECT, onCreated?: (request: unknown) => void) {
  return render(
    <ReviewRequestModal isOpen onClose={() => {}} subject={subject} onCreated={onCreated} />,
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ReviewRequestModal', () => {
  it('prefills neutral copy, previews merged fields and posts NONE voucher by default', async () => {
    const { posts } = installFetch()
    const onCreated = vi.fn()
    renderModal(SUBJECT, onCreated)

    await waitFor(() =>
      expect(screen.getByTestId('review-request-preview').textContent).toContain(
        'Hi Jane Doe, thank you for your recent visit to Harbour on 2026-12-05',
      ),
    )
    expect(screen.getByTestId('review-request-preview').textContent).toContain(
      'https://g.page/r/harbour',
    )
    expect((screen.getByLabelText('RECIPIENT EMAIL') as HTMLInputElement).value).toBe(
      'jane@example.com',
    )
    expect((screen.getByLabelText('VOUCHER') as HTMLSelectElement).value).toBe('NONE')
    expect((screen.getByLabelText('MESSAGE') as HTMLTextAreaElement).value).toBe(
      DEFAULT_REVIEW_REQUEST_BODY,
    )

    fireEvent.click(screen.getByRole('button', { name: 'CREATE REQUEST' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toMatchObject({
      venueId: 'v1',
      channel: 'EMAIL',
      customerId: 'c1',
      recipientEmail: 'jane@example.com',
      visitDate: '2026-12-05',
      voucher: { mode: 'NONE' },
    })
    expect(String(posts[0].idempotencyKey)).toMatch(/^rr_/)
    await waitFor(() => expect(onCreated).toHaveBeenCalled())
    expect(await screen.findByTestId('review-request-delivery')).toBeTruthy()
    expect(screen.getByTestId('review-request-email')).toBeTruthy()
  })

  it('never issues a new voucher without the explicit confirm checkbox', async () => {
    const { posts } = installFetch()
    renderModal()
    await waitFor(() =>
      expect(screen.getByTestId('review-request-preview').textContent).toContain('Harbour'),
    )

    fireEvent.change(screen.getByLabelText('VOUCHER'), { target: { value: 'ISSUE_NEW' } })
    fireEvent.change(screen.getByLabelText('VOUCHER AMOUNT'), { target: { value: '50' } })
    const create = screen.getByRole('button', { name: 'CREATE REQUEST' }) as HTMLButtonElement
    expect(create.disabled).toBe(true)

    fireEvent.click(screen.getByLabelText('CONFIRM ISSUE NEW VOUCHER'))
    expect(create.disabled).toBe(false)
    fireEvent.click(create)

    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].voucher).toEqual({
      mode: 'ISSUE_NEW',
      amount: 50,
      message: null,
      confirmIssue: true,
    })
  })

  it('links an existing issued/sent voucher (no new issue)', async () => {
    const { posts } = installFetch()
    renderModal()
    await waitFor(() =>
      expect(screen.getByTestId('review-request-preview').textContent).toContain('Harbour'),
    )
    fireEvent.change(screen.getByLabelText('VOUCHER'), { target: { value: 'EXISTING' } })
    fireEvent.change(screen.getByLabelText('VOUCHER CARD'), { target: { value: 'gc1' } })
    fireEvent.click(screen.getByRole('button', { name: 'CREATE REQUEST' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0].voucher).toEqual({ mode: 'EXISTING', giftCardId: 'gc1' })
  })

  it('shows the server suppression error (409) inline', async () => {
    installFetch({
      postStatus: 409,
      postBody: { error: 'RECIPIENT HAS OPTED OUT OF REVIEW REQUESTS', code: 'OPT_OUT' },
    })
    renderModal()
    await waitFor(() =>
      expect(screen.getByTestId('review-request-preview').textContent).toContain('Harbour'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'CREATE REQUEST' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      'RECIPIENT HAS OPTED OUT OF REVIEW REQUESTS',
    )
  })

  it('shows the server ineligibility reason (422) inline', async () => {
    installFetch({
      postStatus: 422,
      postBody: {
        error: 'THIS CUSTOMER\'S LAST COMPLETED VISIT IS OUTSIDE THE 30-DAY RECENCY WINDOW',
        code: 'OUT_OF_WINDOW',
      },
    })
    renderModal()
    await waitFor(() =>
      expect(screen.getByTestId('review-request-preview').textContent).toContain('Harbour'),
    )
    fireEvent.click(screen.getByRole('button', { name: 'CREATE REQUEST' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "THIS CUSTOMER'S LAST COMPLETED VISIT IS OUTSIDE THE 30-DAY RECENCY WINDOW",
    )
  })

  it('shows the LINK delivery step with plain Google URL + MARK SENT', async () => {
    const fetchMock = vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith('/api/admin/feedback/review-requests?') && method === 'GET') {
        return json(VENUE_PAYLOAD)
      }
      if (url.startsWith('/api/admin/feedback/review-request-templates?') && method === 'GET') {
        return json({ templates: [], permissions: { canManage: true } })
      }
      if (url === '/api/admin/feedback/review-requests' && method === 'POST') {
        return json(
          {
            request: createdFromBody({ channel: 'LINK', recipientEmail: 'jane@example.com' }, { channel: 'LINK' }),
          },
          201,
        )
      }
      if (url === '/api/admin/feedback/review-requests/r1/send' && method === 'POST') {
        return json({
          request: createdFromBody({ channel: 'LINK' }, { channel: 'LINK', status: 'SENT' }),
        })
      }
      return json({ error: 'UNEXPECTED' }, 404)
    })
    renderModal({ ...SUBJECT })
    await waitFor(() =>
      expect(screen.getByTestId('review-request-preview').textContent).toContain('Harbour'),
    )
    fireEvent.change(screen.getByLabelText('CHANNEL'), { target: { value: 'LINK' } })
    fireEvent.click(screen.getByRole('button', { name: 'CREATE REQUEST' }))

    const linkBox = await screen.findByTestId('review-request-link')
    expect(linkBox.textContent).toContain('https://g.page/r/harbour')
    fireEvent.click(screen.getByRole('button', { name: 'MARK SENT' }))
    expect(await screen.findByTestId('review-request-sent')).toBeTruthy()
    expect(
      fetchMock.mock.calls.some(
        (call) =>
          String(call[0]) === '/api/admin/feedback/review-requests/r1/send' &&
          (call[1] as RequestInit)?.method === 'POST',
      ),
    ).toBe(true)
  })
})
