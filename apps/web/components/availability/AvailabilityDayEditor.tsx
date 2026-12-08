'use client'

// The shared day editor for availability — used by the worker calendar and the
// admin availability page (with `canOverride`). Handles the 15-minute window
// list, the auto-complement, time-off requests, weekly series and the
// JUST THIS / FROM / ALL scope choice for series days.

import { useRef, useState } from 'react'
import { Select } from '@/components/ui/Select'
import { AvailabilityBar } from '@/components/availability/AvailabilityBar'
import {
  AvailabilityCommentThread,
  type AvailabilityCommentItem,
} from '@/components/availability/AvailabilityCommentThread'
import { formatDateDMY, formatDateLong, localDayKey, shiftDay } from '@/lib/date-nav'
import { expectedSeriesDayCount } from '@/lib/availability-series'
import {
  addWindow,
  addWorkingWindow,
  ALL_AVAILABILITY_SCOPES,
  applyTimeOffToDraft,
  describeSeriesEnd,
  freeTimeCoversDay,
  minutesOfTime,
  presetIsApplied,
  quarterHourEndOptions,
  quarterHourOptions,
  removeWindow,
  seriesEndDateKey,
  spliceWindow,
  statusMeta,
  togglePresetWindow,
  weeksForSeries,
  windowsAreNormalised,
  windowsArePartition,
  type AvailabilityEntry,
  type AvailabilityPreset,
  type AvailabilityPresetSection,
  type AvailabilityScope,
  type AvailabilitySeries,
  type AvailabilityType,
  type AvailabilityWindow,
  type Repeat,
} from '@/lib/availability'

export interface EditorDraft {
  isAllDay: boolean
  type: AvailabilityType
  windows: AvailabilityWindow[]
  timeOff: boolean
  notes: string | null
}

export interface EditorSaveOptions {
  repeat: Repeat | null
  scope: AvailabilityScope | null
  reason: string | null
}

/** A high-contrast themed checkbox — the dark-mode `accent-white` input the
 *  old editor used was easy to miss when ticked. */
export function ToggleCheck({
  checked,
  onChange,
  label,
  hint,
}: {
  checked: boolean
  onChange: (value: boolean) => void
  label: string
  hint?: string
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className="flex items-start gap-2 w-full text-left"
    >
      <span
        className={`mt-0.5 w-4 h-4 shrink-0 border flex items-center justify-center transition-colors ${
          checked ? 'border-white bg-white' : 'border-grey-light bg-transparent'
        }`}
      >
        {checked && <span className="w-2 h-2 bg-black" />}
      </span>
      <span className="min-w-0">
        <span className="font-mono text-xs uppercase text-grey-light">{label}</span>
        {hint && <span className="block font-mono text-2xs uppercase text-grey-mid mt-0.5">{hint}</span>}
      </span>
    </button>
  )
}

const startOptions = quarterHourOptions().map((t) => ({ value: t, label: t }))
const endOptions = quarterHourEndOptions().map((t) => ({ value: t, label: t }))

