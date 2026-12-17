'use client'

// Live kitchen dockets (KVS) for the pass — open table sales + straight /
// table-0 sales proxied from SwiftDOSnet. Polls every `refreshSeconds` (default
// 5 s, venue setting 5–60 s) only while the tab is visible, with a manual
// REFRESH (cache-bypass) and a line-window selector. Each dish can be moved
// COOK → READY → SERVED through the HHH-local status route (who/when/waiting
// age); a straight-sale ticket moves to DONE once every dish line is SERVED
// (confirmed by the PATCH response or payload), where SERVED can be tapped
// again to undo, and dietary/allergen badges come from the local menu-item
// map. Open and straight tickets merge oldest-first by their wall-clock anchor.
// The server returns a freshness marker from the vendor's `tabletracking`
// health source so the pass never mistakes the mirrored snapshot for
// confirmed-live data.
// See MENUS.md §8.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { getActiveVenueId } from '@/lib/active-venue'
import { docketLineAllergens, type DocketDietaryMap } from '@/lib/docket-dietary'
import {
  isKitchenStatus,
  isWaitingTooLong,
  kitchenStatusLabel,
  kitchenStatusTone,
  waitingMinutes,
  type KitchenStatusValue,
} from '@/lib/kitchen-status'
import {
  DOCKET_ALL_STATIONS,
  clampDocketRefreshSeconds,
  docketLineKey,
  docketMatchesStation,
  docketSourceOf,
  docketStateKey,
  docketStations,
  docketTicketLabel,
  docketTransactionKey,
  formatDocketAge,
  isDocketDishLine,
  matchesDocketTicketFilter,
  shouldHideStraightDocket,
  sortDocketsOldestFirst,
  wallClockMinutes,
  type DocketFreshness,
  type DocketLine,
  type DocketSource,
  type DocketTicketFilter,
  type KitchenDocket,
} from '@/lib/swiftpos-dockets'
import { useLiveRefresh } from '@/lib/use-live-refresh'

interface StraightInfo {
  available: boolean
  error?: string | null
  truncated?: boolean
  clearedBefore?: string | null
  from?: string | null
  to?: string | null
}

interface Payload {
  venueName: string
  minutes: number
  from: string | null
  to: string
  generatedAt: string
  fetchedAt?: string
  refreshSeconds?: number
  freshness?: DocketFreshness
  cached?: boolean
  dockets: KitchenDocket[]
  straightDockets?: KitchenDocket[]
  straight?: StraightInfo
  dietary?: DocketDietaryMap
  canUpdate?: boolean
}

interface LineState {
  status: KitchenStatusValue
  statusAt: string | null
  byName: string | null
}

const WINDOWS: { minutes: number; label: string }[] = [
  { minutes: 30, label: '30 MIN' },
  { minutes: 60, label: '60 MIN' },
  { minutes: 120, label: '120 MIN' },
  { minutes: 0, label: 'ALL LINES' },
]

const TICKET_FILTERS: { value: DocketTicketFilter; label: string }[] = [
  { value: 'ALL', label: 'ALL' },
  { value: 'OPEN', label: 'OPEN' },
  { value: 'DONE', label: 'DONE' },
]

// COOK is the button; the stored enum stays COOKING.
const SEGMENTS: { status: KitchenStatusValue; label: string }[] = [
  { status: 'COOKING', label: 'COOK' },
  { status: 'READY', label: 'READY' },
  { status: 'SERVED', label: 'SERVED' },
]

function freshnessView(freshness: DocketFreshness | undefined): {
  level: DocketFreshness['level']
  badge: string
  badgeClass: string
  warning: string
} {
  const level = freshness?.level ?? 'UNKNOWN'
  if (level === 'LIVE') {
    return {
      level,
      badge: freshness?.vendorState === 'running' ? '● LIVE · SYNCING' : '● LIVE',
      badgeClass: 'text-success',
      warning: '',
    }
  }
  if (level === 'STALE') {
    return {
      level,
      badge: '● STALE',
      badgeClass: 'text-warning',
      warning: 'NOT CONFIRMED LIVE — DOCKETS MAY BE THE LAST MIRRORED SNAPSHOT.',
    }
  }
  if (level === 'SNAPSHOT') {
    return {
      level,
      badge: '● SNAPSHOT',
      badgeClass: 'text-warning',
      warning: 'MIRROR ONLY — DOCKETS COME FROM THE SYNCED SNAPSHOT, NOT LIVE POS SQL.',
    }
  }
  return {
    level: 'UNKNOWN',
    badge: '● UNKNOWN',
    badgeClass: 'text-warning',
    warning: 'FRESHNESS UNKNOWN — VERIFY ON THE POS BEFORE RELYING ON THESE TICKETS.',
  }
}

