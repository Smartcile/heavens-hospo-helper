// Customer-feedback reports (#536). Pure and Prisma-free.
//
// Every source is aggregated on its own and labelled with its sample size.
// Raw scores are NEVER blended across sources: Google 5-star, DishCult 5-star
// and a 10-point survey each stay in their own scale bucket. A source with no
// items simply does not appear; the empty report is a valid state.

import {
  FEEDBACK_SOURCES,
  FEEDBACK_SOURCE_LABELS,
  FEEDBACK_STATUSES,
  feedbackDayKey,
  hasLoggedResponse,
  isFeedbackSource,
  isFeedbackStatus,
  parseFeedbackHistory,
  summariseFollowUps,
  type FeedbackSource,
  type FeedbackStatus,
  type FollowUpSummary,
} from '@/lib/feedback'

export interface FeedbackReportItem {
  id: string
  source: string
  status: string
  rating?: number | null
  ratingScale?: number | null
  body?: string | null
  receivedAt: Date | string
  riskFlag?: boolean | null
  history?: unknown
  subscores?: unknown
  authorLabel?: string | null
  deletedAt?: Date | string | null
}

export interface FeedbackDistributionBin {
  rating: number
  count: number
}

export interface FeedbackScaleSummary {
  scale: number
  /** Items with a valid rating on this scale. */
  rated: number
  average: number | null
  distribution: FeedbackDistributionBin[]
}

export interface FeedbackSubscoreSummary {
  name: string
  count: number
  average: number
}

export interface FeedbackTrendPoint {
  /** YYYY-MM */
  period: string
  count: number
}

export interface FeedbackSourceReport {
  source: FeedbackSource
  label: string
  total: number
  rated: number
  scales: FeedbackScaleSummary[]
  subscores: FeedbackSubscoreSummary[]
  trend: FeedbackTrendPoint[]
  statusCounts: Record<FeedbackStatus, number>
  responded: number
  responseRate: number | null
  needsResponse: number
  followUps: FollowUpSummary
  riskCount: number
}

export interface FeedbackReports {
  total: number
  hasData: boolean
  /** Sorted YYYY-MM axis shared by every source's trend (gap months included). */
  months: string[]
  sources: FeedbackSourceReport[]
}

function monthKey(value: Date | string | null | undefined): string {
  const day = feedbackDayKey(value)
  return day ? day.slice(0, 7) : ''
}

function shiftMonthKey(key: string, delta: number): string {
  const [yearText, monthText] = key.split('-')
  const total = Number(yearText) * 12 + (Number(monthText) - 1) + delta
  const year = Math.floor(total / 12)
  const month = (total % 12) + 1
  return `${year}-${String(month).padStart(2, '0')}`
}

/** Every month from the first to the last inclusive, so gaps show as zero. */
export function monthAxis(keys: string[]): string[] {
  const valid = keys.filter((k) => /^\d{4}-\d{2}$/.test(k)).sort()
  if (valid.length === 0) return []
  const first = valid[0]
  const last = valid[valid.length - 1]
  const out: string[] = []
  let cursor = first
  let guard = 0
  while (cursor <= last && guard < 240) {
    out.push(cursor)
    cursor = shiftMonthKey(cursor, 1)
    guard += 1
  }
  return out
}

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

function subscoresOf(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, number> = {}
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
    if (key.trim() && Number.isFinite(n)) out[key] = n
  }
  return out
}

function zeroStatusCounts(): Record<FeedbackStatus, number> {
  const counts = {} as Record<FeedbackStatus, number>
  for (const status of FEEDBACK_STATUSES) counts[status] = 0
  return counts
}

/**
 * Aggregate feedback per source. Deleted items are ignored; unknown sources
 * are bucketed into OTHER so a row can never vanish from the totals.
 */
