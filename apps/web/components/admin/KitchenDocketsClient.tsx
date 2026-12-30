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
//
// #464 — course/print-group awareness: a ticket's lines are grouped into
// ordered print-group sections (raw print-group labels, headers hidden when a
// ticket has one group; instructions stay attached under their dish). The
// STATION filter stays ticket-inclusion but dims other-station lines and tags
// them OTHER STATION so a cook still sees the whole ticket. Instruction text
// is classified (plate counts, hold phrases, allergen names) into additive
// chips with the raw description always preserved verbatim. HHH-local holds
// (per line and whole-ticket HOLD ALL) are stored in HOSPO OPS only, dim held
// lines, keep a held straight ticket visible and suppress waiting-age alerts.
// See MENUS.md §8.
//
// The server returns a freshness marker from the vendor's `tabletracking`
// health source so the pass never mistakes the mirrored snapshot for
// confirmed-live data.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { getActiveVenueId } from '@/lib/active-venue'
import { docketLineAllergens, type DocketDietaryMap } from '@/lib/docket-dietary'
import { mergeDocketAllergenChips } from '@/lib/docket-instructions'
import {
  buildKvsCookTotals,
  type KvsCompositionMap,
  type KvsCookRow,
  type KvsCookTotals,
  type KvsUnmatchedModifier,
} from '@/lib/kvs-prep-totals'
import {
  isKitchenStatus,
  kitchenStatusLabel,
  kitchenStatusTone,
  waitingMinutes,
  type KitchenStatusValue,
} from '@/lib/kitchen-status'
import {
  DOCKET_ALL_LOCATIONS,
  DOCKET_ALL_STATIONS,
  annotateDocketInstructionLines,
  clampDocketRefreshSeconds,
  docketCourseSections,
  docketDishInstructionAllergens,
  docketLineKey,
  docketLocationLabel,
  docketLocationOptions,
  docketMatchesStation,
  docketSourceOf,
  docketSplitHints,
  docketStateKey,
  docketStationMatches,
  docketStations,
  docketTicketKey,
  docketTicketLabel,
  docketTransactionKey,
  filterDocketsByBoardLocation,
  formatDocketAge,
  isDocketDishLine,
  isDocketLineWaitingTooLong,
  matchesDocketTicketFilter,
  shouldHideStraightDocket,
  sortDocketsOldestFirst,
  wallClockMinutes,
  type DocketFreshness,
  type DocketLine,
  type DocketSource,
  type DocketSplitHint,
  type DocketTicketFilter,
  type KitchenDocket,
} from '@/lib/swiftpos-dockets'
import {
  DOCKET_ALL_PRINT_GROUPS,
  docketPrintGroupFilterOptions,
  filterDocketsByPrintGroup,
  readDocketPrintGroupSelection,
  resolveDocketPrintGroupSelection,
  writeDocketPrintGroupSelection,
  type DocketPrintGroupOption,
  type DocketPrintGroupStorage,
} from '@/lib/docket-print-groups'
import { useLiveRefresh } from '@/lib/use-live-refresh'

function docketStorage(): DocketPrintGroupStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

interface StraightInfo {
  available: boolean
  error?: string | null
  truncated?: boolean
  clearedBefore?: string | null
  from?: string | null
  to?: string | null
}

interface Payload {
  venueId?: string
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
  composition?: KvsCompositionMap
  canUpdate?: boolean
  /** Additive HOSPO print groups (#630). */
  printGroups?: DocketPrintGroupOption[]
}

interface LineState {
  status: KitchenStatusValue
  statusAt: string | null
  byName: string | null
}

