'use client'

// TIME OFF TO PROCESS (#270) — the approved time off still awaiting pay or an
// external entry. Approved time off is also the record that the person must be
// paid holiday pay, so the per-day processed marker gets one worklist: person,
// day, leave windows, state, who processed it, when and their note. Actions are
// per-row MARK PROCESSED / UNDO and OPEN (hands the day to the day editor).
// This is a checklist, not payroll: no amounts, no pay codes, no external sync.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { describeWindows, type AvailabilityEntry } from '@/lib/availability'
import { LEAVE_NOTE_MAX_LENGTH, type LeaveProcessedFilter } from '@/lib/availability-leave'
import { formatDateDayDMY, formatDateDMY, localDayKey, shiftDay } from '@/lib/date-nav'

const RANGES = [
  { key: 'PAST_30', label: 'LAST 30 DAYS', from: -29, to: 0 },
  { key: 'PAST_90', label: 'LAST 90 DAYS', from: -89, to: 0 },
  { key: 'NEXT_90', label: 'TODAY → +90 DAYS', from: 0, to: 90 },
  { key: 'SPAN_180', label: 'LAST 90 → NEXT 90', from: -89, to: 90 },
] as const
type RangeKey = (typeof RANGES)[number]['key']
/** The route's own default window — no device clock involved. */
const DEFAULT_RANGE: RangeKey = 'SPAN_180'

export interface LeaveProcessedRow extends AvailabilityEntry {
  staffName: string
  /** The manager who stamped the marker, when known. */
  processedByName: string | null
}

interface LeaveData {
  venueId: string
  /** Venue-local today from the server — never the device's day. */
  today: string
  timezone: string
  from: string
  to: string
  staff: { id: string; name: string }[]
  rows: LeaveProcessedRow[]
  counts: { total: number; toProcess: number; processed: number }
  truncated: boolean
}

function processedOn(iso: string | null): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return formatDateDMY(localDayKey(d))
}