export function buildFeedbackReports(items: readonly FeedbackReportItem[]): FeedbackReports {
  const live = items.filter((item) => !item.deletedAt)
  const months = monthAxis(live.map((item) => monthKey(item.receivedAt)))

  const bySource = new Map<FeedbackSource, FeedbackReportItem[]>()
  for (const item of live) {
    const source = isFeedbackSource(item.source) ? item.source : 'OTHER'
    const list = bySource.get(source)
    if (list) list.push(item)
    else bySource.set(source, [item])
  }

  const sources: FeedbackSourceReport[] = []
  for (const source of FEEDBACK_SOURCES) {
    const rows = bySource.get(source)
    if (!rows || rows.length === 0) continue

    const scaleBuckets = new Map<number, { sum: number; rated: number; bins: Map<number, number> }>()
    const subscoreBuckets = new Map<string, { sum: number; count: number }>()
    const statusCounts = zeroStatusCounts()
    const trendCounts = new Map<string, number>()
    let rated = 0
    let responded = 0
    let needsResponse = 0
    let riskCount = 0
    let followTotal = 0
    let followClosed = 0

    for (const row of rows) {
      if (isFeedbackStatus(row.status)) statusCounts[row.status] += 1
      else statusCounts.NEW += 1

      const rating = typeof row.rating === 'number' && Number.isFinite(row.rating) ? row.rating : null
      const scale =
        typeof row.ratingScale === 'number' && Number.isFinite(row.ratingScale) && row.ratingScale > 0
          ? Math.round(row.ratingScale)
          : null
      if (rating != null && scale != null && rating >= 1 && rating <= scale) {
        rated += 1
        const bucket = scaleBuckets.get(scale) ?? { sum: 0, rated: 0, bins: new Map<number, number>() }
        bucket.sum += rating
        bucket.rated += 1
        const bin = Math.max(1, Math.min(scale, Math.round(rating)))
        bucket.bins.set(bin, (bucket.bins.get(bin) ?? 0) + 1)
        scaleBuckets.set(scale, bucket)
      }

      for (const [name, value] of Object.entries(subscoresOf(row.subscores))) {
        const bucket = subscoreBuckets.get(name) ?? { sum: 0, count: 0 }
        bucket.sum += value
        bucket.count += 1
        subscoreBuckets.set(name, bucket)
      }

      const month = monthKey(row.receivedAt)
      if (month) trendCounts.set(month, (trendCounts.get(month) ?? 0) + 1)

      if (hasLoggedResponse({ status: row.status, history: row.history })) responded += 1
      if (row.status === 'NEEDS_RESPONSE') needsResponse += 1
      if (row.riskFlag) riskCount += 1

      const follow = summariseFollowUps(row.history)
      followTotal += follow.total
      followClosed += follow.closed
    }

    const scales: FeedbackScaleSummary[] = [...scaleBuckets.entries()]
      .sort(([a], [b]) => a - b)
      .map(([scale, bucket]) => ({
        scale,
        rated: bucket.rated,
        average: bucket.rated > 0 ? round2(bucket.sum / bucket.rated) : null,
        distribution: Array.from({ length: scale }, (_, i) => ({
          rating: i + 1,
          count: bucket.bins.get(i + 1) ?? 0,
        })),
      }))

    const subscores: FeedbackSubscoreSummary[] = [...subscoreBuckets.entries()]
      .map(([name, bucket]) => ({
        name,
        count: bucket.count,
        average: round2(bucket.sum / bucket.count),
      }))
      .sort((a, b) => a.name.localeCompare(b.name))

    sources.push({
      source,
      label: FEEDBACK_SOURCE_LABELS[source],
      total: rows.length,
      rated,
      scales,
      subscores,
      trend: months.map((period) => ({ period, count: trendCounts.get(period) ?? 0 })),
      statusCounts,
      responded,
      responseRate: rows.length > 0 ? responded / rows.length : null,
      needsResponse,
      followUps: {
        total: followTotal,
        closed: followClosed,
        open: followTotal - followClosed,
        closureRate: followTotal > 0 ? followClosed / followTotal : null,
      },
      riskCount,
    })
  }

  return {
    total: live.length,
    hasData: live.length > 0,
    months,
    sources,
  }
}

/** True when a feedback item has any confirmed record link. */
export function isFeedbackLinked(item: {
  customerId?: string | null
  bookingId?: string | null
  eventId?: string | null
  wooOrderId?: string | null
}): boolean {
  return Boolean(item.customerId || item.bookingId || item.eventId || item.wooOrderId)
}

/** History length for tests/UI previews without re-parsing in components. */
export function feedbackHistoryCount(history: unknown): number {
  return parseFeedbackHistory(history).length
}
