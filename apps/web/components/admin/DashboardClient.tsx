'use client'

// Customisable admin dashboard: each block is a widget on an editable block
// grid (#707). Widgets can only be moved, resized or hidden in CUSTOMIZE (edit)
// mode; desktop and mobile layouts are saved separately per staff member
// (`Staff.dashboardLayout` v2) via /api/admin/dashboard/layout.

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { Badge } from '@/components/ui/Badge'
import { Panel } from '@/components/ui/Panel'
import { formatDateTime, formatDate } from '@/lib/utils'
import { RoomClashesWidget } from '@/components/admin/RoomClashesWidget'
import type { RoomClashWidget } from '@/lib/room-clashes'
import { DataHealthWidget } from '@/components/admin/DataHealthWidget'
import { LiveDocketsWidget } from '@/components/admin/LiveDocketsWidget'
import { LiveStaffWidget } from '@/components/admin/LiveStaffWidget'
import { SwiftPosSalesWidget } from '@/components/admin/SwiftPosSalesWidget'
import { SalesPaceWidget } from '@/components/admin/SalesPaceWidget'
import { CoversWidget } from '@/components/admin/CoversWidget'
import {
  SwiftPosLocationFilter,
  type SwiftPosLocationOption,
} from '@/components/admin/SwiftPosLocationFilter'
import { appendLocationParams, describeLocationFilter } from '@/lib/swiftpos-location-filter'
import type { DataHealthView } from '@/lib/data-health'
import {
  parseCoversResponse,
  type CoversVsBookingsResult,
} from '@/lib/covers-vs-bookings'
import { parseLiveStaffResponse, type LiveStaffFeedResult } from '@/lib/live-staff'
import {
  parseSalesSummaryResponse,
  type SwiftPosSalesSummaryResult,
} from '@/lib/swiftpos-sales-summary'
import {
  DOCKETS_AUTH_PAUSED_MESSAGE,
  parseDocketsResponse,
  type DocketsFeedResult,
} from '@/lib/live-dockets'
import {
  DASHBOARD_WIDGETS,
  parseDashboardLayout,
  type DashboardLayout,
} from '@/lib/dashboard-widgets'
import {
  GRID_COLUMNS,
  GRID_DESKTOP_QUERY,
  layoutForView,
  mergeVisibleItems,
  moveItem,
  resizeItem,
  type DashboardBreakpoint,
  type GridItem,
} from '@/lib/dashboard-grid'
import { DashboardGrid } from '@/components/admin/DashboardGrid'
import { BACKUP_STALE_MS } from '@/lib/backup-schedule'
import {
  LOCAL_REFRESH_INTERVAL_MS,
  formatLastUpdated,
  formatRefreshFailed,
  swiftPosRefreshIntervalMs,
} from '@/lib/dashboard-refresh'
import {
  useDashboardRefresh,
  type DashboardSourceDef,
} from '@/lib/use-dashboard-refresh'
import type { DashboardStats } from '@hospo-ops/types'

interface MissedItem {
  taskId: string
  taskTitle: string
  departmentName: string | null
  departmentColour: string | null
  venueName: string
  date: string
}

interface OverdueData {
  days: number
  totalMissed: number
  items: MissedItem[]
}

interface WeatherVerdictDay {
  date: string
  verdict: string | null
  conditionLabel: string
  tempMaxC: number | null
  windSpeedMaxKph: number | null
  windDirection: string | null
}

interface WidgetExtra {
  date: string
  bookings: {
    count: number
    next: { id: string; startTime: string; partySize: number; contactName: string; status: string }[]
  }
  orders: {
    count: number
    total: number
    next: { id: string; orderNumber: string | null; serviceTime: string | null; totalAmount: number | null; opStatus: string; customerName: string | null }[]
  }
  events: { id: string; name: string; eventDate: string; guestCount: number; status: string }[]
  hsAlertsOpen: number
  clockedIn: number
  training: { summary: { green: number; yellow: number; red: number }; onShiftActionNeeded: number } | null
  parkingHealth: { ok: boolean; stale: boolean; message: string } | null
  swiftPosHealth: { ok: boolean; stale: boolean; message: string } | null
  /** Morning SwiftPOS sales pull state (#123); omitted when nothing is wrong. */
  swiftPosSalesHealth?: {
    tone: 'DANGER' | 'WARN'
    message: string
    tradingDay: string | null
    lastRunStatus: string | null
    lastRunAt: string | null
    lastError: string | null
  } | null
  backupHealth: {
    enabled: boolean
    lastRunAt: string | null
    lastStatus: string | null
    lastError: string | null
    stale: boolean
    daysSince: number | null
  } | null
  weather: {
    stale: boolean
    today: WeatherVerdictDay | null
    tomorrow: WeatherVerdictDay | null
  } | null
  tips: {
    label: string
    total: number
    planned: number
    approved: number
    issued: number
    fullyIssued: number
    percent: number
    stage: string
  } | null
  /** Present only for a viewer with team.licences.view (server-filtered). */
  licenceWarnings?: {
    expired: number
    expiring: number
    nearest: { staffName: string; typeName: string; expiresOn: string; daysLeft: number } | null
  } | null
  /** Present only for a viewer with team.licences.view (server-filtered). */
  managerChangeWarnings?: {
    outstandingChanges: number
    outstandingRecipients: number
    overdueChanges: number
    dlcOutstanding: number
    policeOutstanding: number
    nearestDeadline: string | null
  } | null
  /** New worker permission keys awaiting review (#450); present with team.staff.access. */
  workerPermissionReview?: {
    unreviewedKeys: string[]
    unreviewedCount: number
  } | null
  roomClashes: RoomClashWidget | null
  /** Cached SwiftPOS data-health view (#373); absent on aggregator failure. */
  dataHealth?: DataHealthView | null
  /** Shared dashboard SwiftPOS location filter options (#443). */
  swiftPosLocationOptions?: SwiftPosLocationOption[]
}

const SWIFTPOS_WIDGET_IDS = new Set(['LIVE_DOCKETS', 'DATA_HEALTH', 'COVERS'])
// Same cadence as the other live dashboard sources so the #374 coordinator's
// tick behaviour is unchanged. #312's per-venue `refreshSeconds` (5–60 s) is
// not wired into the coordinator yet — no second timer; the 4 s server cache
// still keeps rapid refreshes cheap.
const DOCKETS_SOURCE_INTERVAL_MS = LOCAL_REFRESH_INTERVAL_MS
const DOCKETS_PAUSED_RESULT: DocketsFeedResult = {
  status: 'ERROR',
  message: DOCKETS_AUTH_PAUSED_MESSAGE,
  authFailed: true,
  paused: true,
}
const DOCKETS_UNCONFIGURED_RESULT: DocketsFeedResult = {
  status: 'NOT_CONNECTED',
  message: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS',
}

interface DocketsConfigGate {
  settled: boolean
  /** Resolves `false` = no SwiftDOSNet URL; `null` = widgets payload failed. */
  promise: Promise<boolean | null>
  resolve: (value: boolean | null) => void
}

function createDocketsConfigGate(): DocketsConfigGate {
  let resolve!: (value: boolean | null) => void
  const promise = new Promise<boolean | null>((res) => {
    resolve = res
  })
  return { settled: false, promise, resolve }
}

interface LayoutHiddenGate {
  settled: boolean
  hidden: boolean
  promise: Promise<boolean>
  resolve: (hidden: boolean) => void
}

