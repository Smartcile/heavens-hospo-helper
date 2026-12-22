import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  ReviewRequestChannelChart,
  ReviewRequestOutcomeChart,
  ReviewRequestRateBar,
  ReviewRequestTrendChart,
} from '@/components/admin/ReviewRequestCharts'
import { buildReviewRequestReport } from '@/lib/review-requests-report'

const REPORT = buildReviewRequestReport([
  { status: 'REQUESTED', channel: 'EMAIL', createdAt: '2026-12-01T00:00:00.000Z' },
  { status: 'SENT', channel: 'EMAIL', createdAt: '2026-12-01T00:00:00.000Z', sentAt: '2026-12-02T00:00:00.000Z' },
  { status: 'REVIEWED', channel: 'PRINT', createdAt: '2026-12-02T00:00:00.000Z', sentAt: '2026-12-02T00:00:00.000Z', reviewedAt: '2026-12-03T00:00:00.000Z' },
  { status: 'DECLINED', channel: 'LINK', createdAt: '2026-12-03T00:00:00.000Z', declinedAt: '2026-12-04T00:00:00.000Z' },
])

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ReviewRequestCharts', () => {
  it('renders outcome + channel + trend charts with accessible labels and sample sizes', () => {
    const { container } = render(
      <div>
        <ReviewRequestOutcomeChart report={REPORT} />
        <ReviewRequestChannelChart report={REPORT} />
        <ReviewRequestTrendChart report={REPORT} />
        <ReviewRequestRateBar label="REVIEW CONVERSION" rate={REPORT.reviewRate} detail="1/2 REVIEWED" />
      </div>,
    )
    const outcome = screen.getByRole('img', { name: 'REVIEW REQUEST OUTCOMES' })
    expect(outcome.querySelector('title')?.textContent).toContain('n=4')
    expect(outcome.querySelector('title')?.textContent).toContain('REVIEWED 1')
    expect(outcome.querySelector('[data-status="DECLINED"]')?.getAttribute('data-count')).toBe('1')

    const channels = screen.getByRole('img', { name: 'REVIEW REQUESTS BY CHANNEL' })
    expect(channels.querySelector('title')?.textContent).toContain('n=4')
    expect(channels.querySelector('[data-channel="EMAIL"]')?.getAttribute('data-count')).toBe('2')

    const trend = screen.getByRole('img', { name: 'REVIEW REQUEST TREND OVER TIME' })
    expect(trend.querySelector('[data-period="2026-12"]')?.getAttribute('data-count')).toBe('4')

    expect(screen.getByRole('img', { name: 'REVIEW CONVERSION 50%' })).toBeTruthy()
    expect(container.textContent).toContain('1/2 REVIEWED')
  })

  it('renders nothing when there is no data', () => {
    const empty = buildReviewRequestReport([])
    render(
      <div data-testid="empty-root">
        <ReviewRequestOutcomeChart report={empty} />
        <ReviewRequestChannelChart report={empty} />
        <ReviewRequestTrendChart report={empty} />
      </div>,
    )
    expect(within(screen.getByTestId('empty-root')).queryByRole('img')).toBeNull()
  })

  it('shows N/A for a rate bar with no denominator', () => {
    render(<ReviewRequestRateBar label="REVIEW CONVERSION" rate={null} detail="NO SENT REQUESTS YET" />)
    expect(screen.getByRole('img', { name: 'REVIEW CONVERSION N/A' })).toBeTruthy()
  })
})
