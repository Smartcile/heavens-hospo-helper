'use client'

// Admin availability page (TEAM → AVAILABILITY). Three jobs in one place:
// confirm or decline declared unavailability / time off, resolve workers' edit
// requests, and override any day directly (past, locked and approved included).
//
// The grid follows the shared DateNav range (day / week / month / custom).
// Staff rows can be grouped by Position (drag the group headers to reorder —
// persisted on Position.sortOrder), and clicking a day header pins it so the
// people available that day float to the top of their group until it is
// clicked again.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { DateNav } from '@/components/admin/DateNav'
import { WeatherWeekStrip, useWeatherForecast } from '@/components/admin/WeatherStrip'
import { getActiveVenueId } from '@/lib/active-venue'
import { AvailabilityBar } from '@/components/availability/AvailabilityBar'
import { AvailabilityCommentThread } from '@/components/availability/AvailabilityCommentThread'
import { AvailabilityDayEditor, type EditorDraft, type EditorSaveOptions } from '@/components/availability/AvailabilityDayEditor'
import {
  SeriesConflictModal,
  type SeriesConflictAction,
  type SeriesConflictState,
} from '@/components/availability/SeriesConflictModal'
import { AvailabilityHistoryModal } from '@/components/admin/AvailabilityHistoryModal'
import { AvailabilityLocksModal } from '@/components/admin/AvailabilityLocksModal'
import { TimeOffToProcessModal } from '@/components/admin/TimeOffToProcessModal'
import { StaffEditModal } from '@/components/admin/StaffEditModal'
import { moveItem } from '@/lib/array'
import {
  DEFAULT_ZOOM,
  GRID_VIEW_KEY,
  ZOOM_LEVELS,
  defaultFitForRange,
  gridMetrics,
  parseGridView,
  stepZoom,
  zoomLabel,
} from '@/lib/availability-grid'
import { describeHistoryRequest } from '@/lib/availability-history'
import { dayRange, fillRect, fillTargets, inFillRect, toggleSelection } from '@/lib/cell-fill'
import { useScrollRestore } from '@/lib/use-scroll-restore'
import { dateKeysBetween } from '@/lib/calendar'
import { formatDateDayDMY, formatDateDMY, formatDateLong, localDayKey, mondayOf, parseDay, shiftDay, type DateRange } from '@/lib/date-nav'
import { nearestIndex, type Rect } from '@/lib/reorder'
import { buildStaffGroups, insertSubset, sortByPinnedAvailability } from '@/lib/staff-groups'
import {
  availabilityState,
  describeSeriesEnd,
  describeSkippedDates,
  describeWindows,
  isEntryLocked,
  isFreeAt,
  proposalToEntry,
  requestCutoffState,
  requestRemovesTimeOff,
  requestTargetDates,
  seriesEndDateKey,
  statusMeta,
  type AvailabilityEntry,
  type AvailabilityPayloadLike,
  type AvailabilityPresetSection,
  type AvailabilityScope,
  type AvailabilitySeries,
  type Repeat,
} from '@/lib/availability'

const WEEKDAY = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT']

interface AdminPosition {
  id: string
  name: string
  colour: string | null
  sortOrder: number
}

interface AdminStaff {
  id: string
  firstName: string
  lastName: string
  employmentType: string | null
  positions?: { id: string; name: string; colour: string | null }[]
}

interface AdminEditRequest {
  id: string
  staffId: string
  date: string
  scope: AvailabilityScope
  seriesId: string | null
  action: 'SET' | 'CLEAR'
  payload: { availability?: AvailabilityPayloadLike | null; writeDates?: string[]; removeDates?: string[] } | null
  reason: string | null
  status: string
  reviewNote: string | null
  createdAt: string
}

interface AdminData {
  venueId: string
  /** Venue-local today (YYYY-MM-DD); falls back to the device day when absent. */
  today?: string
  /** Weekly request cut-off, when the venue has one. */
  cutoff?: { day: number; time: string } | null
  /** Venue-local minutes since midnight, for the cut-off warning. */
  nowMinutes?: number
  staff: AdminStaff[]
  positions?: AdminPosition[]
  entries: AvailabilityEntry[]
  series: (AvailabilitySeries & { staffId: string })[]
  presets: AvailabilityPresetSection[]
  queue: {
    pending: AvailabilityEntry[]
    requests: AdminEditRequest[]
  }
  /** Approved time off still missing the paid / external-entry marker (#270). */
  leaveToProcessCount?: number
}

/** One person's still-pending work — declarations already grouped by series. */
interface PersonApproval {
  staffId: string
  name: string
  declarations: { key: string; rows: AvailabilityEntry[] }[]
  requests: AdminEditRequest[]
  pendingCount: number
}

/** Which day the editor is open on, plus any proposal it should start from. */
interface EditorTarget {
  staffId: string
  date: string
  /** Proposed/pending state to prefill; falls back to the stored day entry. */
  entry?: AvailabilityEntry | null
  /** Series scope to keep when the series summary is not loaded in the range. */
  scope?: AvailabilityScope | null
  /** Edit request this override came from — marked APPLIED after a save. */
  requestId?: string | null
  /** Opening from a declaration / edit request: saving re-locks the day. */
  lockOnSave?: boolean
}

function payloadSummary(req: AdminEditRequest): string {
  // Single wording authority — the history popup uses the same helper, so the
  // approvals queue and the audit view cannot drift.
  return describeHistoryRequest(req)
}

