'use client'

// SwiftPOS sales + stock drawdown, pulled from SwiftDOSnet.
//
// Configures the venue's SwiftDOSnet base URL, then runs the sales pull for a
// date range: what the POS sold (matched to products or serving options), the
// mapping gaps, and how that would draw down stock (the matched serve, or every
// serve for a product-code match). Read-only — nothing is deducted. See MENUS.md §8.
//
// Multi-location (PR 3 of #221): the SALES tab can select several locations
// and/or terminals. SwiftDOSnet takes one of each per call, so the report is one
// call per combination (cap 16, concurrency 4) merged by product code. A failed
// call is shown per row and the totals are labelled partial; a truncated page is
// never presented as complete.

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { DateInput } from '@/components/ui/DateInput'
import { pushToast } from '@/components/ui/Toast'
import { getActiveVenueId } from '@/lib/active-venue'
import { formatDateDMY, localDayKey } from '@/lib/date-nav'
import {
  SWIFTPOS_DEFAULT_REFRESH_MINUTES,
  SWIFTPOS_MAX_REFRESH_MINUTES,
  SWIFTPOS_MIN_REFRESH_MINUTES,
  clampSwiftPosRefreshMinutes,
  parseSwiftPosRefreshMinutes,
} from '@/lib/dashboard-refresh'
import { salesDateRangeError, salesRangeWarning } from '@/lib/swiftpos'
import {
  masterGroupDisplayLabel,
  masterGroupLocationRows,
  normaliseMasterGroupLocationMap,
  normaliseMasterGroupOptions,
  type MasterGroupOption,
  type SwiftPosMasterGroupLocationMap,
} from '@/lib/swiftpos-master-groups'
import type { SalesCompositionRollup } from '@/lib/swiftpos-composition'
import {
  DOCKET_REFRESH_MAX_SECONDS,
  DOCKET_REFRESH_MIN_SECONDS,
  clampDocketRefreshSeconds,
  parseDocketRefreshSeconds,
} from '@/lib/swiftpos-dockets'
import {
  normaliseSwiftPosExcludedTableNumbers,
  parseVenueExcludedTableNumbersInput,
} from '@/lib/swiftpos-pending-sales'
import {
  SWIFTPOS_MAX_REPORT_CALLS,
  SWIFTPOS_REPEATABLE_LOCATION,
  buildSalesReportPlan,
} from '@/lib/swiftpos-multi'
import {
  DEFAULT_SWIFTPOS_SALES_PULL_TIME,
  DEFAULT_SWIFTPOS_TRADING_DAY_START,
  SWIFTPOS_SALES_BACKFILL_MAX_DAYS,
  SWIFTPOS_SALES_RUNS_DEFAULT_LIMIT,
  SWIFTPOS_SALES_RUNS_MAX_LIMIT,
  normaliseSwiftPosSalesPullTime,
  normaliseSwiftPosTradingDayStart,
  salesBackfillClosedDayError,
  salesBackfillRangeError,
} from '@/lib/swiftpos-trading-day'
import {
  EMPTY_LOOKUP_OPTIONS,
  SWIFTPOS_TOKEN_ROTATION_DAYS,
  describeLookupCounts,
  describeSwiftPosAge,
  swiftPosHealthTone,
  swiftPosTokenRotationState,
  type SwiftPosHealthSnapshot,
  type SwiftPosLookupOption,
} from '@/lib/swiftpos-connection'
import { SwiftPosStaffSync } from '@/components/admin/SwiftPosStaffSync'
import { SwiftPosMenuLinks } from '@/components/admin/SwiftPosMenuLinks'
import { SwiftPosMembersPanel } from '@/components/admin/SwiftPosMembersPanel'
import { SwiftPosCoversPanel } from '@/components/admin/SwiftPosCoversPanel'
import { SwiftPosGiftCardsPanel } from '@/components/admin/SwiftPosGiftCardsPanel'
import { SwiftPosPrintGroups } from '@/components/admin/SwiftPosPrintGroups'
import { SwiftPosPromotions } from '@/components/admin/SwiftPosPromotions'

interface VenueRow {
  id: string
  name: string
  swiftPosBaseUrl: string | null
  swiftPosAuthMode?: string | null
  /** Derived, never the token: `{ authConfigured, authHint, tokenUpdatedAt }` only. */
  authConfigured?: boolean
  authHint?: string | null
  tokenUpdatedAt?: string | null
  swiftPosDocketRefreshSeconds?: number | null
  swiftPosSalesRefreshMinutes?: number | null
  swiftPosTradingDayStart?: string | null
  swiftPosSalesPullTime?: string | null
  /** Configured SwiftPOS locations for the dashboard filter (#443); empty = all lookups. */
  swiftPosLocationIds?: string[] | null
  /** Master-group → venue location attribution map (#482); null/empty = unmapped. */
  swiftPosMasterGroupLocationMap?: unknown
  /** Venue-wide excluded table numbers for dashboard PENDING SALES (#558). */
  swiftPosExcludedTableNumbers?: string[] | null
  /** #423: this venue resolves a shared SwiftPOS source venue. */
  sharedSwiftPosVenueId?: string | null
  sharedSwiftPosVenueName?: string | null
  swiftPosShared?: boolean
}

/** One persisted scheduled/manual sales pull row (#123). */
interface SalesRun {
  id: string
  tradingDay: string
  status: 'RUNNING' | 'COMPLETE' | 'PARTIAL' | 'FAILED'
  attempts: number
  startedAt: string
  finishedAt: string | null
  durationMs: number | null
  calls: number | null
  complete: boolean
  partial: boolean
  truncated: boolean
  warnings: string[]
  error: string | null
  triggeredBy: string
  triggeredById: string | null
  report?: Report | null
}

interface SalesRunsState {
  venueId: string
  tradingDayStart: string
  salesPullTime: string
  lastCompletedTradingDay: string
  /** Server venue-local gate: false before the pull time (show DUE AT). */
  pullDue?: boolean
  lastRun: SalesRun | null
  lastCompletedRun: SalesRun | null
  runs: SalesRun[]
}

interface SalesBackfillDay {
  tradingDay: string
  status: 'COMPLETE' | 'PARTIAL' | 'FAILED' | 'SKIPPED'
  reason?: string
  error?: string
  run?: SalesRun | null
}

interface SalesBackfillSummary {
  total: number
  complete: number
  partial: number
  failed: number
  skipped: number
}

interface HealthResponse {
  venueId?: string
  venueName?: string
  baseUrl?: string
  /** A token resolves — only the masked hint is ever returned. */
  authConfigured?: boolean
  authHint?: string | null
  tokenUpdatedAt?: string | null
  lastCheckAt?: string | null
  lastCheckOk?: boolean | null
  snapshot?: SwiftPosHealthSnapshot | null
  error?: string
  authFailed?: boolean
  shared?: boolean
  sharedFrom?: string | null
}

/**
 * The health GET is auth-only on top of the venue scope. A missing grant (401 /
 * 403) or an unconfigured venue (400) is **not** a SwiftDOSnet outage, so it
 * must not render the red strip.
 */
type HealthAccess = 'OK' | 'DENIED' | 'NOT_CONFIGURED'

function healthFromResponse(
  status: number,
  body: HealthResponse | null,
): { access: HealthAccess; health: HealthResponse | null } {
  if (status === 401 || status === 403) return { access: 'DENIED', health: null }
  if (status === 400) return { access: 'NOT_CONFIGURED', health: null }
  return { access: 'OK', health: body }
}

interface SaleRow {
  inventoryCode: string
  label: string
  qty: number
  gross: number
  net: number
  itemId?: string | null
  itemName?: string | null
  serveSummary?: string | null
}

interface DrawdownRow {
  inventoryItemId: string
  name: string
  qty: number
  unit: 'G' | 'KG' | 'BASE'
  currentQty: number
  variance: number | null
}

/** One POS call in a multi-location report. */
interface GroupRow {
  label: string
  locationId: number | null
  locationName: string | null
  terminalId: number | null
  terminalName: string | null
  ok: boolean
  error: string | null
  truncated: boolean
  totalQty: number
  matchedQty: number
  matchedCount: number
  unmatchedCount: number
  rows: number
}

interface CategoryRollupRow {
  ledgerCategory: string
  qty: number
  gross: number
  net: number
  productCount: number
  sharePct: number
}

interface Report {
  from: string
  to: string
  products: number
  mapped: number
  totalQty: number
  matchedQty: number
  matched: SaleRow[]
  unmatched: SaleRow[]
  /** Additive ledger-category rollup (#465); absent on older stored reports. */
  categoryRollups?: {
    rows: CategoryRollupRow[]
    totals: { qty: number; gross: number; net: number; productCount: number }
    complete: boolean
  }
  /** Additive set-menu / modifier composition rollup (#461); absent on old reports. */
  compositionRollups?: SalesCompositionRollup
  filter?: { locations: number[]; terminals: number[] }
  calls?: number
  durationMs?: number
  /** At least one combination failed — the totals exclude it. */
  partial?: boolean
  /** At least one call hit the POS row cap. */
  truncated?: boolean
  /** False when the report is partial or truncated — never shown as whole. */
  complete?: boolean
  groups?: GroupRow[]
  failures?: GroupRow[]
  warnings?: string[]
  /** Trading-day metadata added by the sales route / stored scheduled pull (#123). */
  tradingDay?: { date: string; start: string; label: string; defaulted: boolean }
  consumption?: {
    matchedQty: number
    totalQty: number
    drawdown: DrawdownRow[]
    errors: string[]
  }
}

function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

function money(n: number): string {
  return `$${n.toFixed(2)}`
}

function formatPulledAt(value: string | null | undefined): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `${formatDateDMY(localDayKey(date))} ${hh}:${mm}`
}

function salesRunTone(status: SalesRun['status'] | SalesBackfillDay['status']): string {
  if (status === 'COMPLETE') return 'text-success'
  if (status === 'FAILED') return 'text-danger'
  return 'text-warning'
}

function toggleId(list: number[], id: number): number[] {
  return list.includes(id) ? list.filter((value) => value !== id) : [...list, id]
}

function scopeLabel(filter: Report['filter']): string {
  const locations = filter?.locations?.length ?? 0
  const terminals = filter?.terminals?.length ?? 0
  if (locations === 0 && terminals === 0) return 'ALL'
  return `${locations || 'ALL'} LOC / ${terminals || 'ALL'} TERM`
}

function groupStatus(group: GroupRow): string {
  if (!group.ok) return 'FAILED'
  if (group.truncated) return 'TRUNCATED'
  return 'OK'
}

