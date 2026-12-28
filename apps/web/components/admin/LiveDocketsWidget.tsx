'use client'

// Dashboard live kitchen dockets widget (#372). Reads the existing guarded
// `GET /api/admin/swiftpos/dockets` via the dashboard refresh coordinator (no
// second timer system); the route proxies SwiftDOSnet server-side so no token
// reaches the browser. Docket timestamps are unzoned wall-clock strings.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import {
  OPEN_DOCKETS_NOT_LOCATION_FILTERED_NOTE,
  describeDocketsFreshness,
  docketLocationLabel,
  formatDocketAge,
  summariseDockets,
  wallClockNow,
} from '@/lib/swiftpos-dockets'
import {
  DOCKET_ALL_PRINT_GROUPS,
  docketPrintGroupFilterOptions,
  filterDocketsByPrintGroup,
  readDocketPrintGroupSelection,
  resolveDocketPrintGroupSelection,
  writeDocketPrintGroupSelection,
  type DocketPrintGroupStorage,
} from '@/lib/docket-print-groups'
import {
  DOCKETS_AUTH_PAUSED_MESSAGE,
  type DocketsFeed,
  type DocketsFeedResult,
} from '@/lib/live-dockets'

const DOCKETS_HREF = '/admin/ops?tab=orders&sub=dockets'
const SETTINGS_HREF = '/admin/settings?tab=swiftpos'
const TOP_DOCKETS = 3

function widgetStorage(): DocketPrintGroupStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

function Header({
  freshness,
  onRefresh,
}: {
  freshness?: { label: string; warning: boolean; kind: string }
  onRefresh?: () => void
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div>
        <h3 className="font-mono text-sm uppercase tracking-wider text-grey-light">
          LIVE KITCHEN DOCKETS
        </h3>
        {freshness && (
          <p
            className={`font-mono text-2xs uppercase mt-0.5 ${
              freshness.warning ? 'text-warning' : 'text-grey-light'
            }`}
          >
            {freshness.label}
          </p>
        )}
      </div>
      {onRefresh && (
        <Button size="sm" variant="ghost" onClick={onRefresh}>
          ↻ REFRESH
        </Button>
      )}
    </div>
  )
}

function FooterLinks() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Link
        href={DOCKETS_HREF}
        className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-white hover:border-white"
      >
        OPEN DOCKETS PAGE →
      </Link>
      <Link
        href={SETTINGS_HREF}
        className="font-mono text-2xs uppercase border border-grey-mid px-2 py-1 text-grey-light hover:border-white hover:text-white"
      >
        SWIFT POS SETTINGS
      </Link>
    </div>
  )
}

