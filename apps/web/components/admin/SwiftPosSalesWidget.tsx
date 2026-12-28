'use client'

// Dashboard SwiftPOS sales-by-location widget (#315). Purely presentational:
// the DashboardClient #374 coordinator fetches
// `GET /api/admin/swiftpos/sales/summary` on the venue's configured refresh
// cadence (paused when hidden; manual REFRESH sends `?refresh=1`), keeps the
// last good payload on failure and passes its classified result here.
//
// The shared dashboard location filter (#443) lives above the widget grid and
// sends repeated `location=` params to the summary route, so the server-scoped
// rows/totals arrive already filtered. The widget renders them directly and
// shows a scope caption; legacy payloads without `appliedLocations` still
// fall back to client-side row filtering.

import { useState, type ReactNode } from 'react'
import Link from 'next/link'
import { Panel } from '@/components/ui/Panel'
import { MetricLabel } from '@/components/ui/InfoTip'
import { formatVenueClock } from '@/lib/data-health'
import { formatClockTime, formatRefreshFailed } from '@/lib/dashboard-refresh'
import {
  aggregateStatus,
  allVenuesTotalNote,
  oldestFetchedAt,
} from '@/lib/dashboard-all-venues'
import {
  averagePerReceipt,
  combineAllVenuesPendingSales,
  salesAllVenuesMetrics,
  selectLocationSales,
  type SwiftPosSalesSummaryAllVenuesView,
  type SwiftPosSalesSummaryResult,
  type SwiftPosSalesSummaryView,
} from '@/lib/swiftpos-sales-summary'
import type { SwiftPosGroupedSalesRow } from '@/lib/swiftpos-grouped'
import {
  masterGroupAttributionCaption,
  masterGroupAttributionWarning,
  type MasterGroupAttributionStatus,
} from '@/lib/swiftpos-master-groups'
import {
  PENDING_SALES_CAPTION,
  PENDING_SALES_LOCATION_CAPTION,
  pendingSalesTradingDayCaption,
  type PendingSalesSummary,
  type PendingSalesTable,
} from '@/lib/swiftpos-pending-sales'

const SETTINGS_HREF = '/admin/settings?tab=swiftpos'

function money(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `$${value.toFixed(2)}`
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

function Header({
  updated,
  status,
}: {
  updated?: string | null
  status?: 'COMPLETE' | 'PARTIAL' | 'TRUNCATED'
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
          SALES TODAY — BY LOCATION
        </h3>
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
        SALES TODAY — BY LOCATION
      </h3>
      {children}
    </Panel>
  )
}

function AttributionNote({ status }: { status?: MasterGroupAttributionStatus }) {
  const caption = masterGroupAttributionCaption(status)
  const warning = masterGroupAttributionWarning(status)
  if (!caption && !warning) return null
  return (
    <>
      {caption && (
        <p className="font-mono text-2xs uppercase text-grey-light">{caption}</p>
      )}
      {warning && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {warning}
        </p>
      )}
    </>
  )
}

function pendingLocationLabel(table: PendingSalesTable): string {
  const name = table.locationName?.trim()
  if (name) return name
  if (table.locationNumber !== null && table.locationNumber !== undefined) {
    return `LOCATION ${table.locationNumber}`
  }
  return 'NO LOCATION'
}

/** Opened wall-clock `yyyy-MM-dd HH:mm:ss` → `yyyy-MM-dd HH:mm` (carry-over date visible). */
function formatPendingOpened(value: string): string {
  const trimmed = value.trim()
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})/.exec(trimmed)
  if (match) return `${match[1]} ${match[2]}`
  return trimmed || '—'
}

function PendingSalesRow({ table }: { table: PendingSalesTable }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border border-grey-mid p-1.5 font-mono text-2xs">
      <span className="text-white uppercase truncate">
        {table.excluded && (
          <span className="mr-1.5 border border-warning px-1 text-warning">EXCLUDED</span>
        )}
        {table.label}
        {table.ticketCount > 1 && (
          <span className="text-grey-light"> · {table.ticketCount} TICKETS</span>
        )}
      </span>
      <span className="text-grey-light uppercase shrink-0 text-right">
        {pendingLocationLabel(table)} · OPENED {formatPendingOpened(table.opened)} · TODAY{' '}
        <span className="text-white">{money(table.todayValue)}</span>
      </span>
    </div>
  )
}

