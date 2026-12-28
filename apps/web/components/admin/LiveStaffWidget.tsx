'use client'

// Dashboard live staff-on-floor widget (#369/#627). Purely presentational: the
// DashboardClient #374 coordinator fetches `GET /api/admin/dashboard/live-staff`
// on the shared local cadence (paused when hidden, manual REFRESH sends
// `?refresh=1`) and passes the classified result here. All wage/POS/clock
// permission stripping happens server-side — this component only renders what
// it receives.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import { MetricLabel } from '@/components/ui/InfoTip'
import { formatVenueClock } from '@/lib/data-health'
import { formatClockTime } from '@/lib/dashboard-refresh'
import {
  aggregateStatus,
  allVenuesTotalNote,
  oldestFetchedAt,
} from '@/lib/dashboard-all-venues'
import {
  liveStaffAllVenuesMetrics,
  type LiveStaffAllVenuesView,
  type LiveStaffCompactView,
  type LiveStaffFeedResult,
  type LiveStaffTimeClockState,
  type LiveStaffView,
} from '@/lib/live-staff'
import {
  SWIFTPOS_STAFF_SYNC_HREF,
  swiftPosTimeClockAuthMessage,
} from '@/lib/swiftpos-timeclock'

const SETTINGS_HREF = '/admin/settings?tab=swiftpos'

function money(value: number | null | undefined): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—'
  return `$${value.toFixed(2)}`
}

function formatHours(value: number): string {
  const rounded = Math.round(value * 100) / 100
  return `${rounded}H`
}

function signedHours(value: number): string {
  const rounded = Math.round(value * 100) / 100
  return `${rounded > 0 ? '+' : ''}${rounded}H`
}

function signedMoney(value: number): string {
  const rounded = Math.round(value * 100) / 100
  if (rounded < 0) return `-$${Math.abs(rounded).toFixed(2)}`
  return `${rounded > 0 ? '+' : ''}$${rounded.toFixed(2)}`
}