export function SwiftPosSalesClient({
  role,
  sessionVenueId,
  defaultVenueId,
  repeatableLocation = SWIFTPOS_REPEATABLE_LOCATION,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  /**
   * Whether the vendor accepts one repeatable `location` parameter. Defaults to
   * the shared constant; injectable so the wiring can be tested and so flipping
   * the constant needs no change here.
   */
  repeatableLocation?: boolean
}) {
  const venueId = getActiveVenueId(role, sessionVenueId, defaultVenueId)
  // ALL VENUES (empty resolved venue) is a read-only aggregate scope. The
  // SwiftPOS config is venue-scoped, so every write control must be disabled
  // with a visible instruction instead of silently no-op'ing (#307).
  const noVenue = !venueId
  const [baseUrl, setBaseUrl] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  // SwiftDOSnet auth (#221 PR 5) — the token is write-only; only the masked hint
  // returned by the API is ever held here.
  const [authMode, setAuthMode] = useState<'NONE' | 'TOKEN'>('NONE')
  const [authToken, setAuthToken] = useState('')
  const [authConfigured, setAuthConfigured] = useState(false)
  const [authHint, setAuthHint] = useState<string | null>(null)
  const [tokenUpdatedAt, setTokenUpdatedAt] = useState<string | null>(null)
  const [savingAuth, setSavingAuth] = useState(false)
  const [docketRefresh, setDocketRefresh] = useState('5')
  const [savingDocketRefresh, setSavingDocketRefresh] = useState(false)
  const [salesRefresh, setSalesRefresh] = useState(String(SWIFTPOS_DEFAULT_REFRESH_MINUTES))
  const [savingSalesRefresh, setSavingSalesRefresh] = useState(false)
  const [tradingDayStart, setTradingDayStart] = useState(DEFAULT_SWIFTPOS_TRADING_DAY_START)
  const [salesPullTime, setSalesPullTime] = useState(DEFAULT_SWIFTPOS_SALES_PULL_TIME)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const [runsState, setRunsState] = useState<SalesRunsState | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [backfillFrom, setBackfillFrom] = useState('')
  const [backfillTo, setBackfillTo] = useState('')
  const [backfilling, setBackfilling] = useState(false)
  const [loadingRuns, setLoadingRuns] = useState(false)
  const [backfillDays, setBackfillDays] = useState<SalesBackfillDay[] | null>(null)
  const [backfillSummary, setBackfillSummary] = useState<SalesBackfillSummary | null>(null)
  const [backfillApplied, setBackfillApplied] = useState<{ from: string; to: string } | null>(null)
  const [runsFilter, setRunsFilter] = useState<{ from: string; to: string } | null>(null)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [running, setRunning] = useState(false)
  const [report, setReport] = useState<Report | null>(null)
  const [reportAsPulledAt, setReportAsPulledAt] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [section, setSection] = useState<
    'sales' | 'covers' | 'staff' | 'menu' | 'members' | 'giftcards' | 'printgroups' | 'promotions'
  >('sales')
  const [health, setHealth] = useState<HealthResponse | null>(null)
  const [healthAccess, setHealthAccess] = useState<HealthAccess>('OK')
  const [sharedFrom, setSharedFrom] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [healthNote, setHealthNote] = useState('')
  // The multi-location filter. Ids, not names — SwiftDOSnet's `location` is a
  // Location_Number and `terminal` an int.
  const [locations, setLocations] = useState<number[]>([])
  const [terminals, setTerminals] = useState<number[]>([])
  // Venue configured locations for the shared dashboard filter (#443).
  const [venueLocations, setVenueLocations] = useState<string[]>([])
  const [savingVenueLocations, setSavingVenueLocations] = useState(false)
  // SwiftPOS master-group → venue location attribution (#482 storage, #552
  // sales). Sent to SwiftDOSnet as the numeric attribute map for the dashboard
  // sales widgets and the /admin/sales report; covers, clocks, dockets and
  // sales pull/runs stay POS-location.
  const [masterGroupMap, setMasterGroupMap] = useState<SwiftPosMasterGroupLocationMap>({})
  const [masterGroupOptions, setMasterGroupOptions] = useState<MasterGroupOption[]>([])
  const [masterGroupsStatus, setMasterGroupsStatus] = useState<'idle' | 'OK' | 'ERROR'>('idle')
  const [masterGroupsNote, setMasterGroupsNote] = useState<string | null>(null)
  const [masterGroupsTruncated, setMasterGroupsTruncated] = useState(false)
  const [savingMasterGroupMap, setSavingMasterGroupMap] = useState(false)
  // PENDING SALES excluded table numbers (#558) — venue-wide, consumer-scoped.
  const [excludedTableNumbers, setExcludedTableNumbers] = useState<string[]>([])
  const [excludedTableInput, setExcludedTableInput] = useState('')
  const [savingExcludedTables, setSavingExcludedTables] = useState(false)

  const healthUrl = `/api/admin/swiftpos/health${venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''}`

  useEffect(() => {
    if (noVenue) {
      setBaseUrl('')
      setAuthMode('NONE')
      setAuthConfigured(false)
      setAuthHint(null)
      setTokenUpdatedAt(null)
      setDocketRefresh('5')
      setSalesRefresh(String(SWIFTPOS_DEFAULT_REFRESH_MINUTES))
      setTradingDayStart(DEFAULT_SWIFTPOS_TRADING_DAY_START)
      setSalesPullTime(DEFAULT_SWIFTPOS_SALES_PULL_TIME)
      setVenueLocations([])
      setMasterGroupMap({})
      setExcludedTableNumbers([])
      setExcludedTableInput('')
      setRunsState(null)
      setBackfillDays(null)
      setBackfillSummary(null)
      setBackfillApplied(null)
      setRunsFilter(null)
      setSharedFrom(null)
      setLoaded(true)
      return
    }
    fetch('/api/admin/venues')
      .then((r) => (r.ok ? r.json() : []))
      .then((venues: VenueRow[]) => {
        const row = venues.find((v) => v.id === venueId)
        setSharedFrom(
          row?.sharedSwiftPosVenueId
            ? (row.sharedSwiftPosVenueName ?? 'ANOTHER VENUE')
            : null,
        )
        setBaseUrl(row?.swiftPosBaseUrl ?? '')
        setAuthMode(row?.swiftPosAuthMode === 'TOKEN' ? 'TOKEN' : 'NONE')
        setAuthConfigured(row?.authConfigured === true)
        setAuthHint(row?.authHint ?? null)
        if (row && 'tokenUpdatedAt' in row) setTokenUpdatedAt(row.tokenUpdatedAt ?? null)
        else if (!row) setTokenUpdatedAt(null)
        setDocketRefresh(String(clampDocketRefreshSeconds(row?.swiftPosDocketRefreshSeconds)))
        setSalesRefresh(String(clampSwiftPosRefreshMinutes(row?.swiftPosSalesRefreshMinutes)))
        setTradingDayStart(row?.swiftPosTradingDayStart || DEFAULT_SWIFTPOS_TRADING_DAY_START)
        setSalesPullTime(row?.swiftPosSalesPullTime || DEFAULT_SWIFTPOS_SALES_PULL_TIME)
        setVenueLocations(
          Array.isArray(row?.swiftPosLocationIds)
            ? row.swiftPosLocationIds.map((id) => String(id)).filter(Boolean)
            : [],
        )
        setMasterGroupMap(normaliseMasterGroupLocationMap(row?.swiftPosMasterGroupLocationMap))
        setExcludedTableNumbers(
          normaliseSwiftPosExcludedTableNumbers(row?.swiftPosExcludedTableNumbers),
        )
        setLoaded(true)
      })
      .catch(() => setLoaded(true))
  }, [venueId, noVenue])

  // Master-group options for the attribution editor (#482). Fails soft: saved
  // keys still render (as UNKNOWN MASTER GROUP) with a visible note.
  useEffect(() => {
    if (noVenue) {
      setMasterGroupOptions([])
      setMasterGroupsStatus('idle')
      setMasterGroupsNote(null)
      setMasterGroupsTruncated(false)
      return
    }
    let alive = true
    setMasterGroupsStatus('idle')
    setMasterGroupsNote(null)
    fetch(`/api/admin/swiftpos/master-groups?venueId=${encodeURIComponent(venueId)}`)
      .then(async (r) => (r.ok ? await r.json().catch(() => null) : null))
      .then((body) => {
        if (!alive) return
        if (!body || typeof body !== 'object') {
          setMasterGroupOptions([])
          setMasterGroupsStatus('ERROR')
          setMasterGroupsTruncated(false)
          setMasterGroupsNote('COULD NOT READ THE MASTER GROUP LIST')
          return
        }
        const payload = body as {
          state?: unknown
          groups?: unknown
          truncated?: unknown
          error?: unknown
        }
        if (String(payload.state ?? '').toUpperCase() === 'OK') {
          setMasterGroupOptions(normaliseMasterGroupOptions(payload.groups))
          setMasterGroupsStatus('OK')
          setMasterGroupsTruncated(payload.truncated === true)
          return
        }
        setMasterGroupOptions([])
        setMasterGroupsStatus('ERROR')
        setMasterGroupsTruncated(false)
        setMasterGroupsNote(
          typeof payload.error === 'string' && payload.error.trim()
            ? payload.error.trim()
            : 'MASTER GROUPS UNAVAILABLE',
        )
      })
      .catch(() => {
        if (!alive) return
        setMasterGroupOptions([])
        setMasterGroupsStatus('ERROR')
        setMasterGroupsNote('COULD NOT REACH THE SERVER')
      })
    return () => {
      alive = false
    }
  }, [venueId, noVenue])

  // Last pull state + stored morning report (#123). Best-effort; a failure
  // never blocks the manual sales pull.
  useEffect(() => {
    if (noVenue) {
      setRunsState(null)
      setRunsFilter(null)
      setBackfillDays(null)
      setBackfillSummary(null)
      setBackfillApplied(null)
      return
    }
    let alive = true
    setRunsFilter(null)
    setBackfillDays(null)
    setBackfillSummary(null)
    setBackfillApplied(null)
    fetch(`/api/admin/swiftpos/sales/runs?venueId=${encodeURIComponent(venueId)}`)
      .then(async (r) => (r.ok ? ((await r.json().catch(() => null)) as SalesRunsState | null) : null))
      .then((payload) => {
        if (!alive || !payload) return
        setRunsState(payload)
        if (payload.tradingDayStart) setTradingDayStart(payload.tradingDayStart)
        if (payload.salesPullTime) setSalesPullTime(payload.salesPullTime)
        const stored = payload.lastCompletedRun?.report ?? null
        if (stored) {
          setReport((current) => current ?? stored)
          setReportAsPulledAt(
            (current) =>
              current ??
              (payload.lastCompletedRun?.finishedAt ?? payload.lastCompletedRun?.startedAt ?? null),
          )
        }
      })
      .catch(() => {
        /* the runs strip is best-effort */
      })
    return () => {
      alive = false
    }
  }, [venueId, noVenue])

  /** Re-read the cached strip (never calls the POS). */
  async function refreshCachedHealth() {
    try {
      const res = await fetch(healthUrl)
      const body = (await res.json().catch(() => null)) as HealthResponse | null
      const next = healthFromResponse(res.status, body)
      setHealthAccess(next.access)
      setHealth(next.health)
      if (next.health?.sharedFrom) setSharedFrom(next.health.sharedFrom)
      if (next.health && typeof next.health.authConfigured === 'boolean') {
        setAuthConfigured(next.health.authConfigured)
        setAuthHint(next.health.authHint ?? null)
        if ('tokenUpdatedAt' in next.health) setTokenUpdatedAt(next.health.tokenUpdatedAt ?? null)
      }
    } catch {
      /* the strip is best-effort */
    }
  }

  // Cached health only — the GET never calls the POS. 401/403 (no grant) and
  // 400 (no URL) are neutral states, never a red "not connected" strip.
  useEffect(() => {
    if (noVenue) {
      setHealthAccess('OK')
      setHealth(null)
      return
    }
    let alive = true
    fetch(healthUrl)
      .then(async (r) => {
        const body = (await r.json().catch(() => null)) as HealthResponse | null
        const next = healthFromResponse(r.status, body)
        if (!alive) return
        setHealthAccess(next.access)
        setHealth(next.health)
        if (next.health?.sharedFrom) setSharedFrom(next.health.sharedFrom)
        if (next.health && typeof next.health.authConfigured === 'boolean') {
          setAuthConfigured(next.health.authConfigured)
          setAuthHint(next.health.authHint ?? null)
          if ('tokenUpdatedAt' in next.health) setTokenUpdatedAt(next.health.tokenUpdatedAt ?? null)
        }
      })
      .catch(() => {
        if (!alive) return
        setHealthAccess('OK')
        setHealth(null)
      })
    return () => { alive = false }
  }, [healthUrl, noVenue])

  async function saveUrl() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    setSaving(true)
    const r = await fetch(`/api/admin/venues/${venueId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ swiftPosBaseUrl: baseUrl }),
    })
    setSaving(false)
    pushToast(r.ok ? 'SWIFT POS URL SAVED' : 'SAVE FAILED', r.ok ? 'success' : 'error')
    if (!r.ok) return
    // The cached snapshot belongs to the old URL — refresh the strip.
    await refreshCachedHealth()
  }

  async function testConnection() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    setChecking(true)
    setHealthNote('')
    try {
      const r = await fetch(healthUrl, { method: 'POST' })
      const body = (await r.json().catch(() => null)) as HealthResponse | null
      const next = healthFromResponse(r.status, body)
      setHealthAccess(next.access)
      if (next.access !== 'OK') {
        setHealth(null)
        return
      }
      if (body) setHealth(body)
      if (body && typeof body.authConfigured === 'boolean') {
        setAuthConfigured(body.authConfigured)
        setAuthHint(body.authHint ?? null)
        if ('tokenUpdatedAt' in body) setTokenUpdatedAt(body.tokenUpdatedAt ?? null)
      }
      if (!r.ok) {
        setHealthNote(String(body?.error ?? `CHECK FAILED (${r.status})`))
      }
    } catch {
      setHealthNote('COULD NOT REACH THE SERVER')
    } finally {
      setChecking(false)
    }
  }

  /**
   * Save the auth mode and (optionally) a new token. A blank token field keeps
   * the stored one — the API never receives a value it would then have to guess
   * about. Saving re-runs TEST CONNECTION so a bad token is visible immediately.
   */
  async function saveAuth() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    const token = authToken.trim()
    if (authMode === 'TOKEN' && !token && !authConfigured) {
      pushToast('SAVE A SWIFTPOS TOKEN OR SET AUTH TO NONE', 'error')
      return
    }
    setSavingAuth(true)
    try {
      const payload: Record<string, unknown> = { swiftPosAuthMode: authMode }
      if (token) payload.swiftPosAuthToken = token
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const body = (await r.json().catch(() => null)) as
        | (VenueRow & { error?: string })
        | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'SAVE FAILED'), 'error')
        return
      }
      setAuthToken('')
      if (body && typeof body.authConfigured === 'boolean') {
        setAuthConfigured(body.authConfigured)
        setAuthHint(body.authHint ?? null)
        if ('tokenUpdatedAt' in body) setTokenUpdatedAt(body.tokenUpdatedAt ?? null)
      }
      pushToast('SWIFT POS AUTH SAVED', 'success')
      await testConnection()
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingAuth(false)
    }
  }

  /** Remove the stored token (the explicit clear action; blank saves keep it). */
  async function clearAuthToken() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    setSavingAuth(true)
    try {
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ clearSwiftPosAuthToken: true }),
      })
      const body = (await r.json().catch(() => null)) as
        | (VenueRow & { error?: string })
        | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'CLEAR FAILED'), 'error')
        return
      }
      setAuthToken('')
      setAuthConfigured(false)
      setAuthHint(null)
      setTokenUpdatedAt(body?.tokenUpdatedAt ?? null)
      pushToast('SWIFT POS TOKEN CLEARED', 'success')
      await testConnection()
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingAuth(false)
    }
  }

  /** Save the kitchen-dockets poll interval (whole seconds, 5–60) (#312). */
  async function saveDocketRefresh() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    const parsed = parseDocketRefreshSeconds(docketRefresh)
    if (!parsed.ok) {
      pushToast(parsed.error, 'error')
      return
    }
    setSavingDocketRefresh(true)
    try {
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swiftPosDocketRefreshSeconds: parsed.seconds }),
      })
      const body = (await r.json().catch(() => null)) as
        | (VenueRow & { error?: string })
        | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'SAVE FAILED'), 'error')
        return
      }
      if (typeof body?.swiftPosDocketRefreshSeconds === 'number') {
        setDocketRefresh(String(clampDocketRefreshSeconds(body.swiftPosDocketRefreshSeconds)))
      }
      pushToast('DOCKET REFRESH SAVED', 'success')
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingDocketRefresh(false)
    }
  }

  /** Save the dashboard sales-by-location refresh cadence (1-60 min) (#315). */
  async function saveSalesRefresh() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    const parsed = parseSwiftPosRefreshMinutes(salesRefresh)
    if (!parsed.ok) {
      pushToast(parsed.error, 'error')
      return
    }
    setSavingSalesRefresh(true)
    try {
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swiftPosSalesRefreshMinutes: parsed.minutes }),
      })
      const body = (await r.json().catch(() => null)) as
        | (VenueRow & { error?: string })
        | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'SAVE FAILED'), 'error')
        return
      }
      setSalesRefresh(
        String(clampSwiftPosRefreshMinutes(body?.swiftPosSalesRefreshMinutes ?? parsed.minutes)),
      )
      pushToast('SALES REFRESH SAVED', 'success')
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingSalesRefresh(false)
    }
  }

  /** Save the venue's configured SwiftPOS locations for the dashboard filter (#443). */
  async function saveVenueLocations() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    setSavingVenueLocations(true)
    try {
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swiftPosLocationIds: venueLocations }),
      })
      const body = (await r.json().catch(() => null)) as
        | (VenueRow & { error?: string })
        | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'SAVE FAILED'), 'error')
        return
      }
      if (Array.isArray(body?.swiftPosLocationIds)) {
        setVenueLocations(body.swiftPosLocationIds.map((id) => String(id)).filter(Boolean))
      }
      pushToast('VENUE LOCATIONS SAVED', 'success')
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingVenueLocations(false)
    }
  }

  /** Add (or move) a master group onto a venue location (#482). One location per group. */
  function addMasterGroupToLocation(locationId: string, key: string) {
    if (!key) return
    setMasterGroupMap((current) => {
      const next: SwiftPosMasterGroupLocationMap = {}
      for (const [id, groups] of Object.entries(normaliseMasterGroupLocationMap(current))) {
        const kept = groups.filter((group) => group !== key)
        if (kept.length > 0) next[id] = kept
      }
      const existing = next[locationId] ?? []
      if (!existing.includes(key)) next[locationId] = [...existing, key].sort()
      return next
    })
  }

  function removeMasterGroupFromLocation(locationId: string, key: string) {
    setMasterGroupMap((current) => {
      const next: SwiftPosMasterGroupLocationMap = {}
      for (const [id, groups] of Object.entries(normaliseMasterGroupLocationMap(current))) {
        const kept = id === locationId ? groups.filter((group) => group !== key) : groups
        if (kept.length > 0) next[id] = kept
      }
      return next
    })
  }

  /** Save the master-group → venue location attribution map (#482). */
  async function saveMasterGroupMap() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    setSavingMasterGroupMap(true)
    try {
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          swiftPosMasterGroupLocationMap: normaliseMasterGroupLocationMap(masterGroupMap),
        }),
      })
      const body = (await r.json().catch(() => null)) as (VenueRow & { error?: string }) | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'SAVE FAILED'), 'error')
        return
      }
      if (body && 'swiftPosMasterGroupLocationMap' in body) {
        setMasterGroupMap(normaliseMasterGroupLocationMap(body.swiftPosMasterGroupLocationMap))
      } else {
        setMasterGroupMap(normaliseMasterGroupLocationMap(masterGroupMap))
      }
      pushToast('MASTER GROUP ATTRIBUTION SAVED', 'success')
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingMasterGroupMap(false)
    }
  }

  /** Add one or more excluded table numbers from the editor input (#558). */
  function addExcludedTableNumbers() {
    const tokens = excludedTableInput
      .split(/[,\s]+/)
      .map((value) => value.trim())
      .filter(Boolean)
    if (tokens.length === 0) return
    const parsed = parseVenueExcludedTableNumbersInput(tokens)
    if (!parsed.ok) {
      pushToast(parsed.error, 'error')
      return
    }
    setExcludedTableNumbers((current) =>
      normaliseSwiftPosExcludedTableNumbers([...current, ...parsed.tableNumbers]),
    )
    setExcludedTableInput('')
  }

  function removeExcludedTableNumber(tableNumber: string) {
    setExcludedTableNumbers((current) =>
      normaliseSwiftPosExcludedTableNumbers(
        current.filter((value) => value !== tableNumber),
      ),
    )
  }

  /** Save the venue-wide PENDING SALES excluded table numbers (#558). */
  async function saveExcludedTableNumbers() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    const parsed = parseVenueExcludedTableNumbersInput(excludedTableNumbers)
    if (!parsed.ok) {
      pushToast(parsed.error, 'error')
      return
    }
    setSavingExcludedTables(true)
    try {
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swiftPosExcludedTableNumbers: parsed.tableNumbers }),
      })
      const body = (await r.json().catch(() => null)) as (VenueRow & { error?: string }) | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'SAVE FAILED'), 'error')
        return
      }
      if (body && Array.isArray(body.swiftPosExcludedTableNumbers)) {
        setExcludedTableNumbers(
          normaliseSwiftPosExcludedTableNumbers(body.swiftPosExcludedTableNumbers),
        )
      } else {
        setExcludedTableNumbers(parsed.tableNumbers)
      }
      pushToast('EXCLUDED TABLE NUMBERS SAVED', 'success')
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingExcludedTables(false)
    }
  }

  /** Save the venue's trading-day start + scheduled pull time (#123). */
  async function saveSchedule() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    const start = normaliseSwiftPosTradingDayStart(tradingDayStart)
    if (!start) {
      pushToast('TRADING DAY START MUST BE HH:MM (00:00–23:59)', 'error')
      return
    }
    const pull = normaliseSwiftPosSalesPullTime(salesPullTime)
    if (!pull) {
      pushToast('SALES PULL TIME MUST BE HH:MM (00:00–23:59)', 'error')
      return
    }
    setSavingSchedule(true)
    try {
      const r = await fetch(`/api/admin/venues/${venueId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ swiftPosTradingDayStart: start, swiftPosSalesPullTime: pull }),
      })
      const body = (await r.json().catch(() => null)) as
        | (VenueRow & { error?: string })
        | null
      if (!r.ok) {
        pushToast(String(body?.error ?? 'SAVE FAILED'), 'error')
        return
      }
      setTradingDayStart(body?.swiftPosTradingDayStart || start)
      setSalesPullTime(body?.swiftPosSalesPullTime || pull)
      pushToast('TRADING DAY SAVED', 'success')
    } catch {
      pushToast('COULD NOT REACH THE SERVER', 'error')
    } finally {
      setSavingSchedule(false)
    }
  }

  /** Manual RETRY of the failed/missing last completed trading day (#123). */
  async function retryLastPull() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    setRetrying(true)
    setError('')
    try {
      const r = await fetch(
        `/api/admin/swiftpos/sales/runs?venueId=${encodeURIComponent(venueId)}`,
        { method: 'POST' },
      )
      const body = (await r.json().catch(() => null)) as
        | (SalesRunsState & { error?: string })
        | null
      if (!r.ok) {
        if (body && 'lastCompletedTradingDay' in body) setRunsState(body)
        setError(String(body?.error ?? 'RETRY FAILED'))
        return
      }
      if (body) {
        setRunsState(body)
        setRunsFilter(null)
        const stored = body.lastCompletedRun?.report ?? null
        if (stored) {
          setReport(stored)
          setReportAsPulledAt(
            body.lastCompletedRun?.finishedAt ?? body.lastCompletedRun?.startedAt ?? null,
          )
        }
      }
      pushToast('SALES PULL RETRIED', 'success')
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setRetrying(false)
    }
  }

  /** Re-read the run log, optionally filtered to a trading-day range (#578). */
  async function loadRuns(range: { from: string; to: string } | null) {
    if (!venueId) return
    setLoadingRuns(true)
    setError('')
    try {
      const params = new URLSearchParams({ venueId })
      if (range) {
        params.set('from', range.from)
        params.set('to', range.to)
        params.set('limit', String(SWIFTPOS_SALES_RUNS_MAX_LIMIT))
      }
      const r = await fetch(`/api/admin/swiftpos/sales/runs?${params.toString()}`)
      const body = (await r.json().catch(() => null)) as
        | (SalesRunsState & { error?: string })
        | null
      if (!r.ok || !body) {
        setError(String(body?.error ?? 'COULD NOT LOAD RUN HISTORY'))
        return
      }
      setRunsState(body)
      setRunsFilter(range)
      const stored = body.lastCompletedRun?.report ?? null
      if (stored) {
        setReport((current) => current ?? stored)
        setReportAsPulledAt(
          (current) =>
            current ??
            (body.lastCompletedRun?.finishedAt ?? body.lastCompletedRun?.startedAt ?? null),
        )
      }
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setLoadingRuns(false)
    }
  }

  async function filterRuns() {
    if (!venueId) return
    if (!backfillFrom && !backfillTo) {
      await loadRuns(null)
      return
    }
    const rangeError = salesDateRangeError(backfillFrom, backfillTo)
    if (rangeError) {
      setError(rangeError)
      return
    }
    await loadRuns({ from: backfillFrom, to: backfillTo })
  }

  async function clearRunsFilter() {
    setBackfillFrom('')
    setBackfillTo('')
    setBackfillSummary(null)
    setBackfillApplied(null)
    setBackfillDays(null)
    await loadRuns(null)
  }

  /** Manual capped range backfill (#578): POST { from, to } to the runs route. */
  async function backfillRange() {
    if (!venueId) {
      pushToast('SELECT A VENUE IN THE LEFT PANEL', 'error')
      return
    }
    const rangeError = salesBackfillRangeError(backfillFrom, backfillTo)
    if (rangeError) {
      setError(rangeError)
      return
    }
    // Mirror the route's closed-day bound: never backfill the in-progress or a
    // future trading day (it would store COMPLETE and block the morning pull).
    const closedError = salesBackfillClosedDayError(
      backfillTo,
      runsState?.lastCompletedTradingDay ?? '',
    )
    if (closedError) {
      setError(closedError)
      return
    }
    setBackfilling(true)
    setError('')
    setBackfillDays(null)
    setBackfillSummary(null)
    setBackfillApplied(null)
    try {
      const r = await fetch(
        `/api/admin/swiftpos/sales/runs?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venueId, from: backfillFrom, to: backfillTo }),
        },
      )
      const body = (await r.json().catch(() => null)) as
        | (SalesRunsState & {
            error?: string
            from?: string
            to?: string
            days?: SalesBackfillDay[]
            summary?: SalesBackfillSummary
          })
        | null
      if (!r.ok) {
        if (body && 'lastCompletedTradingDay' in body) setRunsState(body)
        setError(String(body?.error ?? 'BACKFILL FAILED'))
        return
      }
      if (body) {
        if ('lastCompletedTradingDay' in body) setRunsState(body)
        if (Array.isArray(body.days)) setBackfillDays(body.days)
        if (body.summary) {
          setBackfillSummary(body.summary)
          setBackfillApplied({
            from: typeof body.from === 'string' && body.from ? body.from : backfillFrom,
            to: typeof body.to === 'string' && body.to ? body.to : backfillTo,
          })
        }
        setRunsFilter({ from: backfillFrom, to: backfillTo })
        const stored = body.lastCompletedRun?.report ?? null
        if (stored) {
          setReport(stored)
          setReportAsPulledAt(
            body.lastCompletedRun?.finishedAt ?? body.lastCompletedRun?.startedAt ?? null,
          )
        }
        const failed = body.summary?.failed ?? 0
        pushToast(
          failed > 0 ? `BACKFILL FINISHED — ${failed} FAILED` : 'BACKFILL COMPLETE',
          failed > 0 ? 'error' : 'success',
        )
      }
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setBackfilling(false)
    }
  }

  async function run() {
    const plan = buildSalesReportPlan(locations, terminals, { repeatableLocation })
    if (!plan.ok) {
      setError(plan.error)
      return
    }
    setRunning(true)
    setError('')
    setReport(null)
    setReportAsPulledAt(null)
    const params = new URLSearchParams({ drawdown: '1' })
    if (venueId) params.set('venueId', venueId)
    if (from) params.set('from', from)
    if (to) params.set('to', to)
    for (const location of locations) params.append('location', String(location))
    for (const terminal of terminals) params.append('terminal', String(terminal))
    try {
      const r = await fetch(`/api/admin/swiftpos/sales?${params.toString()}`)
      const d = await r.json()
      if (!r.ok) {
        setError(String(d.error ?? 'PULL FAILED'))
        return
      }
      setReport(d as Report)
      setReportAsPulledAt(null)
    } catch {
      setError('COULD NOT REACH THE SERVER')
    } finally {
      setRunning(false)
    }
  }

  if (!loaded) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
  }

  const consumption = report?.consumption

  const snapshot = health?.snapshot ?? null
  const identity = snapshot?.identity ?? null
  const identityStatus = identity?.status ?? null
  const baseTone = swiftPosHealthTone(snapshot)
  const tone = baseTone === 'IDLE' && health?.error ? 'DANGER' : baseTone
  const toneText = {
    OK: 'text-success',
    WARN: 'text-warning',
    DANGER: 'text-danger',
    IDLE: 'text-grey-light',
  }[tone]
  const toneBorder = tone === 'DANGER' ? 'border-danger' : 'border-grey-mid'
  // Amber is either "the identity is unverified" (older build) or "the link
  // works but the vendor reports a stale/unknown/unreadable warehouse source".
  const healthDegraded = snapshot?.health?.degraded === true || snapshot?.health?.ok === false
  const dataUnavailable =
    identityStatus === 'OK' && snapshot?.health?.unreadable === true
  const verdict =
    tone === 'OK'
      ? 'CONNECTED'
      : tone === 'WARN'
        ? identityStatus !== 'MISSING' && healthDegraded
          ? 'ATTENTION'
          : 'IDENTITY UNVERIFIED'
        : tone === 'DANGER'
          ? dataUnavailable
            ? 'DATA UNAVAILABLE'
            : 'NOT CONNECTED'
          : 'NOT CHECKED YET'
  const lastChecked = describeSwiftPosAge(
    snapshot?.checkedAt ?? health?.lastCheckAt ?? null,
    new Date(),
  )
  const identityLine = identityStatus
    ? [
        identityStatus,
        identity?.apiVersion ? `API ${identity.apiVersion}` : null,
        identity?.authMode ? `AUTH ${identity.authMode.toUpperCase()}` : null,
        identity?.build ? `BUILD ${identity.build}` : null,
      ]
        .filter(Boolean)
        .join(' — ')
    : 'UNKNOWN'
  const timeclockPathDecision = snapshot?.timeclockPath?.pathDecision ?? null
  const timeclockPathLine = timeclockPathDecision
    ? `PATH /api/timeclock: ${timeclockPathDecision}`
    : 'DIAGNOSTICS NOT AVAILABLE'
  const tokenCount = (value: number | null | undefined): string =>
    typeof value === 'number' && Number.isFinite(value) ? String(value) : '—'
  const tokensLine =
    typeof identity?.readTokens === 'number' || typeof identity?.adminTokens === 'number'
      ? `TOKENS: READ ${tokenCount(identity?.readTokens)} / ADMIN ${tokenCount(identity?.adminTokens)}`
      : null
  const lookupsLine = snapshot
    ? snapshot.ok
      ? describeLookupCounts(snapshot.counts)
      : identity?.canProceed === false
        ? 'NOT CHECKED — IDENTITY BLOCKED'
        : 'FAILED'
    : 'NOT CHECKED'
  const healthLine = snapshot?.health?.message ?? 'HEALTH: NOT AVAILABLE'
  const effectiveUrl = snapshot?.baseUrl ?? health?.baseUrl ?? (baseUrl.trim() || null)
  const lastMessage = snapshot?.message ?? health?.error ?? '—'
  const rotation = swiftPosTokenRotationState(tokenUpdatedAt, new Date())
  const tokenUpdatedLabel = (() => {
    if (!authConfigured) return 'NO TOKEN STORED'
    if (rotation.ageDays === null || !tokenUpdatedAt) {
      return 'UNKNOWN — RE-SAVE THE TOKEN TO START TRACKING'
    }
    const at = new Date(tokenUpdatedAt)
    if (Number.isNaN(at.getTime())) return 'UNKNOWN — RE-SAVE THE TOKEN TO START TRACKING'
    return `${formatDateDMY(localDayKey(at))} (${rotation.ageDays} ${rotation.ageDays === 1 ? 'DAY' : 'DAYS'} AGO)`
  })()

  // Location/terminal labels cached by the connection check — the picker needs
  // no extra POS call. A snapshot from before PR 3 (or no check yet) has none.
  const lookupOptions = snapshot?.options ?? EMPTY_LOOKUP_OPTIONS
  const filterReady = lookupOptions.locations.length > 0 || lookupOptions.terminals.length > 0
  const masterGroupRows = masterGroupLocationRows({
    configuredLocationIds: venueLocations,
    lookupLocations: lookupOptions.locations,
    map: masterGroupMap,
  })
  const mappedMasterGroupCount = masterGroupRows.reduce(
    (total, row) => total + row.groups.length,
    0,
  )
  const plan = buildSalesReportPlan(locations, terminals, { repeatableLocation })
  const combinations = plan.ok ? plan.targets.length : plan.combinations
  const rangeWarning = from && to ? salesRangeWarning(from, to) : null
  const groups = report?.groups ?? []
  const failures = report?.failures ?? []
  const failedCalls = failures.length
  const okCalls = groups.length - failedCalls
  const lastRun = runsState?.lastRun ?? null
  const lastCompletedRun = runsState?.lastCompletedRun ?? null
  // The strip follows the expected (last completed) trading day so it lines up
  // with RETRY during gap catch-up, not whichever older day ran most recently.
  const primaryRun = lastCompletedRun
  const pullNotDue = runsState?.pullDue === false
  const pullDueLabel = runsState?.salesPullTime || DEFAULT_SWIFTPOS_SALES_PULL_TIME
  const canRetry =
    !noVenue &&
    (!lastCompletedRun ||
      lastCompletedRun.status === 'FAILED' ||
      lastCompletedRun.status === 'PARTIAL')

  return (
    <div className="max-w-5xl space-y-4">
      <div>
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">SWIFT POS</h1>
        <p className="font-mono text-xs text-grey-light mt-1 uppercase">
          PULL SALES AND CLERKS FROM SWIFTDOSNET. SALES ARE READ-ONLY — NOTHING IS DEDUCTED.
        </p>
      </div>

      {/* ALL VENUES — every SwiftPOS write is venue-scoped (#307). */}
      {!noVenue && sharedFrom && (
        <div className="border border-info p-3 space-y-1">
          <p className="font-mono text-xs uppercase tracking-wider text-info">
            SHARED FROM {sharedFrom} — CHANGES APPLY TO ALL SHARED VENUES
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            CONNECTION, AUTH, TRADING DAY, SALES PULL TIME, SALES REFRESH AND DOCKET REFRESH ARE SYNCHRONISED
            THROUGH THE SOURCE RECORD — EDITING THEM HERE UPDATES EVERY SHARED VENUE. MENU LINKS, STAFF LINKS,
            RUNS, SNAPSHOTS AND DOCKET STATES STAY LOCAL TO THIS VENUE. THE SOURCE TOKEN HINT IS NOT SHOWN.
          </p>
        </div>
      )}

      {/* ALL VENUES — every SwiftPOS write is venue-scoped (#307). */}
      {noVenue && (
        <div className="border border-warning p-3 space-y-1">
          <p className="font-mono text-xs uppercase tracking-wider text-warning">
            SELECT A VENUE IN THE LEFT PANEL
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SWIFT POS IS VENUE-SCOPED. ALL VENUES IS A READ-ONLY AGGREGATE — PICK
            A VENUE TO SAVE THE URL OR AUTH, OR TO TEST THE CONNECTION.
          </p>
        </div>
      )}

      {/* Connection status strip — cached health (GET) + TEST CONNECTION (POST) */}
      {noVenue ? null : healthAccess === 'DENIED' ? (
        <div className="border border-grey-mid p-3 space-y-1">
          <p className="font-mono text-xs uppercase tracking-wider text-grey-light">
            ● NO ACCESS TO SWIFT POS HEALTH
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            YOUR ACCOUNT NEEDS THE OPS → INVENTORY VIEW GRANT.
          </p>
        </div>
      ) : healthAccess === 'NOT_CONFIGURED' ? (
        <div className="border border-grey-mid p-3 space-y-1">
          <p className="font-mono text-xs uppercase tracking-wider text-grey-light">
            ● NOT CONFIGURED
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SAVE THE SWIFTDOSNET URL BELOW, THEN TEST CONNECTION.
          </p>
        </div>
      ) : (
        <div className={`border ${toneBorder} p-3 space-y-1.5`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className={`font-mono text-xs uppercase tracking-wider ${toneText}`}>
              ● {verdict}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-2xs uppercase text-grey-light">SAVE THE URL FIRST</span>
              <Button size="sm" variant="ghost" onClick={testConnection} loading={checking}>
                TEST CONNECTION
              </Button>
            </div>
          </div>
          <p className={`font-mono text-2xs uppercase ${toneText}`}>LAST MESSAGE: {lastMessage}</p>
          <div className="grid gap-x-6 gap-y-1 font-mono text-2xs uppercase text-grey-light sm:grid-cols-2">
            <span>
              IDENTITY: <span className="text-white">{identityLine}</span>
            </span>
            <span>
              LOOKUPS: <span className="text-white">{lookupsLine}</span>
            </span>
            <span className="sm:col-span-2">
              {healthLine}
            </span>
            <span className="sm:col-span-2">{timeclockPathLine}</span>
            {tokensLine && <span className="sm:col-span-2">{tokensLine}</span>}
            <span>
              LAST CHECKED: <span className="text-white">{lastChecked ?? 'NEVER'}</span>
            </span>
            <span className="truncate">
              EFFECTIVE URL: <span className="text-white">{effectiveUrl ?? 'NOT SET'}</span>
            </span>
          </div>
          {healthNote && <p className="font-mono text-xs text-danger">{healthNote}</p>}
        </div>
      )}

      {/* Connection */}
      <div className="border border-grey-mid p-3 space-y-2">
        <label className="font-mono text-xs uppercase text-grey-light tracking-wider">SwiftDOSnet base URL</label>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://localhost:5080"
            className="flex-1 min-w-[16rem]"
          />
          <Button size="sm" onClick={saveUrl} loading={saving} disabled={noVenue}>SAVE URL</Button>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          THE SWIFTDOSNET WEB SERVICE (NO TRAILING SLASH). SALES COME FROM ITS
          <span className="text-white"> /API/ANALYTICS/SALES </span> ENDPOINT. A POS SALE LINE MATCHES A PRODUCT VIA ITS
          <span className="text-white"> SWIFTPOS ID </span> (SET ON EACH PRODUCT&apos;S MENU-ITEM).
        </p>
        <p className="font-mono text-2xs uppercase leading-tight">
          <a
            href="https://github.com/Smartcile/heavens-hospo-helper/blob/develop/SOP-SWIFTPOS.md"
            target="_blank"
            rel="noreferrer"
            className="text-accent underline hover:text-white transition-colors"
          >
            TAILSCALE ONBOARDING + API-ONLY FILTER - SEE SOP-SWIFTPOS.MD SECTION 8
          </a>
        </p>
      </div>

      {/* Kitchen dockets poll interval (#312) */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          <Input
            label="DOCKET REFRESH (S)"
            type="number"
            min={DOCKET_REFRESH_MIN_SECONDS}
            max={DOCKET_REFRESH_MAX_SECONDS}
            value={docketRefresh}
            onChange={(e) => setDocketRefresh(e.target.value)}
            className="w-40"
            disabled={noVenue}
          />
          <Button
            size="sm"
            onClick={saveDocketRefresh}
            loading={savingDocketRefresh}
            disabled={noVenue}
          >
            SAVE REFRESH
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            WHOLE SECONDS, {DOCKET_REFRESH_MIN_SECONDS}–{DOCKET_REFRESH_MAX_SECONDS} · DEFAULT 5
          </span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          HOW OFTEN THE KITCHEN DOCKETS TAB POLLS WHILE VISIBLE. THE SERVER SHARES A ~4 S CACHE SO
          SEVERAL BROWSERS DO NOT MULTIPLY SWIFTDOSNET CALLS.
        </p>
      </div>

      {/* Dashboard sales widget refresh (#315) */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          <Input
            label="SALES REFRESH (MIN)"
            type="number"
            min={SWIFTPOS_MIN_REFRESH_MINUTES}
            max={SWIFTPOS_MAX_REFRESH_MINUTES}
            value={salesRefresh}
            onChange={(e) => setSalesRefresh(e.target.value)}
            className="w-40"
            disabled={noVenue}
          />
          <Button
            size="sm"
            onClick={saveSalesRefresh}
            loading={savingSalesRefresh}
            disabled={noVenue}
          >
            SAVE SALES REFRESH
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            WHOLE MINUTES, {SWIFTPOS_MIN_REFRESH_MINUTES}–{SWIFTPOS_MAX_REFRESH_MINUTES} · DEFAULT{' '}
            {SWIFTPOS_DEFAULT_REFRESH_MINUTES}
          </span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          HOW OFTEN THE DASHBOARD SALES TODAY — BY LOCATION WIDGET REFRESHES WHILE VISIBLE. THE
          SERVER SHARES A ~60 S CACHE SO SEVERAL MANAGERS DO NOT MULTIPLY SWIFTDOSNET CALLS.
        </p>
      </div>

      {/* Auth — the token is write-only; only the masked hint comes back. */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <label className="font-mono text-xs uppercase text-grey-light tracking-wider">SwiftDOSnet auth</label>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {authConfigured
              ? <>TOKEN SAVED — <span className="text-white">{authHint ?? '****'}</span></>
              : 'NO TOKEN SAVED'}
          </span>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Select
            label="AUTH MODE"
            value={authMode}
            onChange={(e) => setAuthMode(e.target.value === 'TOKEN' ? 'TOKEN' : 'NONE')}
            options={[
              { value: 'NONE', label: 'NONE' },
              { value: 'TOKEN', label: 'TOKEN (BEARER)' },
            ]}
            className="w-44"
          />
          <Input
            label="TOKEN (WRITE-ONLY)"
            type="password"
            autoComplete="new-password"
            value={authToken}
            onChange={(e) => setAuthToken(e.target.value)}
            placeholder={authConfigured ? 'LEAVE BLANK TO KEEP THE SAVED TOKEN' : 'sdos_…'}
            className="flex-1 min-w-[16rem]"
          />
          <Button size="sm" onClick={saveAuth} loading={savingAuth} disabled={noVenue}>SAVE AUTH</Button>
          {authConfigured && (
            <Button size="sm" variant="danger" onClick={clearAuthToken} loading={savingAuth} disabled={noVenue}>
              CLEAR TOKEN
            </Button>
          )}
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          THE TOKEN IS WRITE-ONLY — IT IS NEVER SHOWN AGAIN. LEAVING IT BLANK KEEPS THE SAVED TOKEN;
          <span className="text-white"> CLEAR TOKEN </span> REMOVES IT AND SETS AUTH MODE TO
          <span className="text-white"> NONE </span>. USE
          <span className="text-white"> TOKEN (BEARER) </span> WHEN SWIFTDOSNET REQUIRES AUTH.
        </p>
      </div>

      {/* Token rotation (#313) — rotation is safe only in the vendor's
          two-token overlap order; the stamp is the audit trail. */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">Token rotation</h3>
          <span className="font-mono text-2xs uppercase text-grey-light">
            MASKED HINT: {authConfigured ? (authHint ?? '****') : '—'}
          </span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light">
          LAST UPDATED: <span className="text-white">{tokenUpdatedLabel}</span>
        </p>
        {authConfigured && rotation.stale && (
          <p className="font-mono text-xs uppercase text-warning">
            ● ROTATION REMINDER — {rotation.message}. OLDER THAN {SWIFTPOS_TOKEN_ROTATION_DAYS} DAYS.
          </p>
        )}
        <ol className="list-decimal list-inside space-y-0.5 font-mono text-2xs uppercase text-grey-light">
          <li>
            CREATE <span className="text-white">hhh-b</span> ON SWIFTDOSNET — KEEP{' '}
            <span className="text-white">hhh-a</span> ACTIVE.
          </li>
          <li>
            PASTE <span className="text-white">hhh-b</span> ABOVE AND PRESS SAVE AUTH (OVERWRITES
            hhh-a; A BLANK FIELD KEEPS THE STORED TOKEN).
          </li>
          <li>
            CONFIRM THE STRIP IS GREEN / <span className="text-white">AUTH TOKEN</span>.
          </li>
          <li>
            REMOVE <span className="text-white">hhh-a</span> ON THE VENDOR SIDE. NEVER REMOVE THE OLD
            TOKEN FIRST; LABELS SWAP NEXT TIME.
          </li>
        </ol>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant={section === 'sales' ? 'primary' : 'ghost'} onClick={() => setSection('sales')}>SALES</Button>
        <Button size="sm" variant={section === 'covers' ? 'primary' : 'ghost'} onClick={() => setSection('covers')}>COVERS</Button>
        <Button size="sm" variant={section === 'staff' ? 'primary' : 'ghost'} onClick={() => setSection('staff')}>STAFF SYNC</Button>
        <Button size="sm" variant={section === 'menu' ? 'primary' : 'ghost'} onClick={() => setSection('menu')}>MENU LINKS</Button>
        <Button size="sm" variant={section === 'printgroups' ? 'primary' : 'ghost'} onClick={() => setSection('printgroups')}>PRINT GROUPS</Button>
        <Button size="sm" variant={section === 'members' ? 'primary' : 'ghost'} onClick={() => setSection('members')}>MEMBERS</Button>
        <Button size="sm" variant={section === 'giftcards' ? 'primary' : 'ghost'} onClick={() => setSection('giftcards')}>GIFT CARDS</Button>
        <Button size="sm" variant={section === 'promotions' ? 'primary' : 'ghost'} onClick={() => setSection('promotions')}>PROMOTIONS</Button>
      </div>

      {section === 'sales' && (
        <>
      {/* Trading day + scheduled morning pull (#123) */}
      <div className="border border-grey-mid p-3 space-y-2">
        <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
          Trading day &amp; auto pull
        </h3>
        <div className="flex flex-wrap items-end gap-3">
          <Input
            label="TRADING DAY START (HH:MM)"
            type="time"
            value={tradingDayStart}
            onChange={(e) => setTradingDayStart(e.target.value)}
            className="w-40"
            disabled={noVenue}
          />
          <Input
            label="SALES PULL TIME (HH:MM)"
            type="time"
            value={salesPullTime}
            onChange={(e) => setSalesPullTime(e.target.value)}
            className="w-40"
            disabled={noVenue}
          />
          <Button size="sm" onClick={saveSchedule} loading={savingSchedule} disabled={noVenue}>
            SAVE TRADING DAY
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {tradingDayStart || DEFAULT_SWIFTPOS_TRADING_DAY_START}–
            {tradingDayStart || DEFAULT_SWIFTPOS_TRADING_DAY_START} · DAILY PULL AT{' '}
            {salesPullTime || DEFAULT_SWIFTPOS_SALES_PULL_TIME}
          </span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          VENUE LOCAL TIME. THE MORNING PULL COVERS THE TRADING DAY THAT JUST CLOSED AND STORES THE
          REPORT BELOW. FAILED PULLS ALERT ON THE DASHBOARD — USE RETRY BELOW.
        </p>
      </div>

      {/* LAST PULL strip (#123) */}
      {!noVenue && runsState && (
        <div
          className={`border p-3 space-y-1.5 ${primaryRun?.status === 'FAILED' ? 'border-danger' : 'border-grey-mid'}`}
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">Last pull</h3>
            <span className="font-mono text-2xs uppercase text-grey-light">
              EXPECTED TRADING DAY{' '}
              <span className="text-white">{runsState.lastCompletedTradingDay}</span>
              {pullNotDue && (
                <>
                  {' · '}DUE AT <span className="text-white">{pullDueLabel}</span>
                </>
              )}
            </span>
          </div>
          {!primaryRun ? (
            <>
              <p className="font-mono text-2xs uppercase text-grey-light">
                {lastRun
                  ? `NO SALES PULL FOR TRADING DAY ${runsState.lastCompletedTradingDay} YET — EXPECTED AUTO PULL AT ${pullDueLabel}.`
                  : `NO SALES PULL YET — FIRST AUTO PULL AT ${pullDueLabel} (TRADING DAY ${runsState.tradingDayStart}–${runsState.tradingDayStart}).`}
              </p>
              {lastRun && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  LATEST RUN: TRADING DAY {lastRun.tradingDay} — {lastRun.status}
                </p>
              )}
            </>
          ) : (
            <>
              <p className={`font-mono text-xs uppercase ${salesRunTone(primaryRun.status)}`}>
                ● {primaryRun.status === 'COMPLETE' ? 'COMPLETE' : primaryRun.status} —{' '}
                <span className="text-white">TRADING DAY {primaryRun.tradingDay}</span>
              </p>
              {lastRun && lastRun.id !== primaryRun.id && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  LATEST RUN: TRADING DAY {lastRun.tradingDay} — {lastRun.status}
                </p>
              )}
              <div className="grid gap-x-6 gap-y-1 font-mono text-2xs uppercase text-grey-light sm:grid-cols-2">
                <span>
                  FINISHED:{' '}
                  <span className="text-white">
                    {describeSwiftPosAge(primaryRun.finishedAt ?? primaryRun.startedAt, new Date()) ?? '—'}
                  </span>
                </span>
                <span>
                  CALLS: <span className="text-white">{primaryRun.calls ?? '—'}</span>
                </span>
                <span>
                  DURATION:{' '}
                  <span className="text-white">
                    {primaryRun.durationMs != null
                      ? `${(primaryRun.durationMs / 1000).toFixed(1)}S`
                      : '—'}
                  </span>
                </span>
                <span>
                  ATTEMPTS: <span className="text-white">{primaryRun.attempts}</span>
                </span>
              </div>
              {(primaryRun.warnings.length > 0 || primaryRun.truncated) && (
                <div className="space-y-0.5">
                  {primaryRun.warnings.map((warning, i) => (
                    <p key={i} className="font-mono text-2xs uppercase text-warning">
                      {warning}
                    </p>
                  ))}
                  {primaryRun.truncated && (
                    <p className="font-mono text-2xs uppercase text-warning">
                      TRUNCATED — THE STORED REPORT IS NOT COMPLETE.
                    </p>
                  )}
                </div>
              )}
              {primaryRun.status === 'FAILED' && (
                <p className="font-mono text-xs text-danger">
                  SALES PULL FAILED — {primaryRun.error ?? 'UNKNOWN ERROR'}
                </p>
              )}
            </>
          )}
          {canRetry && (
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="ghost" onClick={retryLastPull} loading={retrying}>
                RETRY LAST TRADING DAY
              </Button>
              {pullNotDue && (
                <span className="font-mono text-2xs uppercase text-grey-light">
                  DUE AT <span className="text-white">{pullDueLabel}</span>
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Run history + manual range backfill (#578) */}
      {!noVenue && (
        <div className="border border-grey-mid p-3 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
              Run history &amp; range backfill
            </h3>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {runsFilter
                ? `FILTERED ${runsFilter.from} → ${runsFilter.to}`
                : `LATEST ${SWIFTPOS_SALES_RUNS_DEFAULT_LIMIT}`}
            </span>
          </div>
          <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
            ONE RUN PER TRADING DAY — STORED IN SWIFT POS SALES RUNS. BACKFILL PULLS MISSING, FAILED
            OR PARTIAL DAYS OLDEST FIRST (MAX {SWIFTPOS_SALES_BACKFILL_MAX_DAYS} DAYS, ENDING BY THE
            LAST COMPLETED TRADING DAY{runsState?.lastCompletedTradingDay ? ` ${runsState.lastCompletedTradingDay}` : ''});
            COMPLETE DAYS AND DELETED RUNS ARE SKIPPED. THE LIVE DATE-RANGE REPORT LIVES AT{' '}
            <Link href="/admin/sales" className="underline text-white hover:text-grey-light">
              SALES REPORTS (/ADMIN/SALES) →
            </Link>
            .
          </p>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">From</label>
              <DateInput
                aria-label="BACKFILL FROM"
                value={backfillFrom}
                onChange={(e) => setBackfillFrom(e.target.value)}
              />
            </div>
            <div>
              <label className="font-mono text-xs uppercase text-grey-light block mb-1">To</label>
              <DateInput
                aria-label="BACKFILL TO"
                value={backfillTo}
                onChange={(e) => setBackfillTo(e.target.value)}
              />
            </div>
            <Button size="sm" onClick={backfillRange} loading={backfilling} disabled={noVenue}>
              BACKFILL RANGE
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void filterRuns()}
              loading={loadingRuns}
              disabled={noVenue}
            >
              FILTER RUNS
            </Button>
            {runsFilter && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void clearRunsFilter()}
                disabled={loadingRuns}
              >
                CLEAR FILTER
              </Button>
            )}
          </div>
          {backfillSummary && backfillApplied && (
            <p className="font-mono text-2xs uppercase text-grey-light">
              BACKFILL {backfillApplied.from} → {backfillApplied.to}: {backfillSummary.complete}{' '}
              COMPLETE · {backfillSummary.partial} PARTIAL · {backfillSummary.failed} FAILED ·{' '}
              {backfillSummary.skipped} SKIPPED
            </p>
          )}
          {backfillDays && backfillDays.length > 0 && (
            <div className="divide-y divide-grey-mid border border-grey-mid">
              {backfillDays.map((day) => (
                <div
                  key={day.tradingDay}
                  className="flex flex-wrap items-baseline justify-between gap-2 px-2 py-1 font-mono text-2xs uppercase"
                >
                  <span className="text-white">{day.tradingDay}</span>
                  <span className={salesRunTone(day.status)}>
                    {day.status}
                    {day.reason ? ` — ${day.reason}` : ''}
                    {day.error ? ` — ${day.error}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div className="space-y-1">
            <h4 className="font-mono text-2xs uppercase text-grey-light">
              {runsFilter ? `RUNS IN RANGE (${runsState?.runs?.length ?? 0})` : `LATEST RUNS (${runsState?.runs?.length ?? 0})`}
            </h4>
            {!runsState ? (
              <p className="font-mono text-2xs uppercase text-grey-light">NO RUN HISTORY YET.</p>
            ) : runsState.runs.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">NO RUNS FOR THIS RANGE.</p>
            ) : (
              <div className="divide-y divide-grey-mid border border-grey-mid">
                {runsState.runs.map((run) => (
                  <div
                    key={run.id}
                    className="flex flex-wrap items-baseline justify-between gap-2 px-2 py-1 font-mono text-2xs uppercase"
                  >
                    <span className="text-white">{run.tradingDay}</span>
                    <span className={salesRunTone(run.status)}>{run.status}</span>
                    <span className="text-grey-light">{run.triggeredBy}</span>
                    <span className="text-grey-light">
                      {describeSwiftPosAge(run.finishedAt ?? run.startedAt, new Date()) ?? '—'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Range + run */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">From</label>
            <DateInput value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div>
            <label className="font-mono text-xs uppercase text-grey-light block mb-1">To</label>
            <DateInput value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
          <Button size="sm" onClick={run} loading={running} disabled={noVenue || !plan.ok}>
            ↻ RUN — PULL + DRAWDOWN
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">BLANK DATES = CURRENT TRADING DAY</span>
        </div>
        {rangeWarning && <p className="font-mono text-2xs uppercase text-warning">{rangeWarning}</p>}
        {running && (
          <p className="font-mono text-2xs uppercase text-grey-light loading-cursor">
            PULLING {combinations} {combinations === 1 ? 'CALL' : 'CALLS'}…
          </p>
        )}
      </div>

      {/* Venue configured locations for the shared dashboard filter (#443) */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            VENUE LOCATIONS
          </h3>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {venueLocations.length === 0
              ? 'ALL LOOKUP LOCATIONS'
              : `${venueLocations.length} CONFIGURED`}
          </span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          THESE LOCATIONS ARE THIS VENUE&apos;S SWIFTPOS OWNERSHIP FOR SALES, THE SHARED DASHBOARD
          FILTER AND CLOCKS IN A SHARED SWIFT POS SETUP (ONE OWNING VENUE PER LOCATION; CLOCKS AT
          ANOTHER VENUE&apos;S LOCATION ARE SKIPPED). EMPTY = ALL LOCATIONS FROM THE CACHED LOOKUPS
          FOR A SINGLE VENUE, AND CLAIMS NOTHING IN A SHARED SETUP. LOCAL TO THIS VENUE EVEN WHEN
          SWIFTPOS IS SHARED.
        </p>
        <div className="space-y-1">
          <div className="font-mono text-2xs uppercase text-grey-light">Dashboard locations</div>
          {lookupOptions.locations.filter((option) => /^[1-9]\d*$/.test(option.id)).length === 0 ? (
            <p className="font-mono text-2xs uppercase text-grey-light">NONE IN THE LOOKUPS</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                aria-pressed={venueLocations.length === 0}
                onClick={() => setVenueLocations([])}
                className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider ${
                  venueLocations.length === 0
                    ? 'border-white bg-white text-black'
                    : 'border-grey-mid text-white hover:border-white'
                }`}
              >
                ALL
              </button>
              {lookupOptions.locations
                .filter((option) => /^[1-9]\d*$/.test(option.id))
                .map((option) => {
                  const active = venueLocations.includes(option.id)
                  return (
                    <button
                      key={option.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setVenueLocations((current) => {
                          const next = current.includes(option.id)
                            ? current.filter((value) => value !== option.id)
                            : [...current, option.id]
                          return next.sort((a, b) => Number(a) - Number(b))
                        })
                      }
                      title={option.name ? `${option.name} (${option.id})` : `#${option.id}`}
                      className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider ${
                        active
                          ? 'border-white bg-white text-black'
                          : 'border-grey-mid text-white hover:border-white'
                      }`}
                    >
                      {option.name || option.id}
                    </button>
                  )
                })}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={saveVenueLocations}
            loading={savingVenueLocations}
            disabled={noVenue}
          >
            SAVE VENUE LOCATIONS
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {!filterReady
              ? 'DASHBOARD LOCATIONS UNAVAILABLE — RUN TEST CONNECTION ABOVE.'
              : 'EMPTY SELECTION = ALL LOCATIONS.'}
          </span>
        </div>
      </div>

      {/* Master-group → venue location attribution (#482 storage, #552 sales).
          The numeric map is sent to SwiftDOSnet's `attribute` param for the
          dashboard sales widgets and the /admin/sales report; covers, clocks,
          dockets and sales pull/runs stay POS-location. */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            MASTER GROUP ATTRIBUTION
          </h3>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {mappedMasterGroupCount === 0 ? 'NOT CONFIGURED' : `${mappedMasterGroupCount} MAPPED`}
          </span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          MAP SWIFTPOS MASTER GROUPS TO THE VENUE LOCATION THAT OWNS THEM (E.G. EATERY → FOOD,
          COFFEE). APPLIES TO THE DASHBOARD SALES WIDGETS AND THE SALES REPORT (/ADMIN/SALES) —
          BUDGET STAYS VENUE-WIDE, WHILE COVERS, CLOCKS, DOCKETS AND SALES PULLS/RUNS STAY
          POS-LOCATION. REQUIRES THE MATCHING SWIFTDOSNET BUILD; AN OLDER BUILD FAILS SOFT WITH A
          VISIBLE NOT-APPLIED NOTE, AND ONLY NUMERIC MASTER GROUP IDS ARE SENT (NAME-ONLY KEYS ARE
          IGNORED). SAVING THE MAPPING REFRESHES TOTALS ON THE NEXT READ. UNMAPPED MASTER GROUPS
          FALL BACK TO THE RECEIPT&apos;S POS LOCATION. LOCAL TO THIS VENUE EVEN WHEN SWIFTPOS IS
          SHARED.
        </p>
        {masterGroupsStatus === 'ERROR' && masterGroupsNote && (
          <p className="font-mono text-2xs uppercase text-warning">
            MASTER GROUPS UNAVAILABLE — {masterGroupsNote}
          </p>
        )}
        {masterGroupsTruncated && masterGroupsStatus === 'OK' && (
          <p className="font-mono text-2xs uppercase text-warning">
            MASTER GROUP LIST TRUNCATED — SOME GROUPS ARE NOT LISTED.
          </p>
        )}
        {masterGroupRows.length === 0 ? (
          <p className="font-mono text-2xs uppercase text-grey-light">
            NO SWIFTPOS LOCATIONS CONFIGURED OR IN THE LOOKUPS.
          </p>
        ) : (
          <div className="divide-y divide-grey-mid border border-grey-mid">
            {masterGroupRows.map((row) => {
              const takenElsewhere = new Map<string, string>()
              for (const other of masterGroupRows) {
                if (other.id === row.id) continue
                for (const key of other.groups) takenElsewhere.set(key, other.label)
              }
              const available = masterGroupOptions.filter(
                (option) => !row.groups.includes(option.key) && !takenElsewhere.has(option.key),
              )
              return (
                <div key={row.id} className="px-3 py-2 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-mono text-xs uppercase text-white">
                        {row.label}
                        {!row.selected && (
                          <span className="ml-2 font-mono text-2xs uppercase text-warning">
                            NOT SELECTED
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-2xs uppercase text-grey-light">
                        LOCATION {row.id} · {row.groups.length}{' '}
                        {row.groups.length === 1 ? 'GROUP' : 'GROUPS'}
                      </div>
                    </div>
                    <Select
                      aria-label={`ADD MASTER GROUP FOR LOCATION ${row.id}`}
                      value=""
                      disabled={noVenue || available.length === 0}
                      onChange={(e) => addMasterGroupToLocation(row.id, e.target.value)}
                      options={[
                        {
                          value: '',
                          label:
                            masterGroupOptions.length === 0
                              ? 'NO MASTER GROUPS AVAILABLE'
                              : 'ADD MASTER GROUP…',
                        },
                        ...available.map((option) => ({
                          value: option.key,
                          label: option.name,
                        })),
                      ]}
                    />
                  </div>
                  {row.groups.length === 0 ? (
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      NO MASTER GROUPS — SALES AT THIS LOCATION STAY POS-LOCATION.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {row.groups.map((key) => {
                        const label = masterGroupDisplayLabel(key, masterGroupOptions)
                        return (
                          <button
                            key={key}
                            type="button"
                            disabled={noVenue}
                            aria-label={`REMOVE ${label} FROM LOCATION ${row.id}`}
                            title={key}
                            onClick={() => removeMasterGroupFromLocation(row.id, key)}
                            className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase tracking-wider text-white hover:border-danger hover:text-danger disabled:opacity-40"
                          >
                            {label} ×
                          </button>
                        )
                      })}
                    </div>
                  )}
                  {row.groups.some(
                    (key) => !masterGroupOptions.some((option) => option.key === key),
                  ) && (
                    <p className="font-mono text-2xs uppercase text-warning">
                      UNKNOWN MASTER GROUPS STAY SAVED UNTIL REMOVED.
                    </p>
                  )}
                </div>
              )
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            onClick={saveMasterGroupMap}
            loading={savingMasterGroupMap}
            disabled={noVenue}
          >
            SAVE MASTER GROUP ATTRIBUTION
          </Button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {!filterReady
              ? 'LOCATION LIST UNAVAILABLE — RUN TEST CONNECTION ABOVE.'
              : 'ONE MASTER GROUP CAN ONLY BELONG TO ONE LOCATION.'}
          </span>
        </div>
      </div>

      {/* PENDING SALES excluded table numbers (#558) — venue-wide across the
          venue's POS locations; consumer-scoped even when SwiftPOS is shared. */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">
            PENDING SALES — EXCLUDED TABLE NUMBERS
          </h3>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {excludedTableNumbers.length === 0
              ? 'NONE EXCLUDED'
              : `${excludedTableNumbers.length} EXCLUDED`}
          </span>
        </div>
        <p className="font-mono text-2xs uppercase text-grey-light leading-tight">
          TABLE NUMBERS MATCHED AGAINST THE SWIFTPOS OPEN-SALE TABLE NUMBER (FOR EXAMPLE STAFF
          TABS LEFT OPEN). EXCLUDED TABLES STAY IN THE DASHBOARD PENDING SALES BREAKDOWN WITH AN
          EXCLUDED BADGE AND SUBTOTAL BUT ARE LEFT OUT OF THE HEADLINE FIGURE. APPLIES
          VENUE-WIDE ACROSS THE VENUE&apos;S POS LOCATIONS AND STAYS LOCAL TO THIS VENUE EVEN WHEN
          SWIFTPOS IS SHARED.
        </p>
        {excludedTableNumbers.length === 0 ? (
          <p className="font-mono text-2xs uppercase text-grey-light">
            NO EXCLUDED TABLE NUMBERS — EVERY OPEN TABLE COUNTS IN PENDING SALES.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {excludedTableNumbers.map((tableNumber) => (
              <button
                key={tableNumber}
                type="button"
                disabled={noVenue}
                aria-label={`REMOVE TABLE ${tableNumber} FROM EXCLUDED`}
                onClick={() => removeExcludedTableNumber(tableNumber)}
                className="border border-grey-mid px-2 py-1 font-mono text-2xs uppercase tracking-wider text-white hover:border-danger hover:text-danger disabled:opacity-40"
              >
                TABLE {tableNumber} ×
              </button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2">
          <Input
            label="EXCLUDED TABLE NUMBER"
            aria-label="EXCLUDED TABLE NUMBER"
            value={excludedTableInput}
            disabled={noVenue}
            placeholder="e.g. 12"
            onChange={(e) => setExcludedTableInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                addExcludedTableNumbers()
              }
            }}
            className="w-40"
          />
          <Button size="sm" variant="ghost" onClick={addExcludedTableNumbers} disabled={noVenue}>
            ADD
          </Button>
          <Button
            size="sm"
            onClick={saveExcludedTableNumbers}
            loading={savingExcludedTables}
            disabled={noVenue}
          >
            SAVE EXCLUDED TABLE NUMBERS
          </Button>
        </div>
        <span className="font-mono text-2xs uppercase text-grey-light">
          WHOLE POSITIVE TABLE NUMBERS; SAVING APPLIES TO THE NEXT PENDING SALES READ.
        </span>
      </div>

      {/* Multi-location / terminal filter */}
      <div className="border border-grey-mid p-3 space-y-2">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-mono text-xs uppercase text-grey-light tracking-wider">Locations &amp; terminals</h3>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {locations.length === 0 && terminals.length === 0
              ? 'ALL LOCATIONS — ALL TERMINALS'
              : `${combinations} ${combinations === 1 ? 'CALL' : 'CALLS'}`}
            {' · MAX '}{SWIFTPOS_MAX_REPORT_CALLS}
          </span>
        </div>
        {!filterReady ? (
          <p className="font-mono text-2xs uppercase text-grey-light">
            LOCATION/TERMINAL LIST NOT LOADED — RUN TEST CONNECTION ABOVE TO LOAD THE SWIFTDOSNET LOOKUPS.
          </p>
        ) : (
          <>
            <FilterRow
              label="Locations"
              allLabel="ALL LOCATIONS"
              options={lookupOptions.locations}
              selected={locations}
              onToggle={(id) => setLocations((current) => toggleId(current, id))}
              onClear={() => setLocations([])}
            />
            <FilterRow
              label="Terminals"
              allLabel="ALL TERMINALS"
              options={lookupOptions.terminals}
              selected={terminals}
              onToggle={(id) => setTerminals((current) => toggleId(current, id))}
              onClear={() => setTerminals([])}
            />
            {(locations.length > 0 || terminals.length > 0) && (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => { setLocations([]); setTerminals([]) }}
              >
                CLEAR FILTERS
              </Button>
            )}
          </>
        )}
        {!plan.ok && <p className="font-mono text-xs text-danger">{plan.error}</p>}
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger p-2">{error}</p>}

      {report && (
        <>
          {/* Summary */}
          <div className="border border-grey-mid p-3">
            <p className="font-mono text-2xs uppercase text-grey-light mb-2">
              {reportAsPulledAt
                ? 'STORED MORNING PULL — LAST COMPLETED TRADING DAY ONLY. '
                : 'PRODUCT SALES + DRAWDOWN FOR THE SELECTED RANGE. '}
              <Link href="/admin/sales" className="underline text-white hover:text-grey-light">
                OPEN LIVE SALES REPORTS (/ADMIN/SALES) →
              </Link>
            </p>
            {reportAsPulledAt && (
              <p className="font-mono text-2xs uppercase text-grey-light mb-2">
                AS PULLED <span className="text-white">{formatPulledAt(reportAsPulledAt)}</span>
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <Stat label="RANGE" value={`${report.from} → ${report.to}`} />
              <Stat label="PRODUCTS MAPPED" value={`${report.mapped} / ${report.products}`} />
              <Stat label="UNITS SOLD" value={fmt(report.totalQty)} />
              <Stat label="UNITS MATCHED" value={fmt(report.matchedQty)} />
            </div>
            {report.tradingDay?.defaulted && (
              <p className="font-mono text-2xs uppercase text-grey-light mt-2">
                {report.tradingDay.label}
              </p>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-3 pt-3 border-t border-grey-mid">
              <Stat label="SCOPE" value={scopeLabel(report.filter)} />
              <Stat label="CALLS" value={String(report.calls ?? 1)} />
              <Stat
                label="DURATION"
                value={report.durationMs != null ? `${(report.durationMs / 1000).toFixed(1)}S` : '—'}
              />
              <Stat label="COMPLETE" value={report.complete === false ? 'NO' : 'YES'} />
            </div>
          </div>

          {/* Never present a partial or truncated total as complete. */}
          {(report.partial || report.truncated) && (
            <div className="border border-danger p-3 space-y-1">
              {report.partial && (
                <p className="font-mono text-xs uppercase text-danger">
                  PARTIAL — {okCalls} OF {groups.length} CALLS RETURNED DATA. THE TOTALS EXCLUDE THE FAILED ONES.
                </p>
              )}
              {report.truncated && (
                <p className="font-mono text-xs uppercase text-danger">
                  TRUNCATED — THE POS RETURNED ITS 1,000-ROW LIMIT, SO THIS TOTAL IS NOT COMPLETE. NARROW THE DATE RANGE OR THE LOCATION.
                </p>
              )}
            </div>
          )}

          {(report.warnings?.length ?? 0) > 0 && (
            <div className="border border-warning p-3 space-y-1">
              {report.warnings?.map((warning, i) => (
                <p key={i} className="font-mono text-xs uppercase text-warning">{warning}</p>
              ))}
            </div>
          )}

          {/* Per-call rows — the failed ones are excluded from the totals above. */}
          {groups.length > 1 && (
            <Section
              title={`BY LOCATION / TERMINAL (${groups.length})`}
              hint="One row per POS call. A failed call is never summed into the totals."
            >
              <Table
                head={['SCOPE', 'STATUS', 'UNITS', 'MATCHED', 'ROWS', 'PROBLEM']}
                rows={groups.map((group) => [
                  group.label,
                  groupStatus(group),
                  fmt(group.totalQty),
                  fmt(group.matchedQty),
                  String(group.rows),
                  group.error ?? '—',
                ])}
                danger={groups.map((group) => !group.ok || group.truncated)}
              />
            </Section>
          )}

          {/* Unmatched — the mapping gaps */}
          <Section
            title={`UNMATCHED SALES (${report.unmatched.length})`}
            hint="POS products with no product carrying that SwiftPOS ID — set it to map them."
          >
            {report.unmatched.length === 0 ? (
              <p className="font-mono text-xs text-success px-3 py-2">EVERY SOLD PRODUCT IS MAPPED.</p>
            ) : (
              <Table
                head={['CODE', 'DESCRIPTION', 'QTY']}
                rows={report.unmatched.map((s) => [s.inventoryCode, s.label || '—', fmt(s.qty)])}
              />
            )}
          </Section>

          {/* Sold + how it maps */}
          <Section title={`SOLD — MATCHED (${report.matched.length})`} hint="Each sale and the product + serve(s) it maps to.">
            {report.matched.length === 0 ? (
              <p className="font-mono text-xs text-grey-light px-3 py-2">NOTHING MATCHED FOR THIS RANGE.</p>
            ) : (
              <Table
                head={['CODE', 'PRODUCT', 'QTY', 'DRAWS']}
                rows={report.matched.map((s) => [s.inventoryCode, s.itemName ?? '—', fmt(s.qty), s.serveSummary ?? '—'])}
              />
            )}
          </Section>

          {/* Sales by ledger category (#465) - computed on request, never stored. */}
          {report.categoryRollups && (
            <CategoryRollupSection rollup={report.categoryRollups} />
          )}

          {/* Set-menu / composition rollup (#461) — hidden when no groups exist. */}
          {report.compositionRollups && report.compositionRollups.groups.length > 0 && (
            <CompositionSection rollup={report.compositionRollups} />
          )}

          {/* Drawdown */}
          <Section
            title={`STOCK DRAWDOWN (${consumption?.drawdown.length ?? 0})`}
            hint="What selling this range would consume, vs on-hand. Grams where the item has a density."
          >
            {!consumption || consumption.drawdown.length === 0 ? (
              <p className="font-mono text-xs text-grey-light px-3 py-2">NO DRAWDOWN — NO MATCHED PRODUCTS WITH SERVES.</p>
            ) : (
              <Table
                head={['STOCK ITEM', 'REQUIRED', 'ON HAND', 'VARIANCE']}
                rows={consumption.drawdown.map((d) => [
                  d.name,
                  `${fmt(d.qty)} ${d.unit === 'BASE' ? '' : d.unit}`.trim(),
                  d.unit === 'BASE' ? fmt(d.currentQty) : '—',
                  d.variance == null ? '—' : fmt(d.variance),
                ])}
                danger={consumption.drawdown.map((d) => d.variance != null && d.variance < 0)}
              />
            )}
          </Section>

          {consumption && consumption.errors.length > 0 && (
            <Section title={`PROBLEMS (${consumption.errors.length})`} hint="Products that could not be expanded.">
              <div className="p-3 space-y-1">
                {consumption.errors.map((e, i) => (
                  <p key={i} className="font-mono text-xs text-warning">{e}</p>
                ))}
              </div>
            </Section>
          )}
        </>
      )}
        </>
      )}

      {!noVenue && section === 'covers' && (
        <SwiftPosCoversPanel venueId={venueId} lookupOptions={lookupOptions} />
      )}
      {!noVenue && section === 'staff' && <SwiftPosStaffSync venueId={venueId} />}
      {!noVenue && section === 'menu' && <SwiftPosMenuLinks venueId={venueId} />}
      {!noVenue && section === 'printgroups' && <SwiftPosPrintGroups venueId={venueId} />}
      {!noVenue && section === 'members' && <SwiftPosMembersPanel venueId={venueId} />}
      {section === 'giftcards' && <SwiftPosGiftCardsPanel venueId={venueId} />}
      {section === 'promotions' && <SwiftPosPromotions venueId={venueId} />}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="font-mono text-2xs uppercase text-grey-light mb-0.5">{label}</div>
      <div className="font-mono text-sm text-white">{value}</div>
    </div>
  )
}

function FilterRow({
  label,
  allLabel,
  options,
  selected,
  onToggle,
  onClear,
}: {
  label: string
  allLabel: string
  options: readonly SwiftPosLookupOption[]
  selected: number[]
  onToggle: (id: number) => void
  onClear: () => void
}) {
  // The POS filter values are positive numbers; a stray `0` or label-only entry
  // is not filterable (the route rejects it), so it never renders as a chip.
  const usable = options.filter((option) => /^[1-9]\d*$/.test(option.id))
  return (
    <div className="space-y-1">
      <div className="font-mono text-2xs uppercase text-grey-light">{label}</div>
      {usable.length === 0 ? (
        <p className="font-mono text-2xs uppercase text-grey-light">NONE IN THE LOOKUPS</p>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            aria-pressed={selected.length === 0}
            onClick={onClear}
            title={allLabel}
            className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider ${selected.length === 0 ? 'border-white bg-white text-black' : 'border-grey-mid text-white hover:border-white'}`}
          >
            {allLabel}
          </button>
          {usable.map((option) => {
            const id = Number(option.id)
            const active = selected.includes(id)
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={active}
                onClick={() => onToggle(id)}
                title={option.name ? `${option.name} (${option.id})` : `#${option.id}`}
                className={`border px-2 py-1 font-mono text-2xs uppercase tracking-wider ${active ? 'border-white bg-white text-black' : 'border-grey-mid text-white hover:border-white'}`}
              >
                {option.name ? `${option.name} (${option.id})` : option.id}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )
}

function CategoryRollupSection({
  rollup,
}: {
  rollup: NonNullable<Report['categoryRollups']>
}) {
  const named = rollup.rows.filter(
    (row) =>
      row.ledgerCategory !== 'UNCATEGORISED' &&
      row.ledgerCategory !== 'UNMATCHED' &&
      row.ledgerCategory !== 'AMBIGUOUS',
  )
  return (
    <Section
      title="SALES BY LEDGER CATEGORY"
      hint="Matched products grouped by their ledger category. Unmatched and ambiguous sales stay visible so the rollup reconciles to the overall total."
    >
      {rollup.rows.length === 0 ? (
        <p className="font-mono text-xs text-grey-light px-3 py-2">NO SALES TO GROUP FOR THIS RANGE.</p>
      ) : named.length === 0 ? (
        <p className="font-mono text-xs text-grey-light px-3 py-2">
          NO LEDGER CATEGORIES SET — ASSIGN ONE UNDER PRODUCT INFO OR MENU ITEMS TO GROUP SALES BY LEDGER LINE.
        </p>
      ) : (
        <>
          {rollup.complete === false && (
            <p className="font-mono text-xs uppercase text-danger px-3 py-2 border-b border-grey-mid">
              INCOMPLETE — THIS ROLLUP EXCLUDES FAILED OR TRUNCATED CALLS AND IS NOT THE WHOLE TOTAL.
            </p>
          )}
          <Table
            head={['LEDGER CATEGORY', 'PRODUCTS', 'UNITS', 'GROSS', 'NET', '% OF TOTAL']}
            rows={rollup.rows.map((row) => [
              row.ledgerCategory,
              String(row.productCount),
              fmt(row.qty),
              money(row.gross),
              money(row.net),
              `${row.sharePct.toFixed(1)}%`,
            ])}
          />
        </>
      )}
    </Section>
  )
}

function CompositionSection({ rollup }: { rollup: SalesCompositionRollup }) {
  return (
    <Section
      title="SET MENU / COMPOSITION"
      hint="Parent set-menu sales with their $0 component rows nested underneath. Parent revenue/qty stay unchanged; component qty is never added to the parent total."
    >
      {rollup.complete === false && (
        <p className="font-mono text-xs uppercase text-danger px-3 py-2 border-b border-grey-mid">
          INCOMPLETE — COMPONENT QUANTITIES EXCLUDE FAILED OR TRUNCATED CALLS AND ARE NOT THE WHOLE TOTAL.
        </p>
      )}
      {rollup.caveats.length > 0 && (
        <div className="px-3 py-2 border-b border-grey-mid space-y-1">
          {rollup.caveats.map((c, i) => (
            <p key={i} className="font-mono text-2xs uppercase text-warning">{c}</p>
          ))}
        </div>
      )}
      {rollup.groups.map((parent) => (
        <div key={parent.parentItemId} className="border-b border-grey-mid last:border-b-0">
          <div className="flex items-center gap-3 flex-wrap px-3 py-2 bg-grey-dark/30">
            <span className="font-mono text-xs uppercase text-white">{parent.parentName}</span>
            {parent.parentSwiftPosId && (
              <span className="font-mono text-2xs uppercase text-grey-light">{parent.parentSwiftPosId}</span>
            )}
            <span className="font-mono text-2xs uppercase text-grey-light">
              SOLD {fmt(parent.parentQty)} · {money(parent.parentGross)} GROSS · {money(parent.parentNet)} NET
            </span>
          </div>
          {parent.caveats.length > 0 && (
            <div className="px-3 py-1.5 space-y-0.5 border-b border-grey-mid">
              {parent.caveats.map((c, i) => (
                <p key={i} className="font-mono text-2xs uppercase text-warning">{c}</p>
              ))}
            </div>
          )}
          {parent.groups.map((group) => (
            <div key={group.groupId} className="border-t border-grey-mid first:border-t-0">
              <div className="px-3 py-1.5 font-mono text-2xs uppercase text-grey-light">
                {group.groupName} · {group.basis === 'PER_COVER' ? 'PER COVER' : 'PER ITEM'} · CHOOSE {group.minSelect}–{group.maxSelect}
              </div>
              <Table
                head={['COMPONENT', 'TARGET', 'CODE', 'RUNG', 'EXPECTED', 'ATTRIBUTED', 'STANDALONE', 'GROSS']}
                rows={group.choices.map((c) => [
                  c.choiceName,
                  c.targetName ?? '—',
                  c.targetCode ?? '—',
                  fmt(c.rungQty),
                  fmt(c.expectedQty),
                  fmt(c.attributedQty),
                  c.standalone ? `${fmt(c.standaloneQty)} STANDALONE` : '—',
                  money(c.gross),
                ])}
                danger={group.choices.map((c) => c.standalone || c.shared || c.ambiguous)}
              />
            </div>
          ))}
        </div>
      ))}
      {rollup.unmatchedComponents.length > 0 && (
        <div className="px-3 py-2 space-y-1">
          <div className="font-mono text-2xs uppercase text-grey-light">UNMATCHED COMPONENTS</div>
          {rollup.unmatchedComponents.map((u, i) => (
            <p key={i} className="font-mono text-2xs uppercase text-warning">
              {u.parentName} — {u.choiceName} HAS NO SWIFTPOS CODE
            </p>
          ))}
        </div>
      )}
    </Section>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="border border-grey-mid">
      <div className="px-3 py-2 border-b border-grey-mid">
        <div className="font-mono text-xs uppercase tracking-wider text-white">{title}</div>
        {hint && <div className="font-mono text-2xs uppercase text-grey-light mt-0.5">{hint}</div>}
      </div>
      {children}
    </div>
  )
}

function Table({ head, rows, danger }: { head: string[]; rows: string[][]; danger?: boolean[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse font-mono text-xs">
        <thead>
          <tr className="bg-grey-dark/40">
            {head.map((h) => (
              <th key={h} className="text-left uppercase tracking-wider text-grey-light px-3 py-1.5 border-b border-grey-mid whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={`border-b border-grey-mid last:border-b-0 ${danger?.[i] ? 'text-danger' : 'text-white'}`}>
              {r.map((c, j) => (
                <td key={j} className="px-3 py-1.5 align-top">{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
