import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ReviewRequestKitPanel } from '@/components/admin/ReviewRequestKitPanel'

const REVIEW_URL = 'https://g.page/r/harbour'
const QR_DATA_URL = 'data:image/png;base64,AAAA'

function json(data: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => data } as unknown as Response
}

function mockQrFetch(options: { status?: number; body?: unknown } = {}) {
  return vi.spyOn(global, 'fetch').mockImplementation(async (input) => {
    const url = String(input)
    if (url.startsWith('/api/admin/feedback/review-request-qr?')) {
      if (options.status && options.status >= 400) {
        return json(options.body ?? { error: 'COULD NOT LOAD REVIEW KIT QR CODE' }, options.status)
      }
      return json(
        options.body ?? { venueId: 'v1', url: REVIEW_URL, qrDataUrl: QR_DATA_URL },
      )
    }
    return json({}, 404)
  })
}

function mockClipboard(writeText: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(undefined)) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
  })
  return writeText
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ReviewRequestKitPanel', () => {
  it('shows the aggregate read-only notice and never fetches the QR route', () => {
    const fetchMock = mockQrFetch()
    render(<ReviewRequestKitPanel venueId="all" googleReviewUrl={null} />)
    expect(screen.getByTestId('review-kit-select-venue').textContent).toContain(
      'SELECT A SINGLE VENUE',
    )
    expect(fetchMock).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'DISPLAY LARGE' })).toBeNull()
  })

  it('shows the Settings link when no Google review URL is set and does not fetch', () => {
    const fetchMock = mockQrFetch()
    render(
      <ReviewRequestKitPanel venueId="v1" venueName="Harbour" googleReviewUrl={null} />,
    )
    expect(screen.getByTestId('review-kit-url-missing').textContent).toContain(
      'GOOGLE REVIEW URL NOT SET',
    )
    const link = screen.getByRole('link', {
      name: 'OPEN SETTINGS - GENERAL - REVIEW REQUESTS',
    })
    expect(link.getAttribute('href')).toBe('/admin/settings?tab=general')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('shows a loading state while venue settings load and does not fetch yet', () => {
    const fetchMock = mockQrFetch()
    render(
      <ReviewRequestKitPanel
        venueId="v1"
        venueName="Harbour"
        googleReviewUrl={REVIEW_URL}
        loading
      />,
    )
    expect(screen.getByText('LOADING REVIEW KIT')).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('renders the QR + neutral email template and opens/closes the large display', async () => {
    mockQrFetch()
    render(
      <ReviewRequestKitPanel
        venueId="v1"
        venueName="Harbour"
        googleReviewUrl={REVIEW_URL}
      />,
    )

    const qr = (await screen.findByAltText(
      'GOOGLE REVIEW QR CODE FOR Harbour',
    )) as HTMLImageElement
    expect(qr.getAttribute('src')).toBe(QR_DATA_URL)
    expect(screen.getByTestId('review-kit-url').textContent).toBe(REVIEW_URL)
    expect(screen.getByTestId('review-kit-email-subject').textContent).toBe(
      'Thank you for visiting Harbour',
    )
    const body = screen.getByTestId('review-kit-email-body').textContent ?? ''
    expect(body).toContain('Harbour')
    expect(body).toContain(REVIEW_URL)
    expect(body).not.toContain('{{')

    fireEvent.click(screen.getByRole('button', { name: 'DISPLAY LARGE' }))
    const large = await screen.findByTestId('review-kit-large-display')
    const largeQr = within(large).getByAltText(
      'LARGE GOOGLE REVIEW QR CODE',
    ) as HTMLImageElement
    expect(largeQr.getAttribute('src')).toBe(QR_DATA_URL)
    expect(large.textContent).toContain('Harbour')
    expect(large.textContent).toContain(REVIEW_URL)

    fireEvent.click(within(large).getByRole('button', { name: 'CLOSE' }))
    await waitFor(() =>
      expect(screen.queryByTestId('review-kit-large-display')).toBeNull(),
    )
  })

  it('downloads the QR PNG from the card and large display with a venue slug filename', async () => {
    mockQrFetch()
    const downloads: { download: string; href: string }[] = []
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      downloads.push({ download: this.download, href: this.getAttribute('href') ?? '' })
    })
    render(
      <ReviewRequestKitPanel
        venueId="v1"
        venueName="Harbour"
        googleReviewUrl={REVIEW_URL}
      />,
    )
    await screen.findByAltText('GOOGLE REVIEW QR CODE FOR Harbour')

    fireEvent.click(screen.getByRole('button', { name: 'DOWNLOAD PNG' }))
    expect(downloads[0]).toEqual({
      download: 'harbour-google-review-qr.png',
      href: QR_DATA_URL,
    })

    fireEvent.click(screen.getByRole('button', { name: 'DISPLAY LARGE' }))
    const large = await screen.findByTestId('review-kit-large-display')
    fireEvent.click(within(large).getByRole('button', { name: 'DOWNLOAD PNG' }))
    expect(downloads[1]).toEqual({
      download: 'harbour-google-review-qr.png',
      href: QR_DATA_URL,
    })
  })

  it('copies the review link, subject and body and shows COPIED feedback', async () => {
    mockQrFetch()
    const writeText = mockClipboard()
    render(
      <ReviewRequestKitPanel
        venueId="v1"
        venueName="Harbour"
        googleReviewUrl={REVIEW_URL}
      />,
    )
    await screen.findByAltText('GOOGLE REVIEW QR CODE FOR Harbour')

    fireEvent.click(screen.getByRole('button', { name: 'COPY LINK' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(REVIEW_URL))
    expect((await screen.findByTestId('review-kit-copy-notice')).textContent).toBe('COPIED')

    fireEvent.click(screen.getByRole('button', { name: 'COPY SUBJECT' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenLastCalledWith('Thank you for visiting Harbour'),
    )

    fireEvent.click(screen.getByRole('button', { name: 'COPY BODY' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(3))
    expect(String(writeText.mock.calls[2][0])).toContain('Harbour')
    expect(String(writeText.mock.calls[2][0])).toContain(REVIEW_URL)
    expect(screen.queryByTestId('review-kit-copy-error')).toBeNull()
  })

  it('shows a manual-copy error when the clipboard rejects', async () => {
    mockQrFetch()
    mockClipboard(vi.fn().mockRejectedValue(new Error('denied')))
    render(
      <ReviewRequestKitPanel
        venueId="v1"
        venueName="Harbour"
        googleReviewUrl={REVIEW_URL}
      />,
    )
    await screen.findByAltText('GOOGLE REVIEW QR CODE FOR Harbour')

    fireEvent.click(screen.getByRole('button', { name: 'COPY LINK' }))
    expect((await screen.findByTestId('review-kit-copy-error')).textContent).toBe(
      'COULD NOT COPY - SELECT THE TEXT MANUALLY',
    )
    expect(screen.queryByTestId('review-kit-copy-notice')).toBeNull()
  })

  it('shows the route error alert and disables QR actions when the endpoint fails', async () => {
    mockQrFetch({ status: 422, body: { error: 'GOOGLE REVIEW URL IS NOT SET FOR THIS VENUE' } })
    render(
      <ReviewRequestKitPanel
        venueId="v1"
        venueName="Harbour"
        googleReviewUrl={REVIEW_URL}
      />,
    )
    const alert = await screen.findByTestId('review-kit-qr-error')
    expect(alert.textContent).toBe('GOOGLE REVIEW URL IS NOT SET FOR THIS VENUE')
    expect(screen.queryByAltText('GOOGLE REVIEW QR CODE FOR Harbour')).toBeNull()
    expect(
      (screen.getByRole('button', { name: 'DISPLAY LARGE' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('button', { name: 'DOWNLOAD PNG' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})