function createLayoutHiddenGate(): LayoutHiddenGate {
  let resolve!: (hidden: boolean) => void
  const promise = new Promise<boolean>((res) => {
    resolve = res
  })
  return { settled: false, hidden: false, promise, resolve }
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

async function fetchDocketsResult(
  url: string,
  signal: AbortSignal,
): Promise<DocketsFeedResult> {
  try {
    const res = await fetch(url, { signal })
    const body = await res.json().catch(() => null)
    const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 500
    return parseDocketsResponse(status, body)
  } catch (error) {
    if (isAbortError(error)) throw error
    return { status: 'ERROR', message: 'COULD NOT REACH THE SERVER', authFailed: false }
  }
}

async function fetchDashboardJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(url, { signal })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return (await res.json()) as T
}

async function fetchLiveStaffResult(
  url: string,
  signal: AbortSignal,
): Promise<LiveStaffFeedResult> {
  try {
    const res = await fetch(url, { signal })
    const body = await res.json().catch(() => null)
    const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 500
    return parseLiveStaffResponse(status, body)
  } catch (error) {
    if (isAbortError(error)) throw error
    return { status: 'ERROR', message: 'COULD NOT REACH THE SERVER' }
  }
}

async function fetchSalesSummaryResult(
  url: string,
  signal: AbortSignal,
): Promise<SwiftPosSalesSummaryResult> {
  try {
    const res = await fetch(url, { signal })
    const body = await res.json().catch(() => null)
    const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 500
    return parseSalesSummaryResponse(status, body)
  } catch (error) {
    if (isAbortError(error)) throw error
    return { status: 'ERROR', message: 'COULD NOT REACH THE SERVER' }
  }
}

async function fetchCoversResult(
  url: string,
  signal: AbortSignal,
): Promise<CoversVsBookingsResult> {
  try {
    const res = await fetch(url, { signal })
    const body = await res.json().catch(() => null)
    const status = typeof res.status === 'number' ? res.status : res.ok ? 200 : 500
    return parseCoversResponse(status, body)
  } catch (error) {
    if (isAbortError(error)) throw error
    return { status: 'ERROR', message: 'COULD NOT REACH THE SERVER' }
  }
}

// Registered once so the coordinator sees stable source definitions. The layout
// is one-shot (intervalMs: null): it loads once on mount and is never polled or
// included in a manual REFRESH.
const DASHBOARD_SOURCES = {
  dashboard: {
    intervalMs: LOCAL_REFRESH_INTERVAL_MS,
    load: (signal: AbortSignal) => fetchDashboardJson<DashboardStats>('/api/admin/dashboard', signal),
  },
  overdue: {
    intervalMs: LOCAL_REFRESH_INTERVAL_MS,
    load: (signal: AbortSignal) => fetchDashboardJson<OverdueData>('/api/admin/overdue?days=7', signal),
  },
  widgets: {
    intervalMs: LOCAL_REFRESH_INTERVAL_MS,
    load: (signal: AbortSignal) => fetchDashboardJson<WidgetExtra>('/api/admin/dashboard/widgets', signal),
  },
  layout: {
    intervalMs: null,
    load: async (signal: AbortSignal) =>
      parseDashboardLayout(await fetchDashboardJson<unknown>('/api/admin/dashboard/layout', signal)),
  },
}

const DEFAULT_DASHBOARD_LAYOUT = parseDashboardLayout(null)

const WIDGET_LABELS = new Map(DASHBOARD_WIDGETS.map((w) => [w.id, w.label]))

function widgetLabel(id: string): string {
  return WIDGET_LABELS.get(id) ?? id
}

// SSR/first paint defaults to desktop; jsdom has no matchMedia so existing
// tests keep the desktop layout.
function useDashboardBreakpoint(): DashboardBreakpoint {
  const [breakpoint, setBreakpoint] = useState<DashboardBreakpoint>('desktop')
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const query = window.matchMedia(GRID_DESKTOP_QUERY)
    const update = () => {
      setBreakpoint(query.matches ? 'desktop' : 'mobile')
    }
    update()
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', update)
      return () => query.removeEventListener('change', update)
    }
    if (typeof query.addListener === 'function') {
      query.addListener(update)
      return () => query.removeListener(update)
    }
    return undefined
  }, [])
  return breakpoint
}

function UnavailablePanel({ label }: { label: string }) {
  return (
    <Panel padding="lg" className="h-full">
      <span className="font-mono text-xs uppercase tracking-wider text-grey-light">{label}</span>
      <p className="font-mono text-xs text-warning mt-2 uppercase">DATA UNAVAILABLE — PRESS REFRESH TO RETRY.</p>
    </Panel>
  )
}

