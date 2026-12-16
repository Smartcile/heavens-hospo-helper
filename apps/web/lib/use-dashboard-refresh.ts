'use client'

// Shared client refresh coordinator for the admin dashboard (#374).
//
// One timer + one visibility/focus pair drives every registered source, so
// widgets never each own an interval. Local DB sources poll on the shared
// tick; one-shot sources (the layout request) run once on mount and are never
// polled or manually refreshed. Manual REFRESH forces every live source (a
// future vendor source passes `force` as a cache-bypass flag). Each source
// keeps its last good data on failure, ignores stale/aborted responses, and
// aborts its in-flight request on unmount.

import { useCallback, useEffect, useRef, useState } from 'react'
import { shouldPoll } from '@/lib/use-live-refresh'
import {
  fastestRefreshIntervalMs,
  isLiveSource,
  selectDueSources,
  sourceFailure,
  sourceSuccess,
  type RefreshSource,
  type SourceSnapshot,
} from '@/lib/dashboard-refresh'

export interface DashboardSourceDef<T> {
  /** Poll cadence in ms; `null` = one-shot (mount only, never polled). */
  intervalMs: number | null
  /**
   * Whether the initial paint waits for this source's first load (default
   * `true`). A non-blocking source (e.g. a slow vendor read) is launched in
   * parallel on mount, but the dashboard paints as soon as the blocking
   * sources settle; non-forced tick/visibility refreshes also fire it without
   * awaiting so it cannot stretch the shared cadence.
   */
  blockInitialPaint?: boolean
  load: (signal: AbortSignal, context: { force: boolean }) => Promise<T>
}

type UnknownSourceDef = DashboardSourceDef<unknown>

function isBlockingSource(def: UnknownSourceDef): boolean {
  return def.blockInitialPaint !== false
}

export type RefreshSnapshots<M> = {
  [K in keyof M]: M[K] extends DashboardSourceDef<infer T> ? SourceSnapshot<T> : SourceSnapshot<unknown>
}

export interface UseDashboardRefreshResult<M extends Record<string, UnknownSourceDef>> {
  sources: RefreshSnapshots<M>
  /** Oldest successful apply time across live sources — `null` until one loads. */
  lastUpdatedAt: number | null
  /** True when any live source's last refresh failed. */
  hasError: boolean
  /**
   * True until the initial pass over every blocking source (including one-shot)
   * settles. Non-blocking sources are launched in parallel and do not hold it.
   */
  initializing: boolean
  /** Manual REFRESH: force every live source (one-shot sources are skipped). */
  refreshAll: () => void
}

function liveSourcesOf(sources: Record<string, UnknownSourceDef>): RefreshSource[] {
  const live: RefreshSource[] = []
  for (const [key, def] of Object.entries(sources)) {
    const source: RefreshSource = { key, intervalMs: def.intervalMs }
    if (isLiveSource(source)) live.push(source)
  }
  return live
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return 'REFRESH FAILED'
}

