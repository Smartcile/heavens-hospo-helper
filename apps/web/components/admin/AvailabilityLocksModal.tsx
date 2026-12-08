'use client'

// Locked-days pop-up (#264 PR 2). Locking is DAY-LEVEL ONLY: a series is shown
// as context beside its locked days, never as a series-wide lock. Two tabs:
// LOCKED NOW (grouped by person) and HISTORY (every lock/unlock audit event).
// Unlocks go through the bulk `locks/unlock` route, one event per day.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { AvailabilityBar } from '@/components/availability/AvailabilityBar'
import {
  LOCKED_STATUSES,
  describeLockHistory,
  describeLockedSince,
  filterLockedRows,
  groupLockedByPerson,
  lockEventKey,
  normaliseLockSeriesMode,
  normaliseLockedStatus,
  summariseLockEvents,
  type AvailabilityLockEventRow,
  type LockedAvailabilityRow,
  type LockedCounts,
  type LockedStatusFilter,
  type LockSeriesMode,
} from '@/lib/availability-locks'
import { describeWindows, statusMeta } from '@/lib/availability'
import { formatDateDayDMY, formatDateDMY, localDayKey, shiftDay } from '@/lib/date-nav'

const RANGES = [
  { key: 'NEXT_90', label: 'TODAY → +90 DAYS', from: 0, to: 90 },
  { key: 'NEXT_30', label: 'TODAY → +30 DAYS', from: 0, to: 30 },
  { key: 'NEXT_180', label: 'TODAY → +180 DAYS', from: 0, to: 180 },
  { key: 'TODAY', label: 'TODAY ONLY', from: 0, to: 0 },
  { key: 'PAST_30', label: 'LAST 30 DAYS', from: -29, to: 0 },
  { key: 'SPAN_180', label: 'LAST 90 → NEXT 90', from: -89, to: 90 },
] as const
type RangeKey = (typeof RANGES)[number]['key']
const DEFAULT_RANGE: RangeKey = 'NEXT_90'

const SERIES_MODES: { key: LockSeriesMode; label: string }[] = [
  { key: 'ALL', label: 'ALL DAYS' },
  { key: 'SERIES', label: 'SERIES DAYS' },
  { key: 'STANDALONE', label: 'STANDALONE DAYS' },
]

interface LockedData {
  venueId: string
  today: string
  timezone: string
  from: string
  to: string
  status: LockedStatusFilter
  staff: { id: string; name: string }[]
  rows: LockedAvailabilityRow[]
  events: AvailabilityLockEventRow[]
  counts: LockedCounts
  eventCounts: { total: number; locks: number; unlocks: number }
  truncated: boolean
}

function when(iso: string | null | undefined): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const time = d.toLocaleTimeString('en-NZ', { hour: '2-digit', minute: '2-digit', hour12: true })
  return `${formatDateDMY(localDayKey(d))} ${time}`
}