function timestamp(value: string | null | undefined): number {
  if (!value) return 0
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? 0 : ms
}

function segmentClass(status: KitchenStatusValue, active: boolean): string {
  const base =
    'min-h-9 px-2.5 py-2 font-mono text-2xs uppercase tracking-wider border-r border-grey-mid last:border-r-0'
  if (!active) return `${base} text-grey-light hover:text-white`
  if (status === 'COOKING') return `${base} bg-warning text-black`
  if (status === 'READY') return `${base} bg-success text-black`
  return `${base} bg-grey-light text-black`
}

function timeHm(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function KitchenDocketsClient({
  role,
  sessionVenueId,
  defaultVenueId,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
}) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  const [minutes, setMinutes] = useState(60)
  const [data, setData] = useState<Payload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [updateError, setUpdateError] = useState('')
  const [updatedAt, setUpdatedAt] = useState('')
  const [refreshSeconds, setRefreshSeconds] = useState(5)
  // A vendor auth failure (401/403) is not transient: the poll stops until the
  // operator fixes the token and presses REFRESH. Any successful load resumes it.
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [ticketFilter, setTicketFilter] = useState<DocketTicketFilter>('ALL')
  const [station, setStation] = useState<string>(DOCKET_ALL_STATIONS)
  const [lineStates, setLineStates] = useState<Record<string, LineState>>({})
  // Confirmed subset of `lineStates` (saved PATCH responses only): used to
  // decide whether a straight ticket is complete so an optimistic SERVED never
  // hides the ticket before the PATCH confirms.
  const [confirmedLineStates, setConfirmedLineStates] = useState<Record<string, LineState>>({})

  // Local line-state writes layered over the polled payload, keyed by
  // source:transactionId:lineKey. A poll that started before the PATCH cannot
  // flip a button back; once the server payload catches up the override drops.
  const overridesRef = useRef(
    new Map<string, { state: LineState; atMs: number; confirmed: boolean }>(),
  )
  const inflightRef = useRef(new Set<string>())

  const syncLineStates = useCallback(() => {
    const next: Record<string, LineState> = {}
    const confirmed: Record<string, LineState> = {}
    for (const [key, override] of overridesRef.current) {
      next[key] = override.state
      if (override.confirmed) confirmed[key] = override.state
    }
    setLineStates(next)
    setConfirmedLineStates(confirmed)
  }, [])

  const load = useCallback(
    async (force = false, showLoading = true) => {
      if (!venueId) {
        setLoading(false)
        return
      }
      if (showLoading) setLoading(true)
      try {
        const params = new URLSearchParams({ venueId, minutes: String(minutes) })
        if (force) params.set('refresh', '1')
        const res = await fetch(`/api/admin/swiftpos/dockets?${params.toString()}`)
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (!res.ok) {
          setData(null)
          setError(String(body.error ?? 'COULD NOT LOAD KITCHEN DOCKETS'))
          if (body.authFailed === true) setAutoRefresh(false)
          return
        }
        const payload = body as unknown as Payload
        setData(payload)
        setError('')
        setAutoRefresh(true)
        setUpdatedAt(clock(String(body.fetchedAt ?? body.generatedAt ?? '')))
        if (typeof body.refreshSeconds === 'number') {
          setRefreshSeconds(clampDocketRefreshSeconds(body.refreshSeconds))
        }

        // Drop overrides the server payload has caught up with; keep ones a
        // stale poll would otherwise undo while a PATCH is in flight.
        const seen = new Set<string>()
        for (const docket of [...(payload.dockets ?? []), ...(payload.straightDockets ?? [])]) {
          const source = docketSourceOf(docket)
          const transactionKey = docketTransactionKey(docket)
          ;(docket.lines ?? []).forEach((line, index) => {
            const key = docketStateKey(source, transactionKey, docketLineKey(line, index))
            if (seen.has(key)) return
            seen.add(key)
            const override = overridesRef.current.get(key)
            if (!override) return
            if (inflightRef.current.has(key)) return
            if (timestamp(line.statusAt) >= override.atMs) overridesRef.current.delete(key)
          })
        }
        syncLineStates()
      } catch {
        setError('COULD NOT REACH THE SERVER')
      } finally {
        if (showLoading) setLoading(false)
      }
    },
    [venueId, minutes, syncLineStates],
  )

  useEffect(() => {
    void load(false)
  }, [load])

  // 5 s default poll (venue-tunable 5–60 s), paused while the tab is hidden
  // and refreshed immediately on visibility/focus. No SSE hub.
  useLiveRefresh(() => load(false, false), {
    intervalMs: refreshSeconds * 1000,
    enabled: autoRefresh && !!venueId,
  })

  const setLineStatus = async (
    source: DocketSource,
    transactionKey: string,
    lineKey: string,
    currentStatus: KitchenStatusValue,
    next: KitchenStatusValue,
  ) => {
    const key = docketStateKey(source, transactionKey, lineKey)
    if (inflightRef.current.has(key)) return
    // Tapping the active segment undoes it; otherwise move to that stage.
    const target: KitchenStatusValue = currentStatus === next ? 'PENDING' : next
    const previous = overridesRef.current.get(key)
    const optimistic: LineState = {
      status: target,
      statusAt: new Date().toISOString(),
      byName: null,
    }
    overridesRef.current.set(key, { state: optimistic, atMs: Date.now(), confirmed: false })
    syncLineStates()
    inflightRef.current.add(key)
    setUpdateError('')
    let failureMessage = 'COULD NOT UPDATE — TRY AGAIN'

    try {
      const res = await fetch('/api/admin/swiftpos/dockets/status', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          venueId,
          source,
          transactionId: transactionKey,
          lineKey,
          status: target,
        }),
      })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!res.ok || !body) {
        if (typeof body?.error === 'string' && body.error.trim()) {
          failureMessage = body.error.trim()
        }
        throw new Error(failureMessage)
      }
      const savedStatus = isKitchenStatus(body.status) ? body.status : target
      const saved: LineState = {
        status: savedStatus,
        statusAt: typeof body.statusAt === 'string' ? body.statusAt : null,
        byName:
          typeof body.byName === 'string' && body.byName.trim()
            ? body.byName.trim()
            : null,
      }
      overridesRef.current.set(key, {
        state: saved,
        atMs: timestamp(saved.statusAt),
        confirmed: true,
      })
      syncLineStates()
    } catch {
      if (previous) overridesRef.current.set(key, previous)
      else overridesRef.current.delete(key)
      syncLineStates()
      setUpdateError(failureMessage)
    } finally {
      inflightRef.current.delete(key)
    }
  }

  if (!venueId) {
    return <p className="font-mono text-xs text-grey-light uppercase">SELECT A VENUE.</p>
  }

  const freshness = freshnessView(data?.freshness)
  const live = freshness.level === 'LIVE'
  const canUpdate = data?.canUpdate !== false
  const dietary = data?.dietary ?? {}
  const openDockets = data?.dockets ?? []
  const straightDockets = data?.straightDockets ?? []

  const applyStates = (
    docket: KitchenDocket,
    states: Record<string, LineState>,
  ): KitchenDocket => {
    const source = docketSourceOf(docket)
    const transactionKey = docketTransactionKey(docket)
    const lines = (docket.lines ?? []).map((line, index) => {
      const lineKey = docketLineKey(line, index)
      const override = states[docketStateKey(source, transactionKey, lineKey)]
      if (!override) return line
      return {
        ...line,
        status: override.status,
        statusAt: override.statusAt,
        statusByName: override.byName,
      }
    })
    return { ...docket, lines }
  }
  const withLocalStates = (docket: KitchenDocket): KitchenDocket =>
    applyStates(docket, lineStates)
  const withConfirmedStates = (docket: KitchenDocket): KitchenDocket =>
    applyStates(docket, confirmedLineStates)

  // Completed straight tickets are hidden from ALL/OPEN and shown under DONE
  // (so SERVED can be tapped again to undo). Completion is judged from
  // confirmed states, so an in-flight optimistic SERVED never hides a ticket
  // before its PATCH succeeds.
  const visibleTickets = sortDocketsOldestFirst(
    [...openDockets, ...straightDockets]
      .map((docket) => {
        const source = docketSourceOf(docket)
        const straightComplete =
          source === 'STRAIGHT' && shouldHideStraightDocket(withConfirmedStates(docket))
        return { source, straightComplete, docket: withLocalStates(docket) }
      })
      .filter((entry) => {
        if (entry.source !== 'STRAIGHT') return true
        return ticketFilter === 'DONE' ? entry.straightComplete : !entry.straightComplete
      })
      .map((entry) => entry.docket),
  )
  const stationOptions = docketStations(visibleTickets)
  const tickets = visibleTickets.filter((docket) => {
    const source = docketSourceOf(docket)
    // Straight tickets were already matched to the filter via confirmed
    // completion above (visible only under DONE when complete, else ALL/OPEN).
    if (source === 'STRAIGHT') return docketMatchesStation(docket, station)
    return (
      matchesDocketTicketFilter(docket, ticketFilter) &&
      docketMatchesStation(docket, station)
    )
  })
  const straightCount = visibleTickets.filter(
    (docket) => docketSourceOf(docket) === 'STRAIGHT',
  ).length
  const lineCount = visibleTickets.reduce(
    (sum, docket) => sum + (docket.lines?.length ?? 0),
    0,
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">KITCHEN DOCKETS</h1>
          <p className="font-mono text-2xs uppercase text-grey-light mt-0.5">
            {live ? 'LIVE OPEN SALES FROM SWIFTDOSNET' : 'OPEN SALES FROM SWIFTDOSNET'} · AUTO-REFRESHES EVERY{' '}
            {refreshSeconds} S WHILE THIS TAB IS VISIBLE
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data && (
            <span className={`font-mono text-2xs uppercase tracking-wider ${freshness.badgeClass}`}>
              {freshness.badge}
            </span>
          )}
          {data && live && data.freshness?.message && (
            <span className="font-mono text-2xs uppercase text-grey-light">{data.freshness.message}</span>
          )}
          {updatedAt && <span className="font-mono text-2xs uppercase text-grey-light">UPDATED {updatedAt}</span>}
          <Button size="sm" variant="ghost" onClick={() => load(true)} loading={loading}>↻ REFRESH</Button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {WINDOWS.map((w) => (
          <Button
            key={w.minutes}
            size="sm"
            variant={minutes === w.minutes ? 'primary' : 'ghost'}
            onClick={() => setMinutes(w.minutes)}
            aria-pressed={minutes === w.minutes}
          >
            {w.label}
          </Button>
        ))}
      </div>

      {data && (
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-1" role="group" aria-label="TICKET FILTER">
            {TICKET_FILTERS.map((filter) => (
              <Button
                key={filter.value}
                size="sm"
                variant={ticketFilter === filter.value ? 'primary' : 'ghost'}
                onClick={() => setTicketFilter(filter.value)}
                aria-pressed={ticketFilter === filter.value}
              >
                {filter.label}
              </Button>
            ))}
          </div>
          <label className="font-mono text-2xs uppercase text-grey-light flex items-center gap-1">
            STATION
            <select
              aria-label="STATION"
              value={station}
              onChange={(e) => setStation(e.target.value)}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              {stationOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}

      {data && !live && (
        <div className="border border-warning p-2 space-y-0.5">
          <p className="font-mono text-xs uppercase text-warning">
            ● {freshness.level} — {data.freshness?.message ?? 'FRESHNESS UNKNOWN'}
          </p>
          <p className="font-mono text-2xs uppercase text-warning">
            {freshness.warning} FETCHED {updatedAt || 'UNKNOWN'}.
          </p>
        </div>
      )}

      {data?.straight && data.straight.available === false && (
        <div className="border border-warning p-2 space-y-0.5">
          <p className="font-mono text-xs uppercase text-warning">STRAIGHT SALES UNAVAILABLE</p>
          {data.straight.error && (
            <p className="font-mono text-2xs uppercase text-warning">{data.straight.error}</p>
          )}
        </div>
      )}
      {data?.straight && data.straight.available !== false && data.straight.truncated && (
        <p className="font-mono text-2xs uppercase text-warning border border-warning p-2">
          STRAIGHT SALES TRUNCATED — ONLY THE NEWEST RECEIPTS ARE SHOWN.
        </p>
      )}
      {data?.straight && data.straight.available !== false && data.straight.clearedBefore && (
        <p className="font-mono text-2xs uppercase text-grey-light border border-grey-mid p-2">
          CLEARED BEFORE {data.straight.clearedBefore}
        </p>
      )}

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}
      {updateError && <p className="font-mono text-xs text-danger border border-danger p-2">{updateError}</p>}
      {!autoRefresh && (
        <p className="font-mono text-2xs uppercase text-grey-light">
          AUTO-REFRESH PAUSED — AUTH FAILED. FIX THE TOKEN IN SETTINGS → SWIFT POS, THEN REFRESH.
        </p>
      )}

      {loading && !data && <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>}

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 border border-grey-mid p-3">
            <Stat label="OPEN DOCKETS" value={String(openDockets.length)} />
            <Stat label="STRAIGHT TICKETS" value={String(straightCount)} />
            <Stat label="LINES" value={String(lineCount)} />
            <Stat label="WINDOW" value={data.from ? `${data.from.slice(11)} → ${data.to.slice(11)}` : 'ALL LINES'} />
          </div>

          {visibleTickets.length === 0 ? (
            <p className="font-mono text-xs text-grey-light border border-grey-mid p-3 uppercase">
              NO OPEN KITCHEN DOCKETS {data.from ? 'IN THIS WINDOW' : 'RIGHT NOW'}.
            </p>
          ) : tickets.length === 0 ? (
            <p className="font-mono text-xs text-grey-light border border-grey-mid p-3 uppercase">
              NO TICKETS MATCH THIS FILTER.
            </p>
          ) : (
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
              {tickets.map((docket) => {
                const source = docketSourceOf(docket)
                const transactionKey = docketTransactionKey(docket)
                return (
                  <DocketCard
                    key={`${source}:${transactionKey}:${docket.receiptNumber ?? ''}`}
                    docket={docket}
                    source={source}
                    nowStamp={data.to}
                    dietary={dietary}
                    canUpdate={canUpdate}
                    onSetStatus={(line, current, next, lineKey) => {
                      void setLineStatus(source, transactionKey, lineKey, current, next)
                    }}
                  />
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}

function DocketCard({
  docket,
  source,
  nowStamp,
  dietary,
  canUpdate,
  onSetStatus,
}: {
  docket: KitchenDocket
  source: DocketSource
  nowStamp: string
  dietary: DocketDietaryMap
  canUpdate: boolean
  onSetStatus: (
    line: DocketLine,
    current: KitchenStatusValue,
    next: KitchenStatusValue,
    lineKey: string,
  ) => void
}) {
  const transactionKey = docketTransactionKey(docket)
  const ageMinutes = wallClockMinutes(docket.opened, nowStamp)
  const metaParts = [docket.clerk, docket.terminal, docket.opened]
  if (source === 'STRAIGHT' && docket.saleCompleted) {
    metaParts.push(`DONE ${docket.saleCompleted.slice(11, 16)}`)
  }
  const meta = metaParts.filter(Boolean).join(' · ') || '—'

  return (
    <div className="border border-grey-mid">
      <div className="px-3 py-2 border-b border-grey-mid bg-grey-dark/30">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <span className="font-mono text-sm uppercase tracking-wider text-white">
            {docketTicketLabel(docket)}
          </span>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {source === 'STRAIGHT'
              ? `TXN ${transactionKey}${docket.receiptNumber != null ? ` · RECEIPT ${docket.receiptNumber}` : ''}`
              : `TXN ${transactionKey} · ${docket.covers} COVERS`}
            {' · '}AGE {formatDocketAge(ageMinutes)}
          </span>
        </div>
        <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">
          {meta}
        </div>
        {(docket.hiddenReversals ?? 0) > 0 && (
          <div className="font-mono text-2xs uppercase text-warning mt-0.5">
            {docket.hiddenReversals} REVERSAL{docket.hiddenReversals === 1 ? '' : 'S'} HIDDEN
          </div>
        )}
      </div>
      <div className="divide-y divide-grey-mid">
        {(docket.lines ?? []).length === 0 && (
          <p className="font-mono text-xs text-grey-light px-3 py-2 uppercase">NO LINES ON THIS DOCKET.</p>
        )}
        {(docket.lines ?? []).map((line, index) => (
          <LineRow
            key={`${docketLineKey(line, index)}-${index}`}
            line={line}
            dietary={dietary}
            canUpdate={canUpdate}
            onSetStatus={(next) => {
              const current: KitchenStatusValue = isKitchenStatus(line.status)
                ? line.status
                : 'PENDING'
              onSetStatus(line, current, next, docketLineKey(line, index))
            }}
          />
        ))}
      </div>
    </div>
  )
}

function LineRow({
  line,
  dietary,
  canUpdate,
  onSetStatus,
}: {
  line: DocketLine
  dietary: DocketDietaryMap
  canUpdate: boolean
  onSetStatus: (next: KitchenStatusValue) => void
}) {
  const dish = isDocketDishLine(line)
  const status = isKitchenStatus(line.status) ? line.status : 'PENDING'
  const statusAt = line.statusAt ?? null
  const byName = line.statusByName ?? null
  const nowMs = Date.now()
  const late = isWaitingTooLong(status, statusAt, nowMs)
  const minutes = waitingMinutes(statusAt, nowMs)
  const tone = kitchenStatusTone(status)
  const toneClass =
    tone === 'warning' ? 'text-warning' : tone === 'success' ? 'text-success' : 'text-grey-light'
  const allergens = dish ? docketLineAllergens(dietary, line.inventoryCode) : null

  return (
    <div
      className={`px-3 py-1.5 flex flex-col gap-1 ${line.instruction ? 'pl-7' : ''} ${line.system ? 'opacity-50' : ''}`}
    >
      <div className="flex items-start gap-2">
        {line.instruction ? (
          <span className="font-mono text-xs text-grey-light">↳</span>
        ) : (
          <span className="font-mono text-xs text-white tabular-nums">{fmtQty(line.quantity)}×</span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1">
            <span
              className={`font-mono text-xs uppercase ${line.instruction ? 'text-grey-light' : 'text-white'}`}
            >
              {line.description || line.inventoryCode || '—'}
            </span>
            {allergens?.map((allergen) => (
              <span
                key={allergen}
                className="font-mono text-2xs uppercase text-gold border border-gold px-1"
              >
                {allergen}
              </span>
            ))}
          </div>
          <div className="font-mono text-2xs uppercase text-grey-light">
            {[line.printGroup, line.seat ? `SEAT ${line.seat}` : '', line.inventoryCode, line.pluText]
              .filter(Boolean)
              .join(' · ')}
          </div>
        </div>
      </div>
      {dish && (
        <div className="flex flex-wrap items-center gap-2 pl-5">
          {canUpdate ? (
            <div
              className="inline-flex border border-grey-mid"
              role="group"
              aria-label={`STATUS ${line.description || line.inventoryCode || 'ITEM'}`}
            >
              {SEGMENTS.map((segment) => {
                const active = status === segment.status
                return (
                  <button
                    key={segment.status}
                    type="button"
                    aria-pressed={active}
                    onClick={() => onSetStatus(segment.status)}
                    className={segmentClass(segment.status, active)}
                  >
                    {segment.label}
                  </button>
                )
              })}
            </div>
          ) : (
            status !== 'PENDING' && (
              <span className={`font-mono text-2xs uppercase ${toneClass}`}>
                {kitchenStatusLabel(status)}
              </span>
            )
          )}
          {status !== 'PENDING' && (
            <span className="font-mono text-2xs uppercase text-grey-light flex flex-wrap items-center gap-2">
              {byName && <span>BY {byName}</span>}
              {statusAt && <span>{timeHm(statusAt)}</span>}
              {(status === 'COOKING' || status === 'READY') && minutes !== null && (
                <span className={late ? toneClass : undefined}>WAITING {minutes}M</span>
              )}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function fmtQty(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

function clock(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime())
    ? ''
    : `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">{label}</div>
      <div className="font-mono text-sm text-white">{value}</div>
    </div>
  )
}
