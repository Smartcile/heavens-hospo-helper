'use client'

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { DateNav } from '@/components/admin/DateNav'
import { getActiveVenueId } from '@/lib/active-venue'
import { moveItem } from '@/lib/array'
import { CLOCK_TRANSFER_REASON_MAX_LENGTH } from '@/lib/clock-transfer'
import { localDayKey, shiftDay, type DateRange } from '@/lib/date-nav'
import { nearestIndex, type Rect } from '@/lib/reorder'
import { collectPositions, groupByPosition as groupItemsByPosition, insertSubset } from '@/lib/staff-groups'
import { useLiveRefresh } from '@/lib/use-live-refresh'
import type { SwiftPosVendorAuthCode } from '@/lib/swiftpos-connection'
import {
  isSwiftPosTimeClockFailureResponse,
  SWIFTPOS_STAFF_SYNC_HREF,
  SWIFTPOS_TIMECLOCK_FINISHED_UNSUPPORTED_MESSAGE,
  SWIFTPOS_TIMECLOCK_NO_COMMITTED_MESSAGE,
  SWIFTPOS_TIMECLOCK_NO_FINISHED_MESSAGE,
  SWIFTPOS_TIMECLOCK_NO_LIVE_MESSAGE,
  swiftPosTimeClockAuthMessage,
  workedMinutesFromSpan,
  type SwiftPosClockSourceFilter,
  type SwiftPosImportedElsewhereSummary,
  type SwiftPosTimeClockResponse,
} from '@/lib/swiftpos-timeclock'
import {
  parseSwiftPosLocationScopeView,
  parseSwiftPosLocationSkipSummary,
} from '@/lib/swiftpos-venue-locations'

interface RosterScheduledShift {
  venueId: string
  venueName: string
  date: string
  startTime: string
  endTime: string
  positionName: string | null
}

interface RosterWarning {
  status: 'OK' | 'NOT_ROSTERED' | 'SCHEDULED_AT_OTHER_VENUE' | 'OUTSIDE_ROSTERED_HOURS'
  scheduled: RosterScheduledShift[]
}

interface ClockRoleOption {
  id: string
  name: string
  rate: number | null
  held: boolean
}

interface TransferTarget {
  id: string
  name: string
  positionId: string | null
  positionName: string | null
  rate: number | null
  held: boolean
  positions: ClockRoleOption[]
  baseRate: number | null
}

interface TransferPreview {
  positionId: string | null
  positionName: string | null
  rate: number | null
  held: boolean
}

interface SwiftPosLocationOption {
  id: string
  name: string
}

interface EditOptions {
  positions: ClockRoleOption[]
  baseRate: number | null
  current: TransferPreview | null
  swiftPosLocations: SwiftPosLocationOption[]
}

function normalisePreview(raw: unknown, defaultHeld = true): TransferPreview | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const row = raw as Record<string, unknown>
  return {
    positionId: typeof row.positionId === 'string' ? row.positionId : null,
    positionName: typeof row.positionName === 'string' ? row.positionName : null,
    rate: typeof row.rate === 'number' && Number.isFinite(row.rate) ? row.rate : null,
    held: typeof row.held === 'boolean' ? row.held : defaultHeld,
  }
}

function normaliseRoleOptions(raw: unknown): ClockRoleOption[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const row = entry as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id : ''
    const name = typeof row.name === 'string' ? row.name : ''
    if (!id || !name) return []
    return [
      {
        id,
        name,
        rate: typeof row.rate === 'number' && Number.isFinite(row.rate) ? row.rate : null,
        held: typeof row.held === 'boolean' ? row.held : true,
      },
    ]
  })
}

function normaliseSwiftPosLocations(raw: unknown): SwiftPosLocationOption[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
    const row = entry as Record<string, unknown>
    const id = typeof row.id === 'string' ? row.id : ''
    if (!id) return []
    return [{ id, name: typeof row.name === 'string' ? row.name : '' }]
  })
}

interface ClockRow {
  id: string
  staffId: string
  venueId?: string
  positionId?: string | null
  /** The clock's own paid role (#580); null/absent on legacy payloads. */
  position?: { id: string; name: string } | null
  clockIn: string
  clockOut: string | null
  isActive: boolean
  geoValid: boolean
  note: string | null
  breaksMinutes: number
  approvalStatus: 'PENDING' | 'APPROVED' | 'REJECTED'
  rejectedReason: string | null
  source: string
  /** Stamped vendor SwiftPOS location on an imported clock (#483). */
  swiftPosLocationId?: string | null
  swiftPosLocationName?: string | null
  /** Advisory roster comparison (#542); absent on legacy payloads. */
  rosterWarning?: RosterWarning | null
  staff: {
    firstName: string
    lastName: string
    hourlyRate: number | null
    department: { name: string } | null
    positions: { position: { id: string; name: string; colour: string | null } }[]
  }
}

interface EditRow {
  id: string
  field: string
  oldValue: string | null
  newValue: string | null
  oldLabel?: string | null
  newLabel?: string | null
  editedAt: string
  timeClock: { clockIn: string; staff: { firstName: string; lastName: string } }
}

interface StaffLite { id: string; firstName: string; lastName: string; hourlyRate: number | null }

const STATUS_COLOUR: Record<string, string> = {
  APPROVED: 'bg-success/15 text-success border-success',
  PENDING: 'bg-warning/10 text-warning border-warning',
  REJECTED: 'bg-danger/10 text-danger border-danger',
}

const FIELD_LABELS: Record<string, string> = {
  clockIn: 'WHEN IN',
  clockOut: 'WHEN OUT',
  breaksMinutes: 'BREAKS',
  note: 'NOTE',
  venueId: 'VENUE',
  venueTransferReason: 'TRANSFER REASON',
  positionId: 'POSITION',
  approvalStatus: 'APPROVAL STATUS',
  swiftPosLocationId: 'SWIFT POS LOCATION',
  swiftPosLocationName: 'SWIFT POS LOCATION NAME',
}

function editValue(raw: string | null, label?: string | null): string {
  return label || raw || '—'
}

function rosterBadge(warning: RosterWarning | null | undefined): string | null {
  if (!warning) return null
  if (warning.status === 'NOT_ROSTERED') return 'NOT ROSTERED'
  if (warning.status === 'SCHEDULED_AT_OTHER_VENUE') {
    const venue = warning.scheduled[0]?.venueName?.trim()
    return venue ? `SCHEDULED AT ${venue.toUpperCase()}` : 'SCHEDULED AT ANOTHER VENUE'
  }
  if (warning.status === 'OUTSIDE_ROSTERED_HOURS') return 'OUTSIDE ROSTERED HOURS'
  return null
}

function rosterDetail(warning: RosterWarning): string {
  if (!warning.scheduled || warning.scheduled.length === 0) return 'ROSTERED: NONE'
  const parts = warning.scheduled.map((shift) => {
    const venue = (shift.venueName || shift.venueId || '').toUpperCase()
    const role = shift.positionName ? ` ${shift.positionName.toUpperCase()}` : ''
    return `${venue} ${shift.startTime}–${shift.endTime}${role}`.trim()
  })
  return `ROSTERED: ${parts.join(' · ')}`
}

function isRosterException(row: ClockRow): boolean {
  return Boolean(row.rosterWarning && row.rosterWarning.status !== 'OK')
}

type PosErrorKind = 'NOT_CONNECTED' | 'BAD_REQUEST' | 'AUTH_FAILED' | 'UNAVAILABLE'
interface PosError {
  kind: PosErrorKind
  message: string
}

const SOURCE_FILTERS: SwiftPosClockSourceFilter[] = ['ALL', 'HOSPO', 'SWIFTPOS']

function vendorAuthCode(value: unknown): SwiftPosVendorAuthCode | null {
  const code = typeof value === 'string' ? value.trim().toUpperCase() : ''
  if (code === 'AUTH_REQUIRED' || code === 'AUTH_INVALID' || code === 'SCOPE_DENIED') return code
  return null
}