export function useDashboardRefresh<M extends Record<string, UnknownSourceDef>>(
  sources: M,
): UseDashboardRefreshResult<M> {
  const sourcesRef = useRef<Record<string, UnknownSourceDef>>(
    sources as unknown as Record<string, UnknownSourceDef>,
  )
  sourcesRef.current = sources as unknown as Record<string, UnknownSourceDef>

  const [snapshots, setSnapshots] = useState<Record<string, SourceSnapshot<unknown>>>(() => {
    const initial: Record<string, SourceSnapshot<unknown>> = {}
    for (const key of Object.keys(sources)) initial[key] = { data: null, lastUpdatedAt: null, error: null }
    return initial
  })
  const snapshotsRef = useRef(snapshots)
  const [initializing, setInitializing] = useState(true)
  const mountedRef = useRef(true)
  const inFlightRef = useRef(new Map<string, { controller: AbortController; seq: number }>())
  const seqRef = useRef(new Map<string, number>())

  const updateSnapshot = useCallback(
    (key: string, updater: (previous: SourceSnapshot<unknown>) => SourceSnapshot<unknown>) => {
      const previous = snapshotsRef.current[key] ?? { data: null, lastUpdatedAt: null, error: null }
      const next = { ...snapshotsRef.current, [key]: updater(previous) }
      snapshotsRef.current = next
      if (mountedRef.current) setSnapshots(next)
    },
    [],
  )

  const runSource = useCallback(
    async (key: string, force: boolean): Promise<void> => {
      const def = sourcesRef.current[key]
      if (!def) return

      const existing = inFlightRef.current.get(key)
      if (existing) {
        // Non-forced triggers share the in-flight request; a manual refresh
        // aborts it and starts a fresh forced load.
        if (!force) return
        existing.controller.abort()
      }

      const seq = (seqRef.current.get(key) ?? 0) + 1
      seqRef.current.set(key, seq)
      const controller = new AbortController()
      inFlightRef.current.set(key, { controller, seq })

      try {
        const data = await def.load(controller.signal, { force })
        if (!mountedRef.current || controller.signal.aborted || seqRef.current.get(key) !== seq) return
        updateSnapshot(key, (previous) => sourceSuccess(previous, data, Date.now()))
      } catch (error) {
        if (!mountedRef.current || controller.signal.aborted || seqRef.current.get(key) !== seq) return
        if (isAbortError(error)) return
        updateSnapshot(key, (previous) => sourceFailure(previous, errorMessage(error)))
      } finally {
        const current = inFlightRef.current.get(key)
        if (current && current.seq === seq) inFlightRef.current.delete(key)
      }
    },
    [updateSnapshot],
  )

  const runDue = useCallback(
    (force: boolean): Promise<void> => {
      const current = sourcesRef.current
      const allKeys = Object.keys(current)
      if (force) {
        const liveKeys = liveSourcesOf(current).map((source) => source.key)
        return Promise.allSettled(liveKeys.map((key) => runSource(key, true))).then(() => undefined)
      }
      const live = liveSourcesOf(current)
      const lastUpdated: Record<string, number | null> = {}
      for (const key of allKeys) lastUpdated[key] = snapshotsRef.current[key]?.lastUpdatedAt ?? null
      const due = selectDueSources(live, lastUpdated, Date.now())
      if (due.length === 0) return Promise.resolve()
      // Non-blocking due sources are fired without awaiting so a slow vendor
      // fetch cannot stretch the blocking sources' tick cadence. runSource
      // keeps the existing single-flight/abort/seq protection.
      const blockingDue: string[] = []
      for (const key of due) {
        if (isBlockingSource(current[key])) blockingDue.push(key)
        else void runSource(key, false).catch(() => undefined)
      }
      if (blockingDue.length === 0) return Promise.resolve()
      return Promise.allSettled(blockingDue.map((key) => runSource(key, false))).then(() => undefined)
    },
    [runSource],
  )

  const refreshAll = useCallback(() => {
    void runDue(true)
  }, [runDue])

  useEffect(() => {
    mountedRef.current = true
    let active = true
    let initialDone = false
    const inFlight = inFlightRef.current
    const live = liveSourcesOf(sourcesRef.current)
    const tickMs = live.length > 0 ? Math.min(...live.map((source) => source.intervalMs as number)) : null
    let timer: ReturnType<typeof setTimeout> | null = null

    const isVisible = () => shouldPoll(document.visibilityState, true)

    const stopTimer = () => {
      if (timer !== null) {
        clearTimeout(timer)
        timer = null
      }
    }

    // Recursive setTimeout re-armed only after the tick work settles, so the
    // next tick lands tickMs after the last applied stamp. A mount-anchored
    // setInterval skips a tick whenever a fetch takes any time, drifting to
    // ~2x the interval.
    const armTimer = () => {
      if (!active || !initialDone || timer !== null || tickMs === null || !isVisible()) return
      timer = setTimeout(() => {
        timer = null
        if (!active || !isVisible()) return
        void runDue(false).finally(() => {
          if (active && isVisible()) armTimer()
        })
      }, tickMs)
    }

    const onVisibility = () => {
      if (!isVisible()) {
        stopTimer()
        return
      }
      void runDue(false).finally(() => {
        if (active && isVisible()) armTimer()
      })
    }

    const onFocus = () => {
      if (isVisible()) void runDue(false)
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)

    // Initial pass: every source once, including one-shot sources. Only
    // blocking sources hold initial paint; non-blocking sources launch in
    // parallel and settle in the background.
    const initialKeys = Object.keys(sourcesRef.current)
    const blockingInitialKeys: string[] = []
    for (const key of initialKeys) {
      if (isBlockingSource(sourcesRef.current[key])) blockingInitialKeys.push(key)
      else void runSource(key, false).catch(() => undefined)
    }
    void Promise.allSettled(blockingInitialKeys.map((key) => runSource(key, false))).then(() => {
      if (!active) return
      initialDone = true
      setInitializing(false)
      armTimer()
    })

    return () => {
      active = false
      mountedRef.current = false
      stopTimer()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      for (const { controller } of inFlight.values()) controller.abort()
      inFlight.clear()
    }
  }, [sources, runDue, runSource])

  const liveSources = liveSourcesOf(sources)
  const fastestMs = fastestRefreshIntervalMs(liveSources)
  let lastUpdatedAt: number | null = null
  let hasError = false
  for (const source of liveSources) {
    const snapshot = snapshots[source.key]
    if (!snapshot) continue
    if (snapshot.error !== null) hasError = true
    // Slower vendor sources stamp their own card timestamp; the header follows
    // the fastest live cadence so a 5-minute sales widget cannot freeze it.
    if (fastestMs !== null && source.intervalMs !== fastestMs) continue
    if (snapshot.lastUpdatedAt !== null && (lastUpdatedAt === null || snapshot.lastUpdatedAt < lastUpdatedAt)) {
      lastUpdatedAt = snapshot.lastUpdatedAt
    }
  }

  return {
    sources: snapshots as unknown as RefreshSnapshots<M>,
    lastUpdatedAt,
    hasError,
    initializing,
    refreshAll,
  }
}