function Header({
  updated,
  onRefresh,
  status,
}: {
  updated?: string | null
  onRefresh?: () => void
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
        <h3 className="font-mono text-sm uppercase tracking-wider text-grey-light">LIVE STAFF</h3>
        {updated && (
          <p className="font-mono text-2xs uppercase mt-0.5 text-grey-light">UPDATED {updated}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {status && (
          <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${statusClass}`}>
            {status}
          </span>
        )}
        {onRefresh && (
          <Button size="sm" variant="ghost" onClick={onRefresh}>
            ↻ REFRESH
          </Button>
        )}
      </div>
    </div>
  )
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

function PosSection({ view }: { view: LiveStaffView }) {
  const heading = (
    <h4 className="font-mono text-2xs uppercase tracking-wider text-grey-light">CLERK SALES</h4>
  )

  if (view.posStatus === 'NOT_CONNECTED') {
    return (
      <section className="space-y-2 border-t border-grey-mid pt-2">
        {heading}
        <p className="font-mono text-xs uppercase text-grey-light">
          SWIFT POS NOT CONNECTED — SET THE URL IN SETTINGS → SWIFT POS.
        </p>
        <SettingsLink />
      </section>
    )
  }
  if (view.posStatus === 'IDENTITY_BLOCKED') {
    return (
      <section className="space-y-2 border-t border-grey-mid pt-2">
        {heading}
        <p className="font-mono text-xs uppercase text-warning">
          SWIFT POS IDENTITY — {view.posMessage || 'IDENTITY BLOCKED'}
        </p>
        <SettingsLink />
      </section>
    )
  }
  if (view.posStatus === 'AUTH_FAILED') {
    return (
      <section className="space-y-2 border-t border-grey-mid pt-2">
        {heading}
        <p className="font-mono text-xs uppercase text-danger">
          {view.posMessage || 'AUTH FAILED — CHECK THE SWIFTPOS TOKEN'}
        </p>
        <SettingsLink />
      </section>
    )
  }
  if (view.posStatus === 'UNAVAILABLE' || view.posStatus === 'NO_ACCESS') {
    return (
      <section className="space-y-2 border-t border-grey-mid pt-2">
        {heading}
        <p className="font-mono text-xs uppercase text-danger">
          {view.posStatus === 'NO_ACCESS'
            ? 'NO ACCESS TO SWIFT POS SALES.'
            : `SWIFT POS UNAVAILABLE — ${view.posMessage || 'COULD NOT REACH SWIFTDOSNET'}`}
        </p>
        {view.posStatus === 'UNAVAILABLE' && <SettingsLink />}
      </section>
    )
  }

  const sales = view.sales
  if (!sales) {
    return (
      <section className="space-y-2 border-t border-grey-mid pt-2">
        {heading}
        <p className="font-mono text-xs uppercase text-grey-light">NO CLERK SALES DATA.</p>
      </section>
    )
  }

  return (
    <section className="space-y-2 border-t border-grey-mid pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <div className="flex flex-wrap items-center gap-1">
          {sales.partial && (
            <span className="font-mono text-2xs uppercase border border-warning px-1.5 py-0.5 text-warning">
              PARTIAL
            </span>
          )}
          {sales.truncated && (
            <span className="font-mono text-2xs uppercase border border-warning px-1.5 py-0.5 text-warning">
              TRUNCATED
            </span>
          )}
        </div>
      </div>
      {sales.partial && (
        <p className="font-mono text-2xs uppercase text-warning">
          PARTIAL — ONE LOCATION&apos;S CLERK SALES CALL FAILED; TOTALS EXCLUDE IT.
        </p>
      )}
      <div className="grid grid-cols-3 gap-3">
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.SALES"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            SALES
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(sales.gross)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.ATTRIBUTED"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            ATTRIBUTED
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">{money(sales.attributedGross)}</div>
        </div>
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.SPLH"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            SPLH
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">
            {sales.splh === null ? '—' : `${money(sales.splh)}/H`}
          </div>
        </div>
      </div>
      {sales.rows.length === 0 ? (
        <p className="font-mono text-xs uppercase text-grey-light">NO LINKED CLERK SALES YET.</p>
      ) : (
        <div className="space-y-1">
          {sales.rows.map((row) => (
            <div
              key={`${row.clerkId}-${row.staffId}`}
              className="flex items-center justify-between gap-2 font-mono text-xs"
            >
              <span className="text-white truncate">{row.label || row.staffName}</span>
              <span className="text-grey-light shrink-0">
                {money(row.gross)} · SPLH {row.splh === null ? '—' : `${money(row.splh)}/H`}
              </span>
            </div>
          ))}
        </div>
      )}
      {sales.fetchedAt && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          POS DATA {formatVenueClock(sales.fetchedAt, view.timezone)}
        </p>
      )}
    </section>
  )
}

function UnmatchedClerkList({ state }: { state: LiveStaffTimeClockState }) {
  const clerks = state.unmatchedClerks ?? []
  if (clerks.length === 0) return null
  return (
    <div className="space-y-1 border-t border-grey-mid pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h5 className="font-mono text-2xs uppercase tracking-wider text-warning">
          UNMATCHED CLERKS — {clerks.length}
        </h5>
        <Link
          href={SWIFTPOS_STAFF_SYNC_HREF}
          className="inline-block font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
        >
          SETTINGS → SWIFT POS → STAFF SYNC
        </Link>
      </div>
      <ul className="space-y-1">
        {clerks.map((row, index) => (
          <li
            key={`${row.clerk}-${row.reason}-${index}`}
            className="font-mono text-2xs uppercase text-grey-light"
          >
            {row.reason === 'MISSING_CLERK'
              ? `MISSING CLERK NUMBER${row.clerkName ? ` — ${row.clerkName}` : ''}`
              : `CLERK #${row.clerk}${row.clerkName ? ` — ${row.clerkName}` : ''} · ${
                  row.reason === 'AMBIGUOUS'
                    ? `AMBIGUOUS — ${row.candidateCount} STAFF MATCH`
                    : 'NOT LINKED TO A STAFF MEMBER'
                }`}{' '}
            · {row.sources.join(' + ').toUpperCase()}
          </li>
        ))}
      </ul>
    </div>
  )
}

function TimeClockSection({ view }: { view: LiveStaffView }) {
  const state = view.timeClock
  if (!state) return null
  const heading = (
    <h4 className="font-mono text-2xs uppercase tracking-wider text-grey-light">SWIFTPOS CLOCKS</h4>
  )
  if (state.status !== 'OK') {
    const hasLocalClocks = view.clockedIn.some((row) => row.source !== 'SWIFTPOS')
    return (
      <section className="space-y-2 border-t border-grey-mid pt-2">
        {heading}
        {state.status === 'NOT_CONNECTED' && (
          <>
            <p className="font-mono text-xs uppercase text-grey-light">
              SWIFT POS NOT CONNECTED — SET THE URL IN SETTINGS → SWIFT POS.
            </p>
            <SettingsLink />
          </>
        )}
        {state.status === 'IDENTITY_BLOCKED' && (
          <>
            <p className="font-mono text-xs uppercase text-warning">
              SWIFT POS IDENTITY — {state.message || 'IDENTITY BLOCKED'}
            </p>
            <SettingsLink />
          </>
        )}
        {state.status === 'AUTH_FAILED' && (
          <>
            <p className="font-mono text-xs uppercase text-danger">
              {state.message || swiftPosTimeClockAuthMessage(state.vendorCode)}
            </p>
            <SettingsLink />
          </>
        )}
        {state.status === 'NOT_AVAILABLE' && (
          <>
            <p className="font-mono text-xs uppercase text-warning">
              {state.message ||
                'SWIFTPOS TIME CLOCK IS NOT AVAILABLE ON THIS SWIFTDOSNET BUILD'}
            </p>
            <SettingsLink />
          </>
        )}
        {state.status === 'UNAVAILABLE' && (
          <>
            <p className="font-mono text-xs uppercase text-danger">
              SWIFT POS TIME CLOCK UNAVAILABLE —{' '}
              {state.message || 'COULD NOT REACH SWIFTDOSNET'}
            </p>
            <SettingsLink />
          </>
        )}
        {hasLocalClocks && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            LOCAL HOSPO CLOCKS ARE UNAFFECTED.
          </p>
        )}
        <UnmatchedClerkList state={state} />
      </section>
    )
  }

  const touchState = state.touchState ?? 'unknown'
  const touchChip =
    touchState === 'live'
      ? { label: '● LIVE', tone: 'border-success/40 text-success' }
      : touchState === 'snapshot'
        ? { label: 'SNAPSHOT — NOT LIVE', tone: 'border-warning text-warning' }
        : touchState === 'unavailable'
          ? { label: 'TOUCH UNAVAILABLE', tone: 'border-warning text-warning' }
          : { label: 'SOURCE UNCONFIRMED', tone: 'border-warning text-warning' }
  const matched =
    typeof state.matchedCount === 'number'
      ? state.matchedCount
      : (state.liveCount ?? 0) +
        (state.committedOpenCount ?? 0) +
        (state.committedClosedCount ?? 0) +
        (state.finishedCount ?? 0)

  return (
    <section className="space-y-2 border-t border-grey-mid pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {heading}
        <div className="flex flex-wrap items-center gap-2">
          {state.truncatedLive && (
            <span className="font-mono text-2xs uppercase border border-warning px-1.5 py-0.5 text-warning">
              TRUNCATED
            </span>
          )}
          <span
            className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${touchChip.tone}`}
          >
            {touchChip.label}
          </span>
        </div>
      </div>
      <p className="font-mono text-2xs uppercase text-grey-light">
        MATCHED CLOCKS — {matched}
        {typeof state.liveCount === 'number' ? ` · LIVE ${state.liveCount}` : ''}
        {typeof state.committedOpenCount === 'number'
          ? ` · OPEN COMMITTED ${state.committedOpenCount}`
          : ''}
        {typeof state.committedClosedCount === 'number'
          ? ` · CLOSED COMMITTED ${state.committedClosedCount}`
          : ''}
        {typeof state.finishedCount === 'number' ? ` · FINISHED ${state.finishedCount}` : ''}
      </p>
      {(typeof state.outOfLocationCount === 'number' && state.outOfLocationCount > 0) ||
      (typeof state.unmappedLocationCount === 'number' && state.unmappedLocationCount > 0) ? (
        <p className="font-mono text-2xs uppercase text-warning">
          {typeof state.outOfLocationCount === 'number' && state.outOfLocationCount > 0
            ? `${state.outOfLocationCount} CLOCK${state.outOfLocationCount === 1 ? '' : 'S'} SKIPPED — OTHER LOCATIONS`
            : ''}
          {typeof state.outOfLocationCount === 'number' &&
          state.outOfLocationCount > 0 &&
          typeof state.unmappedLocationCount === 'number' &&
          state.unmappedLocationCount > 0
            ? ' · '
            : ''}
          {typeof state.unmappedLocationCount === 'number' && state.unmappedLocationCount > 0
            ? `${state.unmappedLocationCount} CLOCK${state.unmappedLocationCount === 1 ? '' : 'S'} SKIPPED — UNMAPPED LOCATION`
            : ''}
          .
        </p>
      ) : null}
      {touchState === 'snapshot' && (
        <p className="font-mono text-2xs uppercase text-warning">
          SOURCE SNAPSHOT — LAST SYNCED COPY, NOT LIVE TOUCH DATA.
          {state.touchNote ? ` ${state.touchNote.toUpperCase()}` : ''}
        </p>
      )}
      {touchState === 'unavailable' && (
        <p className="font-mono text-2xs uppercase text-warning">
          LIVE TOUCH UNAVAILABLE{state.touchNote ? ` — ${state.touchNote.toUpperCase()}` : ''}.
        </p>
      )}
      {touchState === 'unknown' && (
        <p className="font-mono text-2xs uppercase text-warning">
          SOURCE UNCONFIRMED — LIVE CLOCKS MAY NOT BE LIVE.
        </p>
      )}
      {touchState === 'live' && state.touchNote && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          {state.touchNote.toUpperCase()}
        </p>
      )}
      {state.fetchedAt && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          TIME CLOCK DATA {formatVenueClock(state.fetchedAt, view.timezone)}
        </p>
      )}
      <UnmatchedClerkList state={state} />
    </section>
  )
}