export function AvailabilityDayEditor({
  dateKey,
  entry,
  series,
  presetSections,
  canOverride = false,
  initialScope = 'THIS',
  allowedScopes = ALL_AVAILABILITY_SCOPES,
  allowSeriesEnd = true,
  busy = false,
  error,
  onSave,
  onToggleLock,
  onSetLeaveProcessed,
  onClose,
  canDeleteSeries = false,
  onRequestDeleteSeries,
  canRequestRemoval = false,
  onRequestSeriesRemoval,
  pendingRequest = false,
  staffId = null,
  venueId = null,
  onCommentsMutated,
}: {
  dateKey: string
  entry: AvailabilityEntry | null
  series: AvailabilitySeries | null
  /** Presets grouped by section, already filtered to this caller's audience. */
  presetSections: AvailabilityPresetSection[]
  canOverride?: boolean
  initialScope?: AvailabilityScope
  /** Which scope buttons this caller may use (workers: THIS/FROM only). */
  allowedScopes?: AvailabilityScope[]
  /** Workers get FROM only — they may not change the series end in this flow. */
  allowSeriesEnd?: boolean
  busy?: boolean
  error?: string | null
  onSave: (draft: EditorDraft, options: EditorSaveOptions) => void
  /** Admin only: the person whose day this is (comment thread). */
  staffId?: string | null
  /** Admin only: the page's effective venue (works before the cookie exists). */
  venueId?: string | null
  /** Refresh the parent availability payload after a comment add/delete. */
  onCommentsMutated?: () => void
  /** Admin only: set/clear the day-level lock (optional reason). */
  onToggleLock?: (locked: boolean, reason: string | null) => void
  /** Admin only: mark / undo the approved leave's paid-or-external marker (#270). */
  onSetLeaveProcessed?: (processed: boolean, note: string | null) => void
  /** Admin / availability editor: open the delete-series warning (scope is chosen there). */
  canDeleteSeries?: boolean
  onRequestDeleteSeries?: () => void
  /** Worker: open the series-removal request confirmation. */
  canRequestRemoval?: boolean
  onRequestSeriesRemoval?: () => void
  /** A pending request already targets this day — saving replaces it. */
  pendingRequest?: boolean
  onClose: () => void
}) {
  const [isAllDay, setIsAllDay] = useState(entry ? entry.isAllDay : true)
  const [type, setType] = useState<AvailabilityType>(
    entry && entry.type === 'UNAVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE',
  )
  const [windows, setWindows] = useState<AvailabilityWindow[]>(entry && !entry.isAllDay ? entry.windows : [])
  const [timeOff, setTimeOff] = useState(entry?.timeOff ?? false)
  const [note, setNote] = useState(entry?.notes ?? '')
  const [workerComment, setWorkerComment] = useState<AvailabilityCommentItem | null>(null)
  const hadCommentRef = useRef(false)
  const [repeatOn, setRepeatOn] = useState(false)
  const [noEnd, setNoEnd] = useState(() => (series ? !series.endDate : false))
  const [weeks, setWeeks] = useState(() =>
    series && series.endDate ? weeksForSeries(series.startDate, series.endDate) : 2,
  )
  const [changeSeriesEnd, setChangeSeriesEnd] = useState(false)
  const [scope, setScope] = useState<AvailabilityScope>(() => {
    const allowed = allowedScopes.length > 0 ? allowedScopes : ALL_AVAILABILITY_SCOPES
    if (allowed.includes(initialScope)) return initialScope
    return allowed.includes('FROM') ? 'FROM' : (allowed[0] ?? 'THIS')
  })
  const [lockReason, setLockReason] = useState('')
  const [leaveNote, setLeaveNote] = useState('')
  // Sections stay open by default; a long list can be collapsed per section so
  // the phone stays compact.
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({})

  // A split created by + ADD WINDOW is intentionally not normalised; editing it
  // must use addWindow so the edit can open a real gap instead of merging back.
  const partition = windowsArePartition(windows) && windowsAreNormalised(windows)
  const managerLocked = !!entry?.lockedAt
  const adminReadOnly = managerLocked && canOverride
  const locked = !!entry && entry.status === 'APPROVED' && !canOverride
    && (entry.timeOff || entry.type === 'UNAVAILABLE')
  const status = entry ? statusMeta(entry.status) : null

  function applyWindows(next: AvailabilityWindow[]) {
    setWindows(next)
  }

  function addPreset(preset: AvailabilityPreset) {
    setWindows((prev) => togglePresetWindow(prev, preset))
  }

  function toggleSection(id: string) {
    setCollapsedSections((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  function setWindowAt(index: number, next: AvailabilityWindow) {
    if (minutesOfTime(next.endTime) <= minutesOfTime(next.startTime)) return
    setWindows((prev) =>
      windowsArePartition(prev) && windowsAreNormalised(prev)
        // A partition edits by moving the boundary: the neighbouring window's
        // edge follows, so the day never splits into an extra block.
        ? spliceWindow(prev, index, next)
        : addWindow(removeWindow(prev, index), next),
    )
  }

  function toggleWindowType(index: number) {
    const w = windows[index]
    if (!w) return
    setWindowAt(index, { ...w, type: w.type === 'AVAILABLE' ? 'UNAVAILABLE' : 'AVAILABLE' })
  }

  /**
   * The TIME OFF toggle. Ticking it on a fully free day flips the day to
   * all-day UNAVAILABLE — the blocked windows are the leave, so leave cannot
   * exist without blocking time (#266). A partially blocked day is untouched,
   * and unticking never changes the windows. A loaded row is never rewritten:
   * only this false→true transition may change the draft.
   */
  function toggleTimeOff(value: boolean) {
    const draft = applyTimeOffToDraft({ isAllDay, type, windows, timeOff: value })
    setIsAllDay(draft.isAllDay)
    setType(draft.type)
    setWindows(draft.windows)
    setTimeOff(draft.timeOff)
  }

  function currentRepeat(): Repeat | null {
    if (series) {
      if (!changeSeriesEnd) return null
      if (noEnd) return { noEnd: true }
      return { weeks }
    }
    if (!repeatOn) return null
    return noEnd ? { noEnd: true } : { weeks }
  }

  function save() {
    const draft: EditorDraft = {
      isAllDay,
      type,
      windows: isAllDay ? [] : windows,
      timeOff,
      notes: note.trim() || null,
    }
    // Only a worker's own comment may become the request reason — a newer
    // manager comment must not suppress an older worker comment.
    const workerReason = workerComment?.body.trim() ?? ''
    onSave(draft, {
      // A worker still repeats a brand-new non-series day as usual; on an
      // existing series `repeat` only carries a deliberate series-end change
      // (hidden for workers in this flow).
      repeat: currentRepeat(),
      scope: series ? scope : null,
      reason: workerReason || null,
    })
  }

  function toggleLock() {
    if (!onToggleLock) return
    if (managerLocked) {
      onToggleLock(false, null)
    } else {
      onToggleLock(true, lockReason.trim() || null)
    }
  }

  return (
    <div className="space-y-4">
      <div className="font-mono text-xs uppercase text-white tracking-wider">{formatDateLong(dateKey)}</div>

      {/* Status banners */}
      {entry && status && (
        <div className="flex flex-wrap items-center gap-2">
          <span className={`font-mono text-2xs uppercase px-1.5 py-0.5 border ${status.badge}`}>{status.label}</span>
          {entry.timeOff && (
            <span className="font-mono text-2xs uppercase px-1.5 py-0.5 border border-warning text-warning">TIME OFF REQUEST</span>
          )}
          {series && (
            <span className="font-mono text-2xs uppercase px-1.5 py-0.5 border border-accent text-accent">WEEKLY SERIES</span>
          )}
          {!entry.isAllDay && (
            <span className="font-mono text-2xs uppercase text-grey-light">{entry.windows.length} WINDOWS</span>
          )}
        </div>
      )}
      {managerLocked && (
        <p className="font-mono text-2xs uppercase text-warning border border-warning/60 bg-warning/10 px-2 py-1.5">
          {canOverride
            ? '🔒 LOCKED — UNLOCK TO EDIT. THE NOTE IS STILL EDITABLE.'
            : '🔒 LOCKED BY A MANAGER — YOUR CHANGES WILL BE SENT AS A REQUEST.'}
          {entry?.lockedReason ? ` REASON: ${entry.lockedReason}` : ''}
        </p>
      )}
      {locked && !managerLocked && (
        <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
          CONFIRMED BY A MANAGER — CHANGES HERE ARE SENT AS AN EDIT REQUEST
        </p>
      )}
      {pendingRequest && !canOverride && (
        <p className="font-mono text-2xs uppercase text-accent border border-accent/50 bg-accent/10 px-2 py-1.5">
          YOU HAVE A PENDING REQUEST FOR THIS DAY — SAVING REPLACES IT.
        </p>
      )}

      {/* Approved leave: paid / external-entry marker (#270). Admin only — a
          worker never sees the office's pay checklist. */}
      {canOverride && entry && entry.status === 'APPROVED' && entry.timeOff && (
        <div className="border border-grey-mid p-3 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono text-2xs uppercase tracking-wider text-grey-light">PAY / EXTERNAL ENTRY</span>
            <span className={`font-mono text-2xs uppercase px-1.5 py-0.5 border ${
              entry.leaveProcessedAt ? 'border-success text-success' : 'border-warning text-warning'
            }`}>
              {entry.leaveProcessedAt ? 'PROCESSED' : 'TO PROCESS'}
            </span>
          </div>
          {entry.leaveProcessedAt ? (
            <p className="font-mono text-2xs uppercase text-grey-light">
              PROCESSED {formatDateDMY(localDayKey(new Date(entry.leaveProcessedAt)))}
              {entry.leaveProcessedNote ? ` — ${entry.leaveProcessedNote}` : ''}
            </p>
          ) : (
            <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
              THIS APPROVED TIME OFF HAS NOT BEEN PAID OR LOGGED IN AN EXTERNAL SYSTEM YET.
            </p>
          )}
          {onSetLeaveProcessed && (
            entry.leaveProcessedAt ? (
              <button
                type="button"
                onClick={() => onSetLeaveProcessed(false, null)}
                disabled={busy}
                className="h-9 px-3 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-white hover:text-white transition-colors disabled:opacity-40"
              >
                UNDO
              </button>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={leaveNote}
                  onChange={(e) => setLeaveNote(e.target.value)}
                  placeholder="PAY / EXTERNAL NOTE (OPTIONAL)"
                  aria-label="Pay or external entry note"
                  className="field flex-1"
                />
                <button
                  type="button"
                  onClick={() => onSetLeaveProcessed(true, leaveNote.trim() || null)}
                  disabled={busy}
                  className="h-9 px-3 border border-success text-success font-mono text-xs uppercase hover:bg-success hover:text-black transition-colors disabled:opacity-40"
                >
                  MARK PROCESSED
                </button>
              </div>
            )
          )}
        </div>
      )}

      <fieldset disabled={adminReadOnly} className="m-0 min-w-0 space-y-4 border-0 p-0">
      {/* All-day */}
      <div className={`border border-grey-mid p-3 space-y-3 ${adminReadOnly ? 'opacity-60' : ''}`}>
        <ToggleCheck
          checked={isAllDay}
          onChange={(v) => setIsAllDay(v)}
          label="ALL DAY"
          hint={isAllDay ? 'THE WHOLE DAY TAKES THE STATE BELOW' : 'SET 15-MINUTE WINDOWS BELOW'}
        />

        {isAllDay && (
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setType('AVAILABLE')}
              className={`h-11 border font-mono text-xs uppercase tracking-wider transition-colors ${
                type === 'AVAILABLE' ? 'bg-success text-black border-success' : 'border-grey-mid text-grey-light hover:border-success hover:text-success'
              }`}
            >
              AVAILABLE
            </button>
            <button
              type="button"
              onClick={() => setType('UNAVAILABLE')}
              className={`h-11 border font-mono text-xs uppercase tracking-wider transition-colors ${
                type === 'UNAVAILABLE' ? 'bg-danger text-black border-danger' : 'border-grey-mid text-grey-light hover:border-danger hover:text-danger'
              }`}
            >
              UNAVAILABLE
            </button>
          </div>
        )}
      </div>

      {/* Windows */}
      {!isAllDay && (
        <div className="border border-grey-mid p-3 space-y-3">
          {presetSections.length === 0 && <div className="label">QUICK PICK</div>}
          {presetSections.map((section) => {
            const collapsed = !!collapsedSections[section.id]
            return (
              <div key={section.id} className="space-y-2">
                <button
                  type="button"
                  onClick={() => toggleSection(section.id)}
                  aria-expanded={!collapsed}
                  className="flex w-full items-center justify-between gap-2 text-left"
                >
                  <span className="label">{section.name}</span>
                  <span className="font-mono text-2xs uppercase text-grey-mid">
                    {collapsed ? `${section.presets.length} PICKS ▸` : '▾'}
                  </span>
                </button>
                {!collapsed && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {section.presets.map((p) => {
                      const applied = presetIsApplied(windows, p)
                      return (
                        <button
                          key={`${section.id}:${p.key}`}
                          type="button"
                          aria-pressed={applied}
                          onClick={() => addPreset(p)}
                          className={`h-10 border font-mono text-2xs uppercase transition-colors ${
                            applied
                              ? 'border-success bg-success text-black'
                              : 'border-grey-mid text-grey-light hover:border-success hover:text-success'
                          }`}
                        >
                          {p.label}
                          <span className={`block font-mono text-2xs ${applied ? 'text-black/70' : 'text-grey-mid'}`}>
                            {p.startTime}–{p.endTime}
                          </span>
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
          {presetSections.length > 0 && (
            <p className="font-mono text-2xs uppercase text-grey-mid">
              TAP A SELECTED PICK AGAIN TO REMOVE IT. PICKS STACK INTO ONE AVAILABLE WINDOW.
            </p>
          )}

          <AvailabilityBar windows={windows} isAllDay={false} type="AVAILABLE" labelled showType />

          <div className="space-y-2">
            {windows.length === 0 && (
              <p className="font-mono text-2xs uppercase text-grey-light">TAP A QUICK PICK OR ADD A WINDOW.</p>
            )}
            {windows.map((w, i) => (
              <div key={`${w.startTime}-${w.endTime}-${i}`} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => toggleWindowType(i)}
                  className={`w-20 h-9 shrink-0 border font-mono text-2xs uppercase transition-colors ${
                    w.type === 'AVAILABLE' ? 'border-success text-success' : 'border-danger text-danger'
                  }`}
                >
                  {w.type === 'AVAILABLE' ? 'AVAIL' : 'UNAVAIL'}
                </button>
                <div className="flex-1"><Select value={w.startTime} onChange={(e) => setWindowAt(i, { ...w, startTime: e.target.value })} options={startOptions} /></div>
                <span className="font-mono text-xs text-grey-light">–</span>
                <div className="flex-1"><Select value={w.endTime} onChange={(e) => setWindowAt(i, { ...w, endTime: e.target.value })} options={endOptions} /></div>
                {!partition && (
                  <button
                    type="button"
                    onClick={() => applyWindows(removeWindow(windows, i))}
                    className="w-8 h-9 shrink-0 border border-grey-mid font-mono text-xs text-grey-light hover:border-danger hover:text-danger transition-colors"
                    aria-label="Remove window"
                  >
                    ✕
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setWindows(addWorkingWindow(windows))}
              className="font-mono text-2xs uppercase text-grey-light hover:text-white transition-colors"
            >
              + ADD WINDOW
            </button>
            {partition && (
              <p className="font-mono text-2xs uppercase text-grey-mid text-right">
                {windows.length} WINDOWS · REST IS UNAVAILABLE
              </p>
            )}
          </div>
        </div>
      )}

      {/* Repeat */}
      <div className="border border-grey-mid p-3 space-y-3">
        {series ? (
          <>
            <div className="flex items-center justify-between gap-2">
              <span className="font-mono text-2xs uppercase text-grey-light">WEEKLY SERIES</span>
              <span className="font-mono text-2xs uppercase text-white">
                {series.endDate
                  ? `${describeSeriesEnd(series.endDate)} · ${weeksForSeries(series.startDate, series.endDate)} WEEKS`
                  : 'NO END DATE'}
              </span>
            </div>
            {allowSeriesEnd && (
              <ToggleCheck
                checked={changeSeriesEnd}
                onChange={(v) => {
                  setChangeSeriesEnd(v)
                  if (v) {
                    const nextScope = scope === 'THIS' ? 'FROM' : scope
                    setScope(nextScope)
                    if (series.endDate) setWeeks(weeksForSeries(nextScope === 'FROM' ? dateKey : series.startDate, series.endDate))
                  }
                }}
                label="CHANGE SERIES END"
              />
            )}
            {allowSeriesEnd && changeSeriesEnd && (
              <div className="space-y-2">
                <ToggleCheck checked={noEnd} onChange={setNoEnd} label="NO END DATE" hint="REPEATS WEEKLY FOREVER (MATERIALISED 2 YEARS AHEAD)" />
                {!noEnd && (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-2xs uppercase text-grey-light">{scope === 'FROM' ? 'FOR' : 'TOTAL'}</span>
                    <button type="button" onClick={() => setWeeks((n) => Math.max(1, n - 1))} className="w-9 h-9 border border-grey-mid font-mono text-sm text-white hover:border-white">−</button>
                    <span className="font-mono text-sm text-white w-16 text-center">{weeks} WEEK{weeks === 1 ? '' : 'S'}</span>
                    <button type="button" onClick={() => setWeeks((n) => Math.min(260, n + 1))} className="w-9 h-9 border border-grey-mid font-mono text-sm text-white hover:border-white">+</button>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {describeSeriesEnd(seriesEndDateKey(scope === 'FROM' ? dateKey : series.startDate, weeks))}
                    </span>
                  </div>
                )}
                <p className="font-mono text-2xs uppercase text-grey-mid">APPLIES WHEN YOU PICK FROM / ALL BELOW.</p>
              </div>
            )}
          </>
        ) : (
          <>
            <ToggleCheck checked={repeatOn} onChange={setRepeatOn} label="REPEAT WEEKLY" hint="EVERY SAME WEEKDAY, AS A SERIES" />
            {repeatOn && (
              <div className="space-y-2">
                <ToggleCheck checked={noEnd} onChange={setNoEnd} label="NO END DATE" />
                {!noEnd && (
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-2xs uppercase text-grey-light">FOR</span>
                    <button type="button" onClick={() => setWeeks((n) => Math.max(1, n - 1))} className="w-9 h-9 border border-grey-mid font-mono text-sm text-white hover:border-white">−</button>
                    <span className="font-mono text-sm text-white w-16 text-center">{weeks} WEEK{weeks === 1 ? '' : 'S'}</span>
                    <button type="button" onClick={() => setWeeks((n) => Math.min(260, n + 1))} className="w-9 h-9 border border-grey-mid font-mono text-sm text-white hover:border-white">+</button>
                    <span className="font-mono text-2xs uppercase text-grey-light">
                      {describeSeriesEnd(seriesEndDateKey(dateKey, weeks))}
                    </span>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Series scope — restricted to the scopes this caller may use. */}
      {series && (
        <div className="border border-grey-mid p-3 space-y-2">
          <div className="label">THIS CHANGE APPLIES TO</div>
          <div className={`grid gap-2 ${allowedScopes.length >= 3 ? 'grid-cols-3' : 'grid-cols-2'}`}>
            {([
              ['THIS', 'JUST THIS DAY'],
              ['FROM', 'FROM THIS DAY ONWARDS'],
              ['ALL', 'ALL IN THE SERIES'],
            ] as [AvailabilityScope, string][])
              .filter(([key]) => allowedScopes.includes(key))
              .map(([key, label]) => {
                const endChange = key === 'THIS' && changeSeriesEnd
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={endChange}
                    title={endChange ? 'A SERIES END CHANGE NEEDS FROM OR ALL' : undefined}
                    onClick={() => {
                      setScope(key)
                      if (changeSeriesEnd && series.endDate) {
                        setWeeks(weeksForSeries(key === 'FROM' ? dateKey : series.startDate, series.endDate))
                      }
                    }}
                    className={`h-12 border font-mono text-2xs uppercase leading-tight px-1 transition-colors ${
                      endChange
                        ? 'border-grey-mid text-grey-mid opacity-40 cursor-not-allowed'
                        : scope === key ? 'bg-white text-black border-white' : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
          </div>
          {scope === 'THIS' && !changeSeriesEnd && (
            <p className="font-mono text-2xs uppercase text-grey-mid">
              JUST THIS DAY LEAVES THE SERIES — LATER SERIES CHANGES WON&apos;T TOUCH IT.
            </p>
          )}
          {scope === 'FROM' && (
            <p className="font-mono text-2xs uppercase text-grey-mid">
              FROM {formatDateLong(dateKey)} ONWARDS — EVERY WEEKLY DATE IN THE RANGE IS WRITTEN. TAKE OVER KEEPS EARLIER DAYS UNCHANGED; MERGE APPLIES THIS AVAILABILITY ACROSS THE WHOLE COMBINED RANGE.
            </p>
          )}
          {scope === 'ALL' && (
            <p className="font-mono text-2xs uppercase text-grey-mid">
              THE WHOLE SERIES FROM {formatDateLong(series.startDate)} — EVERY WEEKLY DATE IN THE RANGE IS WRITTEN.
            </p>
          )}
          {(scope === 'FROM' || scope === 'ALL') && (() => {
            const declaredEnd = changeSeriesEnd
              ? (noEnd ? null : seriesEndDateKey(scope === 'FROM' ? dateKey : series.startDate, weeks))
              : series.endDate
            const expected = expectedSeriesDayCount({
              scope,
              anchor: dateKey,
              seriesStartDate: series.startDate,
              seriesEndDate: declaredEnd,
            })
            // The days the series currently owns in this scope: its whole live
            // row count minus the occurrences before the FROM anchor. The
            // difference is what the edit recreates / takes over.
            const before = scope === 'ALL' || dateKey <= series.startDate
              ? 0
              : weeksForSeries(series.startDate, shiftDay(dateKey, -7))
            const owned = Math.max(0, series.count - before)
            const missing = Math.max(0, expected - owned)
            return (
              <div className="border border-grey-mid bg-grey-dark/30 px-2 py-1.5 space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  THIS WILL WRITE <span className="text-white">{expected} DAY{expected === 1 ? '' : 'S'}</span>
                  {' — '}THE SERIES OWNS <span className="text-white">{owned}</span> IN THIS RANGE
                </p>
                {missing > 0 && (
                  <p className="font-mono text-2xs uppercase text-warning">
                    {missing} MISSING DAY{missing === 1 ? '' : 'S'} WILL BE RE-CREATED AND ANY OVERLAPPING SERIES OR DETACHED DAYS TAKEN OVER AFTER YOU CONFIRM.
                  </p>
                )}
                <p className="font-mono text-2xs uppercase text-grey-mid">
                  A NO-END SERIES IS MATERIALISED 104 WEEKS (2 YEARS) AHEAD.
                </p>
              </div>
            )
          })()}
        </div>
      )}

      {/* Time off request */}
      <div className="border border-grey-mid p-3 space-y-2">
        <ToggleCheck
          checked={timeOff}
          onChange={toggleTimeOff}
          label="TIME OFF REQUEST"
          hint="THE UNAVAILABLE WINDOWS ARE THE LEAVE — THE REST CAN STAY AVAILABLE FOR A HALF DAY"
        />
        {timeOff && freeTimeCoversDay({ isAllDay, type, windows }) && (
          <p className="font-mono text-2xs uppercase text-warning border border-warning/50 bg-warning/10 px-2 py-1.5">
            TIME OFF MUST BLOCK SOME OF THE DAY — UNTICK TIME OFF OR MARK TIME UNAVAILABLE.
          </p>
        )}
      </div>
      </fieldset>

      {/* One comment history per person/day — history replaces the old notes. */}
      <AvailabilityCommentThread
        mode={canOverride ? 'admin' : 'worker'}
        staffId={staffId}
        venueId={venueId}
        dateKey={dateKey}
        seriesId={entry?.seriesId ?? null}
        caption={series || entry?.seriesId
          ? 'COMMENT IS STORED ON THIS DAY — THE LATEST NOTE IS APPLIED TO EVERY DAY THIS SAVE WRITES.'
          : undefined}
        onChanged={(latest, all) => {
          setWorkerComment(all.find((c) => c.source === 'WORKER_APP') ?? null)
          if (latest) {
            hadCommentRef.current = true
            setNote(latest.body)
          } else if (hadCommentRef.current) {
            // The last comment was deleted: do not resurrect it on save.
            setNote('')
          }
        }}
        onMutated={onCommentsMutated}
      />

      {canOverride && onToggleLock && !managerLocked && (
        <div className="flex items-center gap-2">
          <input
            value={lockReason}
            onChange={(e) => setLockReason(e.target.value)}
            placeholder="LOCK REASON (OPTIONAL)"
            aria-label="Lock reason"
            className="field flex-1"
          />
          <button
            type="button"
            onClick={toggleLock}
            disabled={busy}
            className="h-9 px-3 border border-warning text-warning font-mono text-xs uppercase hover:bg-warning hover:text-black transition-colors disabled:opacity-40"
          >
            LOCK
          </button>
        </div>
      )}

      {error && <p className="font-mono text-xs text-danger">{error}</p>}

      <div className="flex gap-2">
        {!adminReadOnly && (
          <button
            type="button"
            onClick={save}
            disabled={busy}
            className="flex-1 h-12 bg-white text-black font-mono font-bold text-sm uppercase tracking-widest hover:bg-accent transition-colors disabled:opacity-40"
          >
            {busy ? 'SAVING_' : pendingRequest ? 'REPLACE REQUEST' : managerLocked ? 'SEND CHANGE REQUEST' : locked ? 'SAVE (ASKS A MANAGER)' : 'SAVE'}
          </button>
        )}
        {canDeleteSeries && onRequestDeleteSeries && (series || entry?.seriesId) && (
          <button
            type="button"
            onClick={onRequestDeleteSeries}
            disabled={busy}
            className="h-12 px-4 border border-danger text-danger font-mono font-bold text-sm uppercase hover:bg-danger hover:text-black transition-colors disabled:opacity-40"
          >
            DELETE SERIES
          </button>
        )}
        {canRequestRemoval && onRequestSeriesRemoval && (series || entry?.seriesId) && (
          <button
            type="button"
            onClick={onRequestSeriesRemoval}
            disabled={busy}
            className="h-12 px-4 border border-danger text-danger font-mono font-bold text-sm uppercase hover:bg-danger hover:text-black transition-colors disabled:opacity-40"
          >
            REQUEST REMOVAL
          </button>
        )}
        {adminReadOnly && onToggleLock && (
          <button
            type="button"
            onClick={toggleLock}
            disabled={busy}
            className="flex-1 h-12 border border-success text-success font-mono font-bold text-sm uppercase hover:bg-success hover:text-black transition-colors disabled:opacity-40"
          >
            UNLOCK
          </button>
        )}
        <button
          type="button"
          onClick={onClose}
          disabled={busy}
          className="h-12 px-4 border border-grey-mid text-grey-light font-mono text-sm uppercase hover:border-white hover:text-white transition-colors disabled:opacity-40"
        >
          CLOSE
        </button>
      </div>
    </div>
  )
}