interface HoldState {
  held: boolean
  heldAt: string | null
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
  // #630 — print-group scope remembered per device/browser (keyed per venue)
  // plus the board-only location stopgap filter.
  const [printGroupScope, setPrintGroupScope] = useState<string>(DOCKET_ALL_PRINT_GROUPS)
  const [boardLocation, setBoardLocation] = useState<string>(DOCKET_ALL_LOCATIONS)
  const [lineStates, setLineStates] = useState<Record<string, LineState>>({})
  // Confirmed subset of `lineStates` (saved PATCH responses only): used to
  // decide whether a straight ticket is complete so an optimistic SERVED never
  // hides the ticket before the PATCH confirms.
  const [confirmedLineStates, setConfirmedLineStates] = useState<Record<string, LineState>>({})
  // HHH-local holds (#464): optimistic + confirmed overrides layered over the
  // polled payload, reconciled away once the payload matches the confirmed value.
  const [lineHolds, setLineHolds] = useState<Record<string, HoldState>>({})
  const [confirmedLineHolds, setConfirmedLineHolds] = useState<Record<string, HoldState>>({})
  const [ticketHolds, setTicketHolds] = useState<Record<string, HoldState>>({})
  const [confirmedTicketHolds, setConfirmedTicketHolds] = useState<Record<string, HoldState>>({})

  // Local line-state writes layered over the polled payload, keyed by
  // source:transactionId:lineKey. A poll that started before the PATCH cannot
  // flip a button back; once the server payload catches up the override drops.
  const overridesRef = useRef(
    new Map<string, { state: LineState; atMs: number; confirmed: boolean }>(),
  )
  const inflightRef = useRef(new Set<string>())
  const lineHoldOverridesRef = useRef(
    new Map<string, { state: HoldState; confirmed: boolean }>(),
  )
  const ticketHoldOverridesRef = useRef(
    new Map<string, { state: HoldState; confirmed: boolean }>(),
  )
  const holdInflightRef = useRef(new Set<string>())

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