export function AvailabilityLocksModal({
  isOpen,
  onClose,
  venueId,
  canEdit,
  onOpenDay,
  onChanged,
}: {
  isOpen: boolean
  onClose: () => void
  venueId: string
  /** `team.availability.edit` — otherwise the list is view-only. */
  canEdit: boolean
  /** Open the day editor on a locked row. */
  onOpenDay: (row: LockedAvailabilityRow) => void
  /** Refresh the parent grid after an unlock. */
  onChanged?: () => void
}) {
  const [data, setData] = useState<LockedData | null>(null)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'LOCKED' | 'HISTORY'>('LOCKED')
  const [staffFilter, setStaffFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState<LockedStatusFilter>('ALL')
  const [seriesMode, setSeriesMode] = useState<LockSeriesMode>('ALL')
  const [rangeKey, setRangeKey] = useState<RangeKey>(DEFAULT_RANGE)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const loadedRef = useRef(false)

  useEffect(() => {
    if (!isOpen) {
      loadedRef.current = false
      setData(null)
      setError('')
      setNotice('')
      setSelected(new Set())
      return
    }
    setStaffFilter('ALL')
    setStatusFilter('ALL')
    setSeriesMode('ALL')
    setRangeKey(DEFAULT_RANGE)
    setTab('LOCKED')
  }, [isOpen])

  const query = useMemo(() => {
    if (!isOpen) return null
    const params = new URLSearchParams({ venueId })
    const range = RANGES.find((r) => r.key === rangeKey) ?? RANGES[0]
    if (rangeKey !== DEFAULT_RANGE) {
      // A non-default window needs the venue's own today — never the device day.
      if (!data?.today) return null
      params.set('from', shiftDay(data.today, range.from))
      params.set('to', shiftDay(data.today, range.to))
    }
    if (staffFilter !== 'ALL') params.set('staffId', staffFilter)
    if (statusFilter !== 'ALL') params.set('status', statusFilter)
    return `/api/admin/availability/locks?${params.toString()}`
  }, [isOpen, venueId, rangeKey, data?.today, staffFilter, statusFilter])

  useEffect(() => {
    if (!isOpen || !query) return
    let cancelled = false
    if (loadedRef.current) setRefreshing(true)
    else setLoading(true)
    setError('')
    fetch(query)
      .then(async (r) => {
        const body = await r.json().catch(() => ({}))
        if (cancelled) return
        if (!r.ok) {
          setError((body.error ?? 'COULD NOT LOAD LOCKED DAYS').toUpperCase())
          setData(null)
          loadedRef.current = false
          return
        }
        setData(body as LockedData)
        loadedRef.current = true
      })
      .catch(() => {
        if (cancelled) return
        setError('COULD NOT LOAD LOCKED DAYS')
        loadedRef.current = false
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
        setRefreshing(false)
      })
    return () => { cancelled = true }
  }, [isOpen, query])

  // The route already applies person/status/date; the client filter keeps the
  // series/flat toggle instant and guards a stale payload mid-refresh.
  const rows = useMemo(
    () => filterLockedRows(data?.rows ?? [], {
      status: statusFilter,
      staffId: staffFilter === 'ALL' ? null : staffFilter,
      series: seriesMode,
    }),
    [data, statusFilter, staffFilter, seriesMode],
  )
  const groups = useMemo(() => groupLockedByPerson(rows), [rows])
  const summaries = useMemo(() => summariseLockEvents(data?.events ?? []), [data])

  const rowsByDay = useMemo(() => {
    const map = new Map<string, LockedAvailabilityRow>()
    for (const row of data?.rows ?? []) map.set(lockEventKey(row.staffId, row.date), row)
    return map
  }, [data])

  const events = useMemo(() => {
    const all = [...(data?.events ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    return all.filter((event) => {
      if (staffFilter !== 'ALL' && event.staffId !== staffFilter) return false
      if (seriesMode === 'ALL') return true
      const row = rowsByDay.get(lockEventKey(event.staffId, event.date))
      if (seriesMode === 'SERIES') return !!row?.seriesId
      return !row?.seriesId
    })
  }, [data, staffFilter, seriesMode, rowsByDay])

  function resetFilters() {
    setStaffFilter('ALL')
    setStatusFilter('ALL')
    setSeriesMode('ALL')
    setRangeKey(DEFAULT_RANGE)
    setSelected(new Set())
  }

  function toggleRow(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  async function unlock(ids: string[]) {
    if (ids.length === 0) return
    setBusy(true); setError(''); setNotice('')
    const r = await fetch('/api/admin/availability/locks/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ venueId, ids }),
    })
    const body = await r.json().catch(() => ({})) as { error?: string; unlocked?: string[]; count?: number }
    setBusy(false)
    if (!r.ok) {
      setError((body.error ?? 'COULD NOT UNLOCK THOSE DAYS').toUpperCase())
      return
    }
    const count = typeof body.count === 'number' ? body.count : ids.length
    setNotice(`${count} DAY${count === 1 ? '' : 'S'} UNLOCKED`)
    setSelected(new Set())
    await refresh()
    onChanged?.()
  }

  async function refresh() {
    if (!query) return
    setRefreshing(true)
    const r = await fetch(query)
    const body = await r.json().catch(() => ({}))
    setRefreshing(false)
    if (r.ok) setData(body as LockedData)
  }

  const lockedCount = data?.counts.total ?? rows.length
  const historyCount = data?.eventCounts.total ?? (data?.events.length ?? 0)

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="LOCKED DAYS" size="xl">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('LOCKED')}
            className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${
              tab === 'LOCKED' ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'
            }`}
          >
            LOCKED NOW ({lockedCount})
          </button>
          <button
            type="button"
            onClick={() => setTab('HISTORY')}
            className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${
              tab === 'HISTORY' ? 'bg-white text-black border-white' : 'text-grey-light border-grey-mid hover:border-white hover:text-white'
            }`}
          >
            HISTORY ({historyCount})
          </button>
          <span className="font-mono text-2xs uppercase text-grey-light">
            DAY-LEVEL LOCKS ONLY — A SERIES LABEL IS CONTEXT, NOT A SERIES LOCK.
          </span>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">STAFF</span>
            <select
              value={staffFilter}
              onChange={(e) => { setStaffFilter(e.target.value); setSelected(new Set()) }}
              aria-label="Filter locks by staff"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="ALL">ALL STAFF</option>
              {(data?.staff ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">STATUS</span>
            <select
              value={statusFilter}
              onChange={(e) => { setStatusFilter(normaliseLockedStatus(e.target.value)); setSelected(new Set()) }}
              aria-label="Filter locks by status"
              className={`bg-black border text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white ${
                statusFilter === 'ALL' ? 'border-grey-mid' : 'border-accent'
              }`}
            >
              {LOCKED_STATUSES.map((s) => (
                <option key={s} value={s}>{s === 'ALL' ? 'ALL STATUSES' : s}</option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">SERIES</span>
            <select
              value={seriesMode}
              onChange={(e) => { setSeriesMode(normaliseLockSeriesMode(e.target.value)); setSelected(new Set()) }}
              aria-label="Filter locks by series"
              className={`bg-black border text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white ${
                seriesMode === 'ALL' ? 'border-grey-mid' : 'border-accent'
              }`}
            >
              {SERIES_MODES.map((mode) => (
                <option key={mode.key} value={mode.key}>{mode.label}</option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">RANGE</span>
            <select
              value={rangeKey}
              onChange={(e) => { setRangeKey(e.target.value as RangeKey); setSelected(new Set()) }}
              aria-label="Filter locks by date range"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              {RANGES.map((range) => (
                <option key={range.key} value={range.key}>{range.label}</option>
              ))}
            </select>
          </label>

          <button
            type="button"
            onClick={resetFilters}
            className="h-8 px-3 border border-grey-mid text-grey-light font-mono text-2xs uppercase hover:border-white hover:text-white"
          >
            RESET
          </button>
        </div>

        {data && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            WINDOW {formatDateDMY(data.from)} → {formatDateDMY(data.to)} · VENUE-LOCAL TODAY {formatDateDMY(data.today)}
            {' · '}{data.counts.people} PERSON{data.counts.people === 1 ? '' : 'S'}
            {' · '}{data.counts.series} SERIES DAY{data.counts.series === 1 ? '' : 'S'}
            {' · '}{data.counts.standalone} STANDALONE
          </p>
        )}

        {error && (
          <p className="border border-danger/50 bg-danger/10 px-3 py-2 font-mono text-xs text-danger">{error}</p>
        )}
        {notice && (
          <p className="border border-success/50 bg-success/10 px-3 py-2 font-mono text-xs text-success">{notice}</p>
        )}
        {refreshing && !loading && (
          <p className="font-mono text-2xs uppercase text-grey-light loading-cursor">REFRESHING…</p>
        )}

        {loading ? (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
        ) : tab === 'LOCKED' ? (
          <div className="space-y-3">
            {canEdit && rows.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-b border-grey-mid pb-2">
                <button
                  type="button"
                  onClick={() => setSelected(new Set(rows.map((row) => row.id)))}
                  className="h-8 px-2 border border-grey-mid text-grey-light font-mono text-2xs uppercase hover:border-white hover:text-white"
                >
                  SELECT ALL
                </button>
                <button
                  type="button"
                  onClick={() => setSelected(new Set())}
                  className="h-8 px-2 border border-grey-mid text-grey-light font-mono text-2xs uppercase hover:border-white hover:text-white"
                >
                  CLEAR
                </button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || selected.size === 0}
                  onClick={() => void unlock([...selected])}
                >
                  UNLOCK SELECTED ({selected.size})
                </Button>
              </div>
            )}

            {groups.length === 0 ? (
              <p className="font-mono text-xs uppercase text-grey-light">NO LOCKED DAYS IN THIS RANGE.</p>
            ) : groups.map((person) => (
              <div key={person.staffId} className="border border-grey-mid">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-grey-dark/30 px-3 py-1.5 border-b border-grey-mid">
                  <span className="font-mono text-xs uppercase text-white">{person.staffName}</span>
                  <span className="font-mono text-2xs uppercase text-warning">
                    {person.rows.length} LOCKED
                    {person.series.length > 0 ? ` · ${person.series.length} SERIES` : ''}
                    {person.standalone.length > 0 ? ` · ${person.standalone.length} STANDALONE` : ''}
                  </span>
                </div>
                <div className="divide-y divide-grey-mid">
                  {person.rows.map((row) => {
                    const key = lockEventKey(row.staffId, row.date)
                    const history = describeLockHistory(summaries.get(key))
                    return (
                      <div key={row.id} className="px-3 py-2 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex min-w-0 flex-wrap items-center gap-2">
                            {canEdit && (
                              <input
                                type="checkbox"
                                checked={selected.has(row.id)}
                                onChange={() => toggleRow(row.id)}
                                aria-label={`Select locked day ${row.date}`}
                                className="accent-white"
                              />
                            )}
                            <span className="font-mono text-xs uppercase text-white">{formatDateDayDMY(row.date)}</span>
                            <span className={`font-mono text-2xs uppercase border px-1 ${statusMeta(row.status).badge}`}>
                              {statusMeta(row.status).label}
                            </span>
                            {row.seriesId && (
                              <span
                                title={row.seriesStartDate
                                  ? `SERIES ${formatDateDMY(row.seriesStartDate)} → ${row.seriesEndDate ? formatDateDMY(row.seriesEndDate) : 'NO END'} — THIS IS CONTEXT, NOT A SERIES LOCK`
                                  : 'SERIES DAY — CONTEXT ONLY'}
                                className="font-mono text-2xs uppercase border border-grey-mid px-1 text-grey-light"
                              >
                                SERIES DAY
                              </span>
                            )}
                            {row.timeOff && <span className="font-mono text-2xs uppercase text-warning">TIME OFF</span>}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            {history ? (
                              <span className="font-mono text-2xs uppercase text-grey-light">{history}</span>
                            ) : (
                              <span className="font-mono text-2xs uppercase text-grey-light">
                                {describeLockedSince(row.lockedAt)}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="flex-1 min-w-0">
                            <AvailabilityBar
                              windows={row.windows}
                              isAllDay={row.isAllDay}
                              type={row.type}
                              labelled
                              showType
                            />
                          </div>
                          <span className="font-mono text-2xs uppercase text-grey-light">
                            {describeWindows(row.windows, row.isAllDay, row.type)}
                          </span>
                        </div>
                        <p className="font-mono text-2xs uppercase text-grey-light">
                          LOCKED BY {row.lockedByName?.toUpperCase() ?? 'REMOVED STAFF'}
                          {row.lockedAt ? ` · ${when(row.lockedAt)}` : ''}
                          {row.lockedReason ? ` · REASON: ${row.lockedReason}` : ''}
                        </p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => { onClose(); onOpenDay(row) }}
                            className="h-8 px-3 border border-accent text-accent font-mono text-2xs uppercase hover:bg-accent hover:text-black transition-colors"
                          >
                            OPEN
                          </button>
                          {canEdit && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void unlock([row.id])}
                              className="h-8 px-3 border border-success text-success font-mono text-2xs uppercase hover:bg-success hover:text-black transition-colors disabled:opacity-40"
                            >
                              UNLOCK
                            </button>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-2">
            {events.length === 0 ? (
              <p className="font-mono text-xs uppercase text-grey-light">
                NO LOCK/UNLOCK EVENTS IN THIS RANGE. LOCKS MADE BEFORE THE LOCK HISTORY SHIPPED SHOW AS
                LOCKED SINCE IN THE LOCKED TAB.
              </p>
            ) : (
              events.map((event) => (
                <div key={event.id} className="border border-grey-mid px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs uppercase text-white">{event.staffName ?? 'STAFF'}</span>
                      <span className="font-mono text-2xs uppercase text-grey-light">{formatDateDayDMY(event.date)}</span>
                      <span className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
                        event.action === 'LOCK'
                          ? 'border-warning text-warning'
                          : 'border-success text-success'
                      }`}>
                        {event.action}
                      </span>
                    </div>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {event.action === 'LOCK' ? 'LOCKED' : 'UNLOCKED'} BY {event.actorName?.toUpperCase() ?? 'REMOVED STAFF'}
                      {' · '}{when(event.createdAt)}
                    </span>
                  </div>
                  {event.reason && (
                    <p className="font-mono text-2xs uppercase text-grey-light border-l border-grey-mid pl-2 mt-1">
                      REASON: {event.reason}
                    </p>
                  )}
                </div>
              ))
            )}
          </div>
        )}

        {data?.truncated && (
          <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
            THIS RANGE HOLDS MORE LOCKED DAYS OR EVENTS THAN ONE VIEW — NARROW THE RANGE TO SEE THE REST.
          </p>
        )}

        <p className="font-mono text-2xs uppercase text-grey-light">
          UNLOCKING ONLY CLEARS THE DAY LOCK — THE DAY KEEPS ITS AVAILABILITY. EVERY LOCK AND UNLOCK IS
          RECORDED WITH WHO DID IT AND WHY; A DAY LOCKED BEFORE THIS HISTORY EXISTED SHOWS LOCKED SINCE.
        </p>
      </div>
    </Modal>
  )
}
