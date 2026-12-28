// Inline-SVG chart for the /admin/sales date-range report (#541). No chart
// dependency, matching FeedbackCharts / SalesPaceWidget: role="img", an
// accessible title, and a per-mark <title> tooltip. Temporal groupBys draw
// vertical bars in chronological order; ranked dimensions draw the top rows by
// gross as horizontal bars and report how many rows were not charted.

import type { SwiftPosGroupedSalesRow } from '@/lib/swiftpos-grouped'
import {
  buildSalesReportChart,
  salesReportGroupLabel,
} from '@/lib/swiftpos-sales-report'

const FONT = 'ui-monospace, SFMono-Regular, Menlo, monospace'

function money(value: number): string {
  return `$${value.toFixed(2)}`
}

function ChartVenueCaption({
  venueLabel,
  sharedLabel,
}: {
  venueLabel: string
  sharedLabel: string
}) {
  if (!venueLabel && !sharedLabel) return null
  return (
    <p className="flex flex-wrap items-center gap-1.5 font-mono text-2xs uppercase text-grey-light">
      {venueLabel && <span className="text-white">{venueLabel}</span>}
      {sharedLabel && (
        <span className="font-mono text-2xs uppercase border border-info/60 text-info px-1 py-0.5">
          SHARED FROM {sharedLabel}
        </span>
      )}
    </p>
  )
}

export function SalesReportChart({
  rows,
  groupBy,
  venueName,
  sharedFrom,
}: {
  rows: readonly SwiftPosGroupedSalesRow[]
  groupBy: string
  venueName?: string | null
  sharedFrom?: string | null
}) {
  const series = buildSalesReportChart(rows, groupBy)
  if (series.points.length === 0) return null
  const groupLabel = salesReportGroupLabel(groupBy)
  const venueLabel = (venueName ?? '').trim()
  const sharedLabel = (sharedFrom ?? '').trim()
  const venuePrefix = venueLabel
    ? `${venueLabel}${sharedLabel ? ` (SHARED FROM ${sharedLabel})` : ''}`
    : ''
  const chartLabel = `${venuePrefix ? `${venuePrefix} — ` : ''}SALES BY ${groupLabel} — GROSS CHART`
  const title = `${venuePrefix ? `${venuePrefix} — ` : ''}${groupLabel} gross: ${series.points
    .map((point) => `${point.label}=${money(point.gross)}`)
    .join(', ')}`

  if (series.mode === 'temporal') {
    const step = 30
    const left = 16
    const right = 16
    const width = Math.max(560, series.points.length * step + left + right)
    const height = 170
    const top = 18
    const bottom = 28
    const plotHeight = height - top - bottom
    const barWidth = Math.max(4, Math.min(18, step - 10))
    const maxGross = series.maxGross > 0 ? series.maxGross : 1
    const labelStride = Math.max(1, Math.ceil(series.points.length / 10))

    return (
      <div className="space-y-1">
        <ChartVenueCaption venueLabel={venueLabel} sharedLabel={sharedLabel} />
        <div className="overflow-x-auto">
          <svg
            role="img"
            aria-label={chartLabel}
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto block"
            style={{ minWidth: Math.max(320, width) }}
          >
            <title>{title}</title>
            <line
              x1={left}
              y1={top + plotHeight}
              x2={width - right}
              y2={top + plotHeight}
              stroke="currentColor"
              strokeOpacity={0.25}
            />
            {series.points.map((point, index) => {
              const x = left + index * step + (step - barWidth) / 2
              const barHeight =
                point.gross > 0 && series.maxGross > 0
                  ? Math.max(2, (point.gross / maxGross) * plotHeight)
                  : 0
              const y = top + plotHeight - barHeight
              const showLabel =
                index % labelStride === 0 || index === series.points.length - 1
              return (
                <g key={point.key} data-key={point.key} data-gross={point.gross}>
                  <rect
                    x={x}
                    y={y}
                    width={barWidth}
                    height={barHeight}
                    fill="currentColor"
                    fillOpacity={0.8}
                    className="text-white"
                  >
                    <title>{`${point.label}: ${money(point.gross)} gross · ${point.receipts} receipts`}</title>
                  </rect>
                  {showLabel && (
                    <text
                      x={x + barWidth / 2}
                      y={height - 8}
                      textAnchor="middle"
                      fontFamily={FONT}
                      fontSize={9}
                      fill="currentColor"
                    >
                      {point.label}
                    </text>
                  )}
                </g>
              )
            })}
          </svg>
        </div>
      </div>
    )
  }

  const rowHeight = 26
  const width = 620
  const labelWidth = 160
  const valueWidth = 86
  const barMax = width - labelWidth - valueWidth
  const height = series.points.length * rowHeight + 6
  const maxGross = series.maxGross > 0 ? series.maxGross : 1

  return (
    <div className="space-y-1">
      <ChartVenueCaption venueLabel={venueLabel} sharedLabel={sharedLabel} />
      <div className="overflow-x-auto">
        <svg
          role="img"
          aria-label={chartLabel}
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto block"
        >
          <title>{title}</title>
          {series.points.map((point, index) => {
            const y = index * rowHeight + 4
            const barWidth =
              point.gross > 0 && series.maxGross > 0
                ? Math.max(2, (point.gross / maxGross) * barMax)
                : 0
            return (
              <g key={point.key} data-key={point.key} data-gross={point.gross}>
                <text
                  x={0}
                  y={y + 14}
                  fontFamily={FONT}
                  fontSize={10}
                  fill="currentColor"
                >
                  {point.label}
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
                  <title>{`${point.label}: ${money(point.gross)} gross · ${point.receipts} receipts`}</title>
                </rect>
                <text
                  x={labelWidth + barWidth + 6}
                  y={y + 14}
                  fontFamily={FONT}
                  fontSize={10}
                  fill="currentColor"
                >
                  {money(point.gross)}
                </text>
              </g>
            )
          })}
        </svg>
      </div>
      {series.hiddenCount > 0 && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          TOP {series.points.length} BY GROSS — {series.hiddenCount} MORE ROW
          {series.hiddenCount === 1 ? '' : 'S'} NOT CHARTED (SEE THE TABLE FOR EVERY ROW).
        </p>
      )}
    </div>
  )
}
