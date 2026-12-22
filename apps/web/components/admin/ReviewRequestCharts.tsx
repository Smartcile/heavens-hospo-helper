// Readable inline-SVG charts for review request progress (#537). Same repo
// convention as FeedbackCharts: no chart dependency, role="img", accessible
// label/title and per-mark <title> tooltips, sample sizes always shown.

import {
  REVIEW_REQUEST_STATUSES,
  REVIEW_REQUEST_STATUS_LABELS,
  type ReviewRequestStatus,
} from '@/lib/review-requests'
import type { ReviewRequestReport } from '@/lib/review-requests-report'

const FONT = 'ui-monospace, SFMono-Regular, Menlo, monospace'

/** Horizontal outcome bars: one row per status, labelled with count + sample. */
export function ReviewRequestOutcomeChart({ report }: { report: ReviewRequestReport }) {
  if (!report.hasData) return null
  const rows = REVIEW_REQUEST_STATUSES.map((status) => ({
    status,
    label: REVIEW_REQUEST_STATUS_LABELS[status],
    count: report.statusCounts[status] ?? 0,
  }))
  const rowHeight = 26
  const width = 560
  const labelWidth = 110
  const countWidth = 44
  const barMax = width - labelWidth - countWidth
  const height = rows.length * rowHeight + 6
  const max = Math.max(...rows.map((row) => row.count), 1)
  const title = `Review request outcomes (n=${report.total}): ${rows
    .map((row) => `${row.label} ${row.count}`)
    .join(', ')}`

  return (
    <svg
      role="img"
      aria-label="REVIEW REQUEST OUTCOMES"
      data-testid="review-request-outcome-chart"
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-auto block"
    >
      <title>{title}</title>
      {rows.map((row, index) => {
        const y = index * rowHeight + 4
        const barWidth = row.count > 0 ? Math.max(2, (row.count / max) * barMax) : 0
        return (
          <g key={row.status} data-status={row.status} data-count={row.count}>
            <text x={0} y={y + 14} fontFamily={FONT} fontSize={10} fill="currentColor">
              {row.label}
            </text>
            <rect
              x={labelWidth}
              y={y + 3}
              width={barWidth}
              height={14}
              fill="currentColor"
              fillOpacity={0.75}
              className="text-white"
            >
              <title>{`${row.label}: ${row.count} of ${report.total} (n=${report.total})`}</title>
            </rect>
            <text
              x={labelWidth + barWidth + 6}
              y={y + 14}
              fontFamily={FONT}
              fontSize={10}
              fill="currentColor"
            >
              {row.count}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/** Horizontal bars per channel with sample size. */
export function ReviewRequestChannelChart({ report }: { report: ReviewRequestReport }) {
  if (!report.hasData || report.channels.length === 0) return null
  const rowHeight = 26
  const width = 560
  const labelWidth = 130
  const countWidth = 44
  const barMax = width - labelWidth - countWidth
  const height = report.channels.length * rowHeight + 6
  const max = Math.max(...report.channels.map((channel) => channel.total), 1)
  const title = `Review requests by channel (n=${report.total}): ${report.channels
    .map((channel) => `${channel.label} ${channel.total}`)
    .join(', ')}`

  return (
    <svg
      role="img"
      aria-label="REVIEW REQUESTS BY CHANNEL"
      data-testid="review-request-channel-chart"
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-auto block"
    >
      <title>{title}</title>
      {report.channels.map((channel, index) => {
        const y = index * rowHeight + 4
        const barWidth = channel.total > 0 ? Math.max(2, (channel.total / max) * barMax) : 0
        return (
          <g key={channel.channel} data-channel={channel.channel} data-count={channel.total}>
            <text x={0} y={y + 14} fontFamily={FONT} fontSize={10} fill="currentColor">
              {channel.label}
            </text>
            <rect
              x={labelWidth}
              y={y + 3}
              width={barWidth}
              height={14}
              fill="currentColor"
              fillOpacity={0.75}
              className="text-white"
            >
              <title>{`${channel.label}: ${channel.total} requested, ${channel.sent} sent, ${channel.reviewed} reviewed, ${channel.declined} declined (n=${channel.total})`}</title>
            </rect>
            <text
              x={labelWidth + barWidth + 6}
              y={y + 14}
              fontFamily={FONT}
              fontSize={10}
              fill="currentColor"
            >
              {channel.total}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/** One 0-100% rate bar (send / review / decline conversion). */
export function ReviewRequestRateBar({
  label,
  rate,
  detail,
}: {
  label: string
  rate: number | null
  detail: string
}) {
  const clamped = rate == null ? 0 : Math.max(0, Math.min(1, rate))
  const width = 280
  const fillWidth = Math.round(clamped * (width - 4))
  const pct = rate == null ? 'N/A' : `${Math.round(rate * 100)}%`

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 font-mono text-2xs uppercase text-grey-light">
        <span>{label}</span>
        <span className="text-white">{pct}</span>
      </div>
      <svg
        role="img"
        aria-label={`${label} ${pct}`}
        viewBox={`0 0 ${width} 14`}
        className="w-full max-w-xs h-auto block"
      >
        <title>{`${label}: ${pct} (${detail})`}</title>
        <rect
          x={0}
          y={1}
          width={width}
          height={12}
          fill="currentColor"
          fillOpacity={0.12}
          className="text-white"
        />
        <rect
          x={2}
          y={3}
          width={fillWidth}
          height={8}
          fill="currentColor"
          fillOpacity={0.8}
          className="text-white"
        />
      </svg>
      <p className="font-mono text-2xs uppercase text-grey-light">{detail}</p>
    </div>
  )
}

/** Monthly requested-request volume (gap months included as zero). */
export function ReviewRequestTrendChart({ report }: { report: ReviewRequestReport }) {
  if (!report.hasData || report.trend.length === 0) return null
  const step = 26
  const left = 12
  const width = Math.max(220, report.trend.length * step + left * 2)
  const height = 100
  const top = 16
  const bottom = 22
  const plotHeight = height - top - bottom
  const barWidth = Math.max(8, step - 12)
  const max = Math.max(...report.trend.map((point) => point.count), 1)

  return (
    <svg
      role="img"
      aria-label="REVIEW REQUEST TREND OVER TIME"
      data-testid="review-request-trend-chart"
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-auto block"
    >
      <title>{`Review request trend: ${report.trend
        .map((point) => `${point.period}=${point.count}`)
        .join(', ')}`}</title>
      {report.trend.map((point, index) => {
        const x = left + index * step + (step - barWidth) / 2
        const barHeight = point.count > 0 ? Math.max(2, (point.count / max) * plotHeight) : 0
        const y = top + plotHeight - barHeight
        return (
          <g key={point.period} data-period={point.period} data-count={point.count}>
            <rect
              x={x}
              y={y}
              width={barWidth}
              height={barHeight}
              fill="currentColor"
              fillOpacity={0.75}
              className="text-white"
            >
              <title>{`${point.period}: ${point.count} requested`}</title>
            </rect>
            {point.count > 0 && (
              <text
                x={x + barWidth / 2}
                y={y - 4}
                textAnchor="middle"
                fontFamily={FONT}
                fontSize={9}
                fill="currentColor"
              >
                {point.count}
              </text>
            )}
            {(index === 0 || index === report.trend.length - 1) && (
              <text
                x={x + barWidth / 2}
                y={height - 6}
                textAnchor="middle"
                fontFamily={FONT}
                fontSize={9}
                fill="currentColor"
              >
                {point.period.slice(2)}
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

/** Status order helper re-exported for panels/tests. */
export const REVIEW_REQUEST_CHART_STATUSES: readonly ReviewRequestStatus[] = REVIEW_REQUEST_STATUSES
