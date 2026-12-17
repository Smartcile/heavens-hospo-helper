'use client'

// Dashboard COVERS VS BOOKINGS widget (#371). Purely presentational: the
// DashboardClient #374 coordinator fetches `GET /api/admin/dashboard/covers`
// on the venue's configured refresh cadence (paused when hidden; manual
// REFRESH sends `?refresh=1`), keeps the last good payload on failure and
// passes its classified result here.
//
// Shows today's booked pax (live bookings + confirmed events, excluding
// event-pushed duplicates), SwiftPOS receipt-header covers, the signed walk-in
// difference (POS covers − booked pax — never clamped), receipts and spend per
// cover (gross ÷ covers, `—` at zero covers). Covers only exist for
// table-service receipts: counter/takeaway carry none and no head-count is ever
// invented. COMPLETE / PARTIAL / TRUNCATED + LAST UPDATED come from the shared
// #373 DataFreshness primitive.

import type { ReactNode } from 'react'
import Link from 'next/link'
import { Panel } from '@/components/ui/Panel'
import { MetricLabel } from '@/components/ui/InfoTip'
import { DataFreshness } from '@/components/admin/DataFreshness'
import { formatRefreshFailed } from '@/lib/dashboard-refresh'
import type { CoversVsBookingsResult, CoversVsBookingsView } from '@/lib/covers-vs-bookings'

const SETTINGS_HREF = '/admin/settings?tab=swiftpos'

function count(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return Number.isInteger(value) ? String(value) : value.toFixed(1)
}

function money(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `$${value.toFixed(2)}`
}

function signed(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  const base = count(value)
  return value > 0 ? `+${base}` : base
}

function SettingsLink() {
  return (
    <Link
      href={SETTINGS_HREF}
      className="inline-block font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
    >
      SETTINGS → SWIFT POS
    </Link>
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
        COVERS VS BOOKINGS
      </h3>
      {children}
    </Panel>
  )
}

export function CoversWidget({
  result,
  error,
  lastUpdatedAt,
  now,
  locationLabel,
}: {
  result: CoversVsBookingsResult | null
  /** Coordinator error message when the last refresh failed (data retained). */
  error?: string | null
  lastUpdatedAt?: number | null
  /** Injectable clock for deterministic freshness labels/tests. */
  now?: Date
  /** Shared SwiftPOS location filter caption (#443); booked pax stays venue-wide. */
  locationLabel?: string | null
}) {
  if (!result) {
    if (error) {
      return (
        <StatePanel tone="danger">
          <p className="font-mono text-xs uppercase text-danger">
            COULD NOT LOAD COVERS VS BOOKINGS — {error}
          </p>
          <SettingsLink />
        </StatePanel>
      )
    }
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <h3 className="font-mono text-sm uppercase tracking-wider text-grey-light">
          COVERS VS BOOKINGS
        </h3>
        <p className="font-mono text-xs text-grey-light uppercase loading-cursor">LOADING</p>
      </Panel>
    )
  }

  if (result.status === 'NO_ACCESS') {
    return (
      <StatePanel>
        <p className="font-mono text-xs uppercase text-grey-light">
          NO ACCESS TO SWIFT POS COVERS.
        </p>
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
          COULD NOT LOAD COVERS VS BOOKINGS — {result.message}
        </p>
        <SettingsLink />
      </StatePanel>
    )
  }

  const view: CoversVsBookingsView = result.view
  const posCovers = view.posCovers
  const bookedPax = view.bookedPax
  const empty =
    !view.partial &&
    bookedPax === 0 &&
    (posCovers === null || posCovers === 0) &&
    (view.receipts === null || view.receipts === 0)

  return (
    <Panel padding="lg" className="h-full space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-mono text-sm uppercase tracking-wider text-grey-light">
            COVERS VS BOOKINGS
          </h3>
          <DataFreshness
            partial={view.partial}
            truncated={view.truncated}
            complete={view.complete}
            lastUpdatedAt={view.fetchedAt}
            timezone={view.timezone}
            now={now}
          />
        </div>
        <SettingsLink />
      </div>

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
            POS COVERS: {locationLabel} · BOOKED PAX: VENUE-WIDE
          </p>
        )}
        <p className="font-mono text-2xs uppercase text-grey-light">
          COVERS ARE A RECEIPT-HEADER FACT — COUNTER AND TAKEAWAY RECEIPTS CARRY NONE.
        </p>
        <p className="font-mono text-2xs uppercase text-grey-light">
          BOOKED PAX = LOCAL BOOKINGS AND CONFIRMED EVENTS ON THE TRADING-DAY DATE (EVENT-PUSHED
          BOOKINGS NOT DOUBLE-COUNTED).
        </p>
      </div>

      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        <div>
          <MetricLabel
            helpId="COVERS.BOOKED_PAX"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            BOOKED PAX
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{count(bookedPax)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="COVERS.POS_COVERS"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            POS COVERS
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{count(posCovers)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="COVERS.WALK_INS"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            WALK-INS
          </MetricLabel>
          <div
            className={`font-mono text-sm font-bold ${
              view.walkIns !== null && view.walkIns < 0 ? 'text-warning' : 'text-white'
            }`}
          >
            {signed(view.walkIns)}
          </div>
        </div>
        <div>
          <MetricLabel
            helpId="COVERS.RECEIPTS"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            RECEIPTS
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{count(view.receipts)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="COVERS.SPEND_PER_COVER"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            SPEND / COVER
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(view.spendPerCover)}</div>
        </div>
      </div>

      {(view.adultCovers ?? 0) > 0 || (view.childCovers ?? 0) > 0 ? (
        <p className="font-mono text-2xs uppercase text-grey-light">
          ADULT {count(view.adultCovers)} · CHILD {count(view.childCovers)}
        </p>
      ) : null}

      {empty && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          NO COVERS OR BOOKINGS RECORDED FOR THIS TRADING DAY.
        </p>
      )}
      {view.counterOnly && (
        <p className="font-mono text-2xs uppercase text-warning">
          COUNTER/TAKEAWAY ONLY — {count(view.receipts)} RECEIPT
          {view.receipts === 1 ? '' : 'S'} RECORDED WITH ZERO COVERS; COUNTER AND TAKEAWAY
          RECEIPTS CARRY NONE.
        </p>
      )}
      {view.walkIns !== null && view.walkIns < 0 && (
        <p className="font-mono text-2xs uppercase text-warning">
          NEGATIVE WALK-INS — POS COVERS ARE BELOW BOOKED PAX (NO-SHOWS OR COUNTER SALES).
        </p>
      )}
      {view.partial && (
        <p className="font-mono text-2xs uppercase text-warning">
          PARTIAL — ONE SIDE OF THE COMPARISON IS UNAVAILABLE
          {bookedPax === null ? '; WALK-INS NOT CALCULATED' : ''}.
        </p>
      )}
      {view.truncated && (
        <p className="font-mono text-2xs uppercase text-warning">
          TRUNCATED — THE POS RETURNED ITS ROW LIMIT; COVERS MAY BE INCOMPLETE.
        </p>
      )}
    </Panel>
  )
}
