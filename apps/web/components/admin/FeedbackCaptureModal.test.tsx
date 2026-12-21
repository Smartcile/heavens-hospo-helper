import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { FeedbackCaptureModal } from '@/components/admin/FeedbackCaptureModal'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('FeedbackCaptureModal', () => {
  it('submits manual feedback with the chosen venue and default venue-local date', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async () => json({ item: { id: 'f9' } }, 201))
    const onSaved = vi.fn()
    const onClose = vi.fn()

    render(
      <FeedbackCaptureModal
        isOpen
        onClose={onClose}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        today="2026-12-21"
        onSaved={onSaved}
      />,
    )

    fireEvent.change(screen.getByLabelText('AUTHOR'), { target: { value: 'Jane Doe' } })
    fireEvent.change(screen.getByLabelText('AUTHOR EMAIL'), { target: { value: 'jane@example.com' } })
    fireEvent.change(screen.getByLabelText('RATING'), { target: { value: '5' } })
    fireEvent.change(screen.getByLabelText('FEEDBACK TEXT'), { target: { value: 'Lovely meal and view' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE FEEDBACK' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('/api/admin/feedback')
    expect((init as RequestInit).method).toBe('POST')
    const body = JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>
    expect(body).toMatchObject({
      venueId: 'v1',
      source: 'MANUAL',
      authorLabel: 'Jane Doe',
      authorEmail: 'jane@example.com',
      rating: '5',
      ratingScale: 5,
      receivedAt: '2026-12-21',
      serviceDate: null,
      sourceUrl: null,
      externalId: null,
      body: 'Lovely meal and view',
      riskFlag: false,
    })
    expect(onSaved).toHaveBeenCalledWith('f9')
    expect(onClose).toHaveBeenCalled()
  })

  it('parses a pasted email into editable fields, then submits it as EMAIL capture', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async () => json({ item: { id: 'f10' } }, 201))
    const onSaved = vi.fn()

    render(
      <FeedbackCaptureModal
        isOpen
        onClose={() => {}}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        today="2026-12-21"
        onSaved={onSaved}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'EMAIL / .EML' }))
    const rawEmail = [
      'From: Jane Doe <jane@example.com>',
      'Subject: =?UTF-8?Q?Great_meal?=',
      'Date: Mon, 21 Dec 2026 10:00:00 +1300',
      'Message-ID: <abc@example.com>',
      'Content-Type: text/plain; charset=utf-8',
      '',
      '  Lovely meal and view  ',
    ].join('\r\n')
    fireEvent.change(screen.getByLabelText('EMAIL CONTENT'), { target: { value: rawEmail } })
    fireEvent.click(screen.getByRole('button', { name: 'PARSE EMAIL' }))

    expect((screen.getByLabelText('AUTHOR') as HTMLInputElement).value).toBe('Jane Doe')
    expect((screen.getByLabelText('AUTHOR EMAIL') as HTMLInputElement).value).toBe('jane@example.com')
    expect((screen.getByLabelText('FEEDBACK TEXT') as HTMLTextAreaElement).value).toBe('Lovely meal and view')
    expect((screen.getByLabelText('RECEIVED DATE') as HTMLInputElement).value).toBe('2026-12-21')

    fireEvent.click(screen.getByRole('button', { name: 'SAVE FEEDBACK' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const init = fetchMock.mock.calls[0][1] as RequestInit
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    expect(body).toMatchObject({
      source: 'EMAIL',
      authorLabel: 'Jane Doe',
      authorEmail: 'jane@example.com',
      receivedAt: '2026-12-21',
      externalId: '<abc@example.com>',
      body: 'Lovely meal and view',
      payload: {
        subject: 'Great meal',
        fromName: 'Jane Doe',
        fromEmail: 'jane@example.com',
        dateHeader: 'Mon, 21 Dec 2026 10:00:00 +1300',
        messageId: '<abc@example.com>',
      },
    })
    expect(onSaved).toHaveBeenCalledWith('f10')
  })

  it('leaves the received date blank when the email has no Date header and blocks save until chosen', async () => {
    const fetchMock = vi
      .spyOn(global, 'fetch')
      .mockImplementation(async () => json({ item: { id: 'f11' } }, 201))
    render(
      <FeedbackCaptureModal
        isOpen
        onClose={() => {}}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        today="2026-12-21"
        onSaved={() => {}}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: 'EMAIL / .EML' }))
    const rawEmail = [
      'From: Jane Doe <jane@example.com>',
      'Subject: No date here',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Lovely meal and view',
    ].join('\r\n')
    fireEvent.change(screen.getByLabelText('EMAIL CONTENT'), { target: { value: rawEmail } })
    fireEvent.click(screen.getByRole('button', { name: 'PARSE EMAIL' }))

    expect((screen.getByLabelText('RECEIVED DATE') as HTMLInputElement).value).toBe('')
    expect(screen.getByText(/NO DATE HEADER FOUND - PICK THE RECEIVED DATE BEFORE SAVING/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'SAVE FEEDBACK' }))
    expect(await screen.findByText('RECEIVED DATE IS REQUIRED - PICK THE DATE BEFORE SAVING')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('RECEIVED DATE'), { target: { value: '2026-12-19' } })
    fireEvent.click(screen.getByRole('button', { name: 'SAVE FEEDBACK' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)) as Record<string, unknown>
    expect(body.receivedAt).toBe('2026-12-19')
  })

  it('leaves the received date blank when the email Date header is not recognised', () => {
    render(
      <FeedbackCaptureModal
        isOpen
        onClose={() => {}}
        venueId="v1"
        venues={[{ id: 'v1', name: 'Demo' }]}
        today="2026-12-21"
        onSaved={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'EMAIL / .EML' }))
    const rawEmail = [
      'From: Jane Doe <jane@example.com>',
      'Date: sometime last week',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Lovely meal and view',
    ].join('\r\n')
    fireEvent.change(screen.getByLabelText('EMAIL CONTENT'), { target: { value: rawEmail } })
    fireEvent.click(screen.getByRole('button', { name: 'PARSE EMAIL' }))
    expect((screen.getByLabelText('RECEIVED DATE') as HTMLInputElement).value).toBe('')
    expect(screen.getByText(/EMAIL DATE NOT RECOGNISED - PICK THE RECEIVED DATE BEFORE SAVING/)).toBeTruthy()
  })
})