  const syncHoldStates = useCallback(() => {
    const nextLines: Record<string, HoldState> = {}
    const confirmedLines: Record<string, HoldState> = {}
    for (const [key, override] of lineHoldOverridesRef.current) {
      nextLines[key] = override.state
      if (override.confirmed) confirmedLines[key] = override.state
    }
    const nextTickets: Record<string, HoldState> = {}
    const confirmedTickets: Record<string, HoldState> = {}
    for (const [key, override] of ticketHoldOverridesRef.current) {
      nextTickets[key] = override.state
      if (override.confirmed) confirmedTickets[key] = override.state
    }
    setLineHolds(nextLines)
    setConfirmedLineHolds(confirmedLines)
    setTicketHolds(nextTickets)
    setConfirmedTicketHolds(confirmedTickets)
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
        const seenLineHolds = new Set<string>()
        const seenTicketHolds = new Set<string>()
        for (const docket of [...(payload.dockets ?? []), ...(payload.straightDockets ?? [])]) {
          const source = docketSourceOf(docket)
          const transactionKey = docketTransactionKey(docket)
          const ticketKey = docketTicketKey(source, transactionKey)
          if (!seenTicketHolds.has(ticketKey)) {
            seenTicketHolds.add(ticketKey)
            const holdOverride = ticketHoldOverridesRef.current.get(ticketKey)
            if (
              holdOverride &&
              !holdInflightRef.current.has(`TICKET:${ticketKey}`) &&
              (docket.held === true) === holdOverride.state.held
            ) {
              ticketHoldOverridesRef.current.delete(ticketKey)
            }
          }
          ;(docket.lines ?? []).forEach((line, index) => {
            const key = docketStateKey(source, transactionKey, docketLineKey(line, index))
            if (!seen.has(key)) {
              seen.add(key)
              const override = overridesRef.current.get(key)
              if (override && !inflightRef.current.has(key)) {
                if (timestamp(line.statusAt) >= override.atMs) overridesRef.current.delete(key)
              }
            }
            if (seenLineHolds.has(key)) return
            seenLineHolds.add(key)
            const holdOverride = lineHoldOverridesRef.current.get(key)
            if (!holdOverride) return
            if (holdInflightRef.current.has(`LINE:${key}`)) return
            if ((line.held === true) === holdOverride.state.held) {
              lineHoldOverridesRef.current.delete(key)
            }
          })
        }
        syncLineStates()
        syncHoldStates()
      } catch {
        setError('COULD NOT REACH THE SERVER')
      } finally {
        if (showLoading) setLoading(false)
      }
    },
    [venueId, minutes, syncLineStates, syncHoldStates],
  )

  useEffect(() => {
    void load(false)
  }, [load])

  // Restore this device's remembered print-group scope when the venue changes.
  useEffect(() => {
    setPrintGroupScope(readDocketPrintGroupSelection(docketStorage(), venueId))
  }, [venueId])

  const changePrintGroupScope = (value: string) => {
    setPrintGroupScope(value)
    writeDocketPrintGroupSelection(docketStorage(), venueId, value)
  }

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

  const setLineHold = async (
    source: DocketSource,
    transactionKey: string,
    lineKey: string,
    currentHeld: boolean,
  ) => {
    const key = docketStateKey(source, transactionKey, lineKey)
    const inflightKey = `LINE:${key}`
    if (holdInflightRef.current.has(inflightKey)) return
    const target = !currentHeld
    const previous = lineHoldOverridesRef.current.get(key)
    const optimistic: HoldState = {
      held: target,
      heldAt: new Date().toISOString(),
      byName: null,
    }
    lineHoldOverridesRef.current.set(key, { state: optimistic, confirmed: false })
    syncHoldStates()
    holdInflightRef.current.add(inflightKey)
    setUpdateError('')
    let failureMessage = 'COULD NOT UPDATE HOLD — TRY AGAIN'

    try {
      const res = await fetch('/api/admin/swiftpos/dockets/status', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          venueId,
          action: target ? 'HOLD' : 'UNHOLD',
          target: 'LINE',
          source,
          transactionId: transactionKey,
          lineKey,
        }),
      })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!res.ok || !body) {
        if (typeof body?.error === 'string' && body.error.trim()) {
          failureMessage = body.error.trim()
        }
        throw new Error(failureMessage)
      }
      const saved: HoldState = {
        held: body.held === true,
        heldAt: typeof body.heldAt === 'string' ? body.heldAt : null,
        byName:
          typeof body.byName === 'string' && body.byName.trim()
            ? body.byName.trim()
            : null,
      }
      lineHoldOverridesRef.current.set(key, { state: saved, confirmed: true })
      syncHoldStates()
    } catch {
      if (previous) lineHoldOverridesRef.current.set(key, previous)
      else lineHoldOverridesRef.current.delete(key)
      syncHoldStates()
      setUpdateError(failureMessage)
    } finally {
      holdInflightRef.current.delete(inflightKey)
    }
  }

  const setTicketHold = async (
    source: DocketSource,
    transactionKey: string,
    currentHeld: boolean,
  ) => {
    const key = docketTicketKey(source, transactionKey)
    const inflightKey = `TICKET:${key}`
    if (holdInflightRef.current.has(inflightKey)) return
    const target = !currentHeld
    const previous = ticketHoldOverridesRef.current.get(key)
    const optimistic: HoldState = {
      held: target,
      heldAt: new Date().toISOString(),
      byName: null,
    }
    ticketHoldOverridesRef.current.set(key, { state: optimistic, confirmed: false })
    syncHoldStates()
    holdInflightRef.current.add(inflightKey)
    setUpdateError('')
    let failureMessage = 'COULD NOT UPDATE HOLD — TRY AGAIN'

    try {
      const res = await fetch('/api/admin/swiftpos/dockets/status', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          venueId,
          action: target ? 'HOLD' : 'UNHOLD',
          target: 'TICKET',
          source,
          transactionId: transactionKey,
        }),
      })
      const body = (await res.json().catch(() => null)) as Record<string, unknown> | null
      if (!res.ok || !body) {
        if (typeof body?.error === 'string' && body.error.trim()) {
          failureMessage = body.error.trim()
        }
        throw new Error(failureMessage)
      }
      const saved: HoldState = {
        held: body.held === true,
        heldAt: typeof body.heldAt === 'string' ? body.heldAt : null,
        byName:
          typeof body.byName === 'string' && body.byName.trim()
            ? body.byName.trim()
            : null,
      }
      ticketHoldOverridesRef.current.set(key, { state: saved, confirmed: true })
      syncHoldStates()
    } catch {
      if (previous) ticketHoldOverridesRef.current.set(key, previous)
      else ticketHoldOverridesRef.current.delete(key)
      syncHoldStates()
      setUpdateError(failureMessage)
    } finally {
      holdInflightRef.current.delete(inflightKey)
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
  const allTickets = [...openDockets, ...straightDockets]
  const printGroups = data?.printGroups ?? []
  const effectivePrintGroupScope = resolveDocketPrintGroupSelection(
    printGroupScope,
    printGroups,
  )
  const printGroupOptions = docketPrintGroupFilterOptions(printGroups)
  const locationOptions = docketLocationOptions(allTickets)
  const effectiveBoardLocation =
    boardLocation === DOCKET_ALL_LOCATIONS ||
    locationOptions.some((option) => option.value === boardLocation)
      ? boardLocation
      : DOCKET_ALL_LOCATIONS
  const selectedLocationNumber =
    effectiveBoardLocation === DOCKET_ALL_LOCATIONS
      ? null
      : Number(effectiveBoardLocation)
  const locationScopedOpen = filterDocketsByBoardLocation(
    openDockets,
    selectedLocationNumber,
  )
  const locationScopedStraight = filterDocketsByBoardLocation(
    straightDockets,
    selectedLocationNumber,
  )
  const scopedOpenDockets = filterDocketsByPrintGroup(
    locationScopedOpen,
    effectivePrintGroupScope,
  )
  const scopedStraightDockets = filterDocketsByPrintGroup(
    locationScopedStraight,
    effectivePrintGroupScope,
  )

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
  const applyHolds = (
    docket: KitchenDocket,
    lineOverrides: Record<string, HoldState>,
    ticketOverrides: Record<string, HoldState>,
  ): KitchenDocket => {
    const source = docketSourceOf(docket)
    const transactionKey = docketTransactionKey(docket)
    const ticketOverride = ticketOverrides[docketTicketKey(source, transactionKey)]
    const lines = (docket.lines ?? []).map((line, index) => {
      const lineKey = docketLineKey(line, index)
      const override = lineOverrides[docketStateKey(source, transactionKey, lineKey)]
      if (!override) return line
      return {
        ...line,
        held: override.held,
        heldAt: override.heldAt,
        heldByName: override.byName,
      }
    })
    return {
      ...docket,
      ...(ticketOverride
        ? {
            held: ticketOverride.held,
            heldAt: ticketOverride.heldAt,
            heldByName: ticketOverride.byName,
          }
        : {}),
      lines,
    }
  }
  const withLocalStates = (docket: KitchenDocket): KitchenDocket =>
    applyHolds(applyStates(docket, lineStates), lineHolds, ticketHolds)
  const withConfirmedStates = (docket: KitchenDocket): KitchenDocket =>
    applyHolds(
      applyStates(docket, confirmedLineStates),
      confirmedLineHolds,
      confirmedTicketHolds,
    )

  // Completed straight tickets are hidden from ALL/OPEN and shown under DONE
  // (so SERVED can be tapped again to undo). Completion is judged from
  // confirmed states, so an in-flight optimistic SERVED never hides a ticket
  // before its PATCH succeeds; a held straight ticket is never hidden.
  const visibleTickets = sortDocketsOldestFirst(
    [...scopedOpenDockets, ...scopedStraightDockets]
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
  const splitHints = docketSplitHints([...scopedOpenDockets, ...scopedStraightDockets])
  const straightCount = visibleTickets.filter(
    (docket) => docketSourceOf(docket) === 'STRAIGHT',
  ).length
  const lineCount = visibleTickets.reduce(
    (sum, docket) => sum + (docket.lines?.length ?? 0),
    0,
  )
  const boardLocationFilterActive = selectedLocationNumber !== null
  const untaggedTicketCount = boardLocationFilterActive
    ? [...locationScopedOpen, ...locationScopedStraight].filter(
        (docket) => docket.locationNumber === null || docket.locationNumber === undefined,
      ).length
    : 0
  // Cook totals are read-only and derived client-side from the same 5 s poll:
  // open-table + in-window straight tickets, SERVED lines excluded, the
  // print-group + STATION filters respected. Parent-line links / parent ids
  // resolve shared modifier codes; the preceding dish is the fallback (#467/#667).
  const cookTotals = buildKvsCookTotals(
    [...scopedOpenDockets, ...scopedStraightDockets].map(withLocalStates),
    data?.composition ?? {},
    { station },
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
          <label className="font-mono text-2xs uppercase text-grey-light flex items-center gap-1">
            PRINT GROUP
            <select
              aria-label="PRINT GROUP"
              value={effectivePrintGroupScope}
              onChange={(e) => changePrintGroupScope(e.target.value)}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              {printGroupOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="font-mono text-2xs uppercase text-grey-light flex items-center gap-1">
            LOCATION
            <select
              aria-label="LOCATION"
              value={effectiveBoardLocation}
              onChange={(e) => setBoardLocation(e.target.value)}
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value={DOCKET_ALL_LOCATIONS}>ALL LOCATIONS</option>
              {locationOptions.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label.toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          {boardLocationFilterActive && untaggedTicketCount > 0 && (
            <span className="font-mono text-2xs uppercase text-warning">
              {untaggedTicketCount} UNTAGGED KEPT
            </span>
          )}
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
            <Stat label="OPEN DOCKETS" value={String(scopedOpenDockets.length)} />
            <Stat label="STRAIGHT TICKETS" value={String(straightCount)} />
            <Stat label="LINES" value={String(lineCount)} />
            <Stat label="WINDOW" value={data.from ? `${data.from.slice(11)} → ${data.to.slice(11)}` : 'ALL LINES'} />
          </div>

          <CookTotalsPanel totals={cookTotals} stationFiltered={!!station && station !== DOCKET_ALL_STATIONS} />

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
                    station={station}
                    locationFilterActive={boardLocationFilterActive}
                    splitHint={splitHints[docketTicketKey(source, transactionKey)] ?? null}
                    onSetStatus={(line, current, next, lineKey) => {
                      void setLineStatus(source, transactionKey, lineKey, current, next)
                    }}
                    onSetHold={(lineKey, currentHeld) => {
                      void setLineHold(source, transactionKey, lineKey, currentHeld)
                    }}
                    onSetTicketHold={(currentHeld) => {
                      void setTicketHold(source, transactionKey, currentHeld)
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
  station,
  locationFilterActive,
  splitHint,
  onSetStatus,
  onSetHold,
  onSetTicketHold,
}: {
  docket: KitchenDocket
  source: DocketSource
  nowStamp: string
  dietary: DocketDietaryMap
  canUpdate: boolean
  station: string
  locationFilterActive: boolean
  splitHint: DocketSplitHint | null
  onSetStatus: (
    line: DocketLine,
    current: KitchenStatusValue,
    next: KitchenStatusValue,
    lineKey: string,
  ) => void
  onSetHold: (lineKey: string, currentHeld: boolean) => void
  onSetTicketHold: (currentHeld: boolean) => void
}) {
  const transactionKey = docketTransactionKey(docket)
  const ageMinutes = wallClockMinutes(docket.opened, nowStamp)
  const ticketHeld = docket.held === true
  const annotatedLines = annotateDocketInstructionLines(docket.lines ?? [])
  const sections = docketCourseSections({ lines: annotatedLines })
  // Course headers use the raw print-group label and are hidden when a ticket
  // has only one print group.
  const showHeaders = sections.length > 1
  const location = docketLocationLabel(docket)
  const untaggedLocation =
    locationFilterActive && (docket.locationNumber === null || docket.locationNumber === undefined)
  const metaParts = [location, docket.clerk, docket.terminal, docket.opened]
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
        {(ticketHeld || splitHint || canUpdate || untaggedLocation) && (
          <div className="flex flex-wrap items-center gap-2 mt-1">
            {untaggedLocation && (
              <span className="font-mono text-2xs uppercase text-warning border border-warning px-1">
                NO LOCATION
              </span>
            )}
            {ticketHeld && (
              <span className="font-mono text-2xs uppercase text-warning border border-warning px-1">
                ON HOLD
              </span>
            )}
            {splitHint && (
              <span
                className="font-mono text-2xs uppercase text-info border border-info px-1"
                title="HHH-local heuristic — SwiftPOS does not report splits"
              >
                SPLIT HINT · {splitHint.ticketCount} TICKETS · {splitHint.sharedStations.join(' + ')}
              </span>
            )}
            {canUpdate && (
              <button
                type="button"
                aria-pressed={ticketHeld}
                onClick={() => onSetTicketHold(ticketHeld)}
                className={`min-h-9 px-2 py-1 font-mono text-2xs uppercase tracking-wider border ${
                  ticketHeld
                    ? 'border-warning text-warning'
                    : 'border-grey-mid text-grey-light hover:text-white'
                }`}
              >
                {ticketHeld ? 'UNHOLD ALL' : 'HOLD ALL'}
              </button>
            )}
          </div>
        )}
      </div>
      <div className="divide-y divide-grey-mid">
        {sections.length === 0 && (
          <p className="font-mono text-xs text-grey-light px-3 py-2 uppercase">NO LINES ON THIS DOCKET.</p>
        )}
        {sections.map((section) => {
          const otherStation = !docketStationMatches(section.station, station)
          const attachedAllergens = docketDishInstructionAllergens(section.lines)
          const attachedToDish = new Set<number>()
          let seenDish = false
          section.lines.forEach((line, index) => {
            if (isDocketDishLine(line)) {
              seenDish = true
              return
            }
            if (!line.instruction) {
              seenDish = false
              return
            }
            if (seenDish) attachedToDish.add(index)
          })
          return (
            <div key={section.station || 'UNSTATIONED'}>
              {showHeaders && (
                <div className="px-3 py-1 border-b border-grey-mid bg-grey-dark/50 flex items-center justify-between gap-2">
                  <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                    {section.label || 'UNSTATIONED'}
                  </span>
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    {section.dishCount} ITEM{section.dishCount === 1 ? '' : 'S'}
                  </span>
                </div>
              )}
              <div className="divide-y divide-grey-mid">
                {section.lines.map((line, index) => (
                  <LineRow
                    key={`${docketLineKey(line, index)}-${index}`}
                    line={line}
                    dietary={dietary}
                    canUpdate={canUpdate}
                    otherStation={otherStation}
                    ticketHeld={ticketHeld}
                    attachedToDish={attachedToDish.has(index)}
                    instructionAllergens={attachedAllergens[index] ?? null}
                    onSetStatus={(next) => {
                      const current: KitchenStatusValue = isKitchenStatus(line.status)
                        ? line.status
                        : 'PENDING'
                      onSetStatus(line, current, next, docketLineKey(line, index))
                    }}
                    onSetHold={(currentHeld) => onSetHold(docketLineKey(line, index), currentHeld)}
                  />
                ))}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}

function LineRow({
  line,
  dietary,
  canUpdate,
  otherStation,
  ticketHeld,
  attachedToDish,
  instructionAllergens,
  onSetStatus,
  onSetHold,
}: {
  line: DocketLine
  dietary: DocketDietaryMap
  canUpdate: boolean
  otherStation: boolean
  ticketHeld: boolean
  /** Instruction row sitting under a dish — its allergens merge onto that dish. */
  attachedToDish: boolean
  instructionAllergens: string[] | null
  onSetStatus: (next: KitchenStatusValue) => void
  onSetHold: (currentHeld: boolean) => void
}) {
  const dish = isDocketDishLine(line)
  const status = isKitchenStatus(line.status) ? line.status : 'PENDING'
  const statusAt = line.statusAt ?? null
  const byName = line.statusByName ?? null
  const nowMs = Date.now()
  const lineHeld = line.held === true
  const effectivelyHeld = ticketHeld || lineHeld
  const late = isDocketLineWaitingTooLong(line, nowMs, ticketHeld)
  const minutes = waitingMinutes(statusAt, nowMs)
  const tone = kitchenStatusTone(status)
  const toneClass =
    tone === 'warning' ? 'text-warning' : tone === 'success' ? 'text-success' : 'text-grey-light'
  const allergenChips = dish
    ? mergeDocketAllergenChips(
        docketLineAllergens(dietary, line.inventoryCode),
        instructionAllergens,
      )
    : []
  const instructionKind = line.instruction ? line.instructionKind ?? 'GENERIC' : 'GENERIC'
  const plateCount = line.instruction ? line.plateCount ?? null : null
  const instructionHoldScope = line.instruction ? line.instructionHoldScope ?? null : null
  const instructionAllergenNames = line.instruction ? line.instructionAllergens ?? [] : []
  const instructionTextClass =
    instructionKind === 'HOLD'
      ? 'text-warning'
      : instructionKind === 'ALLERGEN'
        ? 'text-gold'
        : instructionKind === 'PLATE_COUNT'
          ? 'text-white'
          : 'text-grey-light'
  const dimmed = otherStation || effectivelyHeld

  return (
    <div
      className={`px-3 py-1.5 flex flex-col gap-1 ${line.instruction ? 'pl-7' : ''} ${line.system || dimmed ? 'opacity-50' : ''}`}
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
              className={`font-mono text-xs uppercase ${
                line.instruction ? instructionTextClass : 'text-white'
              }`}
            >
              {line.description || line.inventoryCode || '—'}
            </span>
            {allergenChips.map((chip) => (
              <span
                key={`${chip.source}:${chip.allergen}`}
                title={
                  chip.source === 'POS_INSTRUCTION'
                    ? 'FROM A SWIFT POS ALLERGEN INSTRUCTION'
                    : undefined
                }
                className={`font-mono text-2xs uppercase px-1 border ${
                  chip.source === 'POS_INSTRUCTION'
                    ? 'text-warning border-warning'
                    : 'text-gold border-gold'
                }`}
              >
                {chip.allergen}
              </span>
            ))}
            {otherStation && dish && (
              <span className="font-mono text-2xs uppercase text-grey-light border border-grey-mid px-1">
                OTHER STATION
              </span>
            )}
            {lineHeld && (
              <span className="font-mono text-2xs uppercase text-warning border border-warning px-1">
                HELD
              </span>
            )}
            {line.instruction && instructionKind === 'PLATE_COUNT' && plateCount !== null && (
              <span className="font-mono text-2xs uppercase text-white border border-grey-mid px-1">
                PLATES ×{plateCount}
              </span>
            )}
            {line.instruction && instructionKind === 'HOLD' && (
              <span className="font-mono text-2xs uppercase text-warning border border-warning px-1">
                {instructionHoldScope === 'TICKET' ? 'HOLD · WHOLE DOCKET' : 'HOLD'}
              </span>
            )}
            {line.instruction &&
              !attachedToDish &&
              instructionAllergenNames.map((allergen) => (
                <span
                  key={`instruction-allergen:${allergen}`}
                  title="FROM A SWIFT POS ALLERGEN INSTRUCTION"
                  className="font-mono text-2xs uppercase text-warning border border-warning px-1"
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
          {canUpdate && (
            <button
              type="button"
              aria-pressed={lineHeld}
              onClick={() => onSetHold(lineHeld)}
              className={`min-h-9 px-2.5 py-2 font-mono text-2xs uppercase tracking-wider border ${
                lineHeld
                  ? 'border-warning text-warning'
                  : 'border-grey-mid text-grey-light hover:text-white'
              }`}
            >
              {lineHeld ? 'UNHOLD' : 'HOLD'}
            </button>
          )}
          {status !== 'PENDING' && (
            <span className="font-mono text-2xs uppercase text-grey-light flex flex-wrap items-center gap-2">
              {byName && <span>BY {byName}</span>}
              {statusAt && <span>{timeHm(statusAt)}</span>}
              {!effectivelyHeld &&
                (status === 'COOKING' || status === 'READY') &&
                minutes !== null && (
                  <span className={late ? toneClass : undefined}>WAITING {minutes}M</span>
                )}
            </span>
          )}
        </div>
      )}
    </div>
  )
}

function CookTotalsPanel({
  totals,
  stationFiltered,
}: {
  totals: KvsCookTotals
  stationFiltered: boolean
}) {
  const parents = totals.rows.filter((row) => row.role === 'PARENT')
  const components = totals.rows.filter((row) => row.role === 'COMPONENT')
  const empty = totals.rows.length === 0 && totals.unmatched.length === 0
  return (
    <section className="border border-grey-mid p-3 space-y-2" aria-label="COOK TOTALS">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-mono text-xs uppercase tracking-wider text-white">COOK TOTALS</h2>
        <span className="font-mono text-2xs uppercase text-grey-light">
          OPEN + PAID IN WINDOW · SERVED EXCLUDED
          {totals.ticketCount > 0
            ? ` · ${totals.ticketCount} TICKET${totals.ticketCount === 1 ? '' : 'S'}`
            : ''}
          {stationFiltered ? ' · STATION FILTER APPLIED' : ''}
        </span>
      </div>
      {empty ? (
        <p className="font-mono text-2xs uppercase text-grey-light">
          NOTHING LEFT TO COOK IN THIS WINDOW.
        </p>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
          <CookTotalsSection title="DISHES" rows={parents} />
          <CookTotalsSection title="MODIFIERS / PORTIONS" rows={components} />
        </div>
      )}
      {totals.unmatched.length > 0 && (
        <UnmatchedModifiers modifiers={totals.unmatched} />
      )}
    </section>
  )
}

function CookTotalsSection({ title, rows }: { title: string; rows: KvsCookRow[] }) {
  return (
    <div className="space-y-1">
      <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">{title}</h3>
      {rows.length === 0 ? (
        <p className="font-mono text-2xs uppercase text-grey-light">—</p>
      ) : (
        <ul className="divide-y divide-grey-mid border border-grey-mid">
          {rows.map((row) => (
            <li key={row.key} className="px-2 py-1 flex items-baseline justify-between gap-2">
              <span className="font-mono text-xs uppercase text-white">
                {row.label} ×{fmtQty(row.quantity)}
              </span>
              <span className="font-mono text-2xs uppercase text-grey-light text-right">
                {row.role === 'COMPONENT' && row.parents.length > 0
                  ? `FOR ${row.parents.join(' · ')}`
                  : `${row.ticketCount} TICKET${row.ticketCount === 1 ? '' : 'S'}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function UnmatchedModifiers({ modifiers }: { modifiers: KvsUnmatchedModifier[] }) {
  return (
    <div className="border-t border-grey-mid pt-2 space-y-1">
      <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
        UNMATCHED MODIFIERS
      </h3>
      <div className="flex flex-wrap gap-1.5">
        {modifiers.map((mod) => (
          <span
            key={`${mod.ambiguous ? 'ambiguous' : 'unmatched'}:${mod.label}`}
            className="font-mono text-2xs uppercase text-grey-light border border-grey-mid px-1.5 py-0.5"
          >
            {mod.label} ×{fmtQty(mod.count)}
            {mod.ambiguous ? ' · AMBIGUOUS' : ''}
          </span>
        ))}
      </div>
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