function posErrorFrom(
  status: number,
  body: Record<string, unknown>,
  nonJson = false,
): PosError {
  if (nonJson && (status === 502 || status === 503 || status === 504)) {
    return {
      kind: 'UNAVAILABLE',
      message: `SWIFTDOSNET REJECTED THE REQUEST (${status} — PROXY ERROR PAGE) — CHECK THE TOKEN AND ITS SCOPE`,
    }
  }
  const raw = typeof body.error === 'string' ? body.error.trim() : ''
  const vendorCode = vendorAuthCode(body.vendorCode)
  const codeMessage = vendorCode ? swiftPosTimeClockAuthMessage(vendorCode) : ''
  const state = typeof body.state === 'string' ? body.state.trim().toUpperCase() : ''
  if (status === 200 && (state === 'AUTH_FAILED' || body.authFailed === true)) {
    return {
      kind: 'AUTH_FAILED',
      // The 200 envelope carries the server's build-aware copy (#435) — prefer
      // it over the code-only base message; fall back to the code copy.
      message: raw || codeMessage || swiftPosTimeClockAuthMessage(null),
    }
  }
  if (status === 200 && (state === 'NOT_AVAILABLE' || state === 'UNAVAILABLE')) {
    return { kind: 'UNAVAILABLE', message: raw || 'COULD NOT REACH SWIFTDOSNET' }
  }
  if (status === 400) {
    const bodyCode = typeof body.code === 'string' ? body.code.trim().toUpperCase() : ''
    const isNotConnected = bodyCode
      ? bodyCode === 'NOT_CONNECTED'
      : raw.toUpperCase().startsWith('SWIFTPOS NOT CONNECTED')
    if (isNotConnected) {
      return {
        kind: 'NOT_CONNECTED',
        message: raw || 'SWIFTPOS NOT CONNECTED — SET THE SWIFTDOSNET URL ON THE VENUE',
      }
    }
    return {
      kind: 'BAD_REQUEST',
      message: raw || 'REQUEST REJECTED — CHECK THE DATE RANGE',
    }
  }
  if (status === 502 && body.authFailed === true) {
    return {
      kind: 'AUTH_FAILED',
      message: codeMessage || raw || swiftPosTimeClockAuthMessage(null),
    }
  }
  if (status === 409) {
    if (raw.toUpperCase().includes('AUTH')) {
      return { kind: 'AUTH_FAILED', message: raw || swiftPosTimeClockAuthMessage(null) }
    }
    return { kind: 'UNAVAILABLE', message: raw || 'SWIFT POS IDENTITY NOT VERIFIED' }
  }
  if (vendorCode) {
    return { kind: 'AUTH_FAILED', message: codeMessage }
  }
  return { kind: 'UNAVAILABLE', message: raw || 'COULD NOT REACH SWIFTDOSNET' }
}

function emptyPosError(kind: PosErrorKind, message: string): PosError {
  return { kind, message }
}

function normaliseImportedElsewhere(raw: unknown): SwiftPosImportedElsewhereSummary {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { count: 0, rows: [] }
  const record = raw as { count?: unknown; rows?: unknown }
  const rows = Array.isArray(record.rows)
    ? record.rows.flatMap((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []
        const row = entry as Record<string, unknown>
        const swiftPosClockId =
          typeof row.swiftPosClockId === 'string' && row.swiftPosClockId.trim()
            ? row.swiftPosClockId.trim()
            : ''
        if (!swiftPosClockId) return []
        return [
          {
            swiftPosClockId,
            venueId: typeof row.venueId === 'string' ? row.venueId : '',
            venueName: typeof row.venueName === 'string' && row.venueName.trim() ? row.venueName.trim() : null,
            clerk: typeof row.clerk === 'string' && row.clerk.trim() ? row.clerk.trim() : null,
            clerkName:
              typeof row.clerkName === 'string' && row.clerkName.trim() ? row.clerkName.trim() : null,
            staffName:
              typeof row.staffName === 'string' && row.staffName.trim() ? row.staffName.trim() : null,
          },
        ]
      })
    : []
  const count =
    typeof record.count === 'number' && Number.isFinite(record.count) && record.count >= 0
      ? Math.trunc(record.count)
      : rows.length
  return { count, rows }
}

function normalisePosPayload(
  raw: unknown,
  fallback: { venueId: string; from: string; to: string },
): SwiftPosTimeClockResponse | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const data = raw as Partial<SwiftPosTimeClockResponse>
  const importRaw = data.import
  return {
    venueId: data.venueId ?? fallback.venueId,
    venueName: data.venueName ?? '',
    from: data.from ?? fallback.from,
    to: data.to ?? fallback.to,
    timezone: data.timezone ?? '',
    fetchedAt: data.fetchedAt ?? '',
    cached: data.cached === true,
    touch: data.touch ?? { state: 'unknown', note: null },
    live: Array.isArray(data.live) ? data.live : [],
    liveTruncated: data.liveTruncated === true,
    finished: Array.isArray(data.finished) ? data.finished : [],
    finishedTruncated: data.finishedTruncated === true,
    finishedSupported: data.finishedSupported === true,
    unmatchedClerks: Array.isArray(data.unmatchedClerks) ? data.unmatchedClerks : [],
    locationScope: parseSwiftPosLocationScopeView(data.locationScope),
    outOfLocation: parseSwiftPosLocationSkipSummary(data.outOfLocation),
    unmappedLocation: parseSwiftPosLocationSkipSummary(data.unmappedLocation),
    import: {
      committed: importRaw?.committed ?? 0,
      created: importRaw?.created ?? 0,
      updated: importRaw?.updated ?? 0,
      unchanged: importRaw?.unchanged ?? 0,
      raceSkipped: importRaw?.raceSkipped ?? 0,
      skipped: Array.isArray(importRaw?.skipped) ? importRaw.skipped : [],
      pending: Array.isArray(importRaw?.pending) ? importRaw.pending : [],
      truncated: importRaw?.truncated === true,
      importedElsewhere: normaliseImportedElsewhere(importRaw?.importedElsewhere),
    },
  }
}

/** Compact skipped-location row helper (#483). */
function describeSkipLocation(group: {
  location: string | null
  locationName: string | null
  verdict: string
  venueName: string | null
  venueNames: string[]
}): string {
  const idLabel = group.locationName || (group.location ? `LOCATION ${group.location}` : group.verdict === 'NO_LOCATION' ? 'NO LOCATION' : 'UNKNOWN LOCATION')
  const withId =
    group.locationName && group.location ? `${group.locationName} (${group.location})` : idLabel
  if (group.verdict === 'OTHER') {
    return group.venueName ? `${withId} — ${group.venueName.toUpperCase()}` : `${withId} — ANOTHER VENUE`
  }
  if (group.verdict === 'AMBIGUOUS') {
    return group.venueNames.length > 0
      ? `${withId} — CLAIMED BY ${group.venueNames.join(' AND ').toUpperCase()}`
      : `${withId} — AMBIGUOUS OWNER`
  }
  return withId
}

function summariseSkipReasons(rows: { reason: string }[]): string {
  const counts = new Map<string, number>()
  for (const row of rows) counts.set(row.reason, (counts.get(row.reason) ?? 0) + 1)
  return [...counts.entries()].map(([reason, n]) => `${n} ${reason}`).join(', ')
}