export function AvailabilityAdminClient({
  role,
  sessionVenueId,
  defaultVenueId,
  canEdit = true,
  initialStaffId,
}: {
  role: string
  sessionVenueId: string
  defaultVenueId?: string | null
  /** `team.availability.edit` - gates the bulk-lock action. */
  canEdit?: boolean
  /** Deep-link prefill (?staffId=) — pre-select the person filter once. */
  initialStaffId?: string
}) {
  const [venueId] = useState(() => getActiveVenueId(role, sessionVenueId, defaultVenueId))
  // Weather is best-effort and invisible until the venue enables it (#234/#446).
  const { weather } = useWeatherForecast('/api/admin/weather', { venueId, days: 16 })
  const [range, setRange] = useState<DateRange>(() => {
    const monday = mondayOf(localDayKey())
    return { start: monday, end: shiftDay(monday, 6) }
  })
  const [data, setData] = useState<AdminData | null>(null)
  const [positions, setPositions] = useState<AdminPosition[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [selectionAnchor, setSelectionAnchor] = useState<{ staffId: string; date: string } | null>(null)
  const [clearSelectionOpen, setClearSelectionOpen] = useState(false)
  const [lockSelectionOpen, setLockSelectionOpen] = useState(false)
  const [unlockSelectionOpen, setUnlockSelectionOpen] = useState(false)
  const [seriesDeleteOpen, setSeriesDeleteOpen] = useState(false)
  const [seriesReview, setSeriesReview] = useState<{ date: string; locked: boolean; lockedAt: string | null; lockedReason: string | null }[] | null>(null)
  const [seriesSelected, setSeriesSelected] = useState<Set<string>>(new Set())
  const [seriesLoading, setSeriesLoading] = useState(false)
  const [unlockApply, setUnlockApply] = useState<{ req: AdminEditRequest; dates: string[] } | null>(null)
  const [lockReason, setLockReason] = useState('')
  const [notice, setNotice] = useState('')
  const { capture: captureScroll, restore: restoreScroll } = useScrollRestore()
  const [editor, setEditor] = useState<EditorTarget | null>(null)
  // A 409 overlap / locked-days confirmation holds the pending plan so the
  // manager can MERGE / TAKE OVER / UNLOCK & CONTINUE without retyping.
  const [conflict, setConflict] = useState<{
    state: SeriesConflictState
    pending: { target: EditorTarget; draft: EditorDraft; options: EditorSaveOptions }
    error: string
  } | null>(null)
  const [openPersonId, setOpenPersonId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyStaffId, setHistoryStaffId] = useState<string | null>(null)
  const [locksOpen, setLocksOpen] = useState(false)
  const [timeOffOpen, setTimeOffOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [visibleStaffIds, setVisibleStaffIds] = useState<Set<string> | null>(() =>
    initialStaffId ? new Set([initialStaffId]) : null,
  )
  const [editStaffId, setEditStaffId] = useState<string | null>(null)
  const [pinnedDay, setPinnedDay] = useState<string | null>(null)
  const [groupByPosition, setGroupByPosition] = useState(true)
  const [draggingGroup, setDraggingGroup] = useState<string | null>(null)
  const [overGroup, setOverGroup] = useState<string | null>(null)
  // Grid view (FIT TO SCREEN / zoom) is a per-browser client preference.
  const [fitToScreen, setFitToScreen] = useState(false)
  const [zoom, setZoom] = useState(DEFAULT_ZOOM)
  const [gridViewHydrated, setGridViewHydrated] = useState(false)

  const groupHeaderRefs = useRef<Map<string, HTMLElement>>(new Map())
  const groupDragRef = useRef<{ key: string; x: number; y: number; moved: boolean } | null>(null)
  const overGroupRef = useRef<string | null>(null)
  const gridPreferenceStoredRef = useRef(false)

  // Drag-fill — copy one day's settings across the row.
  const [fill, setFill] = useState<{ staffId: string; from: number; to: number } | null>(null)
  const fillRef = useRef<{ staffId: string; from: number; to: number; x: number; y: number; moved: boolean } | null>(null)
  const [pendingFill, setPendingFill] = useState<{
    staffId: string
    sourceDate: string
    targetDates: string[]
    entry: AvailabilityEntry
  } | null>(null)
  const [fillMode, setFillMode] = useState<'SINGLE' | 'SERIES'>('SINGLE')
  const [fillWeeks, setFillWeeks] = useState(4)
  const [fillNoEnd, setFillNoEnd] = useState(false)

  const days = useMemo(
    () => dateKeysBetween(new Date(`${range.start}T00:00:00Z`), new Date(`${range.end}T00:00:00Z`)),
    [range],
  )
  const today = data?.today ?? localDayKey()
  const metrics = useMemo(
    () => gridMetrics({ dayCount: days.length, fit: fitToScreen, zoom }),
    [days.length, fitToScreen, zoom],
  )
  const compact = metrics.compact
  const showNotes = metrics.showNotes

  // Hydrate the stored grid view after mount so SSR and the first paint agree.
  // A blocked localStorage (private mode) just leaves the in-session defaults.
  useEffect(() => {
    try {
      const raw = typeof window === 'undefined' ? null : window.localStorage.getItem(GRID_VIEW_KEY)
      if (raw != null) {
        const saved = parseGridView(raw)
        gridPreferenceStoredRef.current = true
        setFitToScreen(saved.fit)
        setZoom(saved.zoom)
      }
    } catch {
      // ignore — defaults apply in-session
    }
    setGridViewHydrated(true)
  }, [])

  // First visit: long ranges (more than two weeks) open fitted to the screen.
  // Once the user toggles FIT or zooms, the stored preference wins.
  useEffect(() => {
    if (!gridViewHydrated || gridPreferenceStoredRef.current) return
    setFitToScreen(defaultFitForRange(days.length))
  }, [gridViewHydrated, days.length])

  function persistGridView(next: { fit: boolean; zoom: number }) {
    gridPreferenceStoredRef.current = true
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(GRID_VIEW_KEY, JSON.stringify(next))
      }
    } catch {
      // Private mode can refuse storage; the in-session view still works.
    }
  }

  function toggleFitToScreen() {
    const next = !fitToScreen
    setFitToScreen(next)
    persistGridView({ fit: next, zoom })
  }

  function changeZoom(direction: 1 | -1) {
    if (fitToScreen) return
    const next = stepZoom(zoom, direction)
    if (next === zoom) return
    setZoom(next)
    persistGridView({ fit: false, zoom: next })
  }

  // A soft reload keeps the previous payload mounted (and restores scroll), so
  // a save never blanks the grid. A hard load is user navigation.
  async function load(soft = false) {
    if (!venueId) { setLoading(false); return }
    if (soft) { captureScroll(); setRefreshing(true) } else { setLoading(true) }
    setError('')
    const r = await fetch(`/api/admin/availability?venueId=${venueId}&start=${range.start}&end=${range.end}`)
    const d = await r.json()
    if (!r.ok) {
      setError((d.error ?? 'LOAD FAILED').toUpperCase())
      setLoading(false)
      setRefreshing(false)
      return
    }
    setData(d)
    setPositions(d.positions ?? [])
    setLoading(false)
    setRefreshing(false)
    if (soft) restoreScroll()
  }

  useEffect(() => { load(false) }, [venueId, range.start, range.end]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!selectMode) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectMode(false)
        setSelection(new Set())
        setSelectionAnchor(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [selectMode])

  const entryIndex = useMemo(() => {
    const map = new Map<string, AvailabilityEntry>()
    for (const e of data?.entries ?? []) {
      if (e.staffId) map.set(`${e.staffId}:${e.date}`, e)
    }
    return map
  }, [data])

  const entryFor = (staffId: string, date: string) =>
    entryIndex.get(`${staffId}:${date}`) ?? null

  // Populated days in the current selection — the bulk-lock target set.
  const selectedEntries = useMemo(() => {
    const out: { staffId: string; date: string; entry: AvailabilityEntry }[] = []
    for (const key of selection) {
      const idx = key.indexOf(':')
      const entry = entryIndex.get(key)
      if (entry) out.push({ staffId: key.slice(0, idx), date: key.slice(idx + 1), entry })
    }
    return out
  }, [selection, entryIndex])

  const lockableCount = selectedEntries.filter((t) => !isEntryLocked(t.entry)).length
  const unlockableCount = selectedEntries.filter((t) => isEntryLocked(t.entry)).length

  // A pinned day floats people with free time to the top: free all day, free
  // part of the day (SPLIT), or — for today — still free after the current
  // time, so an availability window that has already passed doesn't count.
  const isAvailableOn = (staffId: string, day: string) => {
    const entry = entryIndex.get(`${staffId}:${day}`)
    if (!entry) return false
    const state = availabilityState(entry)
    if (state === 'DEFAULT') return false
    if (day === today) {
      const now = new Date()
      return isFreeAt(entry, now.getHours() * 60 + now.getMinutes())
    }
    return state !== 'UNAVAILABLE'
  }

  const gridStaff = useMemo(() => {
    if (!data) return []
    if (!visibleStaffIds) return data.staff
    return data.staff.filter((s) => visibleStaffIds.has(s.id))
  }, [data, visibleStaffIds])

  const groups = useMemo(() => {
    if (!data) return []
    return buildStaffGroups(gridStaff, positions)
  }, [data, gridStaff, positions])

  // A pinned day floats the people available that day to the top of their
  // position group — the grouping itself stays put.
  const displayGroups = useMemo(() => {
    if (!pinnedDay) return groups
    return groups.map((g) => ({
      ...g,
      items: sortByPinnedAvailability(g.items, (s) => isAvailableOn(s.id, pinnedDay)),
    }))
  }, [groups, pinnedDay, entryIndex]) // eslint-disable-line react-hooks/exhaustive-deps

  const ungroupedStaff = useMemo(() => {
    if (!data) return []
    if (!pinnedDay) return gridStaff
    return sortByPinnedAvailability(gridStaff, (s) => isAvailableOn(s.id, pinnedDay))
  }, [data, gridStaff, pinnedDay, entryIndex]) // eslint-disable-line react-hooks/exhaustive-deps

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
    const visibleBefore = positions.filter((p) => visibleGroupKeys.includes(p.id)).map((p) => p.id)
    const fi = visibleBefore.indexOf(fromKey)
    const ti = visibleBefore.indexOf(toKey)
    if (fi < 0 || ti < 0 || fi === ti) return
    const visibleAfter = moveItem(visibleBefore, fi, ti)
    const fullOrder = insertSubset(positions.map((p) => p.id), visibleBefore, visibleAfter)
    const byId = new Map(positions.map((p) => [p.id, p]))
    const next = fullOrder.map((id) => byId.get(id)).filter((p): p is AdminPosition => !!p)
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

  function onChangeDate(_next: string, nextRange: DateRange) {
    setRange(nextRange)
    setPinnedDay(null)
    setSelectMode(false)
    setSelection(new Set())
    setSelectionAnchor(null)
  }

  function cancelSelection() {
    setSelectMode(false)
    setSelection(new Set())
    setSelectionAnchor(null)
  }

  /**
   * Select/toggle one grid cell. Shift-click extends a contiguous range on the
   * same staff row; selection never spans rows (a click on another row starts
   * a fresh selection there).
   */
  function selectCell(staffId: string, date: string, range = false) {
    const key = `${staffId}:${date}`
    setSelection((prev) => {
      const sameRow = !selectionAnchor || selectionAnchor.staffId === staffId
      if (!sameRow) {
        const base = toggleSelection(new Set<string>(), key)
        return base
      }
      if (range && selectionAnchor) {
        const from = days.indexOf(selectionAnchor.date)
        const to = days.indexOf(date)
        if (from < 0 || to < 0) return toggleSelection(prev, key)
        const next = new Set(prev)
        for (const idx of dayRange(from, to)) next.add(`${staffId}:${days[idx]}`)
        return next
      }
      return toggleSelection(prev, key)
    })
    setSelectionAnchor({ staffId, date })
  }

  function onCellClick(e: React.MouseEvent, staffId: string, date: string) {
    if (e.shiftKey) {
      e.preventDefault()
      setSelectMode(true)
      selectCell(staffId, date, true)
      return
    }
    if (selectMode) {
      selectCell(staffId, date)
      return
    }
    openEditor({ staffId, date })
  }

  async function clearSelected() {
    const targets = [...selection].map((key) => {
      const idx = key.indexOf(':')
      return { staffId: key.slice(0, idx), date: key.slice(idx + 1) }
    })
    const withEntry = targets
      .map((t) => ({ ...t, entry: entryFor(t.staffId, t.date) }))
      .filter((t): t is { staffId: string; date: string; entry: AvailabilityEntry } => !!t.entry)
    const locked = withEntry.filter((t) => isEntryLocked(t.entry))
    const writable = withEntry.filter((t) => !isEntryLocked(t.entry))

    setClearSelectionOpen(false)
    setSelectMode(false)
    setSelection(new Set())
    setSelectionAnchor(null)

    if (writable.length === 0) {
      setError(locked.length > 0
        ? `${locked.length} LOCKED DAY${locked.length === 1 ? '' : 'S'} SKIPPED — UNLOCK FIRST`
        : 'NOTHING TO CLEAR IN THE SELECTION')
      return
    }

    setBusy(true); setError('')
    const results = await Promise.all(writable.map((t) =>
      fetch('/api/admin/availability/clear', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId, staffId: t.staffId, date: t.date, scope: 'THIS', seriesId: t.entry.seriesId }),
      }),
    ))
    setBusy(false)
    const failed = results.filter((r) => !r.ok).length
    await load(true)
    if (failed > 0) {
      setError(`${failed} DAY${failed === 1 ? '' : 'S'} FAILED TO CLEAR`)
    } else if (locked.length > 0) {
      setError(`${locked.length} LOCKED DAY${locked.length === 1 ? '' : 'S'} SKIPPED — UNLOCK FIRST`)
    }
  }

  // Bulk lock: every populated, unlocked selected day is PATCHed with the same
  // optional reason. Blank and already-locked days are skipped and reported.
  async function lockSelected() {
    const reason = lockReason.trim() || null
    const targets = selectedEntries.filter((t) => !isEntryLocked(t.entry))
    const skipped = selection.size - targets.length

    setLockSelectionOpen(false)
    setLockReason('')
    setSelectMode(false)
    setSelection(new Set())
    setSelectionAnchor(null)
    setNotice('')

    if (targets.length === 0) {
      setError(skipped > 0
        ? `${skipped} SELECTED DAY${skipped === 1 ? '' : 'S'} SKIPPED — NO ENTRY OR ALREADY LOCKED`
        : 'NOTHING TO LOCK IN THE SELECTION')
      return
    }

    setBusy(true); setError('')
    const results = await Promise.all(targets.map((t) =>
      fetch(`/api/admin/availability/${t.entry.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locked: true, lockedReason: reason }),
      }),
    ))
    setBusy(false)
    const failedResults = results.filter((r) => !r.ok)
    await load(true)

    if (failedResults.length > 0) {
      let detail = ''
      for (const r of failedResults) {
        const d = await r.json().catch(() => ({}))
        if (!detail && typeof d.error === 'string') detail = d.error
      }
      const saved = targets.length - failedResults.length
      setError(`${saved} LOCKED · ${failedResults.length} DAY${failedResults.length === 1 ? '' : 'S'} FAILED TO LOCK${detail ? ` — ${detail.toUpperCase()}` : ''}`)
      return
    }

    setNotice(`${targets.length} DAY${targets.length === 1 ? '' : 'S'} LOCKED${skipped > 0 ? ` · ${skipped} SKIPPED` : ''}`)
  }

  // Bulk unlock: every selected day that is currently locked goes through the
  // one bulk route (one transaction per person, one lock event per day). Blank
  // and already-unlocked days are skipped and reported.
  async function unlockSelected() {
    const targets = selectedEntries.filter((t) => isEntryLocked(t.entry))
    const skipped = selection.size - targets.length

    setUnlockSelectionOpen(false)
    setSelectMode(false)
    setSelection(new Set())
    setSelectionAnchor(null)
    setNotice('')

    if (targets.length === 0) {
      setError(skipped > 0
        ? `${skipped} SELECTED DAY${skipped === 1 ? '' : 'S'} SKIPPED — NO ENTRY OR ALREADY UNLOCKED`
        : 'NOTHING TO UNLOCK IN THE SELECTION')
      return
    }

    setBusy(true); setError('')
    const r = await fetch('/api/admin/availability/locks/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, ids: targets.map((t) => t.entry.id) }),
    })
    const d = await r.json().catch(() => ({})) as { error?: string; count?: number }
    setBusy(false)
    await load(true)

    if (!r.ok) {
      setError(`FAILED TO UNLOCK${d.error ? ` — ${String(d.error).toUpperCase()}` : ''}`)
      return
    }

    const unlocked = typeof d.count === 'number' ? d.count : targets.length
    setNotice(`${unlocked} DAY${unlocked === 1 ? '' : 'S'} UNLOCKED${skipped > 0 ? ` · ${skipped} SKIPPED` : ''}`)
  }

  // Person-centred approvals: group pending declarations (by series) and edit
  // requests under the staff member, and show only people with pending items.
  const approvals = useMemo<PersonApproval[]>(() => {
    if (!data) return []
    const decByStaff = new Map<string, Map<string, AvailabilityEntry[]>>()
    for (const e of data.queue.pending) {
      if (!e.staffId) continue
      const key = e.seriesId ? `${e.staffId}:${e.seriesId}` : `${e.staffId}:${e.id}`
      const bucket = decByStaff.get(e.staffId) ?? new Map<string, AvailabilityEntry[]>()
      bucket.set(key, [...(bucket.get(key) ?? []), e])
      decByStaff.set(e.staffId, bucket)
    }
    const reqByStaff = new Map<string, AdminEditRequest[]>()
    for (const r of data.queue.requests) {
      reqByStaff.set(r.staffId, [...(reqByStaff.get(r.staffId) ?? []), r])
    }
    const order = new Map(data.staff.map((s, i) => [s.id, i]))
    return [...new Set([...decByStaff.keys(), ...reqByStaff.keys()])]
      .sort((a, b) => (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity))
      .map((staffId) => {
        const staff = data.staff.find((s) => s.id === staffId)
        const declarations = [...(decByStaff.get(staffId)?.entries() ?? [])]
          .map(([key, rows]) => ({ key, rows }))
        const requests = reqByStaff.get(staffId) ?? []
        return {
          staffId,
          name: staff ? `${staff.firstName} ${staff.lastName}` : 'STAFF',
          declarations,
          requests,
          pendingCount: declarations.reduce((n, d) => n + d.rows.length, 0) + requests.length,
        }
      })
  }, [data])

  const openPerson = approvals.find((p) => p.staffId === openPersonId) ?? null

  // #157 — warning-only flag: does a pending declaration / request touch the
  // upcoming roster week or a week already past its cut-off?
  const cutoffValue = data?.cutoff ?? null
  const cutoffMinutes = data?.nowMinutes ?? 0
  const flaggedApprovals = useMemo(() => {
    if (!cutoffValue) return 0
    let count = 0
    for (const person of approvals) {
      for (const decl of person.declarations) {
        if (requestCutoffState(decl.rows.map((r) => r.date), cutoffValue, today, cutoffMinutes) !== 'NONE') count++
      }
      for (const req of person.requests) {
        const targets = requestTargetDates(req.payload)
        const dates = targets.length > 0 ? targets : [req.date]
        if (requestCutoffState(dates, cutoffValue, today, cutoffMinutes) !== 'NONE') count++
      }
    }
    return count
  }, [approvals, cutoffValue, cutoffMinutes, today])

  function cutoffBadge(dates: string[]) {
    const state = requestCutoffState(dates, cutoffValue, today, cutoffMinutes)
    if (state === 'NONE') return null
    const past = state === 'PAST_CUTOFF'
    return (
      <span
        title={past
          ? 'THE ROSTER FOR THIS WEEK MAY ALREADY BE BUILT — CHECK BEFORE APPLYING.'
          : 'THIS IS THE NEXT ROSTER WEEK.'}
        className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
          past ? 'border-danger text-danger' : 'border-warning text-warning'
        }`}
      >
        {past ? 'PAST CUT-OFF' : 'NEXT ROSTER WEEK'}
      </span>
    )
  }

  const selectedStaffCount = visibleStaffIds
    ? (data?.staff ?? []).filter((s) => visibleStaffIds.has(s.id)).length
    : (data?.staff.length ?? 0)

  function toggleStaffFilter(id: string) {
    setVisibleStaffIds((prev) => {
      const all = data?.staff.map((s) => s.id) ?? []
      const next = prev ? new Set(prev) : new Set(all)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function openEditor(target: EditorTarget) {
    setOpenPersonId(null)
    setEditor(target)
    setSelection(new Set())
    setSelectionAnchor(null)
    setSelectMode(false)
  }

  const staffName = (id: string) => {
    const s = data?.staff.find((x) => x.id === id)
    return s ? `${s.firstName} ${s.lastName}` : 'STAFF'
  }

  async function review(kind: 'ids' | 'series', ids: string[], staffId: string, seriesId: string | null, action: 'APPROVE' | 'DECLINE' | 'DELETE', timeOff = false) {
    setBusy(true)
    setError('')
    setNotice('')
    const body: Record<string, unknown> = { venueId, action, reviewNote: null }
    if (kind === 'series' && seriesId) { body.seriesId = seriesId; body.staffId = staffId }
    else body.ids = ids
    const r = await fetch('/api/admin/availability/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    setBusy(false)
    if (!r.ok) { const d = await r.json().catch(() => ({})); setError((d.error ?? 'REVIEW FAILED').toUpperCase()); return }
    const d = await r.json().catch(() => ({})) as { superseded?: number; reverted?: string[] }
    let msg = ''
    if (typeof d.superseded === 'number' && d.superseded > 0) {
      msg = `${d.superseded} PENDING REQUEST${d.superseded === 1 ? '' : 'S'} SUPERSEDED`
    }
    if (Array.isArray(d.reverted) && d.reverted.length > 0) {
      const reverts = `${d.reverted.length} DAY${d.reverted.length === 1 ? '' : 'S'} DECLINED — REVERTED`
      msg = msg ? `${msg} · ${reverts}` : reverts
    }
    // Approved leave still needs holiday pay or an external entry (e.g. contract
    // staff on another platform). The chip is the standing reminder; this puts
    // the same line in front of the manager at the moment they confirm it.
    if (action === 'APPROVE' && timeOff) {
      const reminder = 'TIME OFF — CHECK PAY / EXTERNAL ENTRY'
      msg = msg ? `${msg} · ${reminder}` : reminder
    }
    if (msg) setNotice(msg)
    load(true)
  }

  async function resolveRequest(id: string, action: 'APPLY' | 'DISCARD') {
    setBusy(true)
    setError('')
    setNotice('')
    const r = await fetch(`/api/admin/availability/requests/${id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, reviewNote: null }),
    })
    const d = await r.json().catch(() => ({})) as { error?: string; skipped?: string[]; wrote?: number }
    setBusy(false)
    if (!r.ok) {
      setError((d.error ?? 'REQUEST FAILED').toUpperCase())
      return
    }
    if (action === 'APPLY') {
      if (typeof d.wrote === 'number' && d.wrote === 0) {
        setError('NOTHING WAS APPLIED — CHECK THE REQUEST')
        return
      }
      if (Array.isArray(d.skipped) && d.skipped.length > 0) {
        setNotice(`APPLIED — SKIPPED: ${describeSkippedDates(d.skipped)}`)
      }
    }
    load(true)
  }

  function cellColFromPoint(x: number, y: number): number | null {
    const el = typeof document !== 'undefined' ? document.elementFromPoint?.(x, y) ?? null : null
    const cell = (el as HTMLElement | null)?.closest?.('[data-fill-col]') as HTMLElement | null
    if (!cell) return null
    const col = Number(cell.dataset.fillCol)
    return Number.isFinite(col) ? col : null
  }

  function onFillPointerDown(e: React.PointerEvent, staffId: string, from: number) {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    e.stopPropagation()
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    fillRef.current = { staffId, from, to: from, x: e.clientX, y: e.clientY, moved: false }
    setFill({ staffId, from, to: from })
  }

  function onFillPointerMove(e: React.PointerEvent) {
    const drag = fillRef.current
    if (!drag) return
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 6) drag.moved = true
    if (!drag.moved) return
    const col = cellColFromPoint(e.clientX, e.clientY)
    if (col == null) return
    drag.to = col
    setFill({ staffId: drag.staffId, from: drag.from, to: col })
  }

  function onFillPointerUp() {
    const drag = fillRef.current
    fillRef.current = null
    setFill(null)
    if (!drag || !drag.moved) return
    const targets = fillTargets({ row: 0, col: drag.from }, fillRect({ row: 0, col: drag.from }, { row: 0, col: drag.to }))
    const sourceDate = days[drag.from]
    const allTargets = targets.map((t) => days[t.col]).filter((d): d is string => !!d)
    if (!sourceDate || allTargets.length === 0) return
    const entry = entryFor(drag.staffId, sourceDate)
    if (!entry) return
    // Locked targets are skipped before the copy loop (never a generic failure).
    const locked = allTargets.filter((d) => isEntryLocked(entryFor(drag.staffId, d)))
    const targetDates = allTargets.filter((d) => !isEntryLocked(entryFor(drag.staffId, d)))
    if (targetDates.length === 0) {
      setError(`${locked.length} LOCKED DAY${locked.length === 1 ? '' : 'S'} SKIPPED — UNLOCK FIRST`)
      return
    }
    if (locked.length > 0) setError(`${locked.length} LOCKED DAY${locked.length === 1 ? '' : 'S'} SKIPPED`)
    setFillMode('SINGLE')
    setFillWeeks(4)
    setFillNoEnd(false)
    setPendingFill({ staffId: drag.staffId, sourceDate, targetDates, entry })
  }

  function onFillPointerCancel() {
    fillRef.current = null
    setFill(null)
  }

  function confirmFill() {
    if (!pendingFill) return
    const repeat: Repeat | null = pendingFill.entry.seriesId && fillMode === 'SERIES'
      ? (fillNoEnd ? { noEnd: true } : { weeks: Math.max(1, Math.floor(fillWeeks) || 1) })
      : null
    const pending = pendingFill
    setPendingFill(null)
    void copyDays(pending, repeat)
  }

  async function copyDays(
    pending: { staffId: string; targetDates: string[]; entry: AvailabilityEntry },
    repeat: Repeat | null,
  ) {
    const { entry } = pending
    const source = {
      isAllDay: entry.isAllDay,
      type: entry.type,
      windows: entry.windows,
      timeOff: entry.timeOff,
      notes: entry.notes,
    }
    setBusy(true); setError('')
    const results = repeat
      ? [await fetch('/api/admin/availability', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ venueId, staffId: pending.staffId, date: pending.targetDates[0], availability: source, repeat, scope: null, seriesId: null }),
        })]
      : await Promise.all(pending.targetDates.map((date) =>
          fetch('/api/admin/availability', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ venueId, staffId: pending.staffId, date, availability: source, repeat: null, scope: null, seriesId: null }),
          }),
        ))
    setBusy(false)
    if (results.some((r) => !r.ok)) {
      let reason = ''
      for (const r of results) {
        if (r.ok) continue
        const d = await r.json().catch(() => ({})) as { error?: string }
        reason = (d.error ?? '').toUpperCase()
        if (reason) break
      }
      const hint = reason === 'OVERLAPPING SERIES'
        ? ' — OPEN THE DAY AND CONFIRM THE SERIES TAKE-OVER'
        : ''
      setError(`${results.filter((r) => !r.ok).length} DAY${results.filter((r) => !r.ok).length === 1 ? '' : 'S'} FAILED TO COPY${hint}`)
    }
    load(true)
  }

  function cellSelected(staffId: string, date: string): boolean {
    return selection.has(`${staffId}:${date}`)
  }

  async function save(
    target: EditorTarget,
    draft: EditorDraft,
    options: EditorSaveOptions,
    confirm?: { overlap?: 'KEEP_BOTH' | 'MERGE'; unlock?: boolean; unlockOnly?: boolean },
  ) {
    const entry = target.entry ?? entryFor(target.staffId, target.date)
    if (!confirm) setConflict(null)
    setBusy(true); setError('')
    const r = await fetch('/api/admin/availability', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        staffId: target.staffId,
        date: target.date,
        availability: {
          isAllDay: draft.isAllDay,
          type: draft.type,
          windows: draft.windows,
          timeOff: draft.timeOff,
          notes: draft.notes,
        },
        repeat: options.repeat,
        scope: options.scope ?? target.scope ?? null,
        seriesId: entry?.seriesId ?? null,
        // Approving/overriding a declaration or request re-locks the day; a
        // plain grid override leaves the lock as it was.
        lock: target.lockOnSave === true,
        confirmOverlap: confirm?.overlap !== undefined,
        // Only send an action the caller actually chose; a plain retry keeps
        // the plan unmerged.
        overlapAction: confirm?.overlap === 'MERGE' ? 'MERGE' : confirm?.overlap === 'KEEP_BOTH' ? 'KEEP_BOTH' : null,
        confirmUnlock: confirm?.unlock === true || confirm?.unlockOnly === true,
        unlockOnly: confirm?.unlockOnly === true,
      }),
    })
    const d = await r.json().catch(() => ({})) as {
      error?: string
      skipped?: unknown
      needs?: 'OVERLAP' | 'LOCKED' | 'BOTH'
      conflicts?: unknown
      takeoverDates?: unknown
      locked?: unknown
    }
    if (r.status === 409 && d.error === 'OVERLAPPING SERIES') {
      // Nothing was written. Show the conflicts and re-send the same plan once
      // the manager explicitly confirms an action.
      setBusy(false)
      setConflict({
        state: {
          needs: d.needs ?? 'OVERLAP',
          conflicts: Array.isArray(d.conflicts) ? d.conflicts as SeriesConflictState['conflicts'] : [],
          takeoverDates: Array.isArray(d.takeoverDates) ? d.takeoverDates as string[] : [],
          locked: Array.isArray(d.locked) ? d.locked as string[] : [],
        },
        pending: { target, draft, options },
        error: '',
      })
      return
    }
    if (!r.ok) {
      setBusy(false)
      const message = (d.error ?? 'SAVE FAILED').toUpperCase()
      setError(message)
      setConflict((prev) => (prev ? { ...prev, error: message } : prev))
      return
    }
    // Step 1 of UNLOCK & CONTINUE: the listed locks are cleared and nothing
    // else was written. Retry the same plan; a remaining overlap gets its own
    // confirmation before anything is saved.
    if (confirm?.unlockOnly) {
      setBusy(false)
      await save(target, draft, options)
      return
    }
    const skipped = Array.isArray(d.skipped) ? d.skipped as string[] : []
    if (skipped.length > 0) {
      // A partial save already happened, but the locked days were not written.
      // Do NOT retire the request — it must stay PENDING so those days are not
      // silently treated as applied. The exact dates are always named.
      setBusy(false)
      setEditor(null)
      setNotice(`SAVED — PROTECTED: ${describeSkippedDates(skipped)}`)
      load(true)
      return
    }
    if (target.requestId) {
      const mark = await fetch(`/api/admin/availability/requests/${target.requestId}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'MARK_APPLIED', reviewNote: null }),
      })
      if (!mark.ok) {
        setBusy(false)
        await load(true)
        setError('SAVED — BUT THE REQUEST COULD NOT BE MARKED APPLIED. CHECK THE REQUEST IN THE QUEUE.')
        return
      }
    }
    setBusy(false)
    setConflict(null)
    setEditor(null)
    load(true)
  }

  // The manager confirmed the overlap / locked-days modal. Re-send the same
  // plan with the matching flags; a fresh 409 (e.g. another unlocked conflict)
  // replaces the modal content instead of writing anything.
  async function resolveSaveConflict(action: SeriesConflictAction) {
    if (!conflict) return
    const { target, draft, options } = conflict.pending
    if (action === 'MERGE') {
      await save(target, draft, options, { overlap: 'MERGE', unlock: true })
    } else if (action === 'TAKE_OVER') {
      await save(target, draft, options, { overlap: 'KEEP_BOTH', unlock: true })
    } else {
      // Unlock exactly the listed days first, then retry. A remaining overlap
      // re-opens this modal without having written the availability.
      await save(target, draft, options, { unlockOnly: true })
    }
  }

  // Open the DELETE SERIES per-date review and load every occurrence with its
  // lock state. Locked dates are selected by default so an accepted delete
  // really happens; the manager can untick a stray day.
  async function openDeleteSeries() {
    if (!editor) return
    const entry = editor.entry ?? entryFor(editor.staffId, editor.date)
    if (!entry?.seriesId) { setError('THIS DAY IS NOT PART OF A SERIES'); return }
    setError(''); setNotice('')
    setSeriesDeleteOpen(true)
    setSeriesReview(null)
    setSeriesSelected(new Set())
    setSeriesLoading(true)
    const qs = new URLSearchParams({ venueId, staffId: editor.staffId, seriesId: entry.seriesId })
    const r = await fetch(`/api/admin/availability/series?${qs.toString()}`)
    setSeriesLoading(false)
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError((d.error ?? 'COULD NOT LOAD THE SERIES').toUpperCase())
      setSeriesDeleteOpen(false)
      return
    }
    const d = await r.json().catch(() => ({})) as {
      dates?: { date: string; locked: boolean; lockedAt: string | null; lockedReason: string | null }[]
    }
    const dates = d.dates ?? []
    setSeriesReview(dates)
    setSeriesSelected(new Set(dates.filter((x) => x.locked).map((x) => x.date)))
  }

  function toggleSeriesDate(date: string) {
    setSeriesSelected((prev) => {
      const next = new Set(prev)
      if (next.has(date)) next.delete(date)
      else next.add(date)
      return next
    })
  }

  function seriesDatesInScope(scope: AvailabilityScope): string[] {
    const all = (seriesReview ?? []).map((d) => d.date).sort()
    const anchor = editor?.date ?? ''
    if (scope === 'THIS') return [anchor]
    if (scope === 'FROM') return all.filter((d) => d >= anchor)
    return all
  }

  // Delete a weekly series (this day / from this day / whole series). Locked
  // days the manager selected are unlocked first so the delete really happens;
  // any they left unselected are skipped and reported.
  async function deleteSeries(target: EditorTarget, scope: AvailabilityScope) {
    const entry = target.entry ?? entryFor(target.staffId, target.date)
    if (!entry?.seriesId) { setError('THIS DAY IS NOT PART OF A SERIES'); return }
    const inScope = new Set(seriesDatesInScope(scope))
    const unlockDates = [...seriesSelected].filter((d) => inScope.has(d))
    setBusy(true); setError(''); setNotice('')
    const r = await fetch('/api/admin/availability/delete-series', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        venueId,
        staffId: target.staffId,
        date: target.date,
        scope,
        seriesId: entry.seriesId,
        ...(unlockDates.length > 0 ? { unlockDates } : {}),
      }),
    })
    if (!r.ok) {
      setBusy(false)
      const d = await r.json().catch(() => ({}))
      const locked = Array.isArray(d.locked) && d.locked.length > 0
        ? ` ${d.locked.length} LOCKED DAY${d.locked.length === 1 ? '' : 'S'} SKIPPED — UNLOCK FIRST.`
        : ''
      setError(((d.error ?? 'DELETE FAILED') + locked).toUpperCase())
      return
    }
    const out = await r.json().catch(() => ({})) as { skipped?: string[]; unlockedCount?: number }
    const skipped = Array.isArray(out.skipped) ? out.skipped : []
    const unlockedCount = typeof out.unlockedCount === 'number' ? out.unlockedCount : 0
    setBusy(false)
    setSeriesDeleteOpen(false)
    setSeriesReview(null)
    setEditor(null)
    if (skipped.length > 0) setNotice(`SKIPPED (LOCKED): ${describeSkippedDates(skipped)} — UNLOCK FIRST.`)
    else if (unlockedCount > 0) setNotice(`${unlockedCount} LOCKED DAY${unlockedCount === 1 ? '' : 'S'} UNLOCKED AND DELETED`)
    load(true)
  }

  // Owner rule: pressing accept must actually apply. Unlock the request's
  // specific locked target days by row id through the bulk unlock route, then
  // APPLY. No series-wide unlock — only the rows this request actually targets.
  // A remaining 409 is surfaced and the request stays pending.
  async function unlockAndApply(target: { req: AdminEditRequest; dates: string[] }) {
    setBusy(true); setError(''); setNotice('')
    const ids = target.dates
      .map((date) => entryFor(target.req.staffId, date)?.id)
      .filter((id): id is string => !!id)
    if (ids.length === 0) {
      setBusy(false)
      setError('COULD NOT FIND THE LOCKED TARGET DAYS')
      return
    }
    const r = await fetch('/api/admin/availability/locks/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, ids }),
    })
    setBusy(false)
    if (!r.ok) { setError('COULD NOT UNLOCK THE REQUESTED DAYS'); return }
    setUnlockApply(null)
    await resolveRequest(target.req.id, 'APPLY')
  }

  // Lock/unlock one day. The modal stays open so the manager sees the result.
  async function toggleLock(target: EditorTarget, locked: boolean, reason: string | null) {
    const entry = target.entry ?? entryFor(target.staffId, target.date)
    if (!entry?.id) { setError('SAVE THE DAY BEFORE LOCKING IT'); return }
    setBusy(true); setError('')
    const r = await fetch(`/api/admin/availability/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ locked, lockedReason: locked ? reason : null }),
    })
    setBusy(false)
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError((d.error ?? (locked ? 'COULD NOT LOCK THE DAY' : 'COULD NOT UNLOCK THE DAY')).toUpperCase())
      return
    }
    // A queue-opened editor holds its own snapshot entry — refresh the lock
    // fields so the banner and LOCK/UNLOCK buttons flip immediately.
    setEditor((prev) => (
      prev && prev.staffId === target.staffId && prev.date === target.date && prev.entry
        ? {
            ...prev,
            entry: {
              ...prev.entry,
              lockedAt: locked ? new Date().toISOString() : null,
              lockedById: locked ? prev.entry.lockedById : null,
              lockedReason: locked ? reason : null,
            },
          }
        : prev
    ))
    await load(true)
  }

  // Mark / undo the approved leave's paid-or-external marker (#270). Only the
  // marker fields are sent — availability, status and lock are untouched.
  async function setLeaveProcessed(target: EditorTarget, processed: boolean, note: string | null) {
    const entry = target.entry ?? entryFor(target.staffId, target.date)
    if (!entry?.id) { setError('SAVE THE DAY BEFORE MARKING IT PROCESSED'); return }
    setBusy(true); setError('')
    const r = await fetch(`/api/admin/availability/${entry.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaveProcessed: processed, leaveProcessedNote: processed ? note : null }),
    })
    setBusy(false)
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setError((d.error ?? (processed ? 'COULD NOT MARK THE LEAVE PROCESSED' : 'COULD NOT UNDO THE LEAVE MARKER')).toUpperCase())
      return
    }
    const out = await r.json().catch(() => ({})) as {
      leaveProcessedAt?: string | null
      leaveProcessedById?: string | null
      leaveProcessedNote?: string | null
    }
    // A queue-opened editor holds its own snapshot entry — flip the marker
    // fields so the chip and MARK PROCESSED / UNDO actions update immediately.
    setEditor((prev) => (
      prev && prev.staffId === target.staffId && prev.date === target.date && prev.entry
        ? {
            ...prev,
            entry: {
              ...prev.entry,
              leaveProcessedAt: out.leaveProcessedAt ?? null,
              leaveProcessedById: out.leaveProcessedById ?? null,
              leaveProcessedNote: out.leaveProcessedNote ?? null,
            },
          }
        : prev
    ))
    await load(true)
  }

  const editorEntry = editor ? (editor.entry ?? entryFor(editor.staffId, editor.date)) : null
  const editorSeries = editorEntry?.seriesId
    ? data?.series.find((s) => s.id === editorEntry.seriesId) ?? null
    : null

  const fillTargetLabel = pendingFill
    ? pendingFill.targetDates.length === 1
      ? formatDateLong(pendingFill.targetDates[0])
      : `${formatDateLong(pendingFill.targetDates[0])} → ${formatDateLong(pendingFill.targetDates[pendingFill.targetDates.length - 1])} (${pendingFill.targetDates.length} DAYS)`
    : ''
  const fillSeriesEnd = pendingFill && fillMode === 'SERIES'
    ? fillNoEnd
      ? 'NO END DATE'
      : formatDateLong(seriesEndDateKey(pendingFill.targetDates[0], Math.max(1, Math.floor(fillWeeks) || 1)))
    : null

  function renderDeclaration(key: string, rows: AvailabilityEntry[]) {
    const first = rows[0]
    const dates = rows.map((r) => r.date).sort()
    const rangeLabel = dates[0] === dates[dates.length - 1]
      ? formatDateDayDMY(dates[0])
      : `${formatDateDayDMY(dates[0])} → ${formatDateDayDMY(dates[dates.length - 1])}`
    return (
      <div key={key} className="border border-grey-mid p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-mono text-sm text-white uppercase">DECLARATION</span>
            <span className="font-mono text-xs text-grey-light ml-2">{rangeLabel}{rows.length > 1 ? ` · ${rows.length} DAYS` : ''}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {cutoffBadge(dates)}
            {first.timeOff && <span className="font-mono text-2xs uppercase px-1.5 py-0.5 border border-warning text-warning">TIME OFF — CHECK PAY / EXTERNAL ENTRY</span>}
            {first.seriesId && <span className="font-mono text-2xs uppercase px-1.5 py-0.5 border border-accent text-accent">{describeSeriesEnd(first.seriesEndDate)}</span>}
          </div>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex-1"><AvailabilityBar windows={first.windows} isAllDay={first.isAllDay} type={first.type} labelled showType /></div>
          <span className="font-mono text-2xs uppercase text-grey-light">{describeWindows(first.windows, first.isAllDay, first.type)}</span>
        </div>
        <AvailabilityCommentThread
          mode="admin"
          staffId={first.staffId ?? ''}
          venueId={venueId}
          dateKey={first.date}
          seriesId={first.seriesId}
          dateKeys={dates}
          caption={dates.length > 1 ? 'ADD APPLIES THE COMMENT TO EVERY DAY IN THIS DECLARATION.' : undefined}
          onMutated={() => load(true)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => openEditor({
              staffId: first.staffId ?? '',
              date: first.date,
              entry: first,
              scope: first.seriesId ? 'ALL' : null,
              lockOnSave: true,
            })}
            className="h-9 px-3 border border-accent text-accent font-mono text-xs uppercase hover:bg-accent hover:text-black disabled:opacity-40"
          >
            OPEN / EDIT
          </button>
          <button disabled={busy} onClick={() => review(first.seriesId ? 'series' : 'ids', rows.map((r) => r.id!).filter(Boolean), first.staffId ?? '', first.seriesId, 'APPROVE', first.timeOff)}
            className="h-9 px-3 bg-success text-black font-mono text-xs uppercase font-bold hover:opacity-80 disabled:opacity-40">CONFIRM</button>
          <button disabled={busy} onClick={() => review(first.seriesId ? 'series' : 'ids', rows.map((r) => r.id!).filter(Boolean), first.staffId ?? '', first.seriesId, 'DECLINE')}
            className="h-9 px-3 border border-danger text-danger font-mono text-xs uppercase hover:bg-danger hover:text-black disabled:opacity-40">DECLINE</button>
          <button disabled={busy} onClick={() => review(first.seriesId ? 'series' : 'ids', rows.map((r) => r.id!).filter(Boolean), first.staffId ?? '', first.seriesId, 'DELETE')}
            title="CANCEL THIS DECLARATION WITHOUT APPROVING OR DECLINING"
            className="h-9 px-3 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-danger hover:text-danger disabled:opacity-40">CANCEL</button>
        </div>
      </div>
    )
  }

  function renderRequest(req: AdminEditRequest) {
    const current = entryFor(req.staffId, req.date)
    const proposed = proposalToEntry({
      date: req.date,
      staffId: req.staffId,
      payload: { action: req.action, availability: req.payload?.availability },
      seriesId: req.seriesId,
      status: 'PENDING',
    })
    const proposedNote = req.payload?.availability?.notes ?? proposed?.notes ?? null
    const targetDates = (() => {
      const targets = requestTargetDates(req.payload)
      return targets.length > 0 ? targets : [req.date]
    })()
    const lockedTargets = targetDates.filter((d) => isEntryLocked(entryFor(req.staffId, d)))
    // #266 — the proposal would take approved leave away. Warning only: the
    // manager can still apply it (a worker asking to come back early is valid).
    const removesTimeOff = requestRemovesTimeOff(current, proposed, req.action)
    return (
      <div key={req.id} className="border border-accent/50 bg-accent/5 p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-mono text-sm text-white uppercase">EDIT REQUEST</span>
            <span className="font-mono text-xs text-grey-light ml-2">{formatDateDayDMY(req.date)} · {req.scope === 'THIS' ? 'JUST THIS DAY' : req.scope === 'FROM' ? 'FROM THIS DAY' : 'ALL IN SERIES'}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {cutoffBadge(targetDates)}
            <span className="font-mono text-2xs uppercase text-accent">{req.action} · {payloadSummary(req)}</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">TARGET DAYS:</span>
          {targetDates.map((d) => {
            const locked = isEntryLocked(entryFor(req.staffId, d))
            const past = d < today
            return (
              <span
                key={d}
                className={`inline-flex items-center gap-1 border px-1.5 py-0.5 font-mono text-2xs uppercase ${
                  locked ? 'border-danger text-danger' : past ? 'border-grey-mid text-grey-light' : 'border-grey-mid text-white'
                }`}
              >
                {formatDateDayDMY(d)}
                {locked && <span className="text-danger">LOCKED</span>}
                {past && <span className="text-grey-light">PAST</span>}
              </span>
            )
          })}
        </div>
        {lockedTargets.length > 0 && (
          <p className="font-mono text-2xs uppercase text-danger border border-danger/50 bg-danger/10 px-2 py-1.5">
            LOCKED — UNLOCK FIRST BEFORE APPLYING
          </p>
        )}

        <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
          <div className="border border-grey-mid p-2 space-y-1">
            <div className="font-mono text-2xs uppercase tracking-wider text-grey-light">CURRENT DAY</div>
            {current ? (
              <>
                <AvailabilityBar windows={current.windows} isAllDay={current.isAllDay} type={current.type} labelled showType />
                <p className="font-mono text-2xs uppercase text-grey-light">{describeWindows(current.windows, current.isAllDay, current.type)}</p>
                {current.notes && <p title={current.notes} className="truncate font-mono text-2xs uppercase text-grey-light">NOTE: {current.notes}</p>}
              </>
            ) : (
              <p className="font-mono text-2xs uppercase text-grey-light">NO ENTRY ON THIS DAY.</p>
            )}
          </div>
          <div className="border border-grey-mid p-2 space-y-1">
            <div className="font-mono text-2xs uppercase tracking-wider text-accent">PROPOSED</div>
            {req.action === 'CLEAR' ? (
              <p className="font-mono text-xs uppercase text-danger">{payloadSummary(req)}</p>
            ) : proposed ? (
              <>
                <AvailabilityBar windows={proposed.windows} isAllDay={proposed.isAllDay} type={proposed.type} labelled showType />
                <p className="font-mono text-2xs uppercase text-grey-light">{describeWindows(proposed.windows, proposed.isAllDay, proposed.type)}</p>
                {proposedNote && <p title={proposedNote} className="truncate font-mono text-2xs uppercase text-grey-light">NOTE: {proposedNote}</p>}
              </>
            ) : (
              <p className="font-mono text-2xs uppercase text-grey-light">—</p>
            )}
          </div>
        </div>

        {removesTimeOff && (
          <p className="font-mono text-2xs uppercase text-danger border border-danger/50 bg-danger/10 px-2 py-1.5">
            REMOVES TIME OFF — THE CURRENT DAY IS LEAVE.
          </p>
        )}

        <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
          APPLYING OR OVERRIDING REPLACES THE CURRENT APPROVED DAY.
        </p>
        <AvailabilityCommentThread
          mode="admin"
          staffId={req.staffId}
          venueId={venueId}
          dateKey={req.date}
          seriesId={req.seriesId}
          legacyReason={req.reason}
          onMutated={() => load(true)}
        />
        <div className="flex flex-wrap items-center gap-2">
          {lockedTargets.length > 0 ? (
            <button disabled={busy} onClick={() => setUnlockApply({ req, dates: lockedTargets })}
              title="UNLOCK THE LOCKED TARGET DAYS AND THEN APPLY THIS REQUEST"
              className="h-9 px-3 bg-white text-black font-mono text-xs uppercase font-bold hover:bg-accent disabled:opacity-40">
              UNLOCK &amp; APPLY
            </button>
          ) : (
            <button disabled={busy} onClick={() => resolveRequest(req.id, 'APPLY')}
              className="h-9 px-3 bg-white text-black font-mono text-xs uppercase font-bold hover:bg-accent disabled:opacity-40">APPLY</button>
          )}
          <button disabled={busy} onClick={() => resolveRequest(req.id, 'DISCARD')}
            className="h-9 px-3 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-white hover:text-white disabled:opacity-40">DISCARD</button>
          {req.action === 'CLEAR' ? (
            <button
              type="button"
              onClick={() => openEditor({
                staffId: req.staffId,
                date: req.date,
                requestId: req.id,
                lockOnSave: true,
              })}
              className="h-9 px-3 border border-accent text-accent font-mono text-xs uppercase hover:bg-accent hover:text-black disabled:opacity-40"
            >
              OPEN CURRENT DAY
            </button>
          ) : (
            <button
              type="button"
              disabled={!proposed}
              onClick={() => openEditor({
                staffId: req.staffId,
                date: req.date,
                entry: proposed,
                scope: req.scope,
                requestId: req.id,
                lockOnSave: true,
              })}
              className="h-9 px-3 border border-accent text-accent font-mono text-xs uppercase hover:bg-accent hover:text-black disabled:opacity-40"
            >
              OPEN / EDIT PROPOSED
            </button>
          )}
        </div>
      </div>
    )
  }

  function renderStaffRow(s: AdminStaff) {
    return (
      <div key={s.id} className="contents">
        <div className="sticky left-0 z-10 bg-grey-dark border-b border-r border-grey-mid">
          <button
            type="button"
            onClick={() => setEditStaffId(s.id)}
            title="EDIT STAFF"
            className="w-full text-left px-3 py-2 hover:bg-black/30 transition-colors"
          >
            <div className="font-mono text-xs text-white uppercase truncate underline decoration-dotted underline-offset-2">{s.firstName} {s.lastName}</div>
            <div className="font-mono text-2xs text-grey-light uppercase">{s.employmentType ?? ''}</div>
          </button>
        </div>
        {days.map((d, di) => {
          const entry = entryFor(s.id, d)
          const inFill = fill && fill.staffId === s.id
            ? inFillRect({ row: 0, col: di }, fillRect({ row: 0, col: fill.from }, { row: 0, col: fill.to }))
            : false
          const selected = cellSelected(s.id, d)
          return (
            <button
              key={d}
              type="button"
              data-fill-col={di}
              onClick={(e) => onCellClick(e, s.id, d)}
              className={`group/day relative border-b border-r border-grey-mid ${compact ? 'min-h-[40px] p-0.5 overflow-hidden' : 'min-h-[64px] p-1.5'} text-left hover:bg-black/30 transition-colors flex flex-col ${entry ? '' : 'bg-black/10'} ${inFill ? 'ring-1 ring-inset ring-accent/70 bg-accent/10' : ''} ${selected ? 'ring-2 ring-inset ring-accent bg-accent/20' : ''}`}
            >
              {entry ? (
                <div className={`flex-1 flex flex-col min-h-0 ${compact ? 'gap-0.5' : 'gap-1'}`}>
                  {compact ? (
                    <div title={describeWindows(entry.windows, entry.isAllDay, entry.type)} className="w-full">
                      <AvailabilityBar
                        windows={entry.windows}
                        isAllDay={entry.isAllDay}
                        type={entry.type}
                        height="h-2"
                        labelled={false}
                      />
                    </div>
                  ) : (
                    <AvailabilityBar
                      windows={entry.windows}
                      isAllDay={entry.isAllDay}
                      type={entry.type}
                      labelled
                      fill
                      series={entry.seriesId ? { endDate: entry.seriesEndDate } : null}
                    />
                  )}
                  <div className={`flex flex-wrap items-center ${compact ? 'gap-0.5' : 'gap-1'}`}>
                    {entry.lockedAt && (compact ? (
                      <span
                        title={entry.lockedReason ? `LOCKED — ${entry.lockedReason}` : 'LOCKED BY A MANAGER'}
                        aria-label="LOCKED"
                        className="font-mono text-2xs uppercase leading-none text-warning"
                      >
                        🔒
                      </span>
                    ) : (
                      <span title={entry.lockedReason ?? 'LOCKED BY A MANAGER'} className="font-mono text-2xs uppercase text-warning">🔒 LOCKED</span>
                    ))}
                    {entry.status !== 'APPROVED' && (compact ? (
                      <span
                        title={statusMeta(entry.status).label}
                        aria-label={statusMeta(entry.status).label}
                        className={`font-mono text-2xs uppercase border px-0.5 leading-none ${statusMeta(entry.status).badge}`}
                      >
                        {entry.status === 'PENDING' ? 'PEND' : 'DECL'}
                      </span>
                    ) : (
                      <span className={`font-mono text-2xs uppercase border px-1 ${statusMeta(entry.status).badge}`}>{entry.status}</span>
                    ))}
                    {entry.declinedAt && entry.status !== 'DECLINED' && (compact ? (
                      <span
                        title={`DECLINED ${formatDateDMY(localDayKey(new Date(entry.declinedAt)))}`}
                        aria-label={`DECLINED ${formatDateDMY(localDayKey(new Date(entry.declinedAt)))}`}
                        className="font-mono text-2xs uppercase border border-danger px-0.5 leading-none text-danger"
                      >
                        ↺
                      </span>
                    ) : (
                      <span className="font-mono text-2xs uppercase border border-danger px-1 text-danger">
                        DECLINED {formatDateDMY(localDayKey(new Date(entry.declinedAt)))}
                      </span>
                    ))}
                    {entry.timeOff && (compact ? (
                      <span
                        title="TIME OFF"
                        aria-label="TIME OFF"
                        className="font-mono text-2xs uppercase leading-none text-warning"
                      >
                        TO
                      </span>
                    ) : (
                      <span className="font-mono text-2xs uppercase text-warning">TO</span>
                    ))}
                  </div>
                  {entry.notes && (showNotes ? (
                    <p title={entry.notes} className="font-mono text-2xs uppercase text-grey-light truncate">NOTE: {entry.notes}</p>
                  ) : (
                    <span
                      title={entry.notes}
                      aria-label={`NOTE: ${entry.notes}`}
                      className="font-mono text-2xs uppercase leading-none text-grey-light"
                    >
                      ✎
                    </span>
                  ))}
                </div>
              ) : (
                <span className="font-mono text-2xs uppercase text-grey-mid">—</span>
              )}
              {entry && (
                <span
                  title="DRAG TO COPY THIS DAY"
                  onPointerDown={(e) => onFillPointerDown(e, s.id, di)}
                  onPointerMove={onFillPointerMove}
                  onPointerUp={onFillPointerUp}
                  onPointerCancel={onFillPointerCancel}
                  onClick={(e) => e.stopPropagation()}
                  className={`absolute top-0.5 right-0.5 z-10 flex ${compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} items-center justify-center border border-white/80 bg-black/70 font-mono text-2xs leading-none text-white cursor-copy opacity-0 transition-opacity group-hover/day:opacity-100`}
                  style={{ touchAction: 'none' }}
                >
                  ⤡
                </span>
              )}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">AVAILABILITY</h1>
          <p className="font-mono text-xs uppercase text-grey-light mt-1">CONFIRM DECLARATIONS · RESOLVE EDIT REQUESTS · OVERRIDE ANY DAY</p>
        </div>
        <div className="text-right">
          <DateNav
            date={range.start}
            range={range}
            onChange={onChangeDate}
          />
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger border border-danger/50 bg-danger/10 px-3 py-2">{error}</p>}
      {notice && <p className="font-mono text-xs text-success border border-success/50 bg-success/10 px-3 py-2">{notice}</p>}

      {/* Approvals — one row per person with pending work */}
      <div className="border border-grey-mid p-4 space-y-4">
        <h2 className="font-mono text-xs uppercase tracking-wider text-grey-light">WAITING FOR CONFIRMATION</h2>

        {flaggedApprovals > 0 && (
          <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
            PAST CUT-OFF / NEXT ROSTER WEEK REQUESTS — CHECK THE ROSTER BEFORE APPLYING.
          </p>
        )}

        {approvals.length === 0 && (
          <p className="font-mono text-xs uppercase text-grey-light">NOTHING WAITING.</p>
        )}

        <div className="space-y-2">
          {approvals.map((person) => (
            <button
              key={person.staffId}
              type="button"
              aria-haspopup="dialog"
              onClick={() => setOpenPersonId(person.staffId)}
              className="w-full border border-grey-mid p-3 text-left hover:border-white transition-colors"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-sm text-white uppercase">{person.name}</span>
                  <span className="font-mono text-2xs uppercase px-1.5 py-0.5 border border-warning text-warning">
                    {person.pendingCount} PENDING
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  {person.declarations.length > 0 && (
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {person.declarations.reduce((n, d) => n + d.rows.length, 0)} DECLARATION{person.declarations.reduce((n, d) => n + d.rows.length, 0) === 1 ? '' : 'S'}
                    </span>
                  )}
                  {person.requests.length > 0 && (
                    <span className="font-mono text-2xs uppercase text-accent">
                      {person.requests.length} EDIT REQUEST{person.requests.length === 1 ? '' : 'S'}
                    </span>
                  )}
                  <span className="font-mono text-xs uppercase text-white">OPEN →</span>
                </div>
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Person approvals modal */}
      <Modal
        isOpen={!!openPerson}
        onClose={() => { if (!busy) setOpenPersonId(null) }}
        title={openPerson ? `${openPerson.name} — PENDING` : 'PENDING'}
        size="xl"
      >
        {openPerson && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-2xs uppercase text-grey-light">
                THE DECLARATIONS AND REQUESTS STILL WAITING FOR A DECISION.
              </p>
              <button
                type="button"
                onClick={() => {
                  const staffId = openPerson.staffId
                  setOpenPersonId(null)
                  setHistoryStaffId(staffId)
                  setHistoryOpen(true)
                }}
                className="h-8 px-3 border border-grey-mid text-grey-light font-mono text-2xs uppercase hover:border-white hover:text-white transition-colors"
              >
                HISTORY
              </button>
            </div>
            {error && (
              <p className="border border-danger/50 bg-danger/10 px-3 py-2 font-mono text-xs text-danger">{error}</p>
            )}
            {notice && (
              <p className="border border-success/50 bg-success/10 px-3 py-2 font-mono text-xs text-success">{notice}</p>
            )}
            {openPerson.declarations.length > 0 && (
              <div className="space-y-2">
                <h3 className="font-mono text-xs uppercase tracking-wider text-grey-light">DECLARATIONS</h3>
                {openPerson.declarations.map((d) => renderDeclaration(d.key, d.rows))}
              </div>
            )}
            {openPerson.requests.length > 0 && (
              <div className="space-y-2">
                <h3 className="font-mono text-xs uppercase tracking-wider text-accent">EDIT REQUESTS</h3>
                {openPerson.requests.map((req) => renderRequest(req))}
              </div>
            )}
          </div>
        )}
      </Modal>

      {/* Read-only history — every declaration day and edit request incl. resolved/withdrawn */}
      <AvailabilityHistoryModal
        isOpen={historyOpen}
        onClose={() => { setHistoryOpen(false); setHistoryStaffId(null) }}
        venueId={venueId}
        initialStaffId={historyStaffId}
        onOpenQueue={(staffId) => {
          setHistoryOpen(false)
          setHistoryStaffId(null)
          setOpenPersonId(staffId)
          void load(true)
        }}
      />

      {/* Locked-days pop-up — day-level locks only, with multi-select unlock */}
      <AvailabilityLocksModal
        isOpen={locksOpen}
        onClose={() => setLocksOpen(false)}
        venueId={venueId}
        canEdit={canEdit}
        onChanged={() => void load(true)}
        onOpenDay={(row) => setEditor({
          staffId: row.staffId,
          date: row.date,
          entry: {
            id: row.id,
            staffId: row.staffId,
            date: row.date,
            type: row.type as AvailabilityEntry['type'],
            isAllDay: row.isAllDay,
            startTime: null,
            endTime: null,
            windows: row.windows,
            status: row.status,
            timeOff: row.timeOff ?? false,
            notes: row.notes ?? null,
            reason: null,
            reviewNote: null,
            seriesId: row.seriesId ?? null,
            seriesEndDate: row.seriesEndDate ?? null,
            lockedAt: row.lockedAt,
            lockedById: row.lockedById ?? null,
            lockedReason: row.lockedReason ?? null,
            declinedAt: null,
            leaveProcessedAt: null,
            leaveProcessedById: null,
            leaveProcessedNote: null,
          },
          scope: row.seriesId ? 'THIS' : null,
        })}
      />

      {/* Approved time off still to pay / log externally (#270) */}
      <TimeOffToProcessModal
        isOpen={timeOffOpen}
        onClose={() => setTimeOffOpen(false)}
        venueId={venueId}
        canEdit={canEdit}
        onChanged={() => void load(true)}
        onOpenDay={(row) => {
          setTimeOffOpen(false)
          setOpenPersonId(null)
          setEditor({
            staffId: row.staffId ?? '',
            date: row.date,
            entry: row,
            // The series summary is not loaded for a day outside the grid
            // range; keep the queue-snapshot rule (narrowest change) explicit.
            scope: row.seriesId ? 'THIS' : null,
          })
        }}
      />

      {/* Grid controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setGroupByPosition(!groupByPosition)}
            className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${
              groupByPosition ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'
            }`}
          >
            GROUP BY POSITION
          </button>
          <button
            type="button"
            onClick={() => { setHistoryStaffId(null); setHistoryOpen(true) }}
            className="font-mono text-xs uppercase px-3 py-1.5 border border-grey-mid text-grey-light hover:border-white hover:text-white transition-colors"
          >
            HISTORY
          </button>
          <button
            type="button"
            onClick={() => { setHistoryOpen(false); setHistoryStaffId(null); setLocksOpen(true) }}
            className="font-mono text-xs uppercase px-3 py-1.5 border border-grey-mid text-grey-light hover:border-white hover:text-white transition-colors"
          >
            🔒 LOCKS
          </button>
          <button
            type="button"
            onClick={() => { setHistoryOpen(false); setHistoryStaffId(null); setTimeOffOpen(true) }}
            className="font-mono text-xs uppercase px-3 py-1.5 border border-grey-mid text-grey-light hover:border-white hover:text-white transition-colors"
          >
            TIME OFF TO PROCESS ({data?.leaveToProcessCount ?? 0})
          </button>
          <button
            type="button"
            onClick={() => setFilterOpen(true)}
            className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${
              visibleStaffIds
                ? 'text-info border-info'
                : 'text-grey-light border-grey-mid hover:border-white hover:text-white'
            }`}
          >
            FILTER STAFF{visibleStaffIds ? ` (${selectedStaffCount}/${data?.staff.length ?? 0})` : ''}
          </button>
          {!selectMode ? (
            <button
              type="button"
              onClick={() => { setSelectMode(true); setSelection(new Set()); setSelectionAnchor(null); setOpenPersonId(null); setEditor(null) }}
              className="font-mono text-xs uppercase px-3 py-1.5 border border-grey-mid text-grey-light hover:border-white hover:text-white transition-colors"
            >
              SELECT DAYS
            </button>
          ) : (
            <>
              {canEdit && lockableCount > 0 && (
                <button
                  type="button"
                  disabled={busy || lockableCount === 0}
                  title={lockableCount === 0 ? 'NO UNLOCKED DAYS WITH AN ENTRY IN THE SELECTION' : 'LOCK EVERY SELECTED DAY WITH AN OPTIONAL REASON'}
                  onClick={() => { setError(''); setNotice(''); setLockReason(''); setLockSelectionOpen(true) }}
                  className="font-mono text-xs uppercase px-3 py-1.5 border border-white text-white hover:bg-white hover:text-black transition-colors disabled:opacity-40"
                >
                  LOCK SELECTED ({lockableCount})
                </button>
              )}
              {canEdit && unlockableCount > 0 && (
                <button
                  type="button"
                  disabled={busy || unlockableCount === 0}
                  title={unlockableCount === 0 ? 'NO LOCKED DAYS IN THE SELECTION' : 'UNLOCK EVERY SELECTED LOCKED DAY'}
                  onClick={() => { setError(''); setNotice(''); setUnlockSelectionOpen(true) }}
                  className="font-mono text-xs uppercase px-3 py-1.5 border border-success text-success hover:bg-success hover:text-black transition-colors disabled:opacity-40"
                >
                  UNLOCK SELECTED ({unlockableCount})
                </button>
              )}
              <button
                type="button"
                disabled={busy || selection.size === 0}
                onClick={() => setClearSelectionOpen(true)}
                className="font-mono text-xs uppercase px-3 py-1.5 border border-danger text-danger hover:bg-danger hover:text-black transition-colors disabled:opacity-40"
              >
                CLEAR SELECTED ({selection.size})
              </button>
              <button
                type="button"
                onClick={cancelSelection}
                className="font-mono text-xs uppercase px-3 py-1.5 border border-grey-mid text-grey-light hover:border-white hover:text-white transition-colors"
              >
                CANCEL
              </button>
            </>
          )}
          <span className="ml-2 font-mono text-2xs uppercase tracking-wider text-grey-light">GRID VIEW</span>
          <button
            type="button"
            onClick={toggleFitToScreen}
            aria-pressed={fitToScreen}
            aria-label="FIT TO SCREEN"
            title="FIT TO SCREEN"
            className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${
              fitToScreen ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'
            }`}
          >
            FIT TO SCREEN
          </button>
          <button
            type="button"
            onClick={() => changeZoom(-1)}
            disabled={fitToScreen || zoom <= ZOOM_LEVELS[0]}
            aria-label="ZOOM OUT"
            title="ZOOM OUT"
            className="font-mono text-xs uppercase px-2 py-1.5 border border-grey-mid text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            −
          </button>
          <span
            title="CURRENT GRID ZOOM"
            aria-live="polite"
            className="w-10 text-center font-mono text-xs uppercase text-white"
          >
            {zoomLabel(fitToScreen, zoom)}
          </span>
          <button
            type="button"
            onClick={() => changeZoom(1)}
            disabled={fitToScreen || zoom >= ZOOM_LEVELS[ZOOM_LEVELS.length - 1]}
            aria-label="ZOOM IN"
            title="ZOOM IN"
            className="font-mono text-xs uppercase px-2 py-1.5 border border-grey-mid text-grey-light hover:border-white hover:text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            +
          </button>
        </div>
        {selectMode ? (
          <p className="font-mono text-2xs uppercase text-accent">
            ● SELECT MODE — TAP DAYS, OR SHIFT-CLICK A RANGE ON ONE ROW
          </p>
        ) : pinnedDay ? (
          <p className="font-mono text-2xs uppercase text-success">
            ● SHOWING STAFF AVAILABLE ON {formatDateLong(pinnedDay)} FIRST — CLICK THE DAY AGAIN TO CLEAR
          </p>
        ) : null}
      </div>

      {/* Staff filter — grid only; approvals stay unfiltered */}
      <Modal
        isOpen={filterOpen}
        onClose={() => setFilterOpen(false)}
        title="FILTER STAFF"
        size="md"
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-mono text-xs uppercase text-white">
              {selectedStaffCount} OF {data?.staff.length ?? 0} SELECTED
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setVisibleStaffIds(null)}
                title="SHOW EVERY STAFF MEMBER"
                className="h-8 px-3 border border-white bg-white text-black font-mono text-2xs uppercase font-bold hover:bg-accent"
              >
                SHOW ALL
              </button>
              <button
                type="button"
                onClick={() => setVisibleStaffIds(new Set())}
                title="SHOW NO STAFF IN THE GRID"
                className="h-8 px-3 border border-grey-mid text-grey-light font-mono text-2xs uppercase hover:border-danger hover:text-danger"
              >
                NONE
              </button>
              <button
                type="button"
                onClick={() => setFilterOpen(false)}
                className="h-8 px-3 border border-accent text-accent font-mono text-2xs uppercase hover:bg-accent hover:text-black"
              >
                DONE
              </button>
            </div>
          </div>

          <div className="space-y-1">
            {(data?.staff ?? []).map((s) => {
              const checked = !visibleStaffIds || visibleStaffIds.has(s.id)
              return (
                <label key={s.id} className="flex items-center gap-2 border border-grey-mid px-2 py-1.5 hover:border-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleStaffFilter(s.id)}
                    className="accent-white"
                  />
                  <span className="font-mono text-xs uppercase text-white">{s.firstName} {s.lastName}</span>
                  <span className="font-mono text-2xs uppercase text-grey-light ml-auto">{s.employmentType ?? ''}</span>
                </label>
              )
            })}
          </div>
          <p className="font-mono text-2xs uppercase text-grey-light">THIS FILTER CHANGES THE GRID ONLY — APPROVALS ALWAYS SHOW EVERY PERSON.</p>
        </div>
      </Modal>

      {/* Grid — a soft save refresh keeps it mounted (REFRESHING…) so scroll
          position and expanded state survive. */}
      <div className="border border-grey-mid overflow-auto overscroll-contain max-h-[70vh]" data-scroll-key="availability-grid">
        {refreshing && !loading && (
          <p className="px-4 py-1.5 font-mono text-2xs uppercase text-grey-light loading-cursor">REFRESHING…</p>
        )}
        {loading ? (
          <p className="p-4 font-mono text-xs text-grey-light loading-cursor">LOADING</p>
        ) : data && data.staff.length > 0 && gridStaff.length > 0 ? (
          <div
            className="grid"
            style={{
              gridTemplateColumns: metrics.template,
              minWidth: metrics.minWidth,
            }}
          >
            {/* Weather strip aligned with the day columns (#446); hidden until the venue enables it. */}
            <WeatherWeekStrip
              weather={weather}
              days={days}
              todayKey={today}
              nameColumnWidth={metrics.nameCol}
              minDayColumnWidth={metrics.dayMin}
            />
            <div className="sticky top-0 left-0 z-30 bg-black border-b border-r border-grey-mid font-mono text-2xs uppercase text-white px-3 py-2">TEAM</div>
            {days.map((d) => {
              const dobj = parseDay(d)
              const pinned = pinnedDay === d
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => setPinnedDay(pinned ? null : d)}
                  title={pinned ? 'CLEAR THE AVAILABLE-FIRST PIN' : 'PIN AVAILABLE STAFF FOR THIS DAY'}
                  className={`sticky top-0 z-20 border-b border-r border-grey-mid ${compact ? 'px-1 py-1 overflow-hidden' : 'px-2 py-2'} text-left transition-colors ${
                    pinned ? 'bg-black border-t-2 border-t-success' : d === today ? 'bg-black border-t-2 border-t-accent' : 'bg-black hover:bg-grey-dark'
                  }`}
                >
                  <div className={`font-mono text-2xs uppercase ${pinned ? 'text-success font-bold' : 'text-white'}`}>
                    {compact ? (
                      <>
                        <span className="block leading-tight">{WEEKDAY[dobj.getUTCDay()]}</span>
                        <span className="block leading-tight">{dobj.getUTCDate()}</span>
                      </>
                    ) : (
                      <>{WEEKDAY[dobj.getUTCDay()]} {dobj.getUTCDate()}</>
                    )}
                  </div>
                  {pinned && <div className="font-mono text-2xs uppercase text-success">● AVAILABLE FIRST</div>}
                  {!pinned && d === today && <div className="font-mono text-2xs uppercase text-accent">TODAY</div>}
                </button>
              )
            })}

            {groupByPosition
              ? displayGroups.map((g) => (
                  <div key={g.key} className="contents">
                    <div
                      ref={(el) => {
                        if (el) groupHeaderRefs.current.set(g.key, el)
                        else groupHeaderRefs.current.delete(g.key)
                      }}
                      style={{ gridColumn: '1 / -1' }}
                      className={`border-b border-grey-mid bg-grey-dark ${
                        draggingGroup === g.key ? 'opacity-40' : ''
                      } ${overGroup === g.key && draggingGroup && draggingGroup !== g.key ? 'ring-1 ring-inset ring-white' : ''}`}
                    >
                      <div
                        className={`sticky left-0 inline-flex items-center gap-2 px-3 py-1.5 ${g.positionId ? 'cursor-grab select-none' : ''}`}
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
                    </div>
                    {g.items.map((s) => renderStaffRow(s))}
                  </div>
                ))
              : ungroupedStaff.map((s) => renderStaffRow(s))}
          </div>
        ) : data && data.staff.length > 0 ? (
          <p className="p-4 font-mono text-xs text-grey-light">NO STAFF MATCH THE FILTER.</p>
        ) : (
          <p className="p-4 font-mono text-xs text-grey-light">NO STAFF FOR THIS VENUE.</p>
        )}
      </div>

      {/* Editor */}
      <Modal
        isOpen={!!editor}
        onClose={() => { if (!busy) setEditor(null) }}
        title={editor ? `AVAILABILITY — ${staffName(editor.staffId)}` : 'AVAILABILITY'}
        size="lg"
      >
        {editor && (
          <AvailabilityDayEditor
            key={`${editor.staffId}:${editor.date}:${editor.requestId ?? 'grid'}`}
            dateKey={editor.date}
            entry={editorEntry}
            series={editorSeries}
            presetSections={data?.presets ?? []}
            canOverride
            initialScope={editor.scope ?? 'THIS'}
            busy={busy}
            error={error || null}
            staffId={editor.staffId}
            venueId={venueId}
            onSave={(draft, options) => save(editor, draft, options)}
            onCommentsMutated={() => load(true)}
            onToggleLock={(locked, reason) => toggleLock(editor, locked, reason)}
            onSetLeaveProcessed={canEdit
              ? (processed, note) => void setLeaveProcessed(editor, processed, note)
              : undefined}
            canDeleteSeries={role === 'ADMIN' || canEdit}
            onRequestDeleteSeries={() => void openDeleteSeries()}
            onClose={() => { if (!busy) { setEditor(null); setSeriesDeleteOpen(false) } }}
          />
        )}
      </Modal>

      {/* Overlap / locked-days confirmation. Nothing was written when this
          opens; the same plan is re-sent with the chosen action. */}
      <SeriesConflictModal
        isOpen={!!conflict}
        state={conflict?.state ?? null}
        canMerge
        canUnlock={role === 'ADMIN' || canEdit}
        busy={busy}
        error={conflict?.error ?? null}
        onAction={(action) => void resolveSaveConflict(action)}
        onAdjust={() => setConflict(null)}
      />

      {/* DELETE SERIES — per-date review; selected locked days unlock first */}
      <Modal
        isOpen={seriesDeleteOpen}
        onClose={() => { if (!busy) { setSeriesDeleteOpen(false); setSeriesReview(null) } }}
        title="DELETE AVAILABILITY SERIES"
        size="sm"
      >
        {editor && seriesDeleteOpen && (
          <div className="space-y-4">
            <p className="font-mono text-sm text-white uppercase">
              {staffName(editor.staffId)} — {formatDateLong(editor.date)}
            </p>

            {seriesLoading ? (
              <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING</p>
            ) : (
              <>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {(seriesReview ?? []).filter((d) => d.locked).length} OF {(seriesReview ?? []).length} DAYS LOCKED
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSeriesSelected(new Set((seriesReview ?? []).filter((d) => d.locked).map((d) => d.date)))}
                    className="h-8 px-2 border border-grey-mid text-grey-light font-mono text-2xs uppercase hover:border-white hover:text-white"
                  >SELECT ALL</button>
                  <button
                    type="button"
                    onClick={() => setSeriesSelected(new Set())}
                    className="h-8 px-2 border border-grey-mid text-grey-light font-mono text-2xs uppercase hover:border-white hover:text-white"
                  >CLEAR</button>
                </div>
                <div className="max-h-56 overflow-y-auto border border-grey-mid divide-y divide-grey-mid">
                  {(seriesReview ?? []).map((d) => (
                    <label
                      key={d.date}
                      className={`flex items-center gap-2 px-2 py-1.5 ${d.locked ? 'cursor-pointer hover:bg-black/20' : 'opacity-60'}`}
                    >
                      <input
                        type="checkbox"
                        checked={seriesSelected.has(d.date)}
                        disabled={!d.locked}
                        onChange={() => toggleSeriesDate(d.date)}
                        aria-label={`Unlock ${d.date}`}
                        className="accent-white"
                      />
                      <span className="font-mono text-2xs uppercase text-white">{formatDateDayDMY(d.date)}</span>
                      {d.locked
                        ? <span className="font-mono text-2xs uppercase text-warning ml-auto">LOCKED</span>
                        : <span className="font-mono text-2xs uppercase text-grey-light ml-auto">OPEN</span>}
                    </label>
                  ))}
                  {(seriesReview ?? []).length === 0 && (
                    <p className="px-2 py-2 font-mono text-2xs uppercase text-grey-light">NO DAYS IN THIS SERIES.</p>
                  )}
                </div>

                <p className="font-mono text-2xs uppercase text-danger border border-danger/60 bg-danger/10 px-2 py-1.5">
                  WARNING: THIS DELETES THE AVAILABILITY PERMANENTLY. LOCKED DAYS ARE ONLY REMOVED WHEN YOU SELECT THEM.
                </p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {seriesSelected.size > 0
                    ? `UNLOCK & DELETE — ${seriesSelected.size} SELECTED LOCKED DAY${seriesSelected.size === 1 ? '' : 'S'} WILL BE UNLOCKED FIRST.`
                    : 'LOCKED DAYS YOU DO NOT SELECT ARE SKIPPED AND REPORTED.'}
                  {' '}CHOOSE HOW MUCH OF THE SERIES TO REMOVE:
                </p>
                <div className="grid grid-cols-1 gap-2">
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => void deleteSeries(editor, 'THIS')}>
                    {seriesSelected.has(editor.date) ? 'UNLOCK & DELETE THIS DAY' : 'JUST THIS DAY'}
                  </Button>
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => void deleteSeries(editor, 'FROM')}>FROM THIS DAY ONWARDS</Button>
                  <Button size="sm" variant="danger" disabled={busy} onClick={() => void deleteSeries(editor, 'ALL')}>WHOLE SERIES</Button>
                </div>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setSeriesDeleteOpen(false); setSeriesReview(null) }}>CANCEL</Button>
              </>
            )}
            {error && <p className="font-mono text-xs text-danger">{error}</p>}
          </div>
        )}
      </Modal>

      {/* Unlock-and-apply confirmation for a locked edit request */}
      <Modal
        isOpen={!!unlockApply}
        onClose={() => { if (!busy) setUnlockApply(null) }}
        title="UNLOCK & APPLY REQUEST"
        size="sm"
      >
        {unlockApply && (
          <div className="space-y-4">
            <p className="font-mono text-sm text-white uppercase">
              {staffName(unlockApply.req.staffId)} — {formatDateLong(unlockApply.req.date)}
            </p>
            <p className="font-mono text-2xs uppercase text-grey-light">
              THIS REQUEST TARGETS {unlockApply.dates.length} LOCKED DAY{unlockApply.dates.length === 1 ? '' : 'S'}:
            </p>
            <div className="flex flex-wrap gap-1">
              {unlockApply.dates.map((d) => (
                <span key={d} className="border border-danger text-danger px-1.5 py-0.5 font-mono text-2xs uppercase">{formatDateDMY(d)}</span>
              ))}
            </div>
            <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
              CONTINUING UNLOCKS THESE DAYS AND THEN APPLIES THE REQUEST. IF THE APPLY STILL FAILS, THE REQUEST STAYS PENDING.
            </p>
            <div className="flex gap-2">
              <Button size="sm" variant="primary" loading={busy} onClick={() => void unlockAndApply(unlockApply)}>UNLOCK &amp; CONTINUE</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setUnlockApply(null)}>CANCEL</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Bulk-lock confirmation */}
      <Modal
        isOpen={lockSelectionOpen}
        onClose={() => { if (!busy) setLockSelectionOpen(false) }}
        title="LOCK SELECTED DAYS"
        size="sm"
      >
        <div className="space-y-4">
          <p className="font-mono text-sm text-white uppercase">
            LOCK {lockableCount} SELECTED DAY{lockableCount === 1 ? '' : 'S'}?
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            ONLY DAYS THAT ALREADY HAVE AVAILABILITY AND ARE NOT LOCKED ARE LOCKED. THE REASON IS OPTIONAL.
          </p>
          <label className="block space-y-1">
            <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">LOCK REASON (OPTIONAL)</span>
            <input
              value={lockReason}
              onChange={(e) => setLockReason(e.target.value)}
              placeholder="E.G. AGREED ON THE PHONE"
              aria-label="Bulk lock reason"
              className="field w-full"
            />
          </label>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" loading={busy} onClick={lockSelected}>LOCK</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setLockSelectionOpen(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      {/* Bulk-unlock confirmation */}
      <Modal
        isOpen={unlockSelectionOpen}
        onClose={() => { if (!busy) setUnlockSelectionOpen(false) }}
        title="UNLOCK SELECTED DAYS"
        size="sm"
      >
        <div className="space-y-4">
          <p className="font-mono text-sm text-white uppercase">
            UNLOCK {unlockableCount} SELECTED DAY{unlockableCount === 1 ? '' : 'S'}?
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            ONLY DAYS THAT ARE CURRENTLY LOCKED ARE UNLOCKED. THE DAY KEEPS ITS AVAILABILITY.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="primary" loading={busy} onClick={unlockSelected}>UNLOCK</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setUnlockSelectionOpen(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      {/* Bulk-clear confirmation */}
      <Modal
        isOpen={clearSelectionOpen}
        onClose={() => { if (!busy) setClearSelectionOpen(false) }}
        title="CLEAR SELECTED DAYS"
        size="sm"
      >
        <div className="space-y-4">
          <p className="font-mono text-sm text-white uppercase">
            CLEAR {selection.size} SELECTED DAY{selection.size === 1 ? '' : 'S'}?
          </p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            ONLY DAYS THAT ALREADY HAVE AVAILABILITY ARE CLEARED. LOCKED DAYS ARE SKIPPED — UNLOCK THEM FIRST.
            THIS CANNOT BE UNDONE.
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="danger" loading={busy} onClick={clearSelected}>CLEAR</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setClearSelectionOpen(false)}>CANCEL</Button>
          </div>
        </div>
      </Modal>

      {/* Drag-fill confirmation */}
      <Modal
        isOpen={!!pendingFill}
        onClose={() => { if (!busy) setPendingFill(null) }}
        title="COPY AVAILABILITY"
        size="sm"
      >
        {pendingFill && (
          <div className="space-y-4">
            <div>
              <p className="font-mono text-sm text-white uppercase">{staffName(pendingFill.staffId)}</p>
              <p className="font-mono text-xs text-grey-light uppercase mt-0.5">
                {formatDateLong(pendingFill.sourceDate)} → {fillTargetLabel}
              </p>
            </div>

            <div className="border border-grey-mid p-2">
              <AvailabilityBar
                windows={pendingFill.entry.windows}
                isAllDay={pendingFill.entry.isAllDay}
                type={pendingFill.entry.type}
                labelled
                fill
              />
              {pendingFill.entry.timeOff && (
                <p className="font-mono text-2xs uppercase text-warning mt-1">TIME OFF REQUEST</p>
              )}
              {pendingFill.entry.notes && (
                <p className="font-mono text-2xs uppercase text-grey-light mt-1">NOTE: {pendingFill.entry.notes}</p>
              )}
            </div>

            {pendingFill.entry.seriesId && (
              <div className="border border-grey-mid p-3 space-y-3">
                <h3 className="font-mono text-2xs uppercase tracking-wider text-grey-light">THIS DAY IS PART OF A WEEKLY SERIES</h3>
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    size="sm"
                    variant={fillMode === 'SINGLE' ? 'primary' : 'ghost'}
                    onClick={() => setFillMode('SINGLE')}
                  >
                    JUST THESE DAYS
                  </Button>
                  <Button
                    size="sm"
                    variant={fillMode === 'SERIES' ? 'primary' : 'ghost'}
                    onClick={() => setFillMode('SERIES')}
                  >
                    WEEKLY SERIES
                  </Button>
                </div>
                {fillMode === 'SERIES' && (
                  <div className="space-y-2">
                    <label className="flex items-center gap-2 font-mono text-2xs uppercase text-grey-light">
                      REPEAT FOR
                      <input
                        type="number"
                        min={1}
                        max={104}
                        value={fillWeeks}
                        onChange={(e) => setFillWeeks(Number(e.target.value) || 1)}
                        disabled={fillNoEnd}
                        className="field w-20 disabled:opacity-40"
                      />
                      WEEKS
                    </label>
                    <label className="flex items-center gap-2 font-mono text-2xs uppercase text-grey-light">
                      <input type="checkbox" checked={fillNoEnd} onChange={(e) => setFillNoEnd(e.target.checked)} />
                      NO END DATE
                    </label>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      STARTS {formatDateLong(pendingFill.targetDates[0])} · {fillSeriesEnd}
                    </p>
                    {pendingFill.targetDates.length > 1 && (
                      <p className="font-mono text-2xs uppercase text-grey-light">
                        REPEATS WEEKLY FROM THE FIRST DAY — OTHER DRAGGED DAYS ARE NOT COPIED.
                      </p>
                    )}
                  </div>
                )}
              </div>
            )}

            <div className="flex gap-2">
              <Button size="sm" loading={busy} onClick={confirmFill}>CONFIRM</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setPendingFill(null)}>CANCEL</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Staff editor — opened from the name in the grid */}
      {editStaffId && (
        <StaffEditModal
          staffId={editStaffId}
          role={role}
          onClose={() => setEditStaffId(null)}
          onSaved={() => { setEditStaffId(null); load(true) }}
        />
      )}
    </div>
  )
}