function TotalsSection({ view }: { view: LiveStaffView }) {
  const totals = view.totals
  const showSales = view.access.pos && view.sales !== null
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
      {totals.rosteredHours !== undefined && (
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.ROSTERED"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            ROSTERED
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">
            {formatHours(totals.rosteredHours)}
          </div>
          {typeof totals.rosteredCost === 'number' && (
            <div className="font-mono text-2xs uppercase text-grey-light">
              {money(totals.rosteredCost)}
            </div>
          )}
        </div>
      )}
      {totals.actualHours !== undefined && (
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.ACTUAL"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            ACTUAL
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">
            {formatHours(totals.actualHours)}
          </div>
          {typeof totals.actualCost === 'number' && (
            <div className="font-mono text-2xs uppercase text-grey-light">
              {money(totals.actualCost)}
            </div>
          )}
        </div>
      )}
      {totals.varianceHours !== undefined && (
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.VARIANCE"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            VARIANCE
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">
            {signedHours(totals.varianceHours)}
          </div>
          {typeof totals.varianceCost === 'number' && (
            <div className="font-mono text-2xs uppercase text-grey-light">
              {signedMoney(totals.varianceCost)}
            </div>
          )}
        </div>
      )}
      {totals.labourPercent !== undefined && (
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.LABOUR_PCT"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            LABOUR % — CONFIRMED
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">
            {totals.labourPercent === null ? '—' : `${totals.labourPercent.toFixed(1)}%`}
          </div>
        </div>
      )}
      {totals.labourPercentIncludingUnconfirmed !== undefined && (
        <div>
          <MetricLabel
            helpId="LIVE_STAFF.LABOUR_PCT_INCL_UNCONFIRMED"
            className="font-mono text-2xs uppercase text-grey-light mb-0.5"
          >
            LABOUR % — INCL. UNCONFIRMED
          </MetricLabel>
          <div className="font-mono text-sm text-white font-bold">
            {totals.labourPercentIncludingUnconfirmed === null
              ? '—'
              : `${totals.labourPercentIncludingUnconfirmed.toFixed(1)}%`}
          </div>
        </div>
      )}
      {showSales && view.sales && (
        <>
          <div>
            <MetricLabel
              helpId="LIVE_STAFF.SALES"
              className="font-mono text-2xs uppercase text-grey-light mb-0.5"
            >
              SALES
            </MetricLabel>
            <div className="font-mono text-sm text-white font-bold">{money(view.sales.gross)}</div>
          </div>
          <div>
            <MetricLabel
              helpId="LIVE_STAFF.SPLH"
              className="font-mono text-2xs uppercase text-grey-light mb-0.5"
            >
              SPLH
            </MetricLabel>
            <div className="font-mono text-sm text-white font-bold">
              {view.sales.splh === null ? '—' : `${money(view.sales.splh)}/H`}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function firstOkLiveVenue(view: LiveStaffAllVenuesView): LiveStaffCompactView | null {
  for (const row of view.venues) {
    if (row.state === 'OK') return row.view
  }
  return null
}

function compactPosState(view: LiveStaffCompactView): string {
  if (view.posStatus === 'OK') return 'POS: OK'
  if (view.posStatus === 'NO_ACCESS') return 'POS: NO ACCESS'
  if (view.posStatus === 'NOT_CONNECTED') return 'POS NOT CONNECTED'
  if (view.posStatus === 'IDENTITY_BLOCKED') {
    return `POS IDENTITY BLOCKED${view.posMessage ? ` — ${view.posMessage}` : ''}`
  }
  if (view.posStatus === 'AUTH_FAILED') {
    return view.posMessage || 'POS AUTH FAILED — CHECK THE SWIFTPOS TOKEN'
  }
  return `POS UNAVAILABLE${view.posMessage ? ` — ${view.posMessage}` : ''}`
}

function AllVenuesLiveStaffPanel({
  view,
  onRefresh,
  locationLabel,
}: {
  view: LiveStaffAllVenuesView
  onRefresh?: () => void
  locationLabel?: string | null
}) {
  const metrics = liveStaffAllVenuesMetrics(view.venues)
  const status = aggregateStatus(metrics)
  const totalNote = allVenuesTotalNote(metrics)
  const firstVenue = firstOkLiveVenue(view)
  const oldest = oldestFetchedAt(
    view.venues.map((row) => ({ fetchedAt: row.state === 'OK' ? row.view.fetchedAt : null })),
  )
  const stamp = oldest ?? (view.generatedAt || null)
  const updated = stamp
    ? firstVenue
      ? formatVenueClock(stamp, firstVenue.timezone)
      : formatClockTime(Date.parse(stamp))
    : null
  const totals = view.totals
  const anyWages = view.venues.some((row) => row.state === 'OK' && row.view.access.wages)

  return (
    <Panel padding="lg" className="h-full space-y-4">
      <Header updated={updated} onRefresh={onRefresh} status={status} />

      {locationLabel && (
        <div className="space-y-0.5">
          <p className="font-mono text-2xs uppercase text-grey-light">
            SALES &amp; SWIFTPOS CLOCKS: {locationLabel} · LOCAL HOSPO CLOCKS, ROSTER &amp; COST:
            VENUE-WIDE
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SPLH / LABOUR % MIX LOCATION SALES WITH VENUE-WIDE LOCAL COST.
          </p>
        </div>
      )}

      <div className="border border-grey-mid p-3 space-y-2">
        <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
          {totalNote ?? 'COMBINED TOTAL — ALL VENUES'}
        </p>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">CLOCKED IN</div>
            <div className="font-mono text-sm text-white font-bold">{totals.clockedInCount}</div>
          </div>
          {totals.rosteredHours !== undefined && (
            <div>
              <MetricLabel
                helpId="LIVE_STAFF.ROSTERED"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                ROSTERED
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {formatHours(totals.rosteredHours)}
              </div>
              {typeof totals.rosteredCost === 'number' && (
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {money(totals.rosteredCost)}
                </div>
              )}
            </div>
          )}
          {totals.actualHours !== undefined && (
            <div>
              <MetricLabel
                helpId="LIVE_STAFF.ACTUAL"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                ACTUAL
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {formatHours(totals.actualHours)}
              </div>
              {typeof totals.actualCost === 'number' && (
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {money(totals.actualCost)}
                </div>
              )}
            </div>
          )}
          {totals.varianceHours !== undefined && (
            <div>
              <MetricLabel
                helpId="LIVE_STAFF.VARIANCE"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                VARIANCE
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {signedHours(totals.varianceHours)}
              </div>
              {typeof totals.varianceCost === 'number' && (
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {signedMoney(totals.varianceCost)}
                </div>
              )}
            </div>
          )}
          {totals.labourPercent !== undefined && (
            <div>
              <MetricLabel
                helpId="LIVE_STAFF.LABOUR_PCT"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                LABOUR % — CONFIRMED
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {totals.labourPercent === null ? '—' : `${totals.labourPercent.toFixed(1)}%`}
              </div>
            </div>
          )}
          {totals.labourPercentIncludingUnconfirmed !== undefined && (
            <div>
              <MetricLabel
                helpId="LIVE_STAFF.LABOUR_PCT_INCL_UNCONFIRMED"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                LABOUR % — INCL. UNCONFIRMED
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {totals.labourPercentIncludingUnconfirmed === null
                  ? '—'
                  : `${totals.labourPercentIncludingUnconfirmed.toFixed(1)}%`}
              </div>
            </div>
          )}
          {typeof totals.salesGross === 'number' && (
            <div>
              <MetricLabel
                helpId="LIVE_STAFF.SALES"
                className="font-mono text-2xs uppercase text-grey-light mb-0.5"
              >
                SALES
              </MetricLabel>
              <div className="font-mono text-sm text-white font-bold">
                {money(totals.salesGross)}
              </div>
            </div>
          )}
        </div>
      </div>

      {anyWages && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          WAGE COSTS ARE ESTIMATES — NOT PAYROLL.
        </p>
      )}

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
                  <span className="font-mono text-xs uppercase text-white">
                    {row.venueName || row.venueId}
                  </span>
                  <p className="font-mono text-2xs uppercase text-danger">
                    UNAVAILABLE — {row.error || 'COULD NOT LOAD LIVE STAFF'}
                  </p>
                </div>
              )
            }
            const venueView = row.view
            return (
              <div
                key={venueView.venueId || 'ok-venue'}
                className="border border-grey-mid p-2 space-y-1.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-xs uppercase text-white">
                    {venueView.venueName || venueView.venueId}
                  </span>
                  <div className="flex flex-wrap items-center gap-1">
                    {row.sharedFrom && (
                      <span className="font-mono text-2xs uppercase border border-info/60 text-info px-1 py-0.5">
                        SHARED FROM {row.sharedFrom}
                      </span>
                    )}
                    {venueView.truncated && (
                      <span className="font-mono text-2xs uppercase border border-warning px-1 py-0.5 text-warning">
                        TRUNCATED
                      </span>
                    )}
                    {venueView.partial && !venueView.truncated && (
                      <span className="font-mono text-2xs uppercase border border-warning px-1 py-0.5 text-warning">
                        PARTIAL
                      </span>
                    )}
                  </div>
                </div>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {venueView.date} · CLOCKED IN {venueView.clockedInCount} · ROSTER{' '}
                  {venueView.rosterCount}
                </p>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                  {venueView.totals.rosteredHours !== undefined && (
                    <div>
                      <div className="font-mono text-2xs uppercase text-grey-light">ROSTERED</div>
                      <div className="font-mono text-xs text-white">
                        {formatHours(venueView.totals.rosteredHours)}
                        {typeof venueView.totals.rosteredCost === 'number'
                          ? ` · ${money(venueView.totals.rosteredCost)}`
                          : ''}
                      </div>
                    </div>
                  )}
                  {venueView.totals.actualHours !== undefined && (
                    <div>
                      <div className="font-mono text-2xs uppercase text-grey-light">ACTUAL</div>
                      <div className="font-mono text-xs text-white">
                        {formatHours(venueView.totals.actualHours)}
                        {typeof venueView.totals.actualCost === 'number'
                          ? ` · ${money(venueView.totals.actualCost)}`
                          : ''}
                      </div>
                    </div>
                  )}
                  {venueView.totals.varianceHours !== undefined && (
                    <div>
                      <div className="font-mono text-2xs uppercase text-grey-light">VARIANCE</div>
                      <div className="font-mono text-xs text-white">
                        {signedHours(venueView.totals.varianceHours)}
                        {typeof venueView.totals.varianceCost === 'number'
                          ? ` · ${signedMoney(venueView.totals.varianceCost)}`
                          : ''}
                      </div>
                    </div>
                  )}
                  {venueView.totals.labourPercent !== undefined && (
                    <div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        LABOUR % — CONFIRMED
                      </div>
                      <div className="font-mono text-xs text-white">
                        {venueView.totals.labourPercent === null
                          ? '—'
                          : `${venueView.totals.labourPercent.toFixed(1)}%`}
                      </div>
                    </div>
                  )}
                  {venueView.totals.labourPercentIncludingUnconfirmed !== undefined && (
                    <div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        LABOUR % — INCL. UNCONFIRMED
                      </div>
                      <div className="font-mono text-xs text-white">
                        {venueView.totals.labourPercentIncludingUnconfirmed === null
                          ? '—'
                          : `${venueView.totals.labourPercentIncludingUnconfirmed.toFixed(1)}%`}
                      </div>
                    </div>
                  )}
                  {typeof venueView.salesGross === 'number' && (
                    <div>
                      <div className="font-mono text-2xs uppercase text-grey-light">SALES</div>
                      <div className="font-mono text-xs text-white">{money(venueView.salesGross)}</div>
                    </div>
                  )}
                </div>
                <p
                  className={`font-mono text-2xs uppercase ${
                    venueView.posStatus === 'OK'
                      ? 'text-grey-light'
                      : venueView.posStatus === 'NO_ACCESS' || venueView.posStatus === 'NOT_CONNECTED'
                        ? 'text-grey-light'
                        : 'text-warning'
                  }`}
                >
                  {compactPosState(venueView)}
                </p>
                {typeof venueView.unlinkedClerks === 'number' && venueView.unlinkedClerks > 0 && (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    {venueView.unlinkedClerks} CLERK
                    {venueView.unlinkedClerks === 1 ? '' : 'S'} NOT LINKED TO STAFF
                  </p>
                )}
              </div>
            )
          })}
        </div>
      )}
    </Panel>
  )
}

