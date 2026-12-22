// Review-request progress reporting (#537). Pure and Prisma-free: feeds the
// REQUESTS tab's inline-SVG charts. Status counts are always shown with the
// sample size so a small sample is never mistaken for a conversion trend.

import { monthAxis } from '@/lib/feedback-reports'
import {
  REVIEW_REQUEST_CHANNELS,
  REVIEW_REQUEST_CHANNEL_LABELS,
  REVIEW_REQUEST_STATUSES,
  isReviewRequestChannel,
  isReviewRequestStatus,
  type ReviewRequestChannel,
  type ReviewRequestStatus,
} from '@/lib/review-requests'

export interface ReviewRequestReportRow {
  status: string
  channel: string
  createdAt: Date | string
  sentAt?: Date | string | null
  openedAt?: Date | string | null
  reviewedAt?: Date | string | null
  declinedAt?: Date | string | null
  voucherGiftCardId?: string | null
  deletedAt?: Date | string | null
}

export interface ReviewRequestChannelReport {
  channel: ReviewRequestChannel
  label: string
  total: number
  sent: number
  reviewed: number
  declined: number
}

export interface ReviewRequestTrendPoint {
  /** YYYY-MM */
  period: string
  count: number
}

export interface ReviewRequestReport {
  total: number
  hasData: boolean
  requested: number
  sent: number
  opened: number
  reviewed: number
  declined: number
  pending: number
  inFlight: number
  sendRate: number | null
  reviewRate: number | null
  declineRate: number | null
  voucherCount: number
  statusCounts: Record<ReviewRequestStatus, number>
  channels: ReviewRequestChannelReport[]
  months: string[]
  trend: ReviewRequestTrendPoint[]
}

function monthKey(value: Date | string | null | undefined): string {
  if (!value) return ''
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 7)
  }
  const raw = String(value)
  const m = /^(\d{4}-\d{2})/.exec(raw)
  if (m) return m[1]
  const parsed = new Date(raw)
  return Number.isNaN(parsed.getTime()) ? '' : parsed.toISOString().slice(0, 7)
}

/**
 * Aggregate a venue's live review requests into requested → sent →
 * reviewed/declined counts, rates and a monthly trend. Deleted rows are
 * ignored; unknown statuses fall back to REQUESTED and unknown channels are
 * dropped from the channel breakdown (they still count in totals).
 */
export function buildReviewRequestReport(rows: readonly ReviewRequestReportRow[]): ReviewRequestReport {
  const live = rows.filter((row) => !row.deletedAt)
  const statusCounts = {} as Record<ReviewRequestStatus, number>
  for (const status of REVIEW_REQUEST_STATUSES) statusCounts[status] = 0

  const channelCounts = new Map<ReviewRequestChannel, ReviewRequestChannelReport>()
  const months = monthAxis(live.map((row) => monthKey(row.createdAt)).filter(Boolean))
  const trendCounts = new Map<string, number>()

  let sent = 0
  let opened = 0
  let reviewed = 0
  let declined = 0
  let vouchers = 0

  for (const row of live) {
    const status: ReviewRequestStatus = isReviewRequestStatus(row.status) ? row.status : 'REQUESTED'
    statusCounts[status] += 1

    const reachedSent =
      Boolean(row.sentAt) || status === 'SENT' || status === 'OPENED' || status === 'REVIEWED'
    const reachedOpened = Boolean(row.openedAt) || status === 'OPENED' || status === 'REVIEWED'
    const reachedReviewed = Boolean(row.reviewedAt) || status === 'REVIEWED'
    const reachedDeclined = Boolean(row.declinedAt) || status === 'DECLINED'

    if (reachedSent) sent += 1
    if (reachedOpened) opened += 1
    if (reachedReviewed) reviewed += 1
    if (reachedDeclined) declined += 1
    if (row.voucherGiftCardId) vouchers += 1

    const month = monthKey(row.createdAt)
    if (month) trendCounts.set(month, (trendCounts.get(month) ?? 0) + 1)

    if (isReviewRequestChannel(row.channel)) {
      const bucket =
        channelCounts.get(row.channel) ??
        {
          channel: row.channel,
          label: REVIEW_REQUEST_CHANNEL_LABELS[row.channel],
          total: 0,
          sent: 0,
          reviewed: 0,
          declined: 0,
        }
      bucket.total += 1
      if (reachedSent) bucket.sent += 1
      if (reachedReviewed) bucket.reviewed += 1
      if (reachedDeclined) bucket.declined += 1
      channelCounts.set(row.channel, bucket)
    }
  }

  const total = live.length
  const requested = total
  const pending = Math.max(0, total - sent)
  const inFlight = Math.max(0, sent - reviewed - declined)
  const hasSentDenominator = sent > 0

  // Keep a deterministic channel order that mirrors the enum.
  const channels = REVIEW_REQUEST_CHANNELS.map((channel) => channelCounts.get(channel)).filter(
    (entry): entry is ReviewRequestChannelReport => Boolean(entry),
  )

  return {
    total,
    hasData: total > 0,
    requested,
    sent,
    opened,
    reviewed,
    declined,
    pending,
    inFlight,
    sendRate: total > 0 ? sent / total : null,
    reviewRate: hasSentDenominator ? reviewed / sent : null,
    declineRate: hasSentDenominator ? declined / sent : null,
    voucherCount: vouchers,
    statusCounts,
    channels,
    months,
    trend: months.map((period) => ({ period, count: trendCounts.get(period) ?? 0 })),
  }
}

/** Convenience: live rows with any status (used by tests + chart helpers). */
export function countReviewRequestStatuses(rows: readonly ReviewRequestReportRow[]): Record<ReviewRequestStatus, number> {
  return buildReviewRequestReport(rows).statusCounts
}
