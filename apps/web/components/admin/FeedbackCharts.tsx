// Readable inline-SVG charts for the feedback reports (#536). No chart
// dependency, matching the repo's SalesPaceWidget / dashboard pattern:
// `role="img"`, an accessible label/title, and per-mark <title> tooltips.
// Pure presentational components; all data comes from lib/feedback-reports.ts.

import type { FeedbackScaleSummary, FeedbackSourceReport } from '@/lib/feedback-reports'

const FONT = 'ui-monospace, SFMono-Regular, Menlo, monospace'

/** Horizontal bars: one row per source, labelled with count + sample size. */
export function FeedbackVolumeChart({ sources }: { sources: readonly FeedbackSourceReport[] }) {
  if (sources.length === 0) return null
  const rowHeight = 26
  const width = 560
  const labelWidth = 120
  const countWidth = 44
  const barMax = width - labelWidth - countWidth
  const height = sources.length * rowHeight + 6
  const max = Math.max(...sources.map((source) => source.total), 1)
  const title = `Feedback volume by source: ${sources.map((s) => `${s.label} ${s.total}`).join(', ')}`

  return (
    <svg
      role="img"
      aria-label="FEEDBACK VOLUME BY SOURCE"
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-auto block"
    >
      <title>{title}</title>
      {sources.map((source, index) => {
        const y = index * rowHeight + 4
        const barWidth = Math.max(2, (source.total / max) * barMax)
        return (
          <g key={source.source} data-source={source.source}>
            <text x={0} y={y + 14} fontFamily={FONT} fontSize={10} fill="currentColor">
              {source.label}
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
              <title>{`${source.label}: ${source.total} items (n=${source.total})`}</title>
            </rect>
            <text x={labelWidth + barWidth + 6} y={y + 14} fontFamily={FONT} fontSize={10} fill="currentColor">
              {source.total}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/** Vertical bars for a single source + scale distribution (1..scale). */
export function FeedbackRatingDistribution({
  sourceLabel,
  summary,
}: {
  sourceLabel: string
  summary: FeedbackScaleSummary
}) {
  const bins = summary.distribution
  if (bins.length === 0) return null
  const width = Math.max(220, bins.length * 36)
  const height = 110
  const top = 18
  const bottom = 20
  const left = 12
  const plotHeight = height - top - bottom
  const step = (width - left * 2) / bins.length
  const barWidth = Math.max(6, step - 10)
  const max = Math.max(...bins.map((bin) => bin.count), 1)

  return (
    <svg
      role="img"
      aria-label={`${sourceLabel} RATING DISTRIBUTION ${summary.scale}-POINT`}
      viewBox={`0 0 ${width} ${height}`}
      className="w-full max-w-sm h-auto block"
    >
      <title>{`${sourceLabel} rating distribution (${summary.scale}-point): ${bins
        .map((bin) => `${bin.rating}=${bin.count}`)
        .join(', ')}`}</title>
      {bins.map((bin, index) => {
        const x = left + index * step + (step - barWidth) / 2
        const barHeight = bin.count > 0 ? Math.max(2, (bin.count / max) * plotHeight) : 0
        const y = top + plotHeight - barHeight
        return (
          <g key={bin.rating} data-rating={bin.rating} data-count={bin.count}>
            <rect
              x={x}
              y={y}
              width={barWidth}
              height={barHeight}
              fill="currentColor"
              fillOpacity={0.8}
              className="text-white"
            >
              <title>{`${bin.rating}/${summary.scale}: ${bin.count} review${bin.count === 1 ? '' : 's'}`}</title>
            </rect>
            {bin.count > 0 && (
              <text
                x={x + barWidth / 2}
                y={y - 4}
                textAnchor="middle"
                fontFamily={FONT}
                fontSize={9}
                fill="currentColor"
              >
                {bin.count}
              </text>
            )}
            <text
              x={x + barWidth / 2}
              y={height - 6}
              textAnchor="middle"
              fontFamily={FONT}
              fontSize={10}
              fill="currentColor"
            >
              {bin.rating}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

/** Vertical bars per month for one source (gap months included as zero). */
export function FeedbackTrendChart({
  sourceLabel,
  trend,
}: {
  sourceLabel: string
  trend: readonly { period: string; count: number }[]
}) {
  if (trend.length === 0) return null
  const step = 26
  const left = 12
  const width = Math.max(220, trend.length * step + left * 2)
  const height = 100
  const top = 16
  const bottom = 22
  const plotHeight = height - top - bottom
  const barWidth = Math.max(8, step - 12)
  const max = Math.max(...trend.map((point) => point.count), 1)

  return (
    <svg
      role="img"
      aria-label={`${sourceLabel} FEEDBACK TREND OVER TIME`}
      viewBox={`0 0 ${width} ${height}`}
      className="w-full h-auto block"
    >
      <title>{`${sourceLabel} trend: ${trend.map((point) => `${point.period}=${point.count}`).join(', ')}`}</title>
      {trend.map((point, index) => {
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
              <title>{`${point.period}: ${point.count} item${point.count === 1 ? '' : 's'}`}</title>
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
            {(index === 0 || index === trend.length - 1) && (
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

/** One horizontal rate bar (0-100%) for response rate / follow-up closure. */
export function FeedbackRateBar({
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
        <rect x={0} y={1} width={width} height={12} fill="currentColor" fillOpacity={0.12} className="text-white" />
        <rect x={2} y={3} width={fillWidth} height={8} fill="currentColor" fillOpacity={0.8} className="text-white" />
      </svg>
      <p className="font-mono text-2xs uppercase text-grey-light">{detail}</p>
    </div>
  )
}
