'use client'

// Dashboard SALES VS BUDGET widget (#370/#442). Purely presentational: the
// DashboardClient #374 coordinator fetches
// `GET /api/admin/swiftpos/sales/summary?pace=1` on the venue's configured
// refresh cadence (paused when hidden; manual REFRESH sends `&refresh=1`),
// keeps the last good payload on failure and passes its classified result here.
//
// Shows today's SwiftPOS gross/net/receipts/avg, the day's budgeted REVENUE
// paced linearly across the venue trading day (assumption stated in the card),
// today's full-budget achievement, the month-to-date budget vs actual block
// (month-to-date sales share the same venue trading-day date range as today),
// the intraday hourly chart with the current venue-local hour highlighted, and
// COMPLETE / PARTIAL / TRUNCATED + LAST UPDATED. The budget blocks render only
// when the server returns budget access (`performance.budget.view` at the
// venue); the hourly block degrades to a PARTIAL note when the hourly read
// failed, and a month-to-date sales failure stays a local note (never PARTIAL).

import type { ReactNode } from 'react'
import Link from 'next/link'
import { Panel } from '@/components/ui/Panel'
import { InfoTip, MetricLabel } from '@/components/ui/InfoTip'
import { formatVenueClock } from '@/lib/data-health'
import { formatClockTime, formatRefreshFailed } from '@/lib/dashboard-refresh'
import {
  buildHourlySalesSeries,
  computeBudgetAchievement,
  computeSalesPace,
  computeWholeMonthBudget,
  monthToDateCaption,
  salesPaceAssumption,
  salesPaceElapsedCaption,
  summariseFutureHours,
  type SalesFutureHourSummary,
  type SalesPaceMonthToDate,
  type SalesPaceStatus,
} from '@/lib/sales-pace'
import {
  aggregateStatus,
  allVenuesTotalNote,
  oldestFetchedAt,
} from '@/lib/dashboard-all-venues'
import {
  averagePerReceipt,
  salesAllVenuesMetrics,
  summariseAllVenuesSalesPace,
  type SwiftPosSalesSummaryAllVenuesView,
  type SwiftPosSalesSummaryResult,
  type SwiftPosSalesSummaryView,
} from '@/lib/swiftpos-sales-summary'
import {
  MASTER_GROUP_ATTRIBUTION_BUDGET_CAPTION,
  masterGroupAttributionCaption,
  masterGroupAttributionWarning,
} from '@/lib/swiftpos-master-groups'

const SETTINGS_HREF = '/admin/settings?tab=swiftpos'
/** Services editor — where opening hours are configured (#495). */
const SERVICES_HREF = '/admin/ops?tab=menu&sub=services'
/** Max future-hour buckets named individually in the out-of-elapsed note (#496). */
const FUTURE_HOURS_SHOWN = 4

function money(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `$${value.toFixed(2)}`
}

function signedMoney(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  return `${sign}$${Math.abs(value).toFixed(2)}`
}

function remainingMoney(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  if (value < 0) return `-$${Math.abs(value).toFixed(2)}`
  return `$${value.toFixed(2)}`
}

function signedPercent(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const sign = value > 0 ? '+' : value < 0 ? '-' : ''
  return `${sign}${Math.abs(value).toFixed(1)}%`
}

function count(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? String(value) : value.toFixed(2)
}

function SettingsLink({ label = 'SETTINGS → SWIFT POS' }: { label?: string }) {
  return (
    <Link
      href={SETTINGS_HREF}
      className="inline-block font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
    >
      {label}
    </Link>
  )
}

type WidgetStatus = 'COMPLETE' | 'PARTIAL' | 'TRUNCATED'