export function TimeOffToProcessModal({
  isOpen,
  onClose,
  venueId,
  canEdit = true,
  onOpenDay,
  onChanged,
}: {
  isOpen: boolean
  onClose: () => void
  venueId: string
  /** `team.availability.edit` — gates MARK PROCESSED / UNDO. */
  canEdit?: boolean
  /** Open the day editor for a row (the parent switches modals). The whole row
   *  is passed so the editor is prefilled even when the day sits outside the
   *  grid's visible range. */
  onOpenDay?: (row: LeaveProcessedRow) => void
  /** A marker changed — refresh the parent's toolbar count / grid. */
  onChanged?: () => void
}) {
  const [data, setData] = useState<LeaveData | null>(null)
  const [loading, setLoading] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [staffFilter, setStaffFilter] = useState<string>('ALL')
  const [processedFilter, setProcessedFilter] = useState<LeaveProcessedFilter>('TO_PROCESS')
  const [rangeKey, setRangeKey] = useState<RangeKey>(DEFAULT_RANGE)
  /** Venue-local today from the server, needed before a non-default range. */
  const [today, setToday] = useState<string | null>(null)
  const [markingId, setMarkingId] = useState<string | null>(null)
  const [note, setNote] = useState('')
  const [undoId, setUndoId] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const loadedRef = useRef(false)

  useEffect(() => {
    if (isOpen) {
      setStaffFilter('ALL')
      setProcessedFilter('TO_PROCESS')
      setRangeKey(DEFAULT_RANGE)
      setMarkingId(null)
      setNote('')
      setUndoId(null)
    }
  }, [isOpen])

  const query = useMemo(() => {
    const range = RANGES.find((r) => r.key === rangeKey) ?? RANGES[3]
    const params = new URLSearchParams({ venueId, processed: processedFilter })
    if (staffFilter !== 'ALL') params.set('staffId', staffFilter)
    if (rangeKey !== DEFAULT_RANGE) {
      // A non-default window needs the server's today; wait rather than
      // computing it from the device clock.
      if (!today) return null
      params.set('from', shiftDay(today, range.from))
      params.set('to', shiftDay(today, range.to))
    }
    return `/api/admin/availability/time-off?${params.toString()}`
  }, [venueId, processedFilter, staffFilter, rangeKey, today])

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
          setError((body.error ?? 'COULD NOT LOAD TIME OFF TO PROCESS').toUpperCase())
          setData(null)
          loadedRef.current = false
          return
        }
        setData(body as LeaveData)
        if (body.today) setToday(body.today)
        loadedRef.current = true
      })
      .catch(() => {
        if (cancelled) return
        setError('COULD NOT LOAD TIME OFF TO PROCESS')
        loadedRef.current = false
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
        setRefreshing(false)
      })
    return () => { cancelled = true }
  }, [isOpen, query])

  async function setProcessed(row: LeaveProcessedRow, processed: boolean, noteText: string | null) {
    if (!row.id) return
    setBusyId(row.id)
    setError('')
    const r = await fetch(`/api/admin/availability/${row.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ leaveProcessed: processed, leaveProcessedNote: processed ? noteText : null }),
    })
    setBusyId(null)
    if (!r.ok) {
      const body = await r.json().catch(() => ({}))
      setError((body.error ?? 'COULD NOT UPDATE THE LEAVE MARKER').toUpperCase())
      return
    }
    setMarkingId(null)
    setNote('')
    setUndoId(null)
    onChanged?.()
    // Re-run the same query so the row moves between TO PROCESS and PROCESSED.
    if (query) {
      const res = await fetch(query)
      if (res.ok) setData(await res.json() as LeaveData)
    }
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="TIME OFF TO PROCESS" size="xl">
      <div className="space-y-4">
        <p className="font-mono text-2xs uppercase text-grey-light">
          APPROVED TIME OFF IS ALSO THE RECORD THAT THE PERSON MUST BE PAID — OR LOGGED IN AN EXTERNAL SYSTEM. MARK EACH
          DAY PROCESSED ONCE THAT HAS HAPPENED. THIS IS A CHECKLIST, NOT PAYROLL.
        </p>

        <div className="flex flex-wrap items-end gap-2">
          <label className="flex flex-col gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">STAFF</span>
            <select
              value={staffFilter}
              onChange={(e) => setStaffFilter(e.target.value)}
              aria-label="Filter time off by staff"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="ALL">ALL STAFF</option>
              {(data?.staff ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.name}</option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">STATE</span>
            <select
              value={processedFilter}
              onChange={(e) => setProcessedFilter(e.target.value as LeaveProcessedFilter)}
              aria-label="Filter time off by processed state"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white"
            >
              <option value="TO_PROCESS">TO PROCESS</option>
              <option value="PROCESSED">SHOW PROCESSED</option>
              <option value="ALL">ALL</option>
            </select>
          </label>

          <label className="flex flex-col gap-1">
            <span className="font-mono text-2xs uppercase text-grey-light">RANGE</span>
            <select
              value={rangeKey}
              disabled={!today}
              title={today ? 'CHANGE THE WINDOW' : 'LOADING THE VENUE DATE'}
              onChange={(e) => setRangeKey(e.target.value as RangeKey)}
              aria-label="Filter time off by date range"
              className="bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white disabled:opacity-40"
            >
              {RANGES.map((r) => (
                <option key={r.key} value={r.key}>{r.label}</option>
              ))}
            </select>
          </label>
        </div>

        {data && (
          <p className="font-mono text-2xs uppercase text-grey-light">
            {data.counts.toProcess} TO PROCESS · {data.counts.processed} PROCESSED
            {` · WINDOW ${formatDateDMY(data.from)} → ${formatDateDMY(data.to)}`}
          </p>
        )}

        {error && (
          <p className="border border-danger/50 bg-danger/10 px-3 py-2 font-mono text-xs text-danger">{error}</p>
        )}

        {refreshing && !loading && (
          <p className="font-mono text-2xs uppercase text-grey-light loading-cursor">REFRESHING…</p>
        )}

        {loading ? (
          <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
        ) : (data?.rows ?? []).length === 0 ? (
          <p className="font-mono text-xs uppercase text-grey-light">
            {processedFilter === 'PROCESSED' ? 'NOTHING PROCESSED IN THIS WINDOW.' : 'NOTHING WAITING — EVERY APPROVED DAY IN THIS WINDOW IS PROCESSED.'}
          </p>
        ) : (
          <div className="space-y-2">
            {(data?.rows ?? []).map((row) => {
              const processed = !!row.leaveProcessedAt
              const marking = markingId === row.id
              const confirmingUndo = undoId === row.id
              return (
                <div key={row.id ?? `${row.staffId}:${row.date}`} className="border border-grey-mid p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs uppercase text-white">{row.staffName}</span>
                      <span className="font-mono text-2xs uppercase text-grey-light">{formatDateDayDMY(row.date)}</span>
                      <span className={`font-mono text-2xs uppercase px-1.5 py-0.5 border ${
                        processed ? 'border-success text-success' : 'border-warning text-warning'
                      }`}>
                        {processed ? 'PROCESSED' : 'TO PROCESS'}
                      </span>
                      {row.seriesId && (
                        <span className="font-mono text-2xs uppercase px-1.5 py-0.5 border border-accent text-accent">WEEKLY SERIES</span>
                      )}
                    </div>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {describeWindows(row.windows, row.isAllDay, row.type)}
                    </span>
                  </div>

                  <p className="font-mono text-2xs uppercase text-grey-light">
                    {processed
                      ? `PROCESSED ${processedOn(row.leaveProcessedAt)}${
                        row.processedByName ? ` BY ${row.processedByName}` : ''
                      }${row.leaveProcessedNote ? ` — ${row.leaveProcessedNote}` : ''}`
                      : 'PAID OR LOGGED EXTERNALLY: NOT YET RECORDED.'}
                  </p>

                  <div className="flex flex-wrap items-center gap-2">
                    {canEdit && !processed && (
                      <button
                        type="button"
                        disabled={busyId === row.id}
                        onClick={() => {
                          setUndoId(null)
                          setError('')
                          setNote('')
                          setMarkingId(marking ? null : row.id ?? null)
                        }}
                        className="h-9 px-3 border border-success text-success font-mono text-xs uppercase hover:bg-success hover:text-black transition-colors disabled:opacity-40"
                      >
                        MARK PROCESSED
                      </button>
                    )}
                    {canEdit && processed && !confirmingUndo && (
                      <button
                        type="button"
                        disabled={busyId === row.id}
                        onClick={() => { setMarkingId(null); setNote(''); setError(''); setUndoId(row.id ?? null) }}
                        className="h-9 px-3 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-white hover:text-white transition-colors disabled:opacity-40"
                      >
                        UNDO
                      </button>
                    )}
                    {canEdit && processed && confirmingUndo && (
                      <>
                        <span className="font-mono text-2xs uppercase text-warning">PUT THIS DAY BACK ON THE LIST?</span>
                        <button
                          type="button"
                          disabled={busyId === row.id}
                          onClick={() => void setProcessed(row, false, null)}
                          className="h-9 px-3 border border-danger text-danger font-mono text-xs uppercase hover:bg-danger hover:text-black transition-colors disabled:opacity-40"
                        >
                          CONFIRM UNDO
                        </button>
                        <button
                          type="button"
                          onClick={() => setUndoId(null)}
                          className="h-9 px-3 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-white hover:text-white transition-colors"
                        >
                          KEEP PROCESSED
                        </button>
                      </>
                    )}
                    {onOpenDay && (
                      <button
                        type="button"
                        onClick={() => onOpenDay(row)}
                        className="h-9 px-3 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-white hover:text-white transition-colors"
                      >
                        OPEN
                      </button>
                    )}
                  </div>

                  {canEdit && marking && (
                    <div className="flex flex-wrap items-center gap-2 border-t border-grey-mid pt-2">
                      <input
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        maxLength={LEAVE_NOTE_MAX_LENGTH}
                        placeholder="PAY / EXTERNAL NOTE (OPTIONAL)"
                        aria-label="Pay or external entry note"
                        className="field flex-1"
                      />
                      <button
                        type="button"
                        disabled={busyId === row.id}
                        onClick={() => void setProcessed(row, true, note.trim() || null)}
                        className="h-9 px-3 border border-success text-success font-mono text-xs uppercase hover:bg-success hover:text-black transition-colors disabled:opacity-40"
                      >
                        {busyId === row.id ? 'SAVING_' : 'CONFIRM'}
                      </button>
                      <button
                        type="button"
                        onClick={() => { setMarkingId(null); setNote('') }}
                        className="h-9 px-3 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-white hover:text-white transition-colors"
                      >
                        CANCEL
                      </button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}

        {data?.truncated && (
          <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
            THIS WINDOW HOLDS MORE TIME OFF THAN ONE VIEW — NARROW THE RANGE OR PICK A PERSON.
          </p>
        )}

        <p className="font-mono text-2xs uppercase text-grey-light">
          CHANGING THE DAY&apos;S LEAVE (OR REMOVING THE TIME OFF) CLEARS THE MARKER AND PUTS THE DAY BACK ON THE LIST.
          EVERY MARK AND UNDO IS KEPT AS A SYSTEM COMMENT ON THE DAY.
        </p>
      </div>
    </Modal>
  )
}
