import { describe, expect, it } from 'vitest'
import { buildReviewRequestReport, countReviewRequestStatuses } from '@/lib/review-requests-report'
import type { ReviewRequestReportRow } from '@/lib/review-requests-report'

function row(overrides: Partial<ReviewRequestReportRow> = {}): ReviewRequestReportRow {
  return {
    status: 'REQUESTED',
    channel: 'EMAIL',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('buildReviewRequestReport', () => {
  it('returns an empty report with null rates and zero sample sizes', () => {
    const report = buildReviewRequestReport([])
    expect(report.hasData).toBe(false)
    expect(report.total).toBe(0)
    expect(report.sendRate).toBeNull()
    expect(report.reviewRate).toBeNull()
    expect(report.declineRate).toBeNull()
    expect(report.channels).toEqual([])
    expect(report.statusCounts).toEqual({
      REQUESTED: 0,
      SENT: 0,
      OPENED: 0,
      REVIEWED: 0,
      DECLINED: 0,
    })
  })

  it('counts requested -> sent -> reviewed/declined outcomes with sample sizes', () => {
    const rows: ReviewRequestReportRow[] = [
      row({ status: 'REQUESTED', createdAt: '2026-11-05T00:00:00.000Z' }),
      row({ status: 'SENT', channel: 'PRINT', sentAt: '2026-12-02T00:00:00.000Z' }),
      row({ status: 'OPENED', channel: 'LINK', sentAt: '2026-12-02T00:00:00.000Z', openedAt: '2026-12-03T00:00:00.000Z' }),
      row({
        status: 'REVIEWED',
        sentAt: '2026-12-02T00:00:00.000Z',
        reviewedAt: '2026-12-04T00:00:00.000Z',
        voucherGiftCardId: 'gc1',
      }),
      row({
        status: 'DECLINED',
        sentAt: '2026-12-02T00:00:00.000Z',
        declinedAt: '2026-12-05T00:00:00.000Z',
      }),
      row({ status: 'SENT', channel: 'EMAIL', createdAt: '2026-12-03T00:00:00.000Z', deletedAt: '2026-12-04T00:00:00.000Z' }),
    ]
    const report = buildReviewRequestReport(rows)
    expect(report.total).toBe(5)
    expect(report.requested).toBe(5)
    expect(report.sent).toBe(4)
    expect(report.opened).toBe(2)
    expect(report.reviewed).toBe(1)
    expect(report.declined).toBe(1)
    expect(report.pending).toBe(1)
    expect(report.inFlight).toBe(2)
    expect(report.voucherCount).toBe(1)
    expect(report.sendRate).toBeCloseTo(4 / 5)
    expect(report.reviewRate).toBeCloseTo(1 / 4)
    expect(report.declineRate).toBeCloseTo(1 / 4)
    expect(report.statusCounts).toEqual({
      REQUESTED: 1,
      SENT: 1,
      OPENED: 1,
      REVIEWED: 1,
      DECLINED: 1,
    })
    expect(report.months).toEqual(['2026-11', '2026-12'])
    expect(report.trend).toEqual([
      { period: '2026-11', count: 1 },
      { period: '2026-12', count: 4 },
    ])
    expect(report.channels.map((channel) => channel.channel)).toEqual(['EMAIL', 'PRINT', 'LINK'])
    expect(report.channels[0]).toMatchObject({
      channel: 'EMAIL',
      total: 3,
      sent: 2,
      reviewed: 1,
      declined: 1,
    })
    expect(countReviewRequestStatuses(rows)).toEqual(report.statusCounts)
  })
})
