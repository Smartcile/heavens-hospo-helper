'use client'

// Dashboard SwiftPOS sales-by-location widget (#315). Purely presentational:
// the DashboardClient #374 coordinator fetches
// `GET /api/admin/swiftpos/sales/summary` on the venue's configured refresh
// cadence (paused when hidden; manual REFRESH sends `?refresh=1`), keeps the
// last good payload on failure and passes its classified result here.
//
// Location chips are a client-side filter over the all-locations payload. The
// selection lives in `Staff.dashboardLayout.settings.swiftposSales.locations`
// and is persisted by DashboardClient. A filtered total is summed from the
// selected rows only; the all-locations total is the vendor `totals`.

import type { ReactNode } from 'react'
import Link from 'next/link'
import { Panel } from '@/components/ui/Panel'
import { formatVenueClock } from '@/lib/data-health'
import { formatClockTime, formatRefreshFailed } from '@/lib/dashboard-refresh'
import {
  averagePerReceipt,
  selectLocationSales,
  toggleLocationFilter,
  type SwiftPosSalesSummaryResult,
  type SwiftPosSalesSummaryView,
} from '@/lib/swiftpos-sales-summary'
import type { SwiftPosGroupedSalesRow } from '@/lib/swiftpos-grouped'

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
      {status && (
        <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${statusClass}`}>
          {status}
        </span>
      )}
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

function rowLabel(row: SwiftPosGroupedSalesRow, view: SwiftPosSalesSummaryView): string {
  if (row.label.trim()) return row.label.trim()
  const option = view.locationOptions.find((entry) => entry.id === row.key)
  if (option?.name.trim()) return option.name.trim()
  return `LOCATION ${row.key}`
}

export function SwiftPosSalesWidget({
  result,
  error,
  lastUpdatedAt,
  selectedLocations = [],
  onLocationsChange,
}: {
  result: SwiftPosSalesSummaryResult | null
  /** Coordinator error message when the last refresh failed (data retained). */
  error?: string | null
  lastUpdatedAt?: number | null
  selectedLocations?: string[]
  onLocationsChange?: (locations: string[]) => void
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

  const view = result.view
  const selection = selectLocationSales(view, selectedLocations)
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
  const selectedSet = new Set(selectedLocations.map((id) => id.trim()).filter(Boolean))
  const optionIds = new Set(view.locationOptions.map((option) => option.id))
  const chipOptions = [
    ...view.locationOptions,
    ...Array.from(selectedSet)
      .filter((id) => !optionIds.has(id))
      .map((id) => ({ id, name: '' })),
  ]
  const showChips = chipOptions.length > 0 || selectedSet.size > 0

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

      {error && (
        <p className="font-mono text-2xs uppercase text-warning">
          REFRESH FAILED — {error}
        </p>
      )}

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">GROSS (GST INCL)</div>
          <div className="font-mono text-sm text-white font-bold">{money(selection.totals.gross)}</div>
        </div>
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">NET</div>
          <div className="font-mono text-sm text-white font-bold">{money(selection.totals.net)}</div>
        </div>
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">RECEIPTS</div>
          <div className="font-mono text-sm text-white font-bold">
            {count(selection.totals.receipts)}
          </div>
        </div>
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">AVG</div>
          <div className="font-mono text-sm text-white font-bold">{money(avg)}</div>
        </div>
      </div>

      {showChips && (
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            aria-pressed={selectedSet.size === 0}
            onClick={() => onLocationsChange?.([])}
            className={`font-mono text-2xs uppercase border px-2 py-0.5 transition-colors ${
              selectedSet.size === 0
                ? 'border-white text-white'
                : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
            }`}
          >
            ALL
          </button>
          {chipOptions.map((option) => {
            const active = selectedSet.has(option.id)
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() =>
                  onLocationsChange?.(toggleLocationFilter(selectedLocations, option.id))
                }
                className={`font-mono text-2xs uppercase border px-2 py-0.5 transition-colors ${
                  active
                    ? 'border-white text-white'
                    : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                }`}
              >
                {option.name || `LOCATION ${option.id}`}
              </button>
            )
          })}
        </div>
      )}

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
    </Panel>
  )
}
