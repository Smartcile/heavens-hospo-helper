import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ReviewRequestTemplatesPanel } from '@/components/admin/ReviewRequestTemplatesPanel'
import {
  DEFAULT_REVIEW_REQUEST_BODY,
  DEFAULT_REVIEW_REQUEST_SUBJECT,
} from '@/lib/review-requests'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

const TEMPLATE = {
  id: 't1',
  venueId: 'v1',
  name: 'THANK YOU EMAIL',
  channel: 'EMAIL',
  subject: 'Thank you for visiting {{venue_name}}',
  body: 'Hi {{customer_name}}, see {{review_url}}',
  isActive: true,
  history: [],
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  deletedAt: null,
}

function installFetch(options: { postResult?: { status: number; body: unknown } } = {}) {
  const calls: { url: string; method: string; body?: Record<string, unknown> }[] = []
  vi.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
    calls.push({ url, method, body })
    if (url.startsWith('/api/admin/feedback/review-request-templates?') && method === 'GET') {
      return json({
        venueId: 'v1',
        venueIds: ['v1'],
        templates: [TEMPLATE],
        permissions: { canManage: true },
      })
    }
    if (url === '/api/admin/feedback/review-request-templates' && method === 'POST') {
      if (options.postResult) {
        return json(options.postResult.body, options.postResult.status)
      }
      return json({ template: { ...TEMPLATE, ...(body ?? {}), id: 't-new' } }, 201)
    }
    return json({ ok: true })
  })
  return calls
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ReviewRequestTemplatesPanel', () => {
  it('lists venue templates and creates one from the neutral default copy', async () => {
    const calls = installFetch()
    render(<ReviewRequestTemplatesPanel venueId="v1" venueName="Harbour" />)

    const row = await screen.findByTestId('review-request-template-row-t1')
    expect(row.textContent).toContain('THANK YOU EMAIL')
    expect(row.textContent).toContain('EMAIL')
    expect(row.textContent).toContain('ACTIVE')

    fireEvent.click(screen.getByRole('button', { name: '+ NEW TEMPLATE' }))
    const form = screen.getByTestId('review-request-template-form')
    fireEvent.change(within(form).getByLabelText('TEMPLATE NAME'), {
      target: { value: 'Harbour follow up' },
    })
    fireEvent.click(within(form).getByRole('button', { name: 'USE NEUTRAL DEFAULT COPY' }))
    expect(within(form).getByTestId('review-request-template-preview').textContent).toContain(
      'Thank you for visiting Harbour',
    )
    fireEvent.click(within(form).getByRole('button', { name: 'CREATE TEMPLATE' }))

    await waitFor(() =>
      expect(calls.some((call) => call.method === 'POST' && call.url.endsWith('/review-request-templates'))).toBe(true),
    )
    const post = calls.find((call) => call.method === 'POST')
    expect(post?.body).toMatchObject({
      venueId: 'v1',
      name: 'Harbour follow up',
      channel: 'EMAIL',
      subject: DEFAULT_REVIEW_REQUEST_SUBJECT,
      body: DEFAULT_REVIEW_REQUEST_BODY,
      isActive: true,
    })
  })

  it('shows a server 422 compliance rejection inline', async () => {
    installFetch({
      postResult: {
        status: 422,
        body: { error: 'REVIEW REQUEST COPY BLOCKED (NO REVIEW GATING OR INCENTIVE-CONDITIONAL WORDING): "5 STARS".' },
      },
    })
    render(<ReviewRequestTemplatesPanel venueId="v1" />)
    await screen.findByTestId('review-request-template-row-t1')
    fireEvent.click(screen.getByRole('button', { name: '+ NEW TEMPLATE' }))
    fireEvent.change(screen.getByLabelText('TEMPLATE NAME'), { target: { value: 'BAD' } })
    fireEvent.change(screen.getByLabelText('TEMPLATE BODY'), {
      target: { value: 'Leave us a 5 star review' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'CREATE TEMPLATE' }))
    const error = await screen.findByTestId('review-request-template-error')
    expect(error.textContent).toContain('BLOCKED')
  })

  it('is read-only for the aggregate view and for view-only grants', async () => {
    installFetch()
    const { unmount } = render(<ReviewRequestTemplatesPanel venueId="all" />)
    await screen.findByTestId('review-request-template-row-t1')
    expect(screen.getByText(/SELECT A SINGLE VENUE/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '+ NEW TEMPLATE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
    unmount()

    vi.restoreAllMocks()
    vi.spyOn(global, 'fetch').mockResolvedValue(
      json({
        venueId: 'v1',
        venueIds: ['v1'],
        templates: [TEMPLATE],
        permissions: { canManage: false },
      }),
    )
    render(<ReviewRequestTemplatesPanel venueId="v1" />)
    await screen.findByTestId('review-request-template-row-t1')
    expect(screen.queryByRole('button', { name: '+ NEW TEMPLATE' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'EDIT' })).toBeNull()
  })
})