export function DashboardClient({
  role,
  unavailableWidgetIds = [],
}: {
  role: string
  /** Widgets this session must not see (computed server-side, route is authoritative). */
  unavailableWidgetIds?: string[]
}) {
  const breakpoint = useDashboardBreakpoint()
  const breakpointRef = useRef(breakpoint)
  breakpointRef.current = breakpoint
  // Shared dashboard SwiftPOS location selection (#443): the source closures
  // read the ref so changing the filter never restarts the coordinator effect;
  // a change updates the ref and calls refreshAll().
  const locationsRef = useRef<string[]>([])
  const locationsSyncedRef = useRef(false)
  // Per-instance auth-pause state for the dockets source. The source object is
  // stable for the mount so the #374 coordinator effect does not restart.
  const docketsAuthPaused = useRef(false)
  // Wait for the widgets payload to tell us whether SwiftPOS is configured so
  // an unconfigured venue never polls the dockets route (no 400 every minute).
  // The gate resolves once that payload settles; until then the dockets load is
  // non-blocking and cannot hold the dashboard's first paint.
  const docketsConfigGateRef = useRef<DocketsConfigGate | null>(null)
  if (docketsConfigGateRef.current === null) {
    docketsConfigGateRef.current = createDocketsConfigGate()
  }
  const docketsGate = docketsConfigGateRef.current
  const docketsDisabled = useRef(false)
  const docketsIntervalDef = useMemo(
    () => ({
      intervalMs: DOCKETS_SOURCE_INTERVAL_MS,
      blockInitialPaint: false as const,
      load: async (signal: AbortSignal, context: { force: boolean }): Promise<DocketsFeedResult> => {
        if (!docketsGate.settled) {
          const configured = await docketsGate.promise
          if (configured === false) return DOCKETS_UNCONFIGURED_RESULT
        }
        if (docketsDisabled.current) return DOCKETS_UNCONFIGURED_RESULT
        if (docketsAuthPaused.current && !context.force) return DOCKETS_PAUSED_RESULT
        if (context.force) docketsAuthPaused.current = false
        const result = await fetchDocketsResult(
          appendLocationParams(
            context.force
              ? '/api/admin/swiftpos/dockets?minutes=60&refresh=1'
              : '/api/admin/swiftpos/dockets?minutes=60',
            locationsRef.current,
          ),
          signal,
        )
        if (result.status === 'OK') docketsAuthPaused.current = false
        else if (result.status === 'ERROR' && result.authFailed) docketsAuthPaused.current = true
        return result
      },
    }),
    [docketsGate],
  )
  // SwiftPOS sales-by-location widget (#315): non-blocking like live staff so
  // a slow vendor cannot hold first paint. The cadence starts at the 5-minute
  // default and is updated in place from the payload's venue refreshMinutes;
  // the coordinator reads the source's intervalMs on every tick, so no effect
  // restart (and no full refetch) is needed.
  const salesUnavailableRef = useRef(unavailableWidgetIds.includes('SWIFTPOS_SALES'))
  salesUnavailableRef.current = unavailableWidgetIds.includes('SWIFTPOS_SALES')
  const salesHiddenRef = useRef(false)
  const salesLayoutGateRef = useRef<LayoutHiddenGate | null>(null)
  if (salesLayoutGateRef.current === null) {
    salesLayoutGateRef.current = createLayoutHiddenGate()
  }
  const salesLayoutGate = salesLayoutGateRef.current
  const salesSourceRef = useRef<DashboardSourceDef<SwiftPosSalesSummaryResult> | null>(null)
  if (salesSourceRef.current === null) {
    salesSourceRef.current = {
      intervalMs: swiftPosRefreshIntervalMs(),
      blockInitialPaint: false as const,
      load: async (signal: AbortSignal, context: { force: boolean }) => {
        if (salesUnavailableRef.current) return { status: 'NO_ACCESS' as const }
        if (!salesLayoutGate.settled) await salesLayoutGate.promise
        // Hidden in CUSTOMIZE → no vendor polling. A forced manual REFRESH or
        // un-hiding the widget resets/fetches it immediately.
        if (salesHiddenRef.current && !context.force) {
          return { status: 'NO_ACCESS' as const }
        }
        const result = await fetchSalesSummaryResult(
          appendLocationParams(
            context.force
              ? '/api/admin/swiftpos/sales/summary?refresh=1'
              : '/api/admin/swiftpos/sales/summary',
            locationsRef.current,
          ),
          signal,
        )
        if (result.status === 'ERROR') throw new Error(result.message)
        if (result.status === 'OK' || result.status === 'ALL_VENUES') {
          const source = salesSourceRef.current
          if (source) source.intervalMs = swiftPosRefreshIntervalMs(result.view.refreshMinutes)
        }
        return result
      },
    }
  }
  const salesSource = salesSourceRef.current as DashboardSourceDef<SwiftPosSalesSummaryResult>
  // SwiftPOS sales-vs-budget pace widget (#370): same coordinator pattern as
  // SWIFTPOS_SALES, fetching the summary route with `?pace=1` (hourly read +
  // today's budgeted REVENUE). Non-blocking; hidden → no vendor polling.
  const paceUnavailableRef = useRef(unavailableWidgetIds.includes('SALES_PACE'))
  paceUnavailableRef.current = unavailableWidgetIds.includes('SALES_PACE')
  const paceHiddenRef = useRef(false)
  const paceLayoutGateRef = useRef<LayoutHiddenGate | null>(null)
  if (paceLayoutGateRef.current === null) {
    paceLayoutGateRef.current = createLayoutHiddenGate()
  }
  const paceLayoutGate = paceLayoutGateRef.current
  const paceSourceRef = useRef<DashboardSourceDef<SwiftPosSalesSummaryResult> | null>(null)
  if (paceSourceRef.current === null) {
    paceSourceRef.current = {
      intervalMs: swiftPosRefreshIntervalMs(),
      blockInitialPaint: false as const,
      load: async (signal: AbortSignal, context: { force: boolean }) => {
        if (paceUnavailableRef.current) return { status: 'NO_ACCESS' as const }
        if (!paceLayoutGate.settled) await paceLayoutGate.promise
        // Hidden in CUSTOMIZE → never fetch the vendor route, even on a manual
        // REFRESH. Un-hiding resets this flag before refreshAll().
        if (paceHiddenRef.current) {
          return { status: 'NO_ACCESS' as const }
        }
        const result = await fetchSalesSummaryResult(
          appendLocationParams(
            context.force
              ? '/api/admin/swiftpos/sales/summary?pace=1&refresh=1'
              : '/api/admin/swiftpos/sales/summary?pace=1',
            locationsRef.current,
          ),
          signal,
        )
        if (result.status === 'ERROR') throw new Error(result.message)
        if (result.status === 'OK' || result.status === 'ALL_VENUES') {
          const source = paceSourceRef.current
          if (source) source.intervalMs = swiftPosRefreshIntervalMs(result.view.refreshMinutes)
        }
        return result
      },
    }
  }
  const paceSource = paceSourceRef.current as DashboardSourceDef<SwiftPosSalesSummaryResult>
  // Dashboard COVERS vs BOOKINGS widget (#371): same coordinator pattern as
  // SALES_PACE. Non-blocking; hidden → no vendor polling; manual REFRESH sends
  // `?refresh=1`; the cadence follows the venue refreshMinutes from the view.
  const coversUnavailableRef = useRef(unavailableWidgetIds.includes('COVERS'))
  coversUnavailableRef.current = unavailableWidgetIds.includes('COVERS')
  const coversHiddenRef = useRef(false)
  const coversLayoutGateRef = useRef<LayoutHiddenGate | null>(null)
  if (coversLayoutGateRef.current === null) {
    coversLayoutGateRef.current = createLayoutHiddenGate()
  }
  const coversLayoutGate = coversLayoutGateRef.current
  const coversSourceRef = useRef<DashboardSourceDef<CoversVsBookingsResult> | null>(null)
  if (coversSourceRef.current === null) {
    coversSourceRef.current = {
      intervalMs: swiftPosRefreshIntervalMs(),
      blockInitialPaint: false as const,
      load: async (signal: AbortSignal, context: { force: boolean }) => {
        if (coversUnavailableRef.current) return { status: 'NO_ACCESS' as const }
        // Mirror the dockets config gate: an unconfigured venue never polls the
        // covers route (no 400 every cadence). The gate resolves once the
        // widgets payload settles; a widgets failure allows one normal fetch.
        if (!docketsGate.settled) {
          const configured = await docketsGate.promise
          if (configured === false) {
            return {
              status: 'NOT_CONFIGURED' as const,
              message: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
            }
          }
        }
        if (docketsDisabled.current) {
          return {
            status: 'NOT_CONFIGURED' as const,
            message: 'SWIFT POS NOT CONNECTED — SET THE SWIFTDOSNET URL IN SETTINGS → SWIFT POS',
          }
        }
        if (!coversLayoutGate.settled) await coversLayoutGate.promise
        // Hidden in CUSTOMIZE → never fetch the vendor route, even on a manual
        // REFRESH. Un-hiding resets this flag before refreshAll().
        if (coversHiddenRef.current) {
          return { status: 'NO_ACCESS' as const }
        }
        const result = await fetchCoversResult(
          appendLocationParams(
            context.force ? '/api/admin/dashboard/covers?refresh=1' : '/api/admin/dashboard/covers',
            locationsRef.current,
          ),
          signal,
        )
        if (result.status === 'ERROR') throw new Error(result.message)
        if (result.status === 'OK' || result.status === 'ALL_VENUES') {
          const source = coversSourceRef.current
          if (source) source.intervalMs = swiftPosRefreshIntervalMs(result.view.refreshMinutes)
        }
        return result
      },
    }
  }
  const coversSource = coversSourceRef.current as DashboardSourceDef<CoversVsBookingsResult>
  // Live staff-on-floor widget (#369): local DB + short-cached POS read on the
  // coordinator's 60 s cadence; non-blocking so a slow vendor cannot hold the
  // first paint. Manual REFRESH passes `?refresh=1` to bypass the POS cache.
  const liveStaffSourceRef = useRef<DashboardSourceDef<LiveStaffFeedResult> | null>(null)
  if (liveStaffSourceRef.current === null) {
    liveStaffSourceRef.current = {
      intervalMs: LOCAL_REFRESH_INTERVAL_MS,
      blockInitialPaint: false as const,
      load: (signal: AbortSignal, context: { force: boolean }) =>
        fetchLiveStaffResult(
          appendLocationParams(
            context.force
              ? '/api/admin/dashboard/live-staff?refresh=1'
              : '/api/admin/dashboard/live-staff',
            locationsRef.current,
          ),
          signal,
        ),
    }
  }
  const liveStaffSource = liveStaffSourceRef.current as DashboardSourceDef<LiveStaffFeedResult>
  const sourcesDef = useMemo(
    () => ({
      ...DASHBOARD_SOURCES,
      liveStaff: liveStaffSource,
      dockets: docketsIntervalDef,
      swiftPosSales: salesSource,
      salesPace: paceSource,
      covers: coversSource,
    }),
    [docketsIntervalDef, liveStaffSource, salesSource, paceSource, coversSource],
  )
  const { sources, lastUpdatedAt, hasError, initializing, refreshAll } = useDashboardRefresh(sourcesDef)
  const stats = sources.dashboard.data
  const overdue = sources.overdue.data
  const extra = sources.widgets.data
  const widgetsError = sources.widgets.error
  const salesSnapshot = sources.swiftPosSales
  const paceSnapshot = sources.salesPace
  const coversSnapshot = sources.covers

  useEffect(() => {
    docketsDisabled.current = extra?.swiftPosHealth === null
    if (!docketsGate.settled) {
      if (widgetsError !== null) {
        // Widgets failed: we cannot tell configured vs not, so allow one
        // normal fetch (subsequent polls still honour `swiftPosHealth === null`).
        docketsGate.settled = true
        docketsGate.resolve(null)
      } else if (extra !== null) {
        const configured = extra.swiftPosHealth !== null
        docketsGate.settled = true
        docketsGate.resolve(configured)
      }
    }
  }, [docketsGate, extra, widgetsError])

  const [layoutOverride, setLayoutOverride] = useState<DashboardLayout | null>(null)
  const layout = layoutOverride ?? sources.layout.data ?? DEFAULT_DASHBOARD_LAYOUT
  const activeView = layout[breakpoint]
  salesHiddenRef.current = activeView.hidden.includes('SWIFTPOS_SALES')
  paceHiddenRef.current = activeView.hidden.includes('SALES_PACE')
  coversHiddenRef.current = activeView.hidden.includes('COVERS')
  const selectedLocations = layout.settings.swiftposLocations.locations
  const swiftPosLocationOptions = extra?.swiftPosLocationOptions ?? []
  const locationLabel =
    selectedLocations.length > 0
      ? describeLocationFilter(selectedLocations, swiftPosLocationOptions)
      : null
  // Sync the saved location selection into the source ref once the one-shot
  // layout settles; a saved non-empty filter refetches the live sources so
  // they re-run with the selection.
  useEffect(() => {
    if (locationsSyncedRef.current) return
    if (sources.layout.data !== null) {
      locationsSyncedRef.current = true
      const saved = sources.layout.data.settings.swiftposLocations.locations
      locationsRef.current = saved
      if (saved.length > 0) refreshAll()
    } else if (sources.layout.error !== null) {
      locationsSyncedRef.current = true
    }
  }, [sources.layout.data, sources.layout.error, refreshAll])
  // Resolve the layout gates once the one-shot layout source settles so the
  // sales sources can skip the vendor route when the widget is hidden.
  useEffect(() => {
    if (salesLayoutGate.settled) return
    if (sources.layout.data !== null) {
      const hidden = sources.layout.data[breakpointRef.current].hidden.includes('SWIFTPOS_SALES')
      salesLayoutGate.settled = true
      salesLayoutGate.hidden = hidden
      salesHiddenRef.current = hidden
      salesLayoutGate.resolve(hidden)
    } else if (sources.layout.error !== null) {
      salesLayoutGate.settled = true
      salesLayoutGate.hidden = false
      salesLayoutGate.resolve(false)
    }
  }, [salesLayoutGate, sources.layout.data, sources.layout.error])
  useEffect(() => {
    if (paceLayoutGate.settled) return
    if (sources.layout.data !== null) {
      const hidden = sources.layout.data[breakpointRef.current].hidden.includes('SALES_PACE')
      paceLayoutGate.settled = true
      paceLayoutGate.hidden = hidden
      paceHiddenRef.current = hidden
      paceLayoutGate.resolve(hidden)
    } else if (sources.layout.error !== null) {
      paceLayoutGate.settled = true
      paceLayoutGate.hidden = false
      paceLayoutGate.resolve(false)
    }
  }, [paceLayoutGate, sources.layout.data, sources.layout.error])
  useEffect(() => {
    if (coversLayoutGate.settled) return
    if (sources.layout.data !== null) {
      const hidden = sources.layout.data[breakpointRef.current].hidden.includes('COVERS')
      coversLayoutGate.settled = true
      coversLayoutGate.hidden = hidden
      coversHiddenRef.current = hidden
      coversLayoutGate.resolve(hidden)
    } else if (sources.layout.error !== null) {
      coversLayoutGate.settled = true
      coversLayoutGate.hidden = false
      coversLayoutGate.resolve(false)
    }
  }, [coversLayoutGate, sources.layout.data, sources.layout.error])
  // Switching between desktop and mobile can reveal a SwiftPOS widget that
  // was hidden in the other view: refetch any source that just became visible.
  const lastActiveHiddenRef = useRef<{
    breakpoint: DashboardBreakpoint
    sales: boolean
    pace: boolean
    covers: boolean
  } | null>(null)
  useEffect(() => {
    const current = {
      breakpoint,
      sales: layout[breakpoint].hidden.includes('SWIFTPOS_SALES'),
      pace: layout[breakpoint].hidden.includes('SALES_PACE'),
      covers: layout[breakpoint].hidden.includes('COVERS'),
    }
    const prev = lastActiveHiddenRef.current
    lastActiveHiddenRef.current = current
    if (!prev || prev.breakpoint === breakpoint) return
    const becameVisible =
      (prev.sales && !current.sales) ||
      (prev.pace && !current.pace) ||
      (prev.covers && !current.covers)
    if (becameVisible) refreshAll()
  }, [breakpoint, layout, refreshAll])
  const [customizing, setCustomizing] = useState(false)
  const swiftPosUnconfigured = extra?.swiftPosHealth === null

  async function saveLayout(next: DashboardLayout) {
    setLayoutOverride(next)
    await fetch('/api/admin/dashboard/layout', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(next),
    }).catch(() => { /* layout change is best-effort */ })
  }

  function toggleHidden(id: string) {
    const view = layout[breakpoint]
    const wasHidden = view.hidden.includes(id)
    const hidden = wasHidden
      ? view.hidden.filter((h) => h !== id)
      : [...view.hidden, id]
    saveLayout({ ...layout, [breakpoint]: { ...view, hidden } })
    if ((id === 'SWIFTPOS_SALES' || id === 'SALES_PACE' || id === 'COVERS') && wasHidden) {
      if (id === 'SALES_PACE') paceHiddenRef.current = false
      if (id === 'COVERS') coversHiddenRef.current = false
      // Fetch immediately rather than waiting for the venue refresh cadence.
      refreshAll()
    }
  }

  function resetLayout() {
    const hadHidden =
      layout.desktop.hidden.length > 0 || layout.mobile.hidden.length > 0
    const hadLocations = layout.settings.swiftposLocations.locations.length > 0
    const hidSales =
      layout.desktop.hidden.includes('SWIFTPOS_SALES') ||
      layout.mobile.hidden.includes('SWIFTPOS_SALES')
    const hidPace =
      layout.desktop.hidden.includes('SALES_PACE') ||
      layout.mobile.hidden.includes('SALES_PACE')
    const hidCovers =
      layout.desktop.hidden.includes('COVERS') ||
      layout.mobile.hidden.includes('COVERS')
    if (hidSales) salesHiddenRef.current = false
    if (hidPace) paceHiddenRef.current = false
    if (hidCovers) coversHiddenRef.current = false
    locationsRef.current = []
    saveLayout(parseDashboardLayout(null))
    // Restoring a previously hidden source or clear-filter should fetch it
    // immediately instead of leaving its stale snapshot on screen until the
    // next tick.
    if (hadHidden || hadLocations) refreshAll()
  }

  function changeLocations(locations: string[]) {
    locationsRef.current = locations
    saveLayout({
      ...layout,
      settings: {
        ...layout.settings,
        swiftposLocations: { locations },
      },
    })
    // Re-run every live SwiftPOS source with the new selection immediately.
    refreshAll()
  }

  function excludedWidgetIds(): Set<string> {
    const excluded = new Set<string>(unavailableWidgetIds)
    for (const id of layout[breakpoint].hidden) excluded.add(id)
    if (swiftPosUnconfigured) {
      for (const id of SWIFTPOS_WIDGET_IDS) excluded.add(id)
    }
    return excluded
  }

  function visibleGridItems(): GridItem[] {
    return layoutForView(
      layout[breakpoint],
      excludedWidgetIds(),
      GRID_COLUMNS[breakpoint],
    )
  }

  function updateVisibleGridItems(nextVisible: GridItem[]) {
    const view = layout[breakpoint]
    saveLayout({
      ...layout,
      [breakpoint]: {
        ...view,
        items: mergeVisibleItems(view.items, nextVisible),
      },
    })
  }

  function handleMoveWidget(id: string, x: number, y: number) {
    const cols = GRID_COLUMNS[breakpoint]
    updateVisibleGridItems(moveItem(visibleGridItems(), id, x, y, cols))
  }

  function handleResizeWidget(id: string, w: number, h: number) {
    const cols = GRID_COLUMNS[breakpoint]
    updateVisibleGridItems(resizeItem(visibleGridItems(), id, w, h, cols))
  }

  if (initializing) {
    return (
      <div className="p-6">
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest loading-cursor">LOADING</h1>
      </div>
    )
  }

  const overallPercent = stats?.completionPercent ?? 0
  const unavailableWidgets = new Set(unavailableWidgetIds)
  const gridItems = layoutForView(activeView, excludedWidgetIds(), GRID_COLUMNS[breakpoint])

  const widgetBody = (id: string) => {
    switch (id) {
      case 'SUMMARY': {
        if (!stats) return <UnavailablePanel label="TASKS SUMMARY" />
        return (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Panel padding="lg">
              <div className="label mb-1">TOTAL TASKS</div>
              <div className="font-mono text-3xl font-bold text-white">{stats.totalTasksToday}</div>
            </Panel>
            <Panel padding="lg">
              <div className="label mb-1">COMPLETED</div>
              <div className="font-mono text-3xl font-bold text-success">{stats.completedTasksToday}</div>
            </Panel>
            <Panel padding="lg">
              <div className="label mb-1">PENDING</div>
              <div className="font-mono text-3xl font-bold text-warning">{stats.overdueCount}</div>
            </Panel>
            <Panel padding="lg">
              <div className="label mb-1">COMPLETION</div>
              <div
                className={`font-mono text-3xl font-bold ${overallPercent >= 75 ? 'text-success' : overallPercent >= 40 ? 'text-warning' : 'text-danger'}`}
              >
                {overallPercent}%
              </div>
            </Panel>
          </div>
        )
      }

      case 'ATTENTION': {
        if (!stats || !overdue || !extra) return <UnavailablePanel label="ATTENTION NEEDED" />
        const missed = overdue.totalMissed
        const pending = stats.overdueCount
        const parkingWarning =
          extra?.parkingHealth && !extra.parkingHealth.ok ? extra.parkingHealth : null
        // Failing OR stale (>36h) — the server state already folds staleness
        // into `ok: false`, so this never warns on a never-configured venue.
        const swiftPosWarning =
          extra?.swiftPosHealth && !extra.swiftPosHealth.ok ? extra.swiftPosHealth : null
        // Morning SwiftPOS sales pull (#123): red for FAILED, amber for
        // PARTIAL/TRUNCATED or a missing day once the venue has run history.
        // Suppressed while the SWIFT POS LINK warning already explains it.
        const swiftPosSalesWarning =
          !swiftPosWarning && extra?.swiftPosSalesHealth ? extra.swiftPosSalesHealth : null
        // Scheduled backups (#296 Phase 2): only present for ADMIN sessions.
        // A failure is red only while the schedule is enabled or the last run
        // is recent — a stale failure on a disabled schedule must not stick
        // red forever. An enabled schedule with no run in >36h (or a RUNNING
        // row older than the reclaim window) is amber.
        const lastRunMs = extra?.backupHealth?.lastRunAt
          ? new Date(extra.backupHealth.lastRunAt).getTime()
          : null
        const failureRecent =
          lastRunMs !== null && Number.isFinite(lastRunMs) && Date.now() - lastRunMs < BACKUP_STALE_MS
        const backupFailure =
          extra?.backupHealth &&
          extra.backupHealth.lastStatus === 'FAILED' &&
          (extra.backupHealth.enabled || failureRecent)
            ? extra.backupHealth
            : null
        const backupWarning =
          extra?.backupHealth && extra.backupHealth.enabled && extra.backupHealth.stale && !backupFailure
            ? extra.backupHealth
            : null
        // Deck verdicts (#234): a BAD day is attention-worthy; a GOOD day is
        // shown quietly in the all-clear panel. No verdict = nothing to say.
        const weatherDays: Array<{ label: string; day: WeatherVerdictDay }> = []
        if (extra?.weather?.today?.verdict) weatherDays.push({ label: 'TODAY', day: extra.weather.today })
        if (extra?.weather?.tomorrow?.verdict) weatherDays.push({ label: 'TOMORROW', day: extra.weather.tomorrow })
        const weatherBad = weatherDays.filter((w) => w.day.verdict === 'BAD')
        const weatherGood = weatherDays.filter((w) => w.day.verdict === 'GOOD')
        const roomClashCount = extra?.roomClashes?.count ?? 0
        // Staff licence expiries (#341): the field only arrives when the viewer
        // holds team.licences.view, so its absence is not "all clear", it is
        // "not permitted to know". An expired licence is red; expiring is amber.
        const licenceWarnings = extra?.licenceWarnings ?? null
        const licenceExpired = licenceWarnings?.expired ?? 0
        const licenceExpiring = licenceWarnings?.expiring ?? 0
        const licenceTotal = licenceExpired + licenceExpiring
        // Duty manager change notices (#418): outstanding DLC/police
        // notifications and overdue 2-working-day deadlines. Like licence
        // warnings, absence means "no grant", not "all clear".
        const managerChangeWarnings = extra?.managerChangeWarnings ?? null
        const managerChangesOutstanding = managerChangeWarnings?.outstandingChanges ?? 0
        const managerChangesOverdue = managerChangeWarnings?.overdueChanges ?? 0
        // New worker permission keys awaiting review (#450). Absent = no grant.
        const workerPermissionReview = extra?.workerPermissionReview ?? null
        const unreviewedWorkerKeys =
          workerPermissionReview?.unreviewedKeys?.length ?? workerPermissionReview?.unreviewedCount ?? 0
        if (
          missed === 0 &&
          pending === 0 &&
          !parkingWarning &&
          !swiftPosWarning &&
          !swiftPosSalesWarning &&
          !backupFailure &&
          !backupWarning &&
          roomClashCount === 0 &&
          licenceTotal === 0 &&
          managerChangesOutstanding === 0 &&
          unreviewedWorkerKeys === 0 &&
          weatherBad.length === 0
        ) {
          return (
            <Panel padding="lg" className="status-bar-success h-full">
              <p className="font-mono text-sm text-success uppercase tracking-wider">ALL CLEAR — EVERYTHING ON TRACK</p>
              <p className="font-mono text-xs text-grey-light mt-1">
                NO MISSED TASKS IN THE LAST {overdue.days} DAYS AND NOTHING OUTSTANDING TODAY.
              </p>
              {weatherGood.map((w) => (
                <p key={w.label} className="font-mono text-xs text-success mt-1">
                  DECK {w.label} GOOD — {w.day.conditionLabel}
                  {w.day.windSpeedMaxKph !== null ? ` · ${w.day.windDirection ?? ''} ${w.day.windSpeedMaxKph} KM/H` : ''}
                </p>
              ))}
            </Panel>
          )
        }
        const danger = missed > 0 || Boolean(parkingWarning) || Boolean(swiftPosWarning) || swiftPosSalesWarning?.tone === 'DANGER' || Boolean(backupFailure) || roomClashCount > 0 || licenceExpired > 0 || managerChangesOverdue > 0 || weatherBad.length > 0
        return (
          <Panel padding="lg" className={`${danger ? 'status-bar-danger' : 'status-bar-warning'} h-full`}>
            <p className={`font-mono text-sm uppercase tracking-wider ${danger ? 'text-danger' : 'text-warning'}`}>
              ATTENTION NEEDED
            </p>
            <p className="font-mono text-xs text-white mt-1">
              {missed > 0 && <span className="text-danger">{missed} MISSED IN LAST {overdue.days} DAYS</span>}
              {missed > 0 && pending > 0 && <span className="text-grey-light"> · </span>}
              {pending > 0 && <span className="text-warning">{pending} STILL PENDING TODAY</span>}
            </p>
            {weatherDays.map((w) => (
              <p
                key={w.label}
                className={`font-mono text-xs mt-1 ${w.day.verdict === 'BAD' ? 'text-danger' : 'text-success'}`}
              >
                DECK {w.label} {w.day.verdict} — {w.day.conditionLabel}
                {w.day.tempMaxC !== null ? ` · ${w.day.tempMaxC}°C` : ''}
                {w.day.windSpeedMaxKph !== null ? ` · ${w.day.windDirection ?? ''} ${w.day.windSpeedMaxKph} KM/H` : ''}
              </p>
            ))}
            {parkingWarning && (
              <p className="font-mono text-xs text-danger mt-1">
                PARKING SYNC FAILED — {parkingWarning.message}
              </p>
            )}
            {swiftPosWarning && (
              <p className="font-mono text-xs text-danger mt-1">
                SWIFT POS LINK — {swiftPosWarning.message}
              </p>
            )}
            {swiftPosSalesWarning && (
              <p
                className={`font-mono text-xs mt-1 ${
                  swiftPosSalesWarning.tone === 'DANGER' ? 'text-danger' : 'text-warning'
                }`}
              >
                SWIFT POS SALES — {swiftPosSalesWarning.message}
              </p>
            )}
            {backupFailure && (
              <p className="font-mono text-xs text-danger mt-1">
                BACKUP FAILED — {backupFailure.lastError ?? 'CHECK SETTINGS'}
              </p>
            )}
            {backupWarning && (
              <p className="font-mono text-xs text-warning mt-1">
                {backupWarning.lastStatus === 'RUNNING'
                  ? 'BACKUP DID NOT FINISH — CHECK SETTINGS'
                  : backupWarning.daysSince === null
                    ? 'NO BACKUP HAS RUN YET'
                    : `LAST BACKUP ${backupWarning.daysSince} DAY${backupWarning.daysSince === 1 ? '' : 'S'} AGO`}
              </p>
            )}
            {roomClashCount > 0 && (
              <p className="font-mono text-xs text-danger mt-1">
                {roomClashCount} ROOM CLASH{roomClashCount === 1 ? '' : 'ES'} — IVVY VS LOCAL
              </p>
            )}
            {licenceTotal > 0 && (
              <p className={`font-mono text-xs mt-1 ${licenceExpired > 0 ? 'text-danger' : 'text-warning'}`}>
                {licenceExpired > 0 && `${licenceExpired} LICENCE${licenceExpired === 1 ? '' : 'S'} EXPIRED`}
                {licenceExpired > 0 && licenceExpiring > 0 && ' · '}
                {licenceExpiring > 0 && (
                  <>
                    {licenceExpiring} EXPIR{licenceExpiring === 1 ? 'ES' : 'E'}
                    {licenceWarnings?.nearest
                      ? licenceWarnings.nearest.daysLeft <= 0
                        ? ' TODAY'
                        : ` IN ${licenceWarnings.nearest.daysLeft} DAY${licenceWarnings.nearest.daysLeft === 1 ? '' : 'S'}`
                      : ''}
                  </>
                )}
                {' — OPEN TEAM → LICENCES'}
              </p>
            )}
            {managerChangesOutstanding > 0 && (
              <p
                className={`font-mono text-xs mt-1 ${
                  managerChangesOverdue > 0 ? 'text-danger' : 'text-warning'
                }`}
              >
                {managerChangesOutstanding} DUTY MANAGER CHANGE
                {managerChangesOutstanding === 1 ? '' : 'S'} NOT YET NOTIFIED
                {managerChangesOverdue > 0 && ` · ${managerChangesOverdue} OVERDUE`}
                {' — OPEN TEAM → LICENCES'}
              </p>
            )}
            {unreviewedWorkerKeys > 0 && (
              <p className="font-mono text-xs text-warning mt-1">
                {unreviewedWorkerKeys} NEW WORKER PERMISSION
                {unreviewedWorkerKeys === 1 ? '' : 'S'} — REVIEW IN TEAM → STAFF
              </p>
            )}
          </Panel>
        )
      }

      case 'ROOM_CLASHES': {
        if (!extra) return <UnavailablePanel label="ROOM CLASHES" />
        return <RoomClashesWidget data={extra.roomClashes ?? null} />
      }

      case 'DATA_HEALTH': {
        if (!extra || extra.dataHealth === undefined) {
          return <UnavailablePanel label="SWIFTPOS DATA HEALTH" />
        }
        return (
          <DataHealthWidget
            data={extra.dataHealth}
            locationFilterActive={selectedLocations.length > 0}
          />
        )
      }

      case 'LIVE_DOCKETS': {
        return (
          <LiveDocketsWidget
            result={sources.dockets.data}
            onRefresh={refreshAll}
            locationFilterActive={selectedLocations.length > 0}
          />
        )
      }

      case 'PROGRESS': {
        if (!stats) return <UnavailablePanel label="OVERALL PROGRESS" />
        return (
          <Panel padding="lg" className="h-full">
            <div className="flex items-center justify-between mb-2">
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">OVERALL PROGRESS</span>
              <span className="font-mono text-xs text-white">{stats.completedTasksToday} / {stats.totalTasksToday}</span>
            </div>
            <ProgressBar value={stats.completedTasksToday} max={stats.totalTasksToday} />
          </Panel>
        )
      }

      case 'BOOKINGS': {
        if (!extra) return <UnavailablePanel label="TODAY'S BOOKINGS" />
        return (
          <Link href="/admin/ops?tab=bookings" className="block h-full">
            <Panel padding="lg" className="h-full hover:border-white transition-colors">
              <div className="flex items-center justify-between mb-2">
                <span className="font-mono text-xs uppercase tracking-wider text-grey-light">TODAY&apos;S BOOKINGS</span>
                <span className="font-mono text-lg text-white font-bold">{extra.bookings.count}</span>
              </div>
              {extra.bookings.next.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NOTHING BOOKED TODAY.</p>
              ) : (
                <div className="space-y-1">
                  {extra.bookings.next.map((b) => (
                    <div key={b.id} className="flex items-center justify-between font-mono text-xs">
                      <span className="text-grey-light">{b.startTime} · {b.contactName}</span>
                      <span className="text-white">{b.partySize} PAX</span>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </Link>
        )
      }

      case 'ORDERS': {
        if (!extra) return <UnavailablePanel label="TODAY'S ORDERS" />
        return (
          <Link href="/admin/orders" className="block h-full">
            <Panel padding="lg" className="h-full hover:border-white transition-colors">
              <div className="flex items-center justify-between mb-2">
                <span className="font-mono text-xs uppercase tracking-wider text-grey-light">TODAY&apos;S ORDERS</span>
                <span className="font-mono text-lg text-white font-bold">{extra.orders.count}</span>
              </div>
              {extra.orders.next.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NO ORDERS FOR TODAY.</p>
              ) : (
                <div className="space-y-1">
                  {extra.orders.next.map((o) => (
                    <div key={o.id} className="flex items-center justify-between font-mono text-xs">
                      <span className="text-grey-light">{o.serviceTime ?? '—'} · {o.customerName ?? o.orderNumber ?? 'ORDER'}</span>
                      <span className="text-white">{o.totalAmount != null ? `$${o.totalAmount.toFixed(2)}` : o.opStatus}</span>
                    </div>
                  ))}
                </div>
              )}
              {extra.orders.total > 0 && (
                <p className="mt-2 font-mono text-xs text-gold">${extra.orders.total.toFixed(2)} TOTAL</p>
              )}
            </Panel>
          </Link>
        )
      }

      case 'SWIFTPOS_SALES': {
        return (
          <SwiftPosSalesWidget
            result={salesSnapshot.data}
            error={salesSnapshot.error}
            lastUpdatedAt={salesSnapshot.lastUpdatedAt}
            selectedLocations={selectedLocations}
            locationLabel={locationLabel}
          />
        )
      }

      case 'SALES_PACE': {
        return (
          <SalesPaceWidget
            result={paceSnapshot.data}
            error={paceSnapshot.error}
            lastUpdatedAt={paceSnapshot.lastUpdatedAt}
            locationLabel={locationLabel}
          />
        )
      }

      case 'COVERS': {
        return (
          <CoversWidget
            result={coversSnapshot.data}
            error={coversSnapshot.error}
            lastUpdatedAt={coversSnapshot.lastUpdatedAt}
            locationLabel={locationLabel}
          />
        )
      }

      case 'EVENTS': {
        if (!extra) return <UnavailablePanel label="UPCOMING EVENTS" />
        return (
          <Link href="/admin/events" className="block h-full">
            <Panel padding="lg" className="h-full hover:border-white transition-colors">
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">UPCOMING EVENTS</span>
              {extra.events.length === 0 ? (
                <p className="font-mono text-xs text-grey-light mt-2">NO UPCOMING EVENTS.</p>
              ) : (
                <div className="space-y-1 mt-2">
                  {extra.events.map((e) => (
                    <div key={e.id} className="flex items-center justify-between font-mono text-xs">
                      <span className="text-white truncate">{e.name}</span>
                      <span className="text-grey-light shrink-0 ml-2">{e.eventDate} · {e.guestCount} PAX</span>
                    </div>
                  ))}
                </div>
              )}
            </Panel>
          </Link>
        )
      }

      case 'TRAINING': {
        if (!extra) return <UnavailablePanel label="TRAINING STATUS" />
        return (
          <Link href="/admin/training?tab=status" className="block h-full">
            <Panel padding="lg" className="h-full hover:border-white transition-colors">
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">TRAINING STATUS</span>
              {!extra.training ? (
                <p className="font-mono text-xs text-grey-light mt-2">NOT AVAILABLE.</p>
              ) : (
                <>
                  <div className="flex gap-2 mt-2 flex-wrap">
                    <span className="font-mono text-xs uppercase border border-success px-1.5 py-0.5 text-success">{extra.training.summary.green} ON TRACK</span>
                    <span className="font-mono text-xs uppercase border border-warning px-1.5 py-0.5 text-warning">{extra.training.summary.yellow} TO WORK ON</span>
                    <span className="font-mono text-xs uppercase border border-danger px-1.5 py-0.5 text-danger">{extra.training.summary.red} ACTION</span>
                  </div>
                  <p className="font-mono text-xs text-grey-light mt-2">
                    {extra.training.onShiftActionNeeded > 0
                      ? `${extra.training.onShiftActionNeeded} ON SHIFT TODAY NEED FOLLOW-UP.`
                      : 'NOBODY ON SHIFT TODAY NEEDS FOLLOW-UP.'}
                  </p>
                </>
              )}
            </Panel>
          </Link>
        )
      }

      case 'TIPS': {
        if (!extra) return <UnavailablePanel label="TIPS — STATUS" />
        return (
          <Link href="/admin/tips" className="block h-full">
            <Panel padding="lg" className="h-full hover:border-white transition-colors">
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">TIPS — STATUS</span>
              {!extra.tips ? (
                <p className="font-mono text-xs text-grey-light mt-2">NO TIP PERIOD OR NO ACCESS.</p>
              ) : (
                <>
                  <div className="flex items-center justify-between mt-2">
                    <span className="font-mono text-xs text-grey-light truncate">{extra.tips.label}</span>
                    <span className="font-mono text-lg font-bold text-white">
                      {extra.tips.issued}/{extra.tips.total}
                    </span>
                  </div>
                  <div className="mt-2">
                    <ProgressBar value={extra.tips.issued} max={Math.max(1, extra.tips.total)} showLabel />
                  </div>
                  <p className="font-mono text-xs text-grey-light mt-2">
                    {extra.tips.planned} PLANNED · {extra.tips.approved} APPROVED · {extra.tips.issued} ISSUED
                  </p>
                </>
              )}
            </Panel>
          </Link>
        )
      }

      case 'STOCK': {
        if (!stats) return <UnavailablePanel label="PAR / STOCK ALERTS" />
        return (
          <Panel padding="lg" className={`h-full ${stats.parAlerts && stats.parAlerts.length > 0 ? 'border-danger/50' : ''}`}>
            <div className="flex items-center justify-between mb-2">
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">PAR / STOCK ALERTS</span>
              {stats.parAlerts && stats.parAlerts.length > 0 && (
                <span className="font-mono text-xs text-danger">{stats.parAlerts.length} BELOW PAR</span>
              )}
            </div>
            {!stats.parAlerts || stats.parAlerts.length === 0 ? (
              <p className="font-mono text-xs text-success">ALL STOCK AT OR ABOVE PAR.</p>
            ) : (
              <div className="space-y-1 max-h-32 overflow-y-auto">
                {stats.parAlerts.slice(0, 10).map((a, i) => (
                  <div key={i} className="flex items-center justify-between font-mono text-xs text-grey-light">
                    <span>{a.itemName} <span className="text-grey-mid">({a.categoryName})</span></span>
                    <span className="text-danger">{a.currentQty} / {a.parLevel}</span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        )
      }

      case 'FOOD_SAFETY': {
        if (!extra) return <UnavailablePanel label="FOOD SAFETY ALERTS" />
        return (
          <Link href="/admin/compliance?tab=alerts" className="block h-full">
            <Panel padding="lg" className={`h-full hover:border-white transition-colors ${extra.hsAlertsOpen > 0 ? 'border-danger/50' : ''}`}>
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">FOOD SAFETY ALERTS</span>
              <div className={`font-mono text-3xl font-bold mt-2 ${extra.hsAlertsOpen > 0 ? 'text-danger' : 'text-success'}`}>
                {extra.hsAlertsOpen}
              </div>
              <p className="font-mono text-xs text-grey-light mt-1">
                {extra.hsAlertsOpen > 0 ? 'OPEN — REVIEW THE ALERTS TAB.' : 'NO OPEN ALERTS.'}
              </p>
            </Panel>
          </Link>
        )
      }

      case 'LIVE_STAFF': {
        return (
          <LiveStaffWidget
            result={sources.liveStaff.data}
            onRefresh={refreshAll}
            locationLabel={locationLabel}
          />
        )
      }

      case 'MISSED': {
        if (!overdue) return <UnavailablePanel label="MISSED TASKS — 7 DAYS" />
        return (
          <Panel padding="none" className="overflow-hidden h-full">
            <div className="px-4 pt-3 flex items-center gap-2">
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">
                MISSED — LAST {overdue.days} DAYS
              </span>
              {overdue.totalMissed > 0 && <Badge variant="danger">{overdue.totalMissed}</Badge>}
            </div>
            {overdue.totalMissed === 0 ? (
              <div className="status-bar-success p-4 mt-2">
                <p className="font-mono text-xs text-success">NO MISSED TASKS — GREAT WORK</p>
              </div>
            ) : (
              <div className="divide-y divide-grey-mid mt-2 max-h-64 overflow-y-auto">
                {overdue.items.map((m, i) => (
                  <div key={`${m.taskId}-${i}`} className="px-4 py-2.5 flex items-center justify-between status-bar-danger">
                    <div className="flex items-center gap-3 min-w-0">
                      {m.departmentColour && (
                        <span className="w-1.5 h-1.5 flex-shrink-0" style={{ backgroundColor: m.departmentColour }} />
                      )}
                      <span className="font-mono text-xs text-white truncate">{m.taskTitle}</span>
                      {m.departmentName && (
                        <span className="font-mono text-xs text-grey-light truncate hidden md:block">[{m.departmentName}]</span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-danger flex-shrink-0 ml-2">{formatDate(m.date)}</span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        )
      }

      case 'RECENT': {
        if (!stats) return <UnavailablePanel label="RECENT ACTIVITY" />
        return (
          <Panel padding="none" className="overflow-hidden h-full">
            <div className="px-4 pt-3">
              <span className="font-mono text-xs uppercase tracking-wider text-grey-light">RECENT ACTIVITY</span>
            </div>
            {stats.recentActivity.length === 0 ? (
              <p className="p-4 font-mono text-xs text-grey-light">NO ACTIVITY YET TODAY</p>
            ) : (
              <div className="divide-y divide-grey-mid mt-2 max-h-64 overflow-y-auto">
                {stats.recentActivity.map((a) => (
                  <div key={a.id} className="px-4 py-2.5 flex items-center justify-between">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className={`w-1.5 h-1.5 flex-shrink-0 ${a.outcome === 'DONE' ? 'bg-success' : a.outcome === 'DID_NOT_COMPLETE' ? 'bg-danger' : 'bg-grey-light'}`} />
                      <span className="font-mono text-xs text-white truncate">{a.staffName}</span>
                      <span className="font-mono text-xs text-grey-light truncate">{a.taskTitle}</span>
                      {a.outcome !== 'DONE' && (
                        <span className="font-mono text-xs uppercase border border-grey-mid text-grey-light px-1 py-0.5 flex-shrink-0">
                          {a.outcome === 'NOT_REQUIRED' ? 'NOT REQUIRED' : a.outcome === 'DID_NOT_COMPLETE' ? 'DID NOT COMPLETE' : a.outcome}
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-grey-light flex-shrink-0 ml-2">{formatDateTime(a.completedAt)}</span>
                  </div>
                ))}
              </div>
            )}
          </Panel>
        )
      }

      case 'BY_DEPARTMENT': {
        if (!stats) return <UnavailablePanel label="BY DEPARTMENT" />
        return (
          <div className="space-y-4">
            {stats.venueStats.map((venue) => (
              <Panel key={venue.venueId} padding="none">
                <div className="p-4 border-b border-grey-mid flex items-center justify-between">
                  <div>
                    <span className="font-mono text-sm font-semibold uppercase text-white">{venue.venueName}</span>
                    <span className="font-mono text-xs text-grey-light ml-2">{venue.completedTasks}/{venue.totalTasks}</span>
                  </div>
                  <Badge variant={venue.completionPercent >= 75 ? 'success' : venue.completionPercent >= 40 ? 'warning' : 'danger'}>
                    {venue.completionPercent}%
                  </Badge>
                </div>
                <div className="p-4 space-y-3">
                  {venue.departmentStats.map((dept) => (
                    <div key={dept.departmentId}>
                      <div className="flex items-center justify-between mb-1">
                        <div className="flex items-center gap-2">
                          {dept.colour && <div className="w-2 h-2 flex-shrink-0" style={{ backgroundColor: dept.colour }} />}
                          <span className="font-mono text-xs uppercase text-white">{dept.departmentName}</span>
                        </div>
                        <span className="font-mono text-xs text-grey-light">{dept.completedTasks}/{dept.totalTasks}</span>
                      </div>
                      <ProgressBar value={dept.completedTasks} max={dept.totalTasks} />
                    </div>
                  ))}
                </div>
              </Panel>
            ))}
          </div>
        )
      }

      default:
        return null
    }
  }

  return (
    <div className="p-6 space-y-6">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">DASHBOARD</h1>
          <p className="font-mono text-xs text-grey-light mt-1 uppercase">
            TODAY&apos;S OVERVIEW — CLICK CUSTOMIZE TO ARRANGE BLOCKS
          </p>
          <p className="font-mono text-xs text-grey-light mt-1 uppercase">{formatLastUpdated(lastUpdatedAt)}</p>
          {hasError && (
            <p role="status" className="font-mono text-xs text-warning mt-1 uppercase">
              {formatRefreshFailed(lastUpdatedAt)}
            </p>
          )}
        </div>
        <div className="flex gap-2 flex-wrap">
          <button
            type="button"
            onClick={refreshAll}
            className="btn btn-sm btn-ghost"
          >
            ↻ REFRESH
          </button>
          <button
            onClick={() => setCustomizing((c) => !c)}
            className={`btn btn-sm ${customizing ? 'btn-primary' : 'btn-ghost'}`}
          >
            {customizing ? '✓ DONE' : 'CUSTOMIZE'}
          </button>
          {customizing && (
            <button onClick={resetLayout} className="btn btn-sm btn-ghost">
              ↻ RESET
            </button>
          )}
          <Link href="/admin/execution?tab=tasks" className="btn btn-sm btn-ghost">+ TASK</Link>
          <Link href="/admin/team?tab=staff" className="btn btn-sm btn-ghost">+ STAFF</Link>
          <Link href="/admin/settings?tab=qrcodes" className="btn btn-sm btn-ghost">+ QR CODE</Link>
        </div>
      </div>

      {customizing && (
        <Panel padding="lg">
          <p className="font-mono text-xs uppercase text-grey-light tracking-wider mb-3">
            {breakpoint === 'desktop' ? 'DESKTOP' : 'MOBILE'} LAYOUT — UNTICK TO HIDE · DRAG ⠿ TO
            MOVE · DRAG THE CORNER TO RESIZE
          </p>
          <div className="flex flex-wrap gap-2">
            {DASHBOARD_WIDGETS.filter(
              (w) =>
                !unavailableWidgets.has(w.id) &&
                !(swiftPosUnconfigured && SWIFTPOS_WIDGET_IDS.has(w.id)),
            ).map((w) => {
              const hidden = activeView.hidden.includes(w.id)
              return (
                <button
                  key={w.id}
                  onClick={() => toggleHidden(w.id)}
                  className={`font-mono text-xs uppercase border px-2 py-1 transition-colors ${
                    hidden ? 'border-grey-mid text-grey-light hover:border-white' : 'border-success text-success'
                  }`}
                >
                  {hidden ? '○' : '●'} {w.label}
                </button>
              )
            })}
          </div>
        </Panel>
      )}

      <SwiftPosLocationFilter
        options={swiftPosLocationOptions}
        selected={selectedLocations}
        onChange={changeLocations}
      />

      <DashboardGrid
        breakpoint={breakpoint}
        items={gridItems}
        editMode={customizing}
        labelFor={widgetLabel}
        onMove={handleMoveWidget}
        onResize={handleResizeWidget}
        renderWidget={widgetBody}
      />
    </div>
  )
}