/**
 * Separate PENDING SALES block (#558, day-scoped #628) shown on SALES TODAY —
 * BY LOCATION only. Today's items on open tables since the venue trading-day
 * start; informational, never added to the finalised totals/budget.
 */
function PendingSalesBlock({
  pending,
  timezone,
}: {
  pending?: PendingSalesSummary | null
  timezone?: string | null
}) {
  const [open, setOpen] = useState(false)
  if (!pending) return null
  const tables = pending.tables ?? []
  const included = tables.filter((table) => !table.excluded)
  const excluded = tables.filter((table) => table.excluded)
  const freshnessWarning = pending.freshness.level !== 'LIVE'
  const dayCaption = pendingSalesTradingDayCaption(pending.tradingDay)
  const fetchedAt = pending.fetchedAt
    ? formatVenueClock(pending.fetchedAt, timezone)
    : null

  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
          PENDING SALES
        </h4>
        <span className="font-mono text-2xs uppercase text-grey-light">
          {PENDING_SALES_LOCATION_CAPTION}
        </span>
      </div>

      {pending.available ? (
        <>
          <div className="flex flex-wrap items-baseline gap-2">
            <span className="font-mono text-sm text-white font-bold">{money(pending.total)}</span>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {count(pending.tableCount)}{' '}
              {pending.tableCount === 1 ? 'TABLE' : 'TABLES'} WITH TODAY&apos;S ITEMS
            </span>
            {fetchedAt && (
              <span className="font-mono text-2xs uppercase text-grey-light">
                · UPDATED {fetchedAt}
              </span>
            )}
          </div>
          {dayCaption && (
            <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
              {dayCaption}
            </p>
          )}
          <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
            {PENDING_SALES_CAPTION}
          </p>
        </>
      ) : (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          PENDING SALES UNAVAILABLE — {pending.error || 'TABLE TRACKING UNAVAILABLE'}
        </p>
      )}

      {pending.available && pending.error && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {pending.error}
        </p>
      )}

      {freshnessWarning && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {pending.available ? 'PENDING SALES MAY BE STALE — ' : 'PENDING SALES FRESHNESS — '}
          {pending.freshness.message}
        </p>
      )}

      {pending.available && pending.noLocationCount > 0 && (
        <p className="font-mono text-2xs uppercase text-warning">
          {pending.noLocationCount}{' '}
          {pending.noLocationCount === 1
            ? "TABLE WITH TODAY'S ITEMS HAS"
            : "TABLES WITH TODAY'S ITEMS HAVE"}{' '}
          NO POS LOCATION — NOT INCLUDED IN THIS LOCATION-SCOPED TOTAL.
        </p>
      )}

      {pending.available && tables.length === 0 && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          NO OPEN TABLES WITH TODAY&apos;S ITEMS.
        </p>
      )}

      {tables.length > 0 && (
        <div className="space-y-2">
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase text-white hover:border-white"
          >
            {open
              ? "HIDE TABLES WITH TODAY'S ITEMS"
              : `VIEW ${tables.length} ${tables.length === 1 ? 'TABLE' : 'TABLES'} WITH TODAY'S ITEMS`}
          </button>
          {open && (
            <div className="space-y-2">
              {included.length > 0 && (
                <div className="space-y-1">
                  {included.map((table) => (
                    <PendingSalesRow key={table.tableKey} table={table} />
                  ))}
                </div>
              )}
              {excluded.length > 0 && (
                <div className="border border-warning/60 p-2 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-2xs uppercase text-warning">
                    <span>
                      EXCLUDED ({count(pending.excludedTableCount)}) —{' '}
                      {money(pending.excludedTotal)}
                    </span>
                    <span className="text-grey-light">NOT INCLUDED IN PENDING SALES ABOVE</span>
                  </div>
                  {excluded.map((table) => (
                    <PendingSalesRow key={table.tableKey} table={table} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function rowLabel(row: SwiftPosGroupedSalesRow, view: SwiftPosSalesSummaryView): string {
  if (row.label.trim()) return row.label.trim()
  const option = view.locationOptions.find((entry) => entry.id === row.key)
  if (option?.name.trim()) return option.name.trim()
  return `LOCATION ${row.key}`
}

function allVenuesErrorFallback(state: string): string {
  if (state === 'NOT_CONFIGURED') return 'SWIFT POS NOT CONNECTED'
  if (state === 'AUTH_FAILED') return 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'
  if (state === 'NO_ACCESS') return 'NO ACCESS'
  return 'COULD NOT LOAD SWIFT POS SALES'
}

function firstOkSalesVenue(view: SwiftPosSalesSummaryAllVenuesView): SwiftPosSalesSummaryView | null {
  for (const row of view.venues) {
    if (row.state === 'OK') return row.view
  }
  return null
}

function AllVenuesSalesPanel({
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
  const firstVenue = firstOkSalesVenue(view)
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
  const avg = averagePerReceipt(view.totals)
  const combinedPending = combineAllVenuesPendingSales(view.venues)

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

      {locationLabel && (
        <p className="font-mono text-2xs uppercase text-grey-light">SALES: {locationLabel}</p>
      )}

      <div className="border border-grey-mid p-3 space-y-2">
        <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
          {totalNote ?? 'COMBINED TOTAL — ALL VENUES'}
        </p>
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
            <div className="font-mono text-sm text-white font-bold">
              {count(view.totals.receipts)}
            </div>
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
      </div>

      <PendingSalesBlock pending={combinedPending} timezone={firstVenue?.timezone} />

      {view.venues.length === 0 ? (
        <p className="font-mono text-xs uppercase text-grey-light">NO VENUES AVAILABLE.</p>
      ) : (
        <div className="space-y-2">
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
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-xs uppercase text-white">
                      {row.venueName || row.venueId}
                    </span>
                    {row.sharedFrom && (
                      <span className="font-mono text-2xs uppercase border border-info/60 text-info px-1 py-0.5">
                        SHARED FROM {row.sharedFrom}
                      </span>
                    )}
                  </div>
                  <p className="font-mono text-xs uppercase text-danger">
                    UNAVAILABLE — {row.error || allVenuesErrorFallback(row.state)}
                  </p>
                </div>
              )
            }
            const venueView = row.view
            const showDate = Boolean(firstDate && venueView.date && venueView.date !== firstDate)
            return (
              <div
                key={venueView.venueId || 'ok-venue'}
                className="border border-grey-mid p-2 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs uppercase text-white">
                    {venueView.venueName || venueView.venueId}
                    {showDate ? (
                      <span className="text-grey-light"> · {venueView.date}</span>
                    ) : null}
                  </span>
                  {row.sharedFrom && (
                    <span className="font-mono text-2xs uppercase border border-info/60 text-info px-1 py-0.5">
                      SHARED FROM {row.sharedFrom}
                    </span>
                  )}
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {venueView.tradingDay.label}
                </p>
                <AttributionNote status={venueView.masterGroupAttribution} />
                {venueView.rows.length === 0 ? (
                  <p className="font-mono text-xs uppercase text-grey-light">
                    NO SALES RECORDED FOR THIS TRADING DAY.
                  </p>
                ) : (
                  <div className="space-y-1">
                    {venueView.rows.map((salesRow) => (
                      <div
                        key={salesRow.key}
                        className="flex flex-wrap items-center justify-between gap-2 border border-grey-mid p-2 font-mono text-xs"
                      >
                        <span className="text-white uppercase truncate">
                          {rowLabel(salesRow, venueView)}
                        </span>
                        <span className="text-grey-light uppercase shrink-0">
                          {money(salesRow.gross)} gross · {money(salesRow.net)} net ·{' '}
                          {count(salesRow.receipts)} receipts
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                <p className="font-mono text-2xs uppercase text-grey-light">
                  SUBTOTAL {money(venueView.totals.gross)} GROSS · {money(venueView.totals.net)} NET ·{' '}
                  {count(venueView.totals.receipts)} RECEIPTS
                </p>
                {venueView.truncated && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    TRUNCATED — THE POS RETURNED ITS ROW LIMIT; LOCATION ROWS MAY BE INCOMPLETE.
                  </p>
                )}
                {venueView.partial && !venueView.truncated && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    PARTIAL — TOTALS MAY BE INCOMPLETE.
                  </p>
                )}
                <PendingSalesBlock
                  pending={venueView.pendingSales}
                  timezone={venueView.timezone}
                />
              </div>
            )
          })}
        </div>
      )}
    </Panel>
  )
}

export function SwiftPosSalesWidget({
  result,
  error,
  lastUpdatedAt,
  selectedLocations = [],
  locationLabel,
}: {
  result: SwiftPosSalesSummaryResult | null
  /** Coordinator error message when the last refresh failed (data retained). */
  error?: string | null
  lastUpdatedAt?: number | null
  selectedLocations?: string[]
  /** Shared filter caption (labels for the active selection, #443). */
  locationLabel?: string | null
}) {
  if (!result) {
    if (error) {
      return (
        <StatePanel tone="danger">
          <p className="font-mono text-xs uppercase text-danger">
            COULD NOT LOAD SWIFT POS SALES — {error}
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
          COULD NOT LOAD SWIFT POS SALES — {result.message}
        </p>
        <SettingsLink />
      </StatePanel>
    )
  }

  if (result.status === 'ALL_VENUES') {
    return (
      <AllVenuesSalesPanel
        view={result.view}
        error={error}
        lastUpdatedAt={lastUpdatedAt}
        locationLabel={locationLabel}
      />
    )
  }

  const view = result.view
  const serverApplied =
    Array.isArray(view.appliedLocations) && view.appliedLocations.length > 0
  const selection = serverApplied
    ? { rows: view.rows, totals: view.totals, filtered: true, partial: view.partial }
    : selectLocationSales(view, selectedLocations)
  const status: 'COMPLETE' | 'PARTIAL' | 'TRUNCATED' = view.truncated
    ? 'TRUNCATED'
    : selection.partial || !view.complete
      ? 'PARTIAL'
      : 'COMPLETE'
  const updated = view.fetchedAt
    ? formatVenueClock(view.fetchedAt, view.timezone)
    : lastUpdatedAt
      ? formatClockTime(lastUpdatedAt)
      : '—'
  const avg = averagePerReceipt(selection.totals)
  const activeLocationLabel = locationLabel ?? null

  return (
    <Panel padding="lg" className="h-full space-y-4">
      <Header updated={updated} status={status} />

      {error && (
        <p role="status" className="font-mono text-2xs uppercase text-warning">
          {formatRefreshFailed(lastUpdatedAt)}
        </p>
      )}

      <p className="font-mono text-2xs uppercase text-grey-light">
        {view.tradingDay.label}
      </p>

      <AttributionNote status={view.masterGroupAttribution} />

      {activeLocationLabel && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          SALES: {activeLocationLabel}
        </p>
      )}

      {error && (
        <p className="font-mono text-2xs uppercase text-warning">
          REFRESH FAILED — {error}
        </p>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <MetricLabel
            helpId="SALES_PACE.GROSS"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            GROSS (GST INCL)
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(selection.totals.gross)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="SALES_PACE.NET"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            NET
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(selection.totals.net)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="SALES_PACE.RECEIPTS"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            RECEIPTS
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">
            {count(selection.totals.receipts)}
          </div>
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
            ? 'TRUNCATED — THE POS RETURNED ITS 1,000-ROW LOCATION LIMIT AND DID NOT RETURN FULL TOTALS. THESE TOTALS ARE INCOMPLETE.'
            : 'TRUNCATED — THE POS RETURNED ITS 1,000-ROW LOCATION LIMIT. THE ALL-LOCATION TOTALS ARE FROM THE POS; LOCATION ROWS MAY BE INCOMPLETE.'}
        </p>
      )}
      {selection.partial && !view.truncated && (
        <p className="font-mono text-2xs uppercase text-warning">
          PARTIAL — TOTALS MAY BE INCOMPLETE.
        </p>
      )}
      {selection.filtered && view.truncated && (
        <p className="font-mono text-2xs uppercase text-warning">
          SELECTED LOCATION TOTALS ARE SUMMED FROM THE VISIBLE ROWS ONLY.
        </p>
      )}

      {selection.rows.length === 0 ? (
        <p className="font-mono text-xs uppercase text-grey-light">
          {selection.filtered ? 'NO SALES FOR THE SELECTED LOCATIONS.' : 'NO SALES RECORDED FOR THIS TRADING DAY.'}
        </p>
      ) : (
        <div className="space-y-1">
          {selection.rows.map((row) => (
            <div
              key={row.key}
              className="flex flex-wrap items-center justify-between gap-2 border border-grey-mid p-2 font-mono text-xs"
            >
              <span className="text-white uppercase truncate">{rowLabel(row, view)}</span>
              <span className="text-grey-light uppercase shrink-0">
                {money(row.gross)} gross · {money(row.net)} net · {count(row.receipts)} receipts
              </span>
            </div>
          ))}
        </div>
      )}

      <PendingSalesBlock pending={view.pendingSales} timezone={view.timezone} />
    </Panel>
  )
}