function Header({
  updated,
  status,
  venueName,
  sharedFrom,
}: {
  updated?: string | null
  status?: WidgetStatus
  venueName?: string
  sharedFrom?: string | null
}) {
  const statusClass =
    status === 'COMPLETE'
      ? 'border-success text-success'
      : status === 'PARTIAL'
        ? 'border-warning text-warning'
        : 'border-danger text-danger'
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-mono text-sm uppercase tracking-wider text-grey-light">
          SALES VS BUDGET
        </h3>
        {(venueName || sharedFrom) && (
          <p className="font-mono text-2xs uppercase mt-0.5 flex flex-wrap items-center gap-1.5 text-grey-light">
            {venueName && <span className="text-white">{venueName}</span>}
            {sharedFrom && (
              <span className="font-mono text-2xs uppercase border border-info/60 text-info px-1 py-0.5">
                SHARED FROM {sharedFrom}
              </span>
            )}
          </p>
        )}
        {updated && (
          <p className="font-mono text-2xs uppercase mt-0.5 text-grey-light">LAST UPDATED {updated}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {status && (
          <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${statusClass}`}>
            {status}
          </span>
        )}
        <Link
          href="/admin/sales"
          className="font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
        >
          SALES REPORT →
        </Link>
      </div>
    </div>
  )
}

function StatePanel({
  children,
  tone = 'neutral',
}: {
  children: ReactNode
  tone?: 'neutral' | 'warning' | 'danger'
}) {
  const className =
    tone === 'danger'
      ? 'status-bar-danger border-danger'
      : tone === 'warning'
        ? 'border-warning'
        : 'border-grey-mid'
  return (
    <Panel padding="lg" className={`h-full border ${className} space-y-2`}>
      <h3 className="font-mono text-sm uppercase tracking-wider text-grey-light">
        SALES VS BUDGET
      </h3>
      {children}
    </Panel>
  )
}

function widgetStatus(view: SwiftPosSalesSummaryView): WidgetStatus {
  const pace = view.pace
  if (view.truncated || pace?.hourTruncated) return 'TRUNCATED'
  if (
    view.partial ||
    !view.complete ||
    pace?.hourPartial ||
    pace?.locationPartial ||
    (pace !== undefined && !pace.hourOk)
  ) {
    return 'PARTIAL'
  }
  return 'COMPLETE'
}

function paceBadgeClass(status: SalesPaceStatus): string {
  if (status === 'AHEAD') return 'border-success text-success'
  if (status === 'BEHIND') return 'border-danger text-danger'
  return 'border-grey-mid text-grey-light'
}

function paceBadgeLabel(status: SalesPaceStatus): string {
  return status === 'ON_TRACK' ? 'ON TRACK' : status === 'ZERO_BUDGET' ? 'ZERO BUDGET' : status === 'NO_BUDGET' ? 'NO BUDGET' : status
}

function achievementVarianceClass(variance: number | null | undefined): string {
  if (typeof variance !== 'number' || !Number.isFinite(variance)) return 'text-white'
  if (variance > 0) return 'text-success'
  if (variance < 0) return 'text-danger'
  return 'text-white'
}

function achievementPercentLabel(achievedPercent: number | null | undefined): string {
  if (typeof achievedPercent !== 'number' || !Number.isFinite(achievedPercent)) return '—'
  return `${achievedPercent.toFixed(1)}%`
}

/**
 * Amber note for non-zero future-hour buckets (#496). The vendor buckets by
 * sold time while its range filter is receipt time, so date-only bounds can
 * return sales for hours after the venue clock; those rows are not charted but
 * the money stays in today's gross and is named here (never silently dropped).
 */
function futureHoursNote(
  summary: SalesFutureHourSummary,
  currentHour: number | null,
): string | null {
  if (currentHour === null || summary.hours.length === 0) return null
  const cutoff = String(currentHour).padStart(2, '0')
  const shown = summary.hours.slice(0, FUTURE_HOURS_SHOWN)
  const extra = summary.hours.length - shown.length
  const list = shown.map((bucket) => `${bucket.label}:00 ${money(bucket.gross)}`).join(' · ')
  const more = extra > 0 ? ` · +${extra} MORE` : ''
  return `POS RETURNED SALES FOR HOURS AFTER ${cutoff}:00 (${list}${more}) — NOT CHARTED; LINES SOLD EARLIER AND RECEIPTED TODAY. ${money(summary.gross)} REMAINS IN TODAY'S GROSS.`
}

function venuePaceDetails(venueView: SwiftPosSalesSummaryView) {
  const pace = venueView.pace
  const openHours = pace?.openHours ?? null
  const closedToday = openHours?.mode === 'CLOSED'
  const paceResult =
    pace && !closedToday && pace.budgetAccess && pace.budget
      ? computeSalesPace({
          actualGross: venueView.totals.gross,
          budgetAmount: pace.budget.amount,
          elapsedFraction: pace.elapsedFraction,
        })
      : null
  const achievement =
    pace && pace.budgetAccess && pace.budget
      ? computeBudgetAchievement({
          actualGross: venueView.totals.gross,
          budgetAmount: pace.budget.amount,
        })
      : null
  const monthToDate = pace && pace.budgetAccess ? pace.monthToDate : null
  return { pace, closedToday, paceResult, achievement, monthToDate }
}

function venuePaceText(details: ReturnType<typeof venuePaceDetails>): string {
  if (!details.pace) return '—'
  if (!details.pace.budgetAccess) return 'NO BUDGET ACCESS'
  if (details.closedToday) return 'CLOSED'
  if (!details.pace.budget || !details.paceResult) return 'NO BUDGET'
  return paceBadgeLabel(details.paceResult.status)
}

function formatMonthToDateCell(
  monthToDate: SalesPaceMonthToDate | null,
  budgetAccess: boolean,
): string {
  if (!budgetAccess) return 'NO BUDGET ACCESS'
  if (!monthToDate) return '—'
  const caption = monthToDateCaption(monthToDate.from, monthToDate.to)
  if (monthToDate.budgetAmount === null) return `${caption} · NO MONTH BUDGET`
  if (!monthToDate.salesOk || monthToDate.actualGross === null) {
    return `${caption} · SALES UNAVAILABLE`
  }
  const achievement = computeBudgetAchievement({
    actualGross: monthToDate.actualGross,
    budgetAmount: monthToDate.budgetAmount,
  })
  const achieved =
    achievement.achievedPercent !== null ? ` · ${achievement.achievedPercent.toFixed(1)}%` : ''
  return `${caption} · ${money(monthToDate.actualGross)} / ${money(monthToDate.budgetAmount)}${achieved}`
}

/**
 * Whole-month line for the compact ALL VENUES month-to-date cell (#624):
 * target vs month-to-date actual sales, % achieved, $ remaining and the
 * allocated total when it differs from the target.
 */
function formatWholeMonthCell(
  monthToDate: SalesPaceMonthToDate | null,
  budgetAccess: boolean,
): string | null {
  if (!budgetAccess || !monthToDate || monthToDate.budgetAmount === null) return null
  const whole = computeWholeMonthBudget(monthToDate)
  if (!whole) return null
  const caption = monthToDate.monthEnd
    ? monthToDateCaption(monthToDate.from, monthToDate.monthEnd)
    : monthToDateCaption(monthToDate.from, monthToDate.to)
  const parts: string[] = [caption]
  const actual =
    monthToDate.salesOk && monthToDate.actualGross !== null ? monthToDate.actualGross : null
  if (whole.target !== null) {
    if (actual === null) {
      parts.push(`${money(whole.target)} TARGET`, 'SALES UNAVAILABLE')
    } else {
      parts.push(`${money(actual)} / ${money(whole.target)}`)
      if (whole.achievedPercent !== null) parts.push(`${whole.achievedPercent.toFixed(1)}%`)
      if (whole.remaining !== null) parts.push(`${remainingMoney(whole.remaining)} REMAINING`)
    }
  } else if (actual !== null) {
    parts.push(money(actual))
  }
  if (whole.allocated !== null && (whole.target === null || whole.allocatedDiffers)) {
    parts.push(
      whole.allocatedDiffers
        ? `${money(whole.allocated)} ALLOCATED (DIFFERS)`
        : `${money(whole.allocated)} ALLOCATED`,
    )
  }
  return parts.join(' · ')
}

function MonthToDateCell({
  monthToDate,
  budgetAccess,
}: {
  monthToDate: SalesPaceMonthToDate | null
  budgetAccess: boolean
}) {
  const wholeLine = formatWholeMonthCell(monthToDate, budgetAccess)
  return (
    <div className="font-mono text-2xs uppercase text-grey-light">
      <div>{formatMonthToDateCell(monthToDate, budgetAccess)}</div>
      {wholeLine && <div>{wholeLine}</div>}
    </div>
  )
}

function firstOkPaceVenue(view: SwiftPosSalesSummaryAllVenuesView): SwiftPosSalesSummaryView | null {
  for (const row of view.venues) {
    if (row.state === 'OK') return row.view
  }
  return null
}

function AllVenuesSalesPacePanel({
  view,
  error,
  lastUpdatedAt,
  locationLabel,
}: {
  view: SwiftPosSalesSummaryAllVenuesView
  error?: string | null
  lastUpdatedAt?: number | null
  locationLabel?: string | null
}) {
  const metrics = salesAllVenuesMetrics(view.venues)
  const status = aggregateStatus(metrics)
  const totalNote = allVenuesTotalNote(metrics)
  const firstVenue = firstOkPaceVenue(view)
  const firstDate = firstVenue?.date ?? null
  const oldest = oldestFetchedAt(
    view.venues.map((row) => ({ fetchedAt: row.state === 'OK' ? row.view.fetchedAt : null })),
  )
  const updated = oldest
    ? firstVenue
      ? formatVenueClock(oldest, firstVenue.timezone)
      : formatClockTime(Date.parse(oldest))
    : lastUpdatedAt
      ? formatClockTime(lastUpdatedAt)
      : null
  const summary = summariseAllVenuesSalesPace(view.venues)
  const overallMonthToDate: SalesPaceMonthToDate | null = summary.monthToDate
    ? {
        from: summary.monthToDate.from,
        to: summary.monthToDate.to,
        monthEnd: summary.monthToDate.monthEnd,
        budgetAmount: summary.monthToDate.budgetAmount,
        monthTarget: summary.monthToDate.monthTarget,
        monthAllocated: summary.monthToDate.monthAllocated,
        actualGross: summary.monthToDate.actualGross,
        salesOk: summary.monthToDate.salesOk,
        ...(summary.monthToDate.salesPartial ? { salesPartial: true } : {}),
      }
    : null

  return (
    <Panel padding="lg" className="h-full space-y-4">
      <Header updated={updated} status={status} />

      {error && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {lastUpdatedAt !== null && lastUpdatedAt !== undefined
            ? formatRefreshFailed(lastUpdatedAt)
            : `REFRESH FAILED — ${error}`}
        </p>
      )}

      <div className="space-y-1">
        <p className="font-mono text-2xs uppercase text-grey-light">
          BUDGETS ARE VENUE-WIDE — NOT SPLIT BY SWIFT POS LOCATION
        </p>
        {locationLabel && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            SALES: {locationLabel} · BUDGET: VENUE-WIDE (NO PER-LOCATION BUDGET)
          </p>
        )}
      </div>

      {view.venues.length === 0 ? (
        <p className="font-mono text-xs uppercase text-grey-light">NO VENUES AVAILABLE.</p>
      ) : (
        <div className="overflow-x-auto">
          <div className="min-w-[760px] space-y-1">
            <div className="grid grid-cols-[minmax(0,1.6fr)_repeat(5,minmax(0,1fr))] gap-2 px-2 pb-1 border-b border-grey-mid font-mono text-2xs uppercase tracking-wider text-grey-light">
              <span>VENUE</span>
              <span>TODAY SALES</span>
              <span>BUDGET</span>
              <span>PACE</span>
              <span>BUDGET ACHIEVED</span>
              <span>MONTH TO DATE</span>
            </div>

            {view.venues.map((row) => {
              if (row.state !== 'OK') {
                if (row.state === 'NO_ACCESS') {
                  return (
                    <div
                      key={`no-access-${row.venueId}`}
                      className="border border-grey-mid p-2 font-mono text-xs uppercase text-warning"
                    >
                      NO ACCESS — {row.venueName || row.venueId}
                    </div>
                  )
                }
                return (
                  <div
                    key={`${row.state}-${row.venueId}`}
                    className="border border-grey-mid p-2 space-y-1"
                  >
                    <span className="font-mono text-xs uppercase text-white">
                      {row.venueName || row.venueId}
                    </span>
                    <p className="font-mono text-2xs uppercase text-danger">
                      UNAVAILABLE — {row.error || 'COULD NOT LOAD SALES'}
                    </p>
                  </div>
                )
              }
              const venueView = row.view
              const details = venuePaceDetails(venueView)
              const showDate = Boolean(firstDate && venueView.date && venueView.date !== firstDate)
              const attributionWarning = masterGroupAttributionWarning(
                venueView.masterGroupAttribution,
              )
              return (
                <div
                  key={venueView.venueId || 'ok-venue'}
                  className="grid grid-cols-[minmax(0,1.6fr)_repeat(5,minmax(0,1fr))] gap-2 items-center px-2 py-2 border-b border-grey-mid/50"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-mono text-xs uppercase text-white truncate">
                      {venueView.venueName || venueView.venueId}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {row.sharedFrom && (
                        <span className="font-mono text-2xs uppercase border border-info/60 text-info px-1 py-0.5">
                          SHARED FROM {row.sharedFrom}
                        </span>
                      )}
                      {showDate && (
                        <span className="font-mono text-2xs uppercase text-grey-light">
                          {venueView.date}
                        </span>
                      )}
                      {venueView.truncated && (
                        <span className="font-mono text-2xs uppercase text-warning">TRUNCATED</span>
                      )}
                      {venueView.partial && !venueView.truncated && (
                        <span className="font-mono text-2xs uppercase text-warning">PARTIAL</span>
                      )}
                    </div>
                    {masterGroupAttributionCaption(venueView.masterGroupAttribution) && (
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        {MASTER_GROUP_ATTRIBUTION_BUDGET_CAPTION}
                      </div>
                    )}
                    {attributionWarning && (
                      <div
                        role="status"
                        className="font-mono text-2xs uppercase text-warning"
                      >
                        {attributionWarning}
                      </div>
                    )}
                  </div>
                  <span className="font-mono text-xs text-white">
                    {money(venueView.totals.gross)}
                  </span>
                  <span className="font-mono text-xs text-white">
                    {details.pace?.budgetAccess && details.pace.budget
                      ? money(details.pace.budget.amount)
                      : '—'}
                  </span>
                  <span>
                    {details.paceResult && !details.closedToday ? (
                      <span
                        className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${paceBadgeClass(details.paceResult.status)}`}
                      >
                        {paceBadgeLabel(details.paceResult.status)}
                      </span>
                    ) : (
                      <span className="font-mono text-2xs uppercase text-grey-light">
                        {venuePaceText(details)}
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-xs text-white">
                    {details.achievement
                      ? achievementPercentLabel(details.achievement.achievedPercent)
                      : '—'}
                  </span>
                  <MonthToDateCell
                    monthToDate={details.monthToDate}
                    budgetAccess={details.pace?.budgetAccess === true}
                  />
                </div>
              )
            })}

            <div className="grid grid-cols-[minmax(0,1.6fr)_repeat(5,minmax(0,1fr))] gap-2 items-center px-2 pt-2">
              <span className="font-mono text-xs uppercase text-white">
                {totalNote ?? 'COMBINED TOTAL — ALL VENUES'}
              </span>
              <span className="font-mono text-xs text-white font-bold">
                {money(summary.totalSales)}
              </span>
              <span className="font-mono text-xs text-white font-bold">
                {summary.totalBudget !== null ? money(summary.totalBudget) : '—'}
              </span>
              <span className="font-mono text-2xs uppercase text-grey-light">—</span>
              <span className="font-mono text-xs text-white font-bold">
                {summary.todayAchievementPercent !== null
                  ? `${summary.todayAchievementPercent.toFixed(1)}%`
                  : '—'}
              </span>
              <MonthToDateCell monthToDate={overallMonthToDate} budgetAccess />
            </div>
          </div>
        </div>
      )}

      <p className="font-mono text-2xs uppercase text-grey-light">
        SELECT A VENUE FOR THE HOURLY CHART.
      </p>
    </Panel>
  )
}

export function SalesPaceWidget({
  result,
  error,
  lastUpdatedAt,
  locationLabel,
}: {
  result: SwiftPosSalesSummaryResult | null
  /** Coordinator error message when the last refresh failed (data retained). */
  error?: string | null
  lastUpdatedAt?: number | null
  /** Shared SwiftPOS location filter caption (#443); budgets stay venue-wide. */
  locationLabel?: string | null
}) {
  if (!result) {
    if (error) {
      return (
        <StatePanel tone="danger">
          <p className="font-mono text-xs uppercase text-danger">
            COULD NOT LOAD SALES VS BUDGET — {error}
          </p>
          <SettingsLink />
        </StatePanel>
      )
    }
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <Header />
        <p className="font-mono text-xs text-grey-light uppercase loading-cursor">LOADING</p>
      </Panel>
    )
  }

  if (result.status === 'NO_ACCESS') {
    return (
      <StatePanel>
        <p className="font-mono text-xs uppercase text-grey-light">NO ACCESS TO SWIFT POS SALES.</p>
      </StatePanel>
    )
  }

  if (result.status === 'SELECT_VENUE') {
    return (
      <StatePanel tone="warning">
        <p className="font-mono text-xs uppercase text-warning">{result.message}</p>
      </StatePanel>
    )
  }

  if (result.status === 'NOT_CONFIGURED') {
    return (
      <StatePanel>
        <p className="font-mono text-xs uppercase text-grey-light">
          SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS.
        </p>
        <SettingsLink />
      </StatePanel>
    )
  }

  if (result.status === 'AUTH_FAILED') {
    return (
      <StatePanel tone="warning">
        <p className="font-mono text-xs uppercase text-warning">{result.message}</p>
        <SettingsLink />
      </StatePanel>
    )
  }

  if (result.status === 'ERROR') {
    return (
      <StatePanel tone="danger">
        <p className="font-mono text-xs uppercase text-danger">
          COULD NOT LOAD SALES VS BUDGET — {result.message}
        </p>
        <SettingsLink />
      </StatePanel>
    )
  }

  if (result.status === 'ALL_VENUES') {
    return (
      <AllVenuesSalesPacePanel
        view={result.view}
        error={error}
        lastUpdatedAt={lastUpdatedAt}
        locationLabel={locationLabel}
      />
    )
  }

  const view = result.view
  const venueLabel = view.venueName || view.venueId
  const pace = view.pace
  const openHours = pace?.openHours ?? null
  const serviceHours = openHours?.mode === 'SERVICES' ? openHours : null
  const closedToday = openHours?.mode === 'CLOSED'
  const fallbackPace = openHours?.mode === 'FALLBACK'
  const status = widgetStatus(view)
  const updated = view.fetchedAt
    ? formatVenueClock(view.fetchedAt, view.timezone)
    : lastUpdatedAt
      ? formatClockTime(lastUpdatedAt)
      : '—'
  const avg = averagePerReceipt(view.totals)
  const hourly = pace
    ? buildHourlySalesSeries(pace.hourly, { currentHour: pace.currentHour })
    : []
  // Scale to charted (elapsed) hours only; future-hour buckets never draw (#496).
  const maxHourlyGross = hourly.reduce(
    (max, bucket) => (bucket.isFuture ? max : Math.max(max, bucket.gross)),
    0,
  )
  const futureNote = futureHoursNote(summariseFutureHours(hourly), pace?.currentHour ?? null)
  const paceResult =
    pace && !closedToday && pace.budgetAccess && pace.budget
      ? computeSalesPace({
          actualGross: view.totals.gross,
          budgetAmount: pace.budget.amount,
          elapsedFraction: pace.elapsedFraction,
        })
      : null
  const todayAchievement =
    pace && pace.budgetAccess && pace.budget
      ? computeBudgetAchievement({
          actualGross: view.totals.gross,
          budgetAmount: pace.budget.amount,
        })
      : null
  const monthToDate = pace && pace.budgetAccess ? pace.monthToDate : null
  const monthAchievement =
    monthToDate &&
    monthToDate.budgetAmount !== null &&
    monthToDate.salesOk &&
    monthToDate.actualGross !== null
      ? computeBudgetAchievement({
          actualGross: monthToDate.actualGross,
          budgetAmount: monthToDate.budgetAmount,
        })
      : null
  const wholeMonth =
    monthToDate && monthToDate.budgetAmount !== null
      ? computeWholeMonthBudget(monthToDate)
      : null
  const showAllocated =
    wholeMonth !== null &&
    wholeMonth.allocated !== null &&
    (wholeMonth.target === null || wholeMonth.allocatedDiffers)
  const elapsedCaption =
    pace && !closedToday
      ? salesPaceElapsedCaption({
          openHours,
          elapsedFraction: pace.elapsedFraction,
          nowClock: pace.nowClock,
          tradingDayStart: pace.tradingDayStart,
        })
      : null
  const attributionCaption = masterGroupAttributionCaption(view.masterGroupAttribution)
  const attributionWarning = masterGroupAttributionWarning(view.masterGroupAttribution)

  return (
    <Panel padding="lg" className="h-full space-y-4">
      <Header
        updated={updated}
        status={status}
        venueName={venueLabel}
        sharedFrom={view.sharedFrom}
      />

      {error && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {lastUpdatedAt !== null && lastUpdatedAt !== undefined
            ? formatRefreshFailed(lastUpdatedAt)
            : `REFRESH FAILED — ${error}`}
        </p>
      )}

      <div className="space-y-1">
        <p className="font-mono text-2xs uppercase text-grey-light">{view.tradingDay.label}</p>
        {locationLabel && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            SALES: {locationLabel} · BUDGET: VENUE-WIDE (NO PER-LOCATION BUDGET)
            <InfoTip helpId="SALES_PACE.LOCATION_NOTE" className="ml-1" />
          </p>
        )}
        {attributionCaption && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            {MASTER_GROUP_ATTRIBUTION_BUDGET_CAPTION}
          </p>
        )}
        {attributionWarning && (
          <p role="status" className="font-mono text-2xs uppercase text-warning">
            {attributionWarning}
          </p>
        )}
        {!closedToday && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            {salesPaceAssumption(openHours)}
            {elapsedCaption ? ` — ${elapsedCaption}` : ''}
            <InfoTip helpId="SALES_PACE.LINEAR_PACE" className="ml-1" />
          </p>
        )}
        {fallbackPace && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            NO SERVICES CONFIGURED — USING THE 24-HOUR TRADING DAY.{' '}
            <Link href={SERVICES_HREF} className="underline hover:text-white">
              SET UP SERVICES →
            </Link>
          </p>
        )}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <MetricLabel
            helpId="SALES_PACE.GROSS"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            GROSS (GST INCL)
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(view.totals.gross)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="SALES_PACE.NET"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            NET
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(view.totals.net)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="SALES_PACE.RECEIPTS"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            RECEIPTS
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{count(view.totals.receipts)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="SALES_PACE.AVG"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            AVG
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(avg)}</div>
        </div>
      </div>

      {view.truncated && (
        <p className="font-mono text-2xs uppercase text-warning">
          {view.partial
            ? 'TRUNCATED — THE POS RETURNED ITS ROW LIMIT AND DID NOT RETURN FULL TOTALS. THESE TOTALS ARE INCOMPLETE.'
            : 'TRUNCATED — THE POS RETURNED ITS ROW LIMIT. TOTALS ARE FROM THE POS; ROWS MAY BE INCOMPLETE.'}
        </p>
      )}
      {pace?.locationPartial && !view.truncated && (
        <p className="font-mono text-2xs uppercase text-warning">
          PARTIAL — LOCATION ROWS UNAVAILABLE; SALES TOTALS COME FROM THE HOURLY REPORT.
        </p>
      )}

      {pace && (
        <div className="border border-grey-mid p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">
              BUDGET vs PACE
            </span>
            {paceResult && !closedToday && (
              <span className="inline-flex items-center gap-1">
                <span
                  className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${paceBadgeClass(paceResult.status)}`}
                >
                  {paceBadgeLabel(paceResult.status)}
                </span>
                <InfoTip helpId="SALES_PACE.BAND" />
              </span>
            )}
          </div>
          {!pace.budgetAccess ? (
            <p className="font-mono text-2xs uppercase text-grey-light">
              NO BUDGET ACCESS — NEEDS THE BUDGET VIEW PERMISSION.
            </p>
          ) : closedToday ? (
            <p className="font-mono text-2xs uppercase text-grey-light">
              CLOSED — NO SERVICE HOURS TODAY — NO PACE
            </p>
          ) : !pace.budget || !paceResult ? (
            <p className="font-mono text-2xs uppercase text-grey-light">
              NO BUDGET SET FOR {pace.budget?.date || view.date}.
              <InfoTip helpId="SALES_PACE.NO_BUDGET" className="ml-1" />
            </p>
          ) : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.BUDGET"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    BUDGET
                  </MetricLabel>
                  <div className="font-mono text-sm text-white font-bold">
                    {money(paceResult.budget)}
                  </div>
                </div>
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.EXPECTED_TO_DATE"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    EXPECTED TO DATE
                  </MetricLabel>
                  <div className="font-mono text-sm text-white font-bold">
                    {money(paceResult.expectedToDate)}
                  </div>
                </div>
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.VARIANCE"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    VARIANCE
                  </MetricLabel>
                  <div
                    className={`font-mono text-sm font-bold ${
                      paceResult.status === 'AHEAD'
                        ? 'text-success'
                        : paceResult.status === 'BEHIND'
                          ? 'text-danger'
                          : 'text-white'
                    }`}
                  >
                    {signedMoney(paceResult.variance)}
                    {paceResult.variancePercent !== null
                      ? ` (${signedPercent(paceResult.variancePercent)})`
                      : ''}
                  </div>
                </div>
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.BUDGET_ACHIEVED"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    BUDGET ACHIEVED
                  </MetricLabel>
                  <div className="font-mono text-sm text-white font-bold">
                    {paceResult.budgetAchievedPercent !== null
                      ? `${paceResult.budgetAchievedPercent.toFixed(1)}%`
                      : '—'}
                  </div>
                </div>
              </div>
              {paceResult.status === 'ZERO_BUDGET' && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  ZERO BUDGET FOR THIS DAY — NO PACE TO COMPARE.
                  <InfoTip helpId="SALES_PACE.ZERO_BUDGET" className="ml-1" />
                </p>
              )}
            </>
          )}
        </div>
      )}

      {pace && todayAchievement && (
        <div className="border border-grey-mid p-3 space-y-2">
          <span className="inline-flex items-center gap-1 font-mono text-2xs uppercase tracking-wider text-grey-light">
            TODAY — BUDGET ACHIEVEMENT
            <InfoTip helpId="SALES_PACE.TODAY_ACHIEVEMENT" />
          </span>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <MetricLabel
                helpId="SALES_PACE.TODAY_BUDGET"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                TODAY&apos;S BUDGET
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {money(todayAchievement.budget)}
              </div>
            </div>
            <div>
              <MetricLabel
                helpId="SALES_PACE.ACTUAL_SALES"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                ACTUAL SALES
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {money(todayAchievement.actual)}
              </div>
            </div>
            <div>
              <MetricLabel
                helpId="SALES_PACE.VARIANCE"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                VARIANCE
              </MetricLabel>
              <div
                className={`font-mono text-sm font-bold ${achievementVarianceClass(todayAchievement.variance)}`}
              >
                {signedMoney(todayAchievement.variance)}
              </div>
            </div>
            <div>
              <MetricLabel
                helpId="SALES_PACE.ACHIEVED"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                ACHIEVED
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {achievementPercentLabel(todayAchievement.achievedPercent)}
              </div>
            </div>
          </div>
        </div>
      )}

      {pace && monthToDate && (
        <div className="border border-grey-mid p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1 font-mono text-2xs uppercase tracking-wider text-grey-light">
              MONTH TO DATE
              <InfoTip helpId="SALES_PACE.MONTH_TO_DATE" />
            </span>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {monthToDateCaption(monthToDate.from, monthToDate.to)}
            </span>
          </div>
          <p className="font-mono text-2xs uppercase text-grey-light">
            MONTH TO DATE FOLLOWS THE SAME VENUE TRADING-DAY RANGE AS TODAY.
          </p>
          {monthToDate.budgetAmount === null ? (
            <p className="font-mono text-2xs uppercase text-grey-light">NO MONTH BUDGET SET.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.BUDGET_TO_DATE"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    BUDGET TO DATE
                  </MetricLabel>
                  <div className="font-mono text-sm text-white font-bold">
                    {money(monthToDate.budgetAmount)}
                  </div>
                </div>
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.ACTUAL_SALES"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    ACTUAL SALES
                  </MetricLabel>
                  <div className="font-mono text-sm text-white font-bold">
                    {money(monthAchievement?.actual ?? monthToDate.actualGross)}
                  </div>
                </div>
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.VARIANCE"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    VARIANCE
                  </MetricLabel>
                  <div
                    className={`font-mono text-sm font-bold ${achievementVarianceClass(monthAchievement?.variance)}`}
                  >
                    {signedMoney(monthAchievement?.variance)}
                  </div>
                </div>
                <div>
                  <MetricLabel
                    helpId="SALES_PACE.ACHIEVED"
                    className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                  >
                    ACHIEVED
                  </MetricLabel>
                  <div className="font-mono text-sm text-white font-bold">
                    {achievementPercentLabel(monthAchievement?.achievedPercent)}
                  </div>
                </div>
              </div>
              {!monthAchievement && (
                <p className="font-mono text-2xs uppercase text-warning">
                  MONTH-TO-DATE SALES UNAVAILABLE — PRESS REFRESH TO RETRY.
                </p>
              )}
              {monthAchievement && monthToDate.salesPartial && (
                <p className="font-mono text-2xs uppercase text-warning">
                  MONTH-TO-DATE SALES MAY BE INCOMPLETE — THE POS RETURNED ITS ROW LIMIT OR A
                  LOCATION CALL FAILED.
                </p>
              )}
              {wholeMonth && (
                <div className="border-t border-grey-mid pt-2 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                      WHOLE MONTH
                    </span>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {monthToDate.monthEnd
                        ? monthToDateCaption(monthToDate.from, monthToDate.monthEnd)
                        : monthToDateCaption(monthToDate.from, monthToDate.to)}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                    <div>
                      <MetricLabel
                        helpId="SALES_PACE.MONTH_TARGET"
                        className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                      >
                        MONTH TARGET
                      </MetricLabel>
                      <div className="font-mono text-sm text-white font-bold">
                        {money(wholeMonth.target)}
                      </div>
                    </div>
                    {showAllocated && (
                      <div>
                        <MetricLabel
                          helpId="SALES_PACE.MONTH_ALLOCATED"
                          className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                        >
                          MONTH ALLOCATED
                        </MetricLabel>
                        <div className="font-mono text-sm text-white font-bold">
                          {money(wholeMonth.allocated)}
                        </div>
                      </div>
                    )}
                    <div>
                      <MetricLabel
                        helpId="SALES_PACE.MONTH_ACHIEVED"
                        className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                      >
                        % OF MONTH ACHIEVED
                      </MetricLabel>
                      <div className="font-mono text-sm text-white font-bold">
                        {achievementPercentLabel(wholeMonth.achievedPercent)}
                      </div>
                    </div>
                    <div>
                      <MetricLabel
                        helpId="SALES_PACE.MONTH_REMAINING"
                        className="font-mono text-2xs uppercase text-grey-light mb-0.5"
                      >
                        $ REMAINING
                      </MetricLabel>
                      <div className="font-mono text-sm text-white font-bold">
                        {remainingMoney(wholeMonth.remaining)}
                      </div>
                    </div>
                  </div>
                  {wholeMonth.allocatedDiffers && (
                    <p className="font-mono text-2xs uppercase text-warning">
                      MONTH ALLOCATED DIFFERS FROM MONTH TARGET — DAILY BUDGETS ROUND TO THE
                      NEAREST $100 AND PINNED DAYS ARE EXACT.
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {pace && (
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">
              HOURLY SALES — GROSS
            </span>
            {pace.currentHour !== null && pace.hourOk && (
              <span className="font-mono text-2xs uppercase text-gold">
                NOW {String(pace.currentHour).padStart(2, '0')}:00
              </span>
            )}
          </div>
          {venueLabel && (
            <p className="font-mono text-2xs uppercase text-grey-light">{venueLabel}</p>
          )}
          {!pace.hourOk ? (
            <p className="font-mono text-2xs uppercase text-warning">
              PARTIAL — HOURLY TREND UNAVAILABLE.
            </p>
          ) : (
            <>
              <svg
                role="img"
                aria-label="HOURLY SALES"
                viewBox="0 0 240 48"
                className="w-full h-24 block"
                preserveAspectRatio="none"
                data-chart-framing={serviceHours ? 'SERVICE_HOURS' : 'TRADING_DAY'}
              >
                <title>
                  {`${
                    venueLabel
                      ? `${venueLabel}${
                          view.sharedFrom ? ` (SHARED FROM ${view.sharedFrom})` : ''
                        } — `
                      : ''
                  }HOURLY SALES — GROSS`}
                </title>
                {serviceHours?.windows.map((window, index) => (
                  <rect
                    key={`service-window-${index}`}
                    data-service-window={index}
                    x={window.startMins / 6}
                    y={0}
                    width={Math.max(0, (window.endMins - window.startMins) / 6)}
                    height={48}
                    fill="currentColor"
                    fillOpacity={0.08}
                    className="text-white"
                  />
                ))}
                {hourly.map((bucket) => {
                  const height = maxHourlyGross > 0 ? (bucket.gross / maxHourlyGross) * 44 : 0
                  const drawnHeight =
                    !bucket.isFuture && bucket.gross > 0 ? Math.max(1, height) : 0
                  return (
                    <rect
                      key={bucket.hour}
                      data-hour={bucket.hour}
                      data-current={bucket.isCurrent ? 'true' : 'false'}
                      data-future={bucket.isFuture ? 'true' : 'false'}
                      x={bucket.hour * 10 + 1}
                      y={46 - drawnHeight}
                      width={8}
                      height={drawnHeight}
                      fill="currentColor"
                      className={bucket.isCurrent ? 'text-gold' : 'text-white'}
                    >
                      <title>{`${bucket.label}:00 — ${money(bucket.gross)}`}</title>
                    </rect>
                  )
                })}
              </svg>
              {serviceHours && serviceHours.firstOpen && serviceHours.lastClose ? (
                <div
                  className="flex justify-between font-mono text-2xs uppercase text-grey-light"
                  data-axis="service-hours"
                >
                  <span>00:00</span>
                  <span data-axis-first-open>{serviceHours.firstOpen}</span>
                  <span data-axis-last-close>{serviceHours.lastClose}</span>
                  <span>23:00</span>
                </div>
              ) : (
                <div className="flex justify-between font-mono text-2xs uppercase text-grey-light">
                  <span>00:00</span>
                  <span>06:00</span>
                  <span>12:00</span>
                  <span>18:00</span>
                  <span>23:00</span>
                </div>
              )}
              {futureNote && (
                <p role="note" className="font-mono text-2xs uppercase text-warning">
                  {futureNote}
                </p>
              )}
            </>
          )}
          {pace.hourTruncated && (
            <p className="font-mono text-2xs uppercase text-warning">
              HOURLY ROWS WERE TRUNCATED BY THE POS.
            </p>
          )}
        </div>
      )}

      {!pace && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          PACE DATA MISSING — PRESS REFRESH TO RETRY.
        </p>
      )}
    </Panel>
  )
}