export function LiveStaffWidget({
  result,
  onRefresh,
  locationLabel,
}: {
  result: LiveStaffFeedResult | null
  onRefresh?: () => void
  /** Shared SwiftPOS location filter caption (#443). */
  locationLabel?: string | null
}) {
  const [lastGood, setLastGood] = useState<LiveStaffView | null>(null)

  useEffect(() => {
    if (result?.status === 'OK') setLastGood(result.view)
  }, [result])

  if (!result) {
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <Header onRefresh={onRefresh} />
        <p className="font-mono text-xs text-grey-light uppercase loading-cursor">LOADING</p>
      </Panel>
    )
  }

  if (result.status === 'NO_ACCESS') {
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <Header onRefresh={onRefresh} />
        <p className="font-mono text-xs uppercase text-grey-light">NO ACCESS TO LIVE STAFF.</p>
      </Panel>
    )
  }

  if (result.status === 'NEEDS_VENUE') {
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <Header onRefresh={onRefresh} />
        <p className="font-mono text-xs uppercase text-warning">{result.message}</p>
      </Panel>
    )
  }

  if (result.status === 'ALL_VENUES') {
    return (
      <AllVenuesLiveStaffPanel
        view={result.view}
        onRefresh={onRefresh}
        locationLabel={locationLabel}
      />
    )
  }

  const errorMessage = result.status === 'ERROR' ? result.message : null
  const view = result.status === 'OK' ? result.view : lastGood

  if (!view) {
    return (
      <Panel padding="lg" className="h-full status-bar-danger space-y-2">
        <Header onRefresh={onRefresh} />
        <p className="font-mono text-xs uppercase text-danger">
          COULD NOT LOAD LIVE STAFF — {errorMessage ?? 'UNKNOWN ERROR'}
        </p>
        <SettingsLink />
      </Panel>
    )
  }

  const { access } = view
  const anyAccess = access.clocks || access.roster || access.pos || access.staff || access.wages
  if (!anyAccess) {
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <Header onRefresh={onRefresh} />
        <p className="font-mono text-xs uppercase text-grey-light">NO ACCESS TO LIVE STAFF.</p>
      </Panel>
    )
  }

  const updated = formatVenueClock(view.generatedAt, view.timezone)
  const tradingDayLabel =
    view.tradingDay?.label ?? (view.date ? `TRADING DAY ${view.date}` : null)

  return (
    <Panel padding="lg" className="h-full space-y-4">
      <Header updated={updated} onRefresh={onRefresh} />

      {tradingDayLabel && (
        <p className="font-mono text-2xs uppercase text-grey-light">{tradingDayLabel}</p>
      )}

      {errorMessage && (
        <p className="font-mono text-2xs uppercase text-warning">
          REFRESH FAILED — {errorMessage}
        </p>
      )}

      {locationLabel && (
        <div className="space-y-0.5">
          <p className="font-mono text-2xs uppercase text-grey-light">
            SALES &amp; SWIFTPOS CLOCKS: {locationLabel} · LOCAL HOSPO CLOCKS, ROSTER &amp; COST:
            VENUE-WIDE
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SPLH / LABOUR % MIX LOCATION SALES WITH VENUE-WIDE LOCAL COST.
          </p>
          {typeof view.untaggedSwiftPosClocks === 'number' && view.untaggedSwiftPosClocks > 0 && (
            <p className="font-mono text-2xs uppercase text-warning">
              {view.untaggedSwiftPosClocks} SWIFTPOS CLOCK
              {view.untaggedSwiftPosClocks === 1 ? '' : 'S'} WITHOUT A LOCATION TAG SHOWN.
            </p>
          )}
        </div>
      )}

      {(view.access.clocks || view.access.roster) && <TotalsSection view={view} />}

      {access.wages && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          WAGE COSTS ARE ESTIMATES — NOT PAYROLL.
        </p>
      )}

      {access.clocks && (
        <section className="space-y-2">
          <h4 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
            TODAY&apos;S SESSIONS ({view.clockedIn.length})
          </h4>
          {view.clockedIn.length === 0 ? (
            <p className="font-mono text-xs uppercase text-grey-light">NO SESSIONS RECORDED TODAY.</p>
          ) : (
            <div className="space-y-1">
              {view.clockedIn.map((row) => {
                const completed = row.status === 'COMPLETED'
                return (
                  <div key={row.id} className="border border-grey-mid p-2 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 min-w-0">
                        <span className="font-mono text-xs uppercase text-white truncate">
                          {row.name}
                        </span>
                        <span
                          className={`font-mono text-2xs uppercase border px-1 py-0.5 shrink-0 ${
                            completed
                              ? 'border-grey-mid text-grey-light'
                              : 'border-success/40 text-success'
                          }`}
                        >
                          {completed ? 'COMPLETED' : 'ACTIVE'}
                        </span>
                        {row.source === 'SWIFTPOS' && (
                          <span className="font-mono text-2xs uppercase border border-info/60 text-info px-1 py-0.5 shrink-0">
                            SWIFTPOS
                          </span>
                        )}
                        {row.source === 'SWIFTPOS' && row.posSource && (
                          <span
                            className={`font-mono text-2xs uppercase border px-1 py-0.5 shrink-0 ${
                              row.posSource === 'SNAPSHOT'
                                ? 'border-warning text-warning'
                                : 'border-grey-mid text-grey-light'
                            }`}
                          >
                            {row.posSource}
                          </span>
                        )}
                        {row.awaitingCommit && (
                          <span className="font-mono text-2xs uppercase border border-warning px-1 py-0.5 text-warning shrink-0">
                            AWAITING COMMIT
                          </span>
                        )}
                      </span>
                      <span className="font-mono text-2xs uppercase text-grey-light shrink-0">
                        {formatHours(row.elapsedHours)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-2xs uppercase text-grey-light">
                      <span>
                        {[
                          row.role,
                          row.locationName,
                          completed
                            ? `IN ${row.clockInLocal} → OUT ${row.clockOutLocal ?? '—'}`
                            : `IN ${row.clockInLocal}`,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                      {typeof row.estimatedCost === 'number' ? (
                        <span className="text-warning">~{money(row.estimatedCost)} EST.</span>
                      ) : row.payHidden ? (
                        <span>PAY HIDDEN</span>
                      ) : null}
                    </div>
                    {(row.breakState || row.flags.length > 0) && (
                      <div className="flex flex-wrap gap-1">
                        {row.breakState === 'ON_BREAK' && (
                          <span className="font-mono text-2xs uppercase border border-warning px-1 py-0.5 text-warning">
                            ON BREAK SINCE {row.breakSinceLocal ?? '—'}
                          </span>
                        )}
                        {row.breakState === 'WORKING' && (
                          <span className="font-mono text-2xs uppercase border border-success/40 px-1 py-0.5 text-success">
                            WORKING
                          </span>
                        )}
                        {row.flags.map((flag) => (
                          <span
                            key={flag}
                            className="font-mono text-2xs uppercase border border-warning px-1 py-0.5 text-warning"
                          >
                            {flag === 'OUTSIDE_ROSTER' ? 'OUTSIDE ROSTER' : flag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </section>
      )}

      {access.clocks && <TimeClockSection view={view} />}

      {access.roster && (
        <section className="space-y-2">
          <h4 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
            TODAY&apos;S ROSTER ({view.roster.length})
          </h4>
          {view.roster.length === 0 ? (
            <p className="font-mono text-xs uppercase text-grey-light">NO PUBLISHED SHIFTS TODAY.</p>
          ) : (
            <div className="space-y-1">
              {view.roster.map((row) => (
                <div
                  key={row.id}
                  className="flex flex-wrap items-center justify-between gap-2 border border-grey-mid p-2"
                >
                  <div className="min-w-0">
                    <div className="font-mono text-xs uppercase text-white truncate">
                      {row.name}
                      {row.role ? <span className="text-grey-light"> · {row.role}</span> : null}
                    </div>
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      {row.startTime}–{row.endTime} · {formatHours(row.paidHours)}
                      {typeof row.plannedCost === 'number'
                        ? ` · ${money(row.plannedCost)}`
                        : row.payHidden
                          ? ' · PAY HIDDEN'
                          : ''}
                    </div>
                  </div>
                  {row.flags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {row.flags.map((flag) => (
                        <span
                          key={flag}
                          className={`font-mono text-2xs uppercase border px-1 py-0.5 ${
                            flag === 'NO_SHOW'
                              ? 'border-danger text-danger'
                              : 'border-warning text-warning'
                          }`}
                        >
                          {flag === 'NO_SHOW' ? 'NO SHOW' : flag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {access.pos && <PosSection view={view} />}

      {access.staff && typeof view.unlinkedClerks === 'number' && (
        <section className="space-y-1 border-t border-grey-mid pt-2">
          <p className="font-mono text-2xs uppercase text-grey-light">
            {view.unlinkedClerks === 0
              ? 'ALL CLERKS LINKED TO STAFF'
              : `${view.unlinkedClerks} CLERK${view.unlinkedClerks === 1 ? '' : 'S'} NOT LINKED TO STAFF`}
            {locationLabel ? ` — ${locationLabel}` : ''}
          </p>
          <SettingsLink label="SETTINGS → SWIFT POS → STAFF SYNC" />
        </section>
      )}
    </Panel>
  )
}