export function ClocksClient({
  role,
  sessionVenueId,
  defaultVenueId,
  venueToday,
  initialStaffId,
  canTransfer = false,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string
  venueToday?: string
  /** Deep-link prefill (?staffId=) — focuses the list on one person. */
  initialStaffId?: string
  /** team.clocks.transfer grant — hides the transfer action when absent. */
  canTransfer?: boolean
}) {
  const router = useRouter()
  const [sessions, setSessions] = useState<ClockRow[]>([])
  const [staff, setStaff] = useState<StaffLite[]>([])
  const [positions, setPositions] = useState<{ id: string; name: string; colour: string | null }[]>([])
  const [venueId, setVenueId] = useState(() => getActiveVenueId(role, sessionVenueId, defaultVenueId))
  // Venue-local today from the server page (#419); fall back to the device day
  // when the page has no single venue (ALL VENUES) or the prop is absent.
  const [date, setDate] = useState(() => venueToday || localDayKey())
  const [showDeleted, setShowDeleted] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [sourceFilter, setSourceFilter] = useState<SwiftPosClockSourceFilter>('ALL')
  const [exceptionsOnly, setExceptionsOnly] = useState(false)
  const [focusStaffId, setFocusStaffId] = useState(initialStaffId ?? '')
  // SwiftPOS clocks (#397): live Touch strip + committed import summary. A POS
  // failure is a soft notice — the local clocks table below still works.
  const [posData, setPosData] = useState<SwiftPosTimeClockResponse | null>(null)
  const [posError, setPosError] = useState<PosError | null>(null)
  const [posLoading, setPosLoading] = useState(false)
  const [showSkipped, setShowSkipped] = useState(false)
  const posInFlightRef = useRef(false)
  const swiftPosKeyRef = useRef('')
  const [groupByPosition, setGroupByPosition] = useState(true)
  const [draggingGroup, setDraggingGroup] = useState<string | null>(null)
  const [overGroup, setOverGroup] = useState<string | null>(null)
  const groupHeaderRefs = useRef<Map<string, HTMLElement>>(new Map())
  const groupDragRef = useRef<{ key: string; x: number; y: number; moved: boolean } | null>(null)
  const overGroupRef = useRef<string | null>(null)

  // Create / edit
  const [showCreate, setShowCreate] = useState(false)
  const [editing, setEditing] = useState<ClockRow | null>(null)
  const [form, setForm] = useState({
    staffId: '',
    clockIn: '',
    clockOut: '',
    note: '',
    breaks: '0',
    positionId: '',
    swiftPosLocationId: '',
  })
  const [saving, setSaving] = useState(false)
  const [editOptions, setEditOptions] = useState<EditOptions>({
    positions: [],
    baseRate: null,
    current: null,
    swiftPosLocations: [],
  })
  const [editOptionsLoading, setEditOptionsLoading] = useState(false)
  const [editOptionsError, setEditOptionsError] = useState('')

  // View edits modal
  const [showEdits, setShowEdits] = useState(false)
  const [edits, setEdits] = useState<EditRow[]>([])
  const [editsLoading, setEditsLoading] = useState(false)

  // Transfer modal (#542)
  const [transferRow, setTransferRow] = useState<ClockRow | null>(null)
  const [transferTargets, setTransferTargets] = useState<TransferTarget[]>([])
  const [transferCurrent, setTransferCurrent] = useState<TransferPreview | null>(null)
  const [transferToVenueId, setTransferToVenueId] = useState('')
  const [transferPositionId, setTransferPositionId] = useState('')
  const [transferReason, setTransferReason] = useState('')
  const [transferLoading, setTransferLoading] = useState(false)
  const [transferSaving, setTransferSaving] = useState(false)
  const [transferError, setTransferError] = useState('')

  async function loadMeta() {
    const [sR, pR] = await Promise.all([fetch('/api/admin/staff'), fetch(`/api/admin/positions?venueId=${venueId}`)])
    const [sData, pData] = await Promise.all([sR.json(), pR.json()])
    setStaff(Array.isArray(sData) ? sData : [])
    setPositions(Array.isArray(pData) ? pData : [])
  }

  const load = useCallback(async () => {
    if (!venueId) { setSessions([]); setLoading(false); setError(''); return }
    setLoading(true); setError('')
    const params = new URLSearchParams({ venueId, from: date, to: date, limit: '2000' })
    if (showDeleted) params.set('deleted', '1')
    const r = await fetch(`/api/admin/timeclock?${params}`)
    const data = await r.json()
    if (!r.ok) { setError(data.error ?? 'LOAD FAILED'); setLoading(false); return }
    setSessions(Array.isArray(data) ? data : [])
    setLoading(false)
  }, [venueId, date, showDeleted])

  const loadSwiftPos = useCallback(async (force = false, silent = false) => {
    if (!venueId) return
    if (posInFlightRef.current) return
    posInFlightRef.current = true
    if (!silent) setPosLoading(true)
    try {
      const params = new URLSearchParams({ venueId, from: date, to: date })
      if (force) params.set('refresh', '1')
      const r = await fetch(`/api/admin/swiftpos/timeclock?${params}`)
      const rawText = await r.text().catch(() => '')
      let body: unknown = null
      let nonJson = false
      if (rawText) {
        try {
          body = JSON.parse(rawText)
        } catch {
          body = null
          nonJson = true
        }
      }
      const record =
        body && typeof body === 'object' && !Array.isArray(body)
          ? (body as Record<string, unknown>)
          : {}
      if (!r.ok) {
        setPosData(null)
        setPosError(posErrorFrom(r.status, record, nonJson))
        return
      }
      // Vendor failures arrive as a 200 envelope (#427) — never normalise one
      // as a clock payload.
      if (isSwiftPosTimeClockFailureResponse(body)) {
        setPosData(null)
        setPosError(posErrorFrom(r.status, record, nonJson))
        return
      }
      const payload = normalisePosPayload(body, { venueId, from: date, to: date })
      if (!payload) {
        setPosData(null)
        setPosError(emptyPosError('UNAVAILABLE', 'UNEXPECTED SWIFTPOS TIME CLOCK RESPONSE'))
        return
      }
      setPosData(payload)
      setPosError(null)
      // Newly imported committed rows are local TimeClock rows now — refresh
      // the table so they appear without a manual reload. A raced create
      // (P2002) was created by the winning request, so reload for it too.
      if (
        payload.import.created + payload.import.updated + payload.import.raceSkipped > 0
      ) {
        await load()
      }
    } catch {
      setPosData(null)
      setPosError(emptyPosError('UNAVAILABLE', 'COULD NOT REACH SWIFTDOSNET'))
    } finally {
      posInFlightRef.current = false
      if (!silent) setPosLoading(false)
    }
  }, [venueId, date, load])

  useEffect(() => { loadMeta() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { void load() }, [venueId, load])
  useEffect(() => {
    if (!venueId) return
    const key = `${venueId}|${date}`
    if (swiftPosKeyRef.current === key) return
    swiftPosKeyRef.current = key
    setShowSkipped(false)
    void loadSwiftPos(false)
  }, [venueId, date, loadSwiftPos])

  // Silent 30 s refresh while the tab is visible (also on focus / returning to
  // the tab). Manual ↻ REFRESH POS still forces `?refresh=1`. No vendor call
  // under ALL VENUES (#419).
  useLiveRefresh(() => loadSwiftPos(false, true), {
    intervalMs: 30_000,
    enabled: Boolean(venueId),
  })

  const visibleSessions = useMemo(() => {
    let list = sessions
    if (sourceFilter === 'SWIFTPOS') list = list.filter((s) => s.source === 'SWIFTPOS')
    else if (sourceFilter === 'HOSPO') list = list.filter((s) => s.source !== 'SWIFTPOS')
    if (exceptionsOnly) list = list.filter(isRosterException)
    if (focusStaffId) list = list.filter((s) => s.staffId === focusStaffId)
    return list
  }, [sessions, sourceFilter, exceptionsOnly, focusStaffId])

  // Position-grouped view (drag the headers to re-rank the roles; persisted on
  // Position.sortOrder). Falls back to the positions present on the rows when
  // the positions endpoint isn't grantable for this manager.
  const groupPositions = useMemo(
    () => (positions.length > 0
      ? positions
      : collectPositions(visibleSessions, (s) => s.staff.positions.map((p) => p.position))),
    [positions, visibleSessions],
  )

  const groups = useMemo(
    () => groupItemsByPosition(visibleSessions, groupPositions, (s) => s.staff.positions.map((p) => p.position.id)),
    [visibleSessions, groupPositions],
  )

  const visibleGroupKeys = useMemo(
    () => groups.filter((g) => g.positionId).map((g) => g.key),
    [groups],
  )

  function collectGroupRects(): Rect[] {
    return visibleGroupKeys
      .map((k) => groupHeaderRefs.current.get(k))
      .filter((el): el is HTMLElement => !!el)
      .map((el) => {
        const r = el.getBoundingClientRect()
        return { left: r.left, top: r.top, width: r.width, height: r.height }
      })
  }

  function onGroupPointerDown(e: React.PointerEvent, key: string) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    groupDragRef.current = { key, x: e.clientX, y: e.clientY, moved: false }
    setDraggingGroup(key)
    setError('')
  }

  function onGroupPointerMove(e: React.PointerEvent) {
    const drag = groupDragRef.current
    if (!drag) return
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true
    if (!drag.moved) return
    const idx = nearestIndex(collectGroupRects(), e.clientX, e.clientY)
    const key = idx == null ? null : visibleGroupKeys[idx] ?? null
    overGroupRef.current = key
    setOverGroup(key)
  }

  function onGroupPointerUp() {
    const drag = groupDragRef.current
    groupDragRef.current = null
    setDraggingGroup(null)
    const target = overGroupRef.current
    overGroupRef.current = null
    setOverGroup(null)
    if (!drag || !drag.moved || !target || target === drag.key) return
    applyGroupOrder(drag.key, target)
  }

  function onGroupPointerCancel() {
    groupDragRef.current = null
    overGroupRef.current = null
    setDraggingGroup(null)
    setOverGroup(null)
  }

  // Move one visible group over another and persist the full position order
  // (hidden positions keep their slots — `insertSubset`).
  function applyGroupOrder(fromKey: string, toKey: string) {
    const visibleBefore = groupPositions.filter((p) => visibleGroupKeys.includes(p.id)).map((p) => p.id)
    const fi = visibleBefore.indexOf(fromKey)
    const ti = visibleBefore.indexOf(toKey)
    if (fi < 0 || ti < 0 || fi === ti) return
    const visibleAfter = moveItem(visibleBefore, fi, ti)
    const fullOrder = insertSubset(groupPositions.map((p) => p.id), visibleBefore, visibleAfter)
    const byId = new Map(groupPositions.map((p) => [p.id, p]))
    const next = fullOrder.map((id) => byId.get(id)).filter((p): p is { id: string; name: string; colour: string | null } => !!p)
    const prev = positions
    setPositions(next)
    void fetch('/api/admin/positions/reorder', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, order: fullOrder }),
    }).then(async (r) => {
      if (r.ok) return
      setPositions(prev)
      const d = await r.json().catch(() => ({}))
      setError((d.error ?? 'COULD NOT REORDER THE GROUPS').toUpperCase())
    })
  }

  function roleOf(s: ClockRow): string {
    return s.position?.name ?? s.staff.positions[0]?.position.name ?? s.staff.department?.name ?? '—'
  }

  function fmtTime(iso: string | null) {
    if (!iso) return '—'
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  }

  function fmtDuration(minutes: number): string {
    const h = Math.floor(minutes / 60)
    const m = Math.round(minutes % 60)
    if (h > 0) return `${h}H ${m}M`
    return `${m}M`
  }

  function workedMinutes(s: ClockRow): number {
    if (!s.clockOut) return 0
    const total = (new Date(s.clockOut).getTime() - new Date(s.clockIn).getTime()) / 60000
    // Same NZ rule as the payrun: rest breaks are paid, meal (and surplus)
    // minutes come off worked time, so this column matches the payslip.
    return workedMinutesFromSpan(total, s.breaksMinutes ?? 0)
  }

  function money(n: number | null): string {
    if (n == null) return '—'
    return `$${n.toFixed(2)}`
  }

  function openCreate() {
    setEditing(null)
    setForm({
      staffId: '',
      clockIn: '',
      clockOut: '',
      note: '',
      breaks: '0',
      positionId: '',
      swiftPosLocationId: '',
    })
    setEditOptions({ positions: [], baseRate: null, current: null, swiftPosLocations: [] })
    setEditOptionsError('')
    setEditOptionsLoading(false)
    setShowCreate(true)
    setError('')
  }

  async function loadEditOptions(s: ClockRow) {
    setEditOptions({ positions: [], baseRate: null, current: null, swiftPosLocations: [] })
    setEditOptionsError('')
    setEditOptionsLoading(true)
    try {
      const sourceVenueId = s.venueId || venueId
      const params = new URLSearchParams({ venueId: sourceVenueId, staffId: s.staffId })
      if (s.positionId) params.set('positionId', s.positionId)
      const r = await fetch(`/api/admin/timeclock/options?${params}`)
      const data = await r.json().catch(() => null)
      if (!r.ok) {
        setEditOptionsError(data?.error ?? 'COULD NOT LOAD ROLES')
        return
      }
      setEditOptions({
        positions: normaliseRoleOptions(data?.positions),
        baseRate:
          typeof data?.baseRate === 'number' && Number.isFinite(data.baseRate)
            ? data.baseRate
            : null,
        current: normalisePreview(data?.current),
        swiftPosLocations: normaliseSwiftPosLocations(data?.swiftPosLocations),
      })
    } catch {
      setEditOptionsError('COULD NOT LOAD ROLES')
    } finally {
      setEditOptionsLoading(false)
    }
  }

  function openEdit(s: ClockRow) {
    setEditing(s)
    setForm({
      staffId: s.staffId,
      clockIn: new Date(s.clockIn).toISOString().slice(0, 16),
      clockOut: s.clockOut ? new Date(s.clockOut).toISOString().slice(0, 16) : '',
      note: s.note ?? '',
      breaks: String(s.breaksMinutes ?? 0),
      positionId: s.positionId ?? '',
      swiftPosLocationId: s.swiftPosLocationId ?? '',
    })
    setShowCreate(false)
    setError('')
    void loadEditOptions(s)
  }

  async function handleSave() {
    if (!form.staffId || !form.clockIn) { setError('STAFF AND CLOCK-IN ARE REQUIRED'); return }
    setSaving(true); setError('')
    const url = editing ? `/api/admin/timeclock/${editing.id}` : '/api/admin/timeclock'
    const method = editing ? 'PUT' : 'POST'
    const currentPositionId = editing?.positionId ?? null
    const nextPositionId = form.positionId || null
    const positionChanged = Boolean(editing) && nextPositionId !== currentPositionId
    const currentLocationId = editing?.swiftPosLocationId ?? null
    const nextLocationId = editing?.source === 'SWIFTPOS' ? form.swiftPosLocationId || null : null
    const locationChanged =
      Boolean(editing) && editing?.source === 'SWIFTPOS' && nextLocationId !== currentLocationId
    const r = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...(editing ? {} : { staffId: form.staffId }),
        clockIn: new Date(form.clockIn).toISOString(),
        clockOut: form.clockOut ? new Date(form.clockOut).toISOString() : null,
        note: form.note || null,
        breaksMinutes: Number(form.breaks) || 0,
        ...(positionChanged ? { positionId: nextPositionId } : {}),
        ...(locationChanged ? { swiftPosLocationId: nextLocationId } : {}),
      }),
    })
    setSaving(false)
    if (!r.ok) { const d = await r.json(); setError(d.error ?? 'SAVE FAILED'); return }
    setEditing(null)
    setShowCreate(false)
    load()
  }

  async function handleDelete(id: string) {
    if (!confirm('DELETE THIS CLOCK ENTRY?')) return
    const r = await fetch(`/api/admin/timeclock/${id}`, { method: 'DELETE' })
    if (r.ok) load()
  }

  async function handleApproval(s: ClockRow, status: 'APPROVED' | 'REJECTED') {
    const reason = status === 'REJECTED' ? prompt('REASON FOR REJECTION (OPTIONAL):') : null
    if (status === 'REJECTED' && reason === null) return // cancelled prompt
    const r = await fetch(`/api/admin/timeclock/${s.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, reason }),
    })
    if (!r.ok) { const d = await r.json(); setError(d.error ?? 'FAILED'); return }
    load()
  }

  async function openViewEdits() {
    setShowEdits(true)
    setEditsLoading(true)
    setError('')
    const params = new URLSearchParams({ venueId, from: date, to: date, limit: '500' })
    const r = await fetch(`/api/admin/timeclock/edits?${params}`)
    const data = await r.json()
    setEditsLoading(false)
    if (!r.ok) { setError(data.error ?? 'LOAD FAILED'); return }
    setEdits(Array.isArray(data) ? data : [])
  }

  async function openTransfer(s: ClockRow) {
    setTransferRow(s)
    setTransferTargets([])
    setTransferCurrent(null)
    setTransferToVenueId('')
    setTransferPositionId('')
    setTransferReason('')
    setTransferError('')
    setTransferLoading(true)
    try {
      const sourceVenueId = s.venueId || venueId
      const params = new URLSearchParams({ venueId: sourceVenueId, clockId: s.id })
      const r = await fetch(`/api/admin/timeclock/transfer-targets?${params}`)
      const data = await r.json().catch(() => null)
      if (!r.ok) {
        setTransferError(data?.error ?? 'COULD NOT LOAD LINKED VENUES')
        return
      }
      const rawTargets: unknown[] = Array.isArray(data?.targets)
        ? data.targets
        : Array.isArray(data)
          ? data
          : []
      const targets: TransferTarget[] = rawTargets.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return []
        const row = entry as Record<string, unknown>
        const id = typeof row.id === 'string' ? row.id : ''
        const name = typeof row.name === 'string' ? row.name : ''
        if (!id || !name) return []
        return [
          {
            id,
            name,
            positionId: typeof row.positionId === 'string' ? row.positionId : null,
            positionName: typeof row.positionName === 'string' ? row.positionName : null,
            rate:
              typeof row.rate === 'number' && Number.isFinite(row.rate) ? row.rate : null,
            held: typeof row.held === 'boolean' ? row.held : true,
            positions: normaliseRoleOptions(row.positions),
            baseRate:
              typeof row.baseRate === 'number' && Number.isFinite(row.baseRate)
                ? row.baseRate
                : null,
          },
        ]
      })
      setTransferTargets(targets)
      setTransferCurrent(
        data && !Array.isArray(data) ? normalisePreview(data.current) : null,
      )
    } catch {
      setTransferError('COULD NOT LOAD LINKED VENUES')
    } finally {
      setTransferLoading(false)
    }
  }

  function closeTransfer() {
    setTransferRow(null)
    setTransferTargets([])
    setTransferCurrent(null)
    setTransferToVenueId('')
    setTransferPositionId('')
    setTransferReason('')
    setTransferError('')
    setTransferLoading(false)
    setTransferSaving(false)
  }

  function onTransferVenueChange(nextVenueId: string) {
    setTransferToVenueId(nextVenueId)
    const target = transferTargets.find((entry) => entry.id === nextVenueId) ?? null
    setTransferPositionId(target?.positionId ?? '')
  }

  async function handleTransfer() {
    if (!transferRow || !transferToVenueId) {
      setTransferError('SELECT A DESTINATION VENUE')
      return
    }
    setTransferSaving(true)
    setTransferError('')
    try {
      const selectedTarget = transferTargets.find((entry) => entry.id === transferToVenueId) ?? null
      const defaultPositionId = selectedTarget?.positionId ?? null
      const chosenPositionId = transferPositionId || null
      const positionChanged = chosenPositionId !== defaultPositionId
      const r = await fetch(`/api/admin/timeclock/${transferRow.id}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          toVenueId: transferToVenueId,
          ...(positionChanged ? { positionId: chosenPositionId } : {}),
          reason: transferReason.trim() || null,
        }),
      })
      const data = await r.json().catch(() => ({}))
      if (!r.ok) {
        setTransferError(data?.error ?? 'TRANSFER FAILED')
        return
      }
      closeTransfer()
      await load()
    } catch {
      setTransferError('TRANSFER FAILED')
    } finally {
      setTransferSaving(false)
    }
  }

  function onDateChange(next: string, _range: DateRange) {
    setDate(next)
  }

  const totalRows = visibleSessions.length
  const totalWorkedMinutes = visibleSessions.reduce((s, x) => s + workedMinutes(x), 0)
  const selectedTransferTarget =
    transferTargets.find((target) => target.id === transferToVenueId) ?? null
  const transferRoleOptions = useMemo(() => {
    if (!selectedTransferTarget) return []
    const options = [
      { value: '', label: 'NO ROLE (BASE RATE)' },
      ...selectedTransferTarget.positions.map((position) => ({
        value: position.id,
        label: position.name,
      })),
    ]
    const defaultId = selectedTransferTarget.positionId
    if (
      defaultId &&
      !selectedTransferTarget.positions.some((position) => position.id === defaultId)
    ) {
      options.push({
        value: defaultId,
        label: selectedTransferTarget.positionName ?? `ROLE ${defaultId}`,
      })
    }
    return options
  }, [selectedTransferTarget])
  const transferPreview: TransferPreview | null = (() => {
    if (!selectedTransferTarget) return null
    if (!transferPositionId) {
      return {
        positionId: null,
        positionName: null,
        rate: selectedTransferTarget.baseRate,
        held: false,
      }
    }
    const option = selectedTransferTarget.positions.find(
      (position) => position.id === transferPositionId,
    )
    if (option) {
      return {
        positionId: option.id,
        positionName: option.name,
        rate: option.rate,
        held: option.held,
      }
    }
    if (transferPositionId === selectedTransferTarget.positionId) {
      return {
        positionId: selectedTransferTarget.positionId,
        positionName: selectedTransferTarget.positionName,
        rate: selectedTransferTarget.rate,
        held: selectedTransferTarget.held,
      }
    }
    return { positionId: transferPositionId, positionName: null, rate: null, held: true }
  })()
  const editRoleOptions = useMemo(() => {
    const options = [
      { value: '', label: 'NO ROLE (BASE RATE)' },
      ...editOptions.positions.map((position) => ({
        value: position.id,
        label: position.name,
      })),
    ]
    if (
      editing &&
      form.positionId &&
      !editOptions.positions.some((position) => position.id === form.positionId)
    ) {
      options.push({
        value: form.positionId,
        label: editing.position?.name ?? `ROLE ${form.positionId}`,
      })
    }
    return options
  }, [editOptions.positions, editing, form.positionId])
  const editLocationOptions = useMemo(() => {
    const options = [
      { value: '', label: 'NO SWIFT POS LOCATION' },
      ...editOptions.swiftPosLocations.map((location) => ({
        value: location.id,
        label: location.name || `LOCATION ${location.id}`,
      })),
    ]
    if (
      editing &&
      form.swiftPosLocationId &&
      !editOptions.swiftPosLocations.some(
        (location) => location.id === form.swiftPosLocationId,
      )
    ) {
      options.push({
        value: form.swiftPosLocationId,
        label: editing.swiftPosLocationName || `LOCATION ${editing.swiftPosLocationId}`,
      })
    }
    return options
  }, [editOptions.swiftPosLocations, editing, form.swiftPosLocationId])
  const editRolePreview: TransferPreview | null = (() => {
    if (!editing) return null
    if (!form.positionId) {
      return { positionId: null, positionName: null, rate: editOptions.baseRate, held: false }
    }
    const option = editOptions.positions.find((position) => position.id === form.positionId)
    if (option) {
      return {
        positionId: option.id,
        positionName: option.name,
        rate: option.rate,
        held: option.held,
      }
    }
    if (editOptions.current && editOptions.current.positionId === form.positionId) {
      return editOptions.current
    }
    if (form.positionId === (editing.positionId ?? '') && editing.position) {
      return {
        positionId: form.positionId,
        positionName: editing.position.name,
        rate: null,
        held: true,
      }
    }
    return null
  })()

  function renderSessionRow(s: ClockRow) {
    const badge = rosterBadge(s.rosterWarning)
    return (
      <tr key={s.id} className="hover:bg-black/20">
        <td className="px-3 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-xs text-white">{s.staff.firstName} {s.staff.lastName}</span>
            {s.source === 'SWIFTPOS' && (
              <span className="inline-block px-1.5 py-0.5 font-mono text-2xs uppercase tracking-wider border border-info/60 text-info">
                SWIFTPOS
              </span>
            )}
            {badge && (
              <span className="inline-block px-1.5 py-0.5 font-mono text-2xs uppercase tracking-wider border border-warning text-warning">
                {badge}
              </span>
            )}
          </div>
          {s.note && <div className="font-mono text-xs text-grey-light">[{s.note}]</div>}
          {s.rosterWarning && (
            <div className="font-mono text-2xs uppercase text-grey-light">
              {rosterDetail(s.rosterWarning)}
            </div>
          )}
        </td>
        <td className="px-3 py-2 font-mono text-xs text-grey-light">
          <div>{roleOf(s)}</div>
          {(s.swiftPosLocationName || s.swiftPosLocationId) && (
            <div className="font-mono text-2xs uppercase text-grey-light">
              {s.swiftPosLocationName ?? `LOCATION ${s.swiftPosLocationId}`}
            </div>
          )}
        </td>
        <td className="px-3 py-2 font-mono text-xs text-grey-light">{fmtTime(s.clockIn)}</td>
        <td className="px-3 py-2 font-mono text-xs text-grey-light">
          {s.clockOut ? fmtTime(s.clockOut) : <span className="text-warning">ACTIVE</span>}
        </td>
        <td className="px-3 py-2">
          <button onClick={() => openEdit(s)} className="font-mono text-xs text-accent hover:text-white underline decoration-dotted underline-offset-2">
            {fmtDuration(s.breaksMinutes ?? 0)}
          </button>
        </td>
        <td className="px-3 py-2 font-mono text-xs text-white">{s.clockOut ? fmtDuration(workedMinutes(s)) : '—'}</td>
        <td className="px-3 py-2">
          <button onClick={() => openEdit(s)} className="font-mono text-xs text-accent hover:text-white underline decoration-dotted underline-offset-2">
            {money(s.staff.hourlyRate)}
          </button>
        </td>
        <td className="px-3 py-2">
          <span className={`inline-block px-2 py-0.5 font-mono text-xs uppercase tracking-wider border ${STATUS_COLOUR[s.approvalStatus] ?? STATUS_COLOUR.PENDING}`}>
            {s.approvalStatus}
          </span>
        </td>
        <td className="px-3 py-2">
          <div className="flex items-center justify-end gap-2">
            {s.approvalStatus === 'PENDING' && !s.isActive && (
              <>
                <button onClick={() => handleApproval(s, 'APPROVED')}
                  className="font-mono text-xs uppercase text-success hover:text-white border border-success/40 px-2 py-1 hover:bg-success hover:text-black transition-colors">
                  APPROVE
                </button>
                <button onClick={() => handleApproval(s, 'REJECTED')}
                  className="font-mono text-xs uppercase text-danger hover:text-white border border-danger/40 px-2 py-1 hover:bg-danger hover:text-black transition-colors">
                  REJECT
                </button>
              </>
            )}
            {s.rejectedReason && (
              <span className="font-mono text-xs text-danger" title={s.rejectedReason}>REASON</span>
            )}
            {canTransfer && !showDeleted && Boolean(s.clockOut) && !s.isActive && (
              <button onClick={() => openTransfer(s)} title="TRANSFER TO A LINKED VENUE"
                className="font-mono text-xs uppercase text-accent hover:text-white border border-accent/40 px-2 py-1 hover:bg-accent hover:text-black transition-colors">
                TRANSFER
              </button>
            )}
            <button onClick={() => openEdit(s)} title="EDIT"
              className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-2 py-1 transition-colors">
              EDIT
            </button>
            <button onClick={() => handleDelete(s.id)} title="DELETE"
              className="font-mono text-xs uppercase text-grey-light hover:text-danger transition-colors px-1">
              DEL
            </button>
          </div>
        </td>
      </tr>
    )
  }

  return (
    <div className="p-4 md:p-6 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h1 className="font-mono text-xl font-bold uppercase tracking-widest">STAFF CLOCKS</h1>
        <div className="text-right">
          <DateNav date={date} onChange={onDateChange} />
        </div>
      </div>

      {/* Action bar */}
      <div className="flex flex-wrap items-center gap-3">
        <button onClick={() => setGroupByPosition(!groupByPosition)} title="GROUP BY POSITION"
          className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${groupByPosition ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'}`}>
          GROUP
        </button>
        <div className="flex items-center border border-grey-mid">
          {SOURCE_FILTERS.map((filter) => (
            <button
              key={filter}
              type="button"
              onClick={() => setSourceFilter(filter)}
              className={`font-mono text-xs uppercase px-3 py-1.5 transition-colors ${sourceFilter === filter ? 'bg-white text-black' : 'text-grey-light hover:text-white'}`}
            >
              {filter}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setExceptionsOnly((value) => !value)}
          aria-pressed={exceptionsOnly}
          title="SHOW ONLY CLOCKS WITH A ROSTER WARNING"
          className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${exceptionsOnly ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'}`}
        >
          EXCEPTIONS
        </button>
        {focusStaffId && (
          <span className="flex items-center gap-1.5 font-mono text-2xs uppercase border border-info/60 px-2 py-1 text-info">
            STAFF: {(() => {
              const person = staff.find((s) => s.id === focusStaffId)
              return person ? `${person.firstName} ${person.lastName}` : 'SELECTED'
            })()}
            <button
              type="button"
              onClick={() => setFocusStaffId('')}
              className="uppercase text-grey-light hover:text-white"
            >
              SHOW ALL
            </button>
          </span>
        )}
        <div className="ml-auto flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 font-mono text-xs uppercase text-grey-light cursor-pointer">
            <input type="checkbox" checked={showDeleted} onChange={(e) => setShowDeleted(e.target.checked)} className="accent-white" />
            SHOW DELETED CLOCKS
          </label>
          <Button size="sm" variant="ghost" onClick={openViewEdits}>VIEW EDITS</Button>
          <Button size="sm" onClick={openCreate}>+ ADD CLOCK</Button>
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}

      {/* SwiftPOS clocks strip (#397): live Touch clocks (read-only) + import summary.
          Under ALL VENUES (venueId '') it shows a hint instead of hiding (#419). */}
      <div className="border border-grey-mid bg-grey-dark p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">SWIFTPOS CLOCKS</h2>
              {venueId && posLoading && <span className="font-mono text-2xs uppercase text-grey-light loading-cursor">LOADING</span>}
              {venueId && posData && posData.touch.state === 'live' && (
                <span className="font-mono text-2xs uppercase border border-success/40 text-success px-1.5 py-0.5">● LIVE</span>
              )}
              {venueId && posData && posData.touch.state === 'snapshot' && (
                <span className="font-mono text-2xs uppercase border border-warning text-warning px-1.5 py-0.5">SNAPSHOT — NOT LIVE</span>
              )}
              {venueId && posData && posData.touch.state === 'unavailable' && (
                <span className="font-mono text-2xs uppercase border border-warning text-warning px-1.5 py-0.5">TOUCH UNAVAILABLE</span>
              )}
              {venueId && posData && posData.cached && (
                <span className="font-mono text-2xs uppercase text-grey-light">CACHED</span>
              )}
            </div>
            {venueId && (
              <div className="flex items-center gap-2">
                {posData?.fetchedAt && (
                  <span className="font-mono text-2xs uppercase text-grey-light">
                    UPDATED {fmtTime(posData.fetchedAt)}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => { void loadSwiftPos(true) }}
                  disabled={posLoading}
                  className="font-mono text-xs uppercase text-grey-light hover:text-white border border-grey-mid px-2 py-1 transition-colors disabled:opacity-40"
                >
                  ↻ REFRESH POS
                </button>
              </div>
            )}
          </div>

          {!venueId && (
            <p className="font-mono text-xs uppercase text-grey-light">
              SELECT A VENUE IN THE LEFT PANEL TO VIEW SWIFTPOS CLOCKS
            </p>
          )}

          {venueId && posError && (
            <div className="border border-grey-mid p-2 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${posError.kind === 'NOT_CONNECTED' ? 'border-grey-mid text-grey-light' : posError.kind === 'AUTH_FAILED' ? 'border-danger text-danger' : 'border-warning text-warning'}`}>
                  {posError.kind === 'NOT_CONNECTED' ? 'NOT CONNECTED' : posError.kind === 'AUTH_FAILED' ? 'AUTH FAILED' : posError.kind === 'BAD_REQUEST' ? 'REQUEST REJECTED' : 'UNAVAILABLE'}
                </span>
                <span className="font-mono text-xs uppercase text-grey-light">{posError.message}</span>
              </div>
              <p className="font-mono text-2xs uppercase text-grey-light">LOCAL HOSPO CLOCKS ARE UNAFFECTED.</p>
            </div>
          )}

          {venueId && posData && !posError && (
            <div className="space-y-2">
              {posData.touch.state === 'snapshot' && (
                <p className="font-mono text-2xs uppercase text-warning">
                  SOURCE SNAPSHOT — THIS IS THE LAST SYNCED COPY, NOT LIVE TOUCH DATA.
                  {posData.touch.note ? ` ${posData.touch.note.toUpperCase()}` : ''}
                </p>
              )}
              {posData.touch.state === 'unavailable' && (
                <p className="font-mono text-2xs uppercase text-warning">
                  LIVE TOUCH UNAVAILABLE{posData.touch.note ? ` — ${posData.touch.note.toUpperCase()}` : ''}. COMMITTED CLOCKS STILL IMPORT.
                </p>
              )}
              {posData.touch.state === 'unknown' && (
                <p className="font-mono text-2xs uppercase text-warning">
                  SOURCE UNCONFIRMED — LIVE CLOCKS MAY NOT BE LIVE.
                </p>
              )}
              {posData.import.truncated && (
                <p className="font-mono text-2xs uppercase text-warning">
                  COMMITTED CLOCK LIST TRUNCATED — NARROW THE DATE RANGE TO FETCH THE REST.
                </p>
              )}
              {posData.locationScope && posData.locationScope.warnings.length > 0 && (
                <div className="border border-warning/40 p-2 space-y-1">
                  {posData.locationScope.warnings.map((warning, index) => (
                    <p
                      key={`${index}-${warning}`}
                      className="font-mono text-2xs uppercase text-warning"
                    >
                      {warning}
                    </p>
                  ))}
                  <Link
                    href={SWIFTPOS_STAFF_SYNC_HREF}
                    className="inline-block font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
                  >
                    SETTINGS → SWIFT POS → SALES
                  </Link>
                </div>
              )}

              <div>
                <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                  ON SHIFT NOW (SWIFTPOS) — {posData.live.length}
                </h3>
                {posData.liveTruncated && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    LIVE CLOCK LIST TRUNCATED — SOME OPEN CLOCKS MAY BE MISSING.
                  </p>
                )}
                {posData.live.length === 0 ? (
                  <p className="font-mono text-xs uppercase text-grey-light mt-1">
                    {posData.import.committed === 0 && posData.import.pending.length === 0
                      ? SWIFTPOS_TIMECLOCK_NO_LIVE_MESSAGE
                      : 'NO ONE CLOCKED IN RIGHT NOW.'}
                  </p>
                ) : (
                  <ul className="mt-1 divide-y divide-grey-mid border border-grey-mid">
                    {posData.live.map((row) => (
                      <li
                        key={`${row.clockingGuid ?? row.id ?? row.clerk}-${row.clockOn}`}
                        className="px-2 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1"
                      >
                        <span className="font-mono text-xs text-white">
                          {row.staffName || row.clerkName || `CLERK #${row.clerk}`}
                        </span>
                        <span className="font-mono text-2xs uppercase text-grey-light">
                          CLOCK ON {row.clockOnLocal}
                        </span>
                        <span className="font-mono text-2xs uppercase text-grey-light">
                          ELAPSED {fmtDuration(row.elapsedMinutes)}
                        </span>
                        {(row.locationName || row.location || row.role) && (
                          <span className="font-mono text-2xs uppercase text-grey-light">
                            {[row.locationName ?? row.location, row.role].filter(Boolean).join(' · ')}
                          </span>
                        )}
                        {row.breakState === 'ON_BREAK' ? (
                          <span className="font-mono text-2xs uppercase text-warning">
                            ON BREAK SINCE {row.breakSinceLocal ?? '—'}
                          </span>
                        ) : (
                          <span className="font-mono text-2xs uppercase text-success">WORKING</span>
                        )}
                        <span className={`ml-auto font-mono text-2xs uppercase border px-1 py-0.5 ${row.source === 'snapshot' ? 'border-warning text-warning' : 'border-success/40 text-success'}`}>
                          {row.source.toUpperCase()}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {/* Finished Touch clocks awaiting commit (#445): closed at the POS
                  but not yet committed — read-only, never imported into TimeClock. */}
              {posData.finishedSupported === false ? (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {SWIFTPOS_TIMECLOCK_FINISHED_UNSUPPORTED_MESSAGE}
                </p>
              ) : (
                <div>
                  <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                    FINISHED — AWAITING COMMIT — {posData.finished.length}
                  </h3>
                  {posData.finishedTruncated && (
                    <p className="font-mono text-2xs uppercase text-warning">
                      FINISHED CLOCK LIST TRUNCATED — SOME CLOCKED-OUT SHIFTS MAY BE MISSING.
                    </p>
                  )}
                  {posData.finished.length === 0 ? (
                    <p className="font-mono text-xs uppercase text-grey-light mt-1">
                      {SWIFTPOS_TIMECLOCK_NO_FINISHED_MESSAGE}
                    </p>
                  ) : (
                    <ul className="mt-1 divide-y divide-grey-mid border border-grey-mid">
                      {posData.finished.map((row) => (
                        <li
                          key={`${row.clockingGuid ?? row.id ?? row.clerk}-${row.clockOn}`}
                          className="px-2 py-1.5 flex flex-wrap items-center gap-x-3 gap-y-1"
                        >
                          <span className="font-mono text-xs text-white">
                            {row.staffName || row.clerkName || `CLERK #${row.clerk}`}
                          </span>
                          <span className="font-mono text-2xs uppercase text-grey-light">
                            CLOCK ON {row.clockOnLocal} · CLOCK OFF {row.clockOffLocal} · WORKED {fmtDuration(row.workedMinutes)}
                          </span>
                          {(row.locationName || row.location || row.role) && (
                            <span className="font-mono text-2xs uppercase text-grey-light">
                              {[row.locationName ?? row.location, row.role].filter(Boolean).join(' · ')}
                            </span>
                          )}
                          {row.noGuid && (
                            <span className="font-mono text-2xs uppercase border border-warning text-warning px-1 py-0.5">
                              NO GUID — MAY DUPLICATE
                            </span>
                          )}
                          <span className={`ml-auto font-mono text-2xs uppercase border px-1 py-0.5 ${row.source === 'snapshot' ? 'border-warning text-warning' : 'border-success/40 text-success'}`}>
                            {row.source.toUpperCase()}
                          </span>
                          <span className="font-mono text-2xs uppercase border border-grey-mid text-grey-light px-1 py-0.5">
                            AWAITING COMMIT
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {posData.live.length > 0 && posData.import.committed === 0 && posData.import.pending.length === 0 && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {SWIFTPOS_TIMECLOCK_NO_COMMITTED_MESSAGE}
                </p>
              )}
              {(posData.import.committed > 0 || posData.import.pending.length > 0) && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  IMPORT — {posData.import.created} NEW · {posData.import.updated} UPDATED · {posData.import.unchanged} UNCHANGED
                  {posData.import.skipped.length > 0
                    ? ` · ${posData.import.skipped.length} SKIPPED (${summariseSkipReasons(posData.import.skipped)})`
                    : ''}
                  {posData.import.pending.length > 0
                    ? ` · ${posData.import.pending.length} AWAITING CLOCK-OFF`
                    : ''}
                  {(posData.import.importedElsewhere?.count ?? 0) > 0
                    ? ` · ${posData.import.importedElsewhere?.count} ALREADY IMPORTED AT ANOTHER VENUE`
                    : ''}
                  {posData.import.truncated ? ' · TRUNCATED' : ''}
                </p>
              )}
              {(posData.import.importedElsewhere?.count ?? 0) > 0 && (
                <ul className="space-y-0.5">
                  {posData.import.importedElsewhere?.rows.slice(0, 10).map((row) => (
                    <li
                      key={`${row.swiftPosClockId}-${row.venueId}`}
                      className="font-mono text-2xs uppercase text-grey-light"
                    >
                      ALREADY IMPORTED ELSEWHERE —{' '}
                      {row.staffName || row.clerkName || (row.clerk ? `CLERK #${row.clerk}` : 'UNKNOWN CLOCK')}{' '}
                      → {row.venueName || row.venueId || 'ANOTHER VENUE'}
                    </li>
                  ))}
                </ul>
              )}
              {posData.import.skipped.length > 0 && (
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => setShowSkipped((open) => !open)}
                    aria-expanded={showSkipped}
                    className="font-mono text-2xs uppercase text-grey-light hover:text-white border border-grey-mid px-2 py-1 transition-colors"
                  >
                    {showSkipped ? 'HIDE SKIPPED' : `SHOW SKIPPED (${posData.import.skipped.length})`}
                  </button>
                  {showSkipped && (
                    <ul className="space-y-0.5">
                      {posData.import.skipped.map((row, index) => (
                        <li
                          key={`${row.swiftPosClockId ?? row.clerk ?? 'row'}-${index}`}
                          className="font-mono text-2xs uppercase text-grey-light"
                        >
                          SKIPPED {row.reason} — {row.staffName || row.clerkName || (row.clerk ? `CLERK #${row.clerk}` : 'UNKNOWN CLOCK')}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              {posData.import.pending.length > 0 && (
                <ul className="space-y-0.5">
                  {posData.import.pending.map((row) => (
                    <li
                      key={row.swiftPosClockId}
                      className="font-mono text-2xs uppercase text-grey-light"
                    >
                      AWAITING CLOCK-OFF — {row.staffName || row.clerkName || `CLERK #${row.clerk}`}
                    </li>
                  ))}
                </ul>
              )}

              {/* Shared-family location skips (#483): reported here, never in UNMATCHED CLERKS. */}
              {(posData.outOfLocation?.count ?? 0) > 0 && (
                <div className="border-t border-grey-mid pt-2 space-y-1">
                  <h3 className="font-mono text-2xs uppercase tracking-wider text-warning">
                    SKIPPED — OTHER LOCATIONS ({posData.outOfLocation?.count})
                  </h3>
                  <ul className="space-y-1">
                    {(posData.outOfLocation?.groups ?? []).map((group, index) => (
                      <li
                        key={`${group.location ?? group.locationName ?? 'loc'}-${group.verdict}-${index}`}
                        className="font-mono text-2xs uppercase text-grey-light"
                      >
                        {describeSkipLocation(group)} — {group.count} CLOCK
                        {group.count === 1 ? '' : 'S'} SKIPPED
                        {group.samples.length > 0
                          ? ` · ${group.samples
                              .map((sample) =>
                                [
                                  sample.clerkName ||
                                    (sample.clerk ? `CLERK #${sample.clerk}` : 'UNKNOWN CLERK'),
                                  sample.clockOn,
                                ]
                                  .filter(Boolean)
                                  .join(' @ '),
                              )
                              .join(' · ')}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {(posData.unmappedLocation?.count ?? 0) > 0 && (
                <div className="border-t border-grey-mid pt-2 space-y-1">
                  <h3 className="font-mono text-2xs uppercase tracking-wider text-warning">
                    UNMAPPED LOCATION ({posData.unmappedLocation?.count})
                  </h3>
                  <ul className="space-y-1">
                    {(posData.unmappedLocation?.groups ?? []).map((group, index) => (
                      <li
                        key={`${group.location ?? group.locationName ?? 'loc'}-${group.verdict}-${index}`}
                        className="font-mono text-2xs uppercase text-grey-light"
                      >
                        {describeSkipLocation(group)} — {group.count} CLOCK
                        {group.count === 1 ? '' : 'S'} SKIPPED
                        {group.samples.length > 0
                          ? ` · ${group.samples
                              .map((sample) =>
                                [
                                  sample.clerkName ||
                                    (sample.clerk ? `CLERK #${sample.clerk}` : 'UNKNOWN CLERK'),
                                  sample.clockOn,
                                ]
                                  .filter(Boolean)
                                  .join(' @ '),
                              )
                              .join(' · ')}`
                          : ''}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {posData.unmatchedClerks.length > 0 && (
                <div className="border-t border-grey-mid pt-2 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-mono text-2xs uppercase tracking-wider text-warning">
                      UNMATCHED CLERKS — {posData.unmatchedClerks.length}
                    </h3>
                    <Link
                      href={SWIFTPOS_STAFF_SYNC_HREF}
                      className="font-mono text-2xs uppercase text-white border border-grey-mid px-2 py-1 hover:border-white"
                    >
                      SETTINGS → SWIFT POS → STAFF SYNC
                    </Link>
                  </div>
                  <ul className="space-y-1">
                    {posData.unmatchedClerks.map((row, index) => (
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
              )}
            </div>
          )}
      </div>

      {/* Data table */}
      <div className="border border-grey-mid bg-grey-dark overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-grey-mid">
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">TEAM MEMBER</th>
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">ROLE</th>
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">WHEN IN</th>
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">WHEN OUT</th>
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">BREAKS</th>
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">TIME WORKED</th>
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">RATE</th>
              <th className="px-3 py-2 font-mono text-xs uppercase tracking-wider text-grey-light">STATUS</th>
              <th className="px-3 py-2" />
            </tr>
          </thead>
          <tbody className="divide-y divide-grey-mid">
            {!loading && (groupByPosition
              ? groups.map((g) => (
                  <Fragment key={g.key}>
                    <tr
                      ref={(el) => {
                        if (el) groupHeaderRefs.current.set(g.key, el)
                        else groupHeaderRefs.current.delete(g.key)
                      }}
                      className={`bg-black/30 ${draggingGroup === g.key ? 'opacity-40' : ''} ${overGroup === g.key && draggingGroup && draggingGroup !== g.key ? 'ring-1 ring-inset ring-white' : ''}`}
                    >
                      <td colSpan={9} className="px-3 py-1.5">
                        <div
                          className={`inline-flex items-center gap-2 ${g.positionId ? 'cursor-grab select-none' : ''}`}
                          onPointerDown={(e) => { if (g.positionId) onGroupPointerDown(e, g.key) }}
                          onPointerMove={g.positionId ? onGroupPointerMove : undefined}
                          onPointerUp={g.positionId ? onGroupPointerUp : undefined}
                          onPointerCancel={g.positionId ? onGroupPointerCancel : undefined}
                          style={g.positionId ? { touchAction: 'none' } : undefined}
                        >
                          {g.positionId && <span className="font-mono text-xs text-grey-light">⠿</span>}
                          {g.colour && <span className="w-2 h-2 shrink-0" style={{ backgroundColor: g.colour }} />}
                          <span className="font-mono text-2xs uppercase tracking-wider text-white">{g.label}</span>
                          <span className="font-mono text-2xs uppercase text-grey-light">{g.items.length}</span>
                        </div>
                      </td>
                    </tr>
                    {g.items.map(renderSessionRow)}
                  </Fragment>
                ))
              : visibleSessions.map(renderSessionRow))}
          </tbody>
        </table>
        {loading ? (
          <div className="p-4 font-mono text-xs text-grey-light loading-cursor">LOADING</div>
        ) : visibleSessions.length === 0 ? (
          <div className="p-4 font-mono text-xs text-grey-light">
            {!venueId
              ? 'SELECT A VENUE IN THE LEFT PANEL TO VIEW CLOCKS.'
              : exceptionsOnly
                ? 'NO ROSTER EXCEPTIONS FOR THIS DATE.'
                : 'NO CLOCKS FOR THIS DATE.'}
          </div>
        ) : null}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between">
        <button onClick={() => router.back()}
          className="font-mono text-xs uppercase tracking-wider text-accent border border-grey-mid px-3 py-1.5 hover:border-white transition-colors">
          ← BACK
        </button>
        <div className="font-mono text-xs text-grey-light uppercase">
          TOTAL ROWS: {totalRows} · {fmtDuration(totalWorkedMinutes)} WORKED
        </div>
      </div>

      {/* Add / edit modal */}
      {(showCreate || editing) && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => { setShowCreate(false); setEditing(null) }}>
          <div className="bg-grey-dark border border-grey-mid p-5 w-full max-w-md space-y-3" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-mono text-xs uppercase tracking-widest text-white">{editing ? 'EDIT CLOCK' : 'ADD CLOCK'}</h2>
            {!editing && (
              <Select label="Staff"
                value={form.staffId}
                onChange={(e) => setForm({ ...form, staffId: e.target.value })}
                options={[{ value: '', label: 'SELECT STAFF' }, ...staff.map(s => ({ value: s.id, label: `${s.firstName} ${s.lastName}` }))]} />
            )}
            {editing && (
              <div className="border border-grey-mid p-2 space-y-2">
                <Select
                  label="Role"
                  aria-label="Role"
                  value={form.positionId}
                  onChange={(e) => setForm({ ...form, positionId: e.target.value })}
                  options={editRoleOptions}
                />
                <p className="font-mono text-2xs uppercase text-grey-light">
                  ROLE: <span className="text-white">{editRolePreview?.positionName ?? 'NO ROLE'}</span> · RATE: <span className="text-white">{money(editRolePreview?.rate ?? null)}</span>
                </p>
                {editRolePreview && editRolePreview.positionId && editRolePreview.held === false && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    PAYS BASE RATE — THIS STAFF MEMBER DOES NOT HOLD {editRolePreview.positionName ?? 'THIS ROLE'}.
                  </p>
                )}
                {editOptionsLoading && (
                  <p className="font-mono text-2xs uppercase text-grey-light loading-cursor">
                    LOADING ROLE OPTIONS
                  </p>
                )}
                {!editOptionsLoading && editOptionsError && (
                  <p className="font-mono text-2xs uppercase text-warning">{editOptionsError}</p>
                )}
                {editing.source === 'SWIFTPOS' && (
                  <>
                    <Select
                      label="SwiftPOS Location"
                      aria-label="SwiftPOS Location"
                      value={form.swiftPosLocationId}
                      onChange={(e) => setForm({ ...form, swiftPosLocationId: e.target.value })}
                      options={editLocationOptions}
                    />
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      SWIFT POS LOCATION SNAPSHOT — NOT WRITTEN TO SWIFT POS; CHANGING IT DOES NOT MOVE THE PAID VENUE.
                    </p>
                  </>
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Input label="Clock In" type="datetime-local" value={form.clockIn} onChange={(e) => setForm({ ...form, clockIn: e.target.value })} />
              <Input label="Clock Out (optional)" type="datetime-local" value={form.clockOut} onChange={(e) => setForm({ ...form, clockOut: e.target.value })} />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="Breaks (minutes)" type="number" min="0" value={form.breaks} onChange={(e) => setForm({ ...form, breaks: e.target.value })} />
              <div className="flex items-end pb-1">
                <p className="font-mono text-xs text-grey-light">
                  RATE: {editing ? money(editRolePreview?.rate ?? null) : money(staff.find(s => s.id === form.staffId)?.hourlyRate ?? null)}
                </p>
              </div>
            </div>
            {editing && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                CLOSED OR PAID PAY PERIODS CANNOT BE EDITED.
              </p>
            )}
            <Input label="Note (optional)" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="e.g. LATE START" />
            {error && <p className="font-mono text-xs text-danger">{error}</p>}
            <div className="flex gap-2 pt-2">
              <Button size="sm" onClick={handleSave} loading={saving}>SAVE</Button>
              <Button size="sm" variant="ghost" onClick={() => { setShowCreate(false); setEditing(null) }}>CANCEL</Button>
            </div>
          </div>
        </div>
      )}

      {/* View edits modal */}
      {showEdits && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setShowEdits(false)}>
          <div className="bg-grey-dark border border-grey-mid p-5 w-full max-w-lg max-h-[80vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-mono text-xs uppercase tracking-widest text-white mb-1">CLOCK EDITS — {date}</h2>
            <p className="font-mono text-2xs uppercase text-grey-light mb-3">
              EDITS MADE ON THIS DATE, PLUS CLOCKS DATED THIS DATE.
            </p>
            <div className="flex-1 overflow-y-auto space-y-2">
              {editsLoading ? (
                <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
              ) : edits.length === 0 ? (
                <p className="font-mono text-xs text-grey-light">NO EDITS ON THIS DATE.</p>
              ) : edits.map((e) => (
                <div key={e.id} className="border border-grey-mid p-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs text-white">
                      {e.timeClock.staff.firstName} {e.timeClock.staff.lastName}
                    </span>
                    <span className="font-mono text-xs text-grey-light">
                      {new Date(e.editedAt).toLocaleString('en-NZ', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}
                    </span>
                  </div>
                  <div className="font-mono text-xs text-grey-light mt-1">
                    {FIELD_LABELS[e.field] ?? e.field}: {editValue(e.oldValue, e.oldLabel)} → {editValue(e.newValue, e.newLabel)}
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end pt-3">
              <Button size="sm" variant="ghost" onClick={() => setShowEdits(false)}>CLOSE</Button>
            </div>
          </div>
        </div>
      )}

      {/* Transfer modal (#542) */}
      {transferRow && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={closeTransfer}>
          <div className="bg-grey-dark border border-grey-mid p-5 w-full max-w-md space-y-3" onClick={(e) => e.stopPropagation()}>
            <h2 className="font-mono text-xs uppercase tracking-widest text-white">TRANSFER CLOCK</h2>
            <p className="font-mono text-xs uppercase text-grey-light">
              MOVE {transferRow.staff.firstName} {transferRow.staff.lastName}&apos;S COMPLETED CLOCK TO A LINKED VENUE. STAFF, TIMES, BREAKS, NOTES AND SWIFTPOS IDENTITY STAY THE SAME.
            </p>
            {transferRow.approvalStatus !== 'PENDING' && (
              <p className="font-mono text-xs uppercase text-warning border border-warning/40 p-2">
                THIS CLOCK IS {transferRow.approvalStatus} — TRANSFERRING RESETS IT TO PENDING FOR THE DESTINATION MANAGER TO RE-APPROVE.
              </p>
            )}
            {transferLoading ? (
              <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING LINKED VENUES</p>
            ) : (
              <>
                <Select
                  label="Destination Venue"
                  aria-label="Destination Venue"
                  value={transferToVenueId}
                  onChange={(e) => onTransferVenueChange(e.target.value)}
                  options={[
                    { value: '', label: 'SELECT LINKED VENUE' },
                    ...transferTargets.map((target) => ({ value: target.id, label: target.name })),
                  ]}
                />
                {selectedTransferTarget && (
                  <Select
                    label="Role"
                    aria-label="Role"
                    value={transferPositionId}
                    onChange={(e) => setTransferPositionId(e.target.value)}
                    options={transferRoleOptions}
                  />
                )}
              </>
            )}
            {!transferLoading && !transferError && transferTargets.length === 0 && (
              <p className="font-mono text-xs uppercase text-grey-light">
                NO LINKED VENUES AVAILABLE TO TRANSFER THIS CLOCK TO.
              </p>
            )}
            {selectedTransferTarget && (
              <div className="border border-grey-mid p-2 space-y-1 font-mono text-xs uppercase">
                <p className="text-grey-light">
                  ROLE: <span className="text-white">{transferCurrent?.positionName ?? 'NO ROLE'}</span> → <span className="text-white">{transferPreview?.positionName ?? 'NO ROLE'}</span>
                </p>
                <p className="text-grey-light">
                  RATE: <span className="text-white">{money(transferCurrent?.rate ?? null)}</span> → <span className="text-white">{money(transferPreview?.rate ?? null)}</span>
                </p>
                {transferPreview && transferPreview.positionId && transferPreview.held === false && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    PAYS BASE RATE — THIS STAFF MEMBER DOES NOT HOLD {transferPreview.positionName ?? 'THIS ROLE'}.
                  </p>
                )}
                <p className="font-mono text-2xs uppercase text-grey-light">
                  DEFAULTS TO THE DESTINATION ROSTER ROLE — CHANGE THE ROLE TO ADJUST PAY BEFORE PAYROLL. SWIFT POS LOCATION STAYS THE SOURCE SNAPSHOT; EDIT IT ON THE CLOCK AFTER TRANSFER.
                </p>
              </div>
            )}
            <Input
              label="Reason (optional)"
              value={transferReason}
              maxLength={CLOCK_TRANSFER_REASON_MAX_LENGTH}
              onChange={(e) =>
                setTransferReason(e.target.value.slice(0, CLOCK_TRANSFER_REASON_MAX_LENGTH))
              }
              placeholder="e.g. CLOCKED AT WRONG VENUE"
            />
            {transferError && <p className="font-mono text-xs text-danger">{transferError}</p>}
            <div className="flex gap-2 pt-2">
              <Button
                size="sm"
                onClick={handleTransfer}
                loading={transferSaving}
                disabled={!transferToVenueId || transferLoading}
              >
                CONFIRM TRANSFER
              </Button>
              <Button size="sm" variant="ghost" onClick={closeTransfer}>CANCEL</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