export function LiveDocketsWidget({
  result,
  onRefresh,
  locationFilterActive = false,
}: {
  result: DocketsFeedResult | null
  onRefresh?: () => void
  /** Shared SwiftPOS location filter active (#443) — open dockets stay venue-wide. */
  locationFilterActive?: boolean
}) {
  const [lastGood, setLastGood] = useState<DocketsFeed | null>(null)
  // Print-group scope remembered per device/browser (keyed per venue) (#630).
  const [printGroupScope, setPrintGroupScope] = useState<string>(DOCKET_ALL_PRINT_GROUPS)
  const feedVenueId =
    result?.status === 'OK' ? (result.feed.venueId ?? '') : (lastGood?.venueId ?? '')

  useEffect(() => {
    if (result?.status === 'OK') setLastGood(result.feed)
  }, [result])

  useEffect(() => {
    setPrintGroupScope(readDocketPrintGroupSelection(widgetStorage(), feedVenueId))
  }, [feedVenueId])

  if (!result) {
    return (
      <Panel padding="lg" className="h-full space-y-2">
        <Header onRefresh={onRefresh} />
        <p className="font-mono text-xs text-grey-light uppercase loading-cursor">LOADING</p>
      </Panel>
    )
  }

  // 403: no orders.orders.view grant — hide the widget rather than leaking data.
  if (result.status === 'NO_ACCESS') return null

  const feed = result.status === 'OK' ? result.feed : lastGood
  const errorMessage = result.status === 'ERROR' ? result.message : null
  const paused =
    result.status === 'ERROR' && (result.paused === true || result.authFailed)
  // The paused result's own message already is the paused sentence — don't
  // render that sentence a second time.
  const showPausedHint = paused && errorMessage !== DOCKETS_AUTH_PAUSED_MESSAGE

  if (!feed) {
    if (result.status === 'NOT_CONNECTED') {
      return (
        <Panel padding="lg" className="h-full space-y-2">
          <Header onRefresh={onRefresh} />
          <p className="font-mono text-xs uppercase text-grey-light">
            {result.message}
          </p>
          <FooterLinks />
        </Panel>
      )
    }
    if (result.status === 'IDENTITY_BLOCKED') {
      return (
        <Panel padding="lg" className="h-full status-bar-warning space-y-2">
          <Header onRefresh={onRefresh} />
          <p className="font-mono text-xs uppercase text-warning">
            SWIFT POS IDENTITY — {result.message}
          </p>
          <FooterLinks />
        </Panel>
      )
    }
    return (
      <Panel padding="lg" className="h-full status-bar-danger space-y-2">
        <Header onRefresh={onRefresh} />
        <p className="font-mono text-xs uppercase text-danger">
          {errorMessage ?? 'COULD NOT LOAD KITCHEN DOCKETS'}
        </p>
        {showPausedHint && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            {DOCKETS_AUTH_PAUSED_MESSAGE}
          </p>
        )}
        <FooterLinks />
      </Panel>
    )
  }

  const nowStamp = feed.to ?? wallClockNow(undefined)
  const printGroups = feed.printGroups ?? []
  const effectivePrintGroupScope = resolveDocketPrintGroupSelection(
    printGroupScope,
    printGroups,
  )
  const printGroupOptions = docketPrintGroupFilterOptions(printGroups)
  const scopedDockets = filterDocketsByPrintGroup(feed.dockets, effectivePrintGroupScope)
  const summary = summariseDockets(scopedDockets, nowStamp, TOP_DOCKETS)
  const freshness = describeDocketsFreshness({
    freshness: feed.freshness,
    fetchedAt: feed.fetchedAt,
    generatedAt: feed.generatedAt,
    cached: feed.cached,
  })
  const staleWarning =
    freshness.kind === 'SNAPSHOT'
      ? 'SNAPSHOT DATA — NOT LIVE'
      : freshness.kind === 'STALE'
        ? 'STALE DATA — MAY BE OLD'
        : freshness.kind === 'UNKNOWN'
          ? 'FRESHNESS UNKNOWN — NOT CONFIRMED LIVE'
          : null
  const openDocketsNote =
    feed.openDocketsNote ??
    (locationFilterActive ? OPEN_DOCKETS_NOT_LOCATION_FILTERED_NOTE : null)

  return (
    <Panel padding="lg" className="h-full space-y-3">
      <Header freshness={freshness} onRefresh={onRefresh} />

      <label className="font-mono text-2xs uppercase text-grey-light flex items-center gap-1">
        PRINT GROUP
        <select
          aria-label="PRINT GROUP"
          value={effectivePrintGroupScope}
          onChange={(e) => {
            setPrintGroupScope(e.target.value)
            writeDocketPrintGroupSelection(
              widgetStorage(),
              feed.venueId ?? '',
              e.target.value,
            )
          }}
          className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1 outline-none focus:border-white"
        >
          {printGroupOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>

      {staleWarning && (
        <p className="font-mono text-2xs uppercase text-warning">{staleWarning}</p>
      )}
      {openDocketsNote && (
        <p className="font-mono text-2xs uppercase text-warning">{openDocketsNote}</p>
      )}
      {errorMessage && (
        <p className="font-mono text-2xs uppercase text-warning">
          REFRESH FAILED — {errorMessage}
        </p>
      )}
      {showPausedHint && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          {DOCKETS_AUTH_PAUSED_MESSAGE}
        </p>
      )}

      <div className="grid grid-cols-3 gap-3">
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">
            OPEN DOCKETS
          </div>
          <div className="font-mono text-lg text-white font-bold">{summary.open}</div>
        </div>
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">
            OLDEST TICKET
          </div>
          <div className="font-mono text-lg text-white font-bold">
            {formatDocketAge(summary.oldestMinutes)}
          </div>
        </div>
        <div>
          <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">LINES</div>
          <div className="font-mono text-lg text-white font-bold">{summary.lines}</div>
        </div>
      </div>

      {summary.printGroups.length > 0 && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          PRINT GROUPS:{' '}
          {summary.printGroups
            .slice(0, 4)
            .map((group) => `${group.name} ${group.lines}`)
            .join(' · ')}
        </p>
      )}

      {summary.open === 0 ? (
        <p className="font-mono text-xs text-grey-light uppercase">
          NO OPEN KITCHEN DOCKETS.
        </p>
      ) : (
        <div className="space-y-1">
          {summary.top.map((ticket) => (
            <div
              key={ticket.transactionId}
              className="border border-grey-mid p-2 flex items-center justify-between gap-2"
            >
              <div className="min-w-0">
                <div className="font-mono text-xs uppercase text-white truncate">
                  {ticket.docket.booking ||
                    ticket.docket.tableName ||
                    `TABLE ${ticket.docket.tableNumber}`}
                </div>
                <div className="font-mono text-2xs uppercase text-grey-light">
                  {ticket.docket.covers} COVERS · {ticket.itemCount} ITEM
                  {ticket.itemCount === 1 ? '' : 'S'} · {ticket.lineCount} LINE
                  {ticket.lineCount === 1 ? '' : 'S'}
                  {docketLocationLabel(ticket.docket)
                    ? ` · ${docketLocationLabel(ticket.docket)}`
                    : ''}
                </div>
              </div>
              <span className="font-mono text-2xs uppercase text-warning shrink-0">
                {formatDocketAge(ticket.ageMinutes)}
              </span>
            </div>
          ))}
        </div>
      )}

      <FooterLinks />
    </Panel>
  )
}
