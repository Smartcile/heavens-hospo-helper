'use client'

// The overlap / locked-days confirmation for an expanded weekly-series edit
// (#264). Shared by the admin grid and the worker phone so the wording, the
// named conflicts and the chosen action can never drift.
//
// Nothing has been written when this opens: the first save returned a 409 and
// the server left every row untouched. The buttons re-send the same plan with
// the matching confirmation flags.

import { Modal } from '@/components/ui/Modal'
import { describeSkippedDates } from '@/lib/availability'
import { describeSeriesConflict, type SeriesConflict } from '@/lib/availability-series'

export interface SeriesConflictState {
  needs: 'OVERLAP' | 'LOCKED' | 'BOTH'
  conflicts: SeriesConflict[]
  takeoverDates: string[]
  locked: string[]
}

export type SeriesConflictAction = 'MERGE' | 'TAKE_OVER' | 'UNLOCK'

export function SeriesConflictModal({
  isOpen,
  state,
  canMerge,
  canUnlock,
  busy = false,
  error = null,
  onAction,
  onAdjust,
}: {
  isOpen: boolean
  state: SeriesConflictState | null
  /** Admin only: MERGE absorbs the other series; a worker may only take over. */
  canMerge: boolean
  /** Admin only: unlock the listed days and continue. */
  canUnlock: boolean
  busy?: boolean
  error?: string | null
  onAction: (action: SeriesConflictAction) => void
  onAdjust: () => void
}) {
  if (!state) return null
  const hasConflicts = state.conflicts.length > 0
  const hasStandalone = state.takeoverDates.length > 0
  const hasOverlap = hasConflicts || hasStandalone
  const hasLocked = state.locked.length > 0
  const title = hasOverlap && hasLocked
    ? 'OVERLAPPING SERIES + LOCKED DAYS'
    : hasOverlap ? 'OVERLAPPING SERIES' : 'LOCKED DAYS'
  const takeOverLabel = hasConflicts ? 'TAKE OVER' : 'SEND REQUEST'

  return (
    <Modal isOpen={isOpen} onClose={onAdjust} title={title} size="md">
      <div className="space-y-4">
        <p className="font-mono text-2xs uppercase text-grey-light">
          THIS EDIT WAS NOT SAVED YET. CHECK WHAT IT WILL CHANGE AND CONFIRM.
        </p>

        {hasConflicts && (
          <div className="border border-warning/50 bg-warning/10 p-3 space-y-2">
            <div className="label text-warning">
              {canMerge ? 'TAKES DATES FROM THESE SERIES' : 'THIS WILL TAKE OVER THESE SERIES'}
            </div>
            {state.conflicts.map((conflict) => (
              <div key={conflict.seriesId} className="space-y-1">
                <p className="font-mono text-xs uppercase text-white">{describeSeriesConflict(conflict)}</p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  SHARED DAYS: {describeSkippedDates(conflict.dates)}
                </p>
              </div>
            ))}
            <p className="font-mono text-2xs uppercase text-grey-light">
              {canMerge
                ? 'MERGE ABSORBS BOTH SERIES INTO ONE AND APPLIES THIS AVAILABILITY TO EVERY DAY IN THE COMBINED RANGE. TAKE OVER KEEPS BOTH SERIES AND TRIMS THE OTHER TO THE DAYS IT STILL OWNS.'
                : 'THE OTHER SERIES KEEPS THE DAYS THIS EDIT DOES NOT COVER.'}
            </p>
          </div>
        )}

        {hasStandalone && (
          <div className="border border-warning/50 bg-warning/10 p-3 space-y-1">
            <div className="label text-warning">
              {state.takeoverDates.length} STANDALONE DAY{state.takeoverDates.length === 1 ? '' : 'S'} IN RANGE
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              {describeSkippedDates(state.takeoverDates)}
            </p>
            <p className="font-mono text-2xs uppercase text-grey-light">
              DETACHED AND ONE-OFF DAYS IN THE RANGE ARE ABSORBED INTO THIS SERIES. ADJUST THE RANGE TO KEEP THEM.
            </p>
          </div>
        )}

        {hasLocked && (
          <div className="border border-danger/50 bg-danger/10 p-3 space-y-1">
            <div className="label text-danger">
              {state.locked.length} LOCKED DAY{state.locked.length === 1 ? '' : 'S'} IN THIS EDIT
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">{describeSkippedDates(state.locked)}</p>
            <p className="font-mono text-2xs uppercase text-grey-light">
              {canUnlock
                ? 'UNLOCKING CLEARS THE LOCK ON EXACTLY THESE DAYS, THEN THE SERIES EDIT RUNS IN FULL. NOTHING IS PARTIALLY WRITTEN.'
                : 'A MANAGER MUST UNLOCK THESE DAYS. CONFIRMING SENDS THE WHOLE CHANGE AS AN EDIT REQUEST INSTEAD.'}
            </p>
            {canUnlock && hasConflicts && (
              <p className="font-mono text-2xs uppercase text-grey-mid">
                MERGE / TAKE OVER ALSO UNLOCKS ANY OTHER LOCKED DAY INSIDE THE COMBINED RANGE.
              </p>
            )}
          </div>
        )}

        {error && <p className="font-mono text-xs text-danger">{error}</p>}

        <div className="flex flex-col gap-2">
          {hasConflicts && canMerge && (
            <button
              type="button"
              onClick={() => onAction('MERGE')}
              disabled={busy}
              className="h-11 bg-white text-black font-mono font-bold text-xs uppercase tracking-wider hover:bg-accent transition-colors disabled:opacity-40"
            >
              {busy ? 'WORKING_' : `MERGE${hasLocked ? ` + UNLOCK ${state.locked.length} DAY${state.locked.length === 1 ? '' : 'S'}` : ''}`}
            </button>
          )}
          {(hasOverlap || !canUnlock) && (
            <button
              type="button"
              onClick={() => onAction('TAKE_OVER')}
              disabled={busy}
              className={`h-11 font-mono font-bold text-xs uppercase tracking-wider transition-colors disabled:opacity-40 ${
                hasConflicts && canMerge
                  ? 'border border-grey-mid text-white hover:border-white'
                  : 'bg-white text-black border border-white hover:bg-accent'
              }`}
            >
              {busy ? 'WORKING_' : `${takeOverLabel}${hasLocked && canUnlock ? ` + UNLOCK ${state.locked.length} DAY${state.locked.length === 1 ? '' : 'S'}` : ''}`}
            </button>
          )}
          {hasLocked && canUnlock && (
            <button
              type="button"
              onClick={() => onAction('UNLOCK')}
              disabled={busy}
              className="h-11 border border-danger text-danger font-mono font-bold text-xs uppercase tracking-wider hover:bg-danger hover:text-black transition-colors disabled:opacity-40"
            >
              {busy ? 'WORKING_' : `UNLOCK ${state.locked.length} DAY${state.locked.length === 1 ? '' : 'S'} & CONTINUE`}
            </button>
          )}
          <button
            type="button"
            onClick={onAdjust}
            disabled={busy}
            className="h-11 border border-grey-mid text-grey-light font-mono text-xs uppercase hover:border-white hover:text-white transition-colors disabled:opacity-40"
          >
            ADJUST
          </button>
        </div>
      </div>
    </Modal>
  )
}
