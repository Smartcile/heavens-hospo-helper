import { describe, expect, it } from 'vitest'
import {
  buildFeedbackReports,
  feedbackHistoryCount,
  isFeedbackLinked,
  monthAxis,
  type FeedbackReportItem,
} from '@/lib/feedback-reports'

const item = (overrides: Partial<FeedbackReportItem> & Pick<FeedbackReportItem, 'id' | 'source'>): FeedbackReportItem => ({
  status: 'NEW',
  rating: null,
  ratingScale: null,
  body: 'body',
  receivedAt: '2026-12-01T00:00:00.000Z',
  riskFlag: false,
  history: [],
  ...overrides,
})

describe('feedback reports', () => {
  it('handles empty data with a valid empty report', () => {
    const report = buildFeedbackReports([])
    expect(report).toEqual({ total: 0, hasData: false, months: [], sources: [] })
  })

  it('aggregates each source separately and never blends raw scores across sources', () => {
    const items: FeedbackReportItem[] = [
      item({
        id: 'g1',
        source: 'GOOGLE',
        status: 'RESPONDED',
        rating: 5,
        ratingScale: 5,
        receivedAt: '2026-10-05T00:00:00.000Z',
        subscores: { Food: 4, Service: 5 },
        history: [
          { at: '2026-10-06T00:00:00.000Z', type: 'FOLLOW_UP', followUpId: 'f1', note: 'Call guest' },
          { at: '2026-10-07T00:00:00.000Z', type: 'FOLLOW_UP_CLOSED', followUpId: 'f1' },
          { at: '2026-10-08T00:00:00.000Z', type: 'RESPONSE', note: 'Replied publicly' },
        ],
      }),
      item({
        id: 'g2',
        source: 'GOOGLE',
        status: 'RESOLVED',
        rating: 1,
        ratingScale: 5,
        riskFlag: true,
        receivedAt: '2026-12-10T00:00:00.000Z',
        subscores: { Food: 5 },
      }),
      item({
        id: 't1',
        source: 'TRIPADVISOR',
        status: 'NEW',
        rating: 8,
        ratingScale: 10,
        receivedAt: '2026-12-12T00:00:00.000Z',
      }),
      item({
        id: 'd1',
        source: 'DISHCULT',
        status: 'NEEDS_RESPONSE',
        rating: 4,
        ratingScale: 5,
        receivedAt: '2026-11-01T00:00:00.000Z',
      }),
      item({
        id: 'x1',
        source: 'SOMETHING_NEW',
        status: 'ARCHIVED',
        receivedAt: '2026-12-01T00:00:00.000Z',
      }),
      item({
        id: 'deleted',
        source: 'GOOGLE',
        rating: 1,
        ratingScale: 5,
        receivedAt: '2026-12-01T00:00:00.000Z',
        deletedAt: '2026-12-02T00:00:00.000Z',
      }),
    ]

    const report = buildFeedbackReports(items)
    expect(report.total).toBe(5)
    expect(report.hasData).toBe(true)
    expect(report.months).toEqual(['2026-10', '2026-11', '2026-12'])
    expect(report.sources.map((source) => source.source)).toEqual([
      'DISHCULT',
      'GOOGLE',
      'TRIPADVISOR',
      'OTHER',
    ])

    const google = report.sources.find((source) => source.source === 'GOOGLE')!
    expect(google.label).toBe('GOOGLE')
    expect(google.total).toBe(2)
    expect(google.rated).toBe(2)
    expect(google.scales).toEqual([
      {
        scale: 5,
        rated: 2,
        average: 3,
        distribution: [
          { rating: 1, count: 1 },
          { rating: 2, count: 0 },
          { rating: 3, count: 0 },
          { rating: 4, count: 0 },
          { rating: 5, count: 1 },
        ],
      },
    ])
    // Google subscores are averaged only across Google items (4,5 + 5).
    expect(google.subscores).toEqual([
      { name: 'Food', count: 2, average: 4.5 },
      { name: 'Service', count: 1, average: 5 },
    ])
    // g1 has a response; g2 is RESOLVED without a logged response.
    expect(google.responded).toBe(1)
    expect(google.responseRate).toBe(0.5)
    expect(google.needsResponse).toBe(0)
    expect(google.riskCount).toBe(1)
    expect(google.followUps).toEqual({ total: 1, closed: 1, open: 0, closureRate: 1 })
    expect(google.trend).toEqual([
      { period: '2026-10', count: 1 },
      { period: '2026-11', count: 0 },
      { period: '2026-12', count: 1 },
    ])
    expect(google.statusCounts).toMatchObject({ NEW: 0, RESPONDED: 1, RESOLVED: 1, NEEDS_RESPONSE: 0 })

    // TripAdvisor's 8/10 stays on its own 10-point scale — never merged with Google's /5.
    const trip = report.sources.find((source) => source.source === 'TRIPADVISOR')!
    expect(trip.total).toBe(1)
    expect(trip.scales).toHaveLength(1)
    expect(trip.scales[0]).toMatchObject({ scale: 10, rated: 1, average: 8 })
    expect(trip.scales[0].distribution).toHaveLength(10)
    expect(trip.responseRate).toBe(0)

    // Unknown sources are bucketed into OTHER so no row disappears from the totals.
    const other = report.sources.find((source) => source.source === 'OTHER')!
    expect(other.total).toBe(1)
    expect(other.statusCounts.ARCHIVED).toBe(1)
  })

  it('counts only logged RESPONSE history entries in the response rate', () => {
    const report = buildFeedbackReports([
      item({ id: 'r1', source: 'GOOGLE', status: 'RESPONDED', history: [] }),
      item({
        id: 'r2',
        source: 'GOOGLE',
        status: 'RESPONDED',
        history: [{ at: '2026-12-02T00:00:00.000Z', type: 'RESPONSE', note: 'Replied' }],
      }),
    ])
    const google = report.sources[0]
    expect(google.responded).toBe(1)
    expect(google.responseRate).toBe(0.5)
  })

  it('keeps fractional ratings on their scale with rounded distribution bins', () => {
    const report = buildFeedbackReports([
      item({ id: 'f1', source: 'GOOGLE', rating: 4.5, ratingScale: 5 }),
      item({ id: 'f2', source: 'GOOGLE', rating: 3.5, ratingScale: 5 }),
    ])
    const google = report.sources[0]
    expect(google.rated).toBe(2)
    expect(google.scales).toHaveLength(1)
    expect(google.scales[0]).toMatchObject({ scale: 5, rated: 2, average: 4 })
    expect(google.scales[0].distribution).toEqual([
      { rating: 1, count: 0 },
      { rating: 2, count: 0 },
      { rating: 3, count: 0 },
      { rating: 4, count: 1 },
      { rating: 5, count: 1 },
    ])
  })

  it('counts text-only sources and preserves a single-source report', () => {
    const report = buildFeedbackReports([
      item({ id: 'm1', source: 'MANUAL', status: 'NEEDS_RESPONSE', body: 'Lovely!' }),
      item({ id: 'm2', source: 'MANUAL', status: 'NEW', rating: 4, ratingScale: 5 }),
    ])
    expect(report.sources).toHaveLength(1)
    const manual = report.sources[0]
    expect(manual.label).toBe('MANUAL')
    expect(manual.total).toBe(2)
    expect(manual.rated).toBe(1)
    expect(manual.needsResponse).toBe(1)
    expect(manual.responseRate).toBe(0)
    expect(manual.followUps).toEqual({ total: 0, closed: 0, open: 0, closureRate: null })
  })

  it('builds a continuous month axis including gaps and year rollover', () => {
    expect(monthAxis([])).toEqual([])
    expect(monthAxis(['2026-12', '2026-10', 'bad'])).toEqual(['2026-10', '2026-11', '2026-12'])
    expect(monthAxis(['2026-11', '2027-02'])).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
    expect(monthAxis(['2026-01'])).toEqual(['2026-01'])
  })

  it('reports linked state and history counts', () => {
    expect(isFeedbackLinked({ customerId: null, bookingId: null })).toBe(false)
    expect(isFeedbackLinked({ customerId: 'c1' })).toBe(true)
    expect(isFeedbackLinked({ wooOrderId: 'o1' })).toBe(true)
    expect(feedbackHistoryCount([{ at: 'x', type: 'NOTE' }, 'bad'])).toBe(1)
    expect(feedbackHistoryCount(null)).toBe(0)
  })
})
