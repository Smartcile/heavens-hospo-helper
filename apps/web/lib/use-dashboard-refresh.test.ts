// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import {
  useDashboardRefresh,
  type DashboardSourceDef,
} from '@/lib/use-dashboard-refresh'

function setVisibility(value: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value })
}

async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0)
  })
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

describe('useDashboardRefresh', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 15, 9, 0, 0))
    setVisibility('visible')
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('runs every source once on mount (including one-shot) and exposes lastUpdatedAt', async () => {
    const fast = vi.fn(async () => 'fast')
    const slow = vi.fn(async () => 'slow')
    const layout = vi.fn(async () => 'layout')
    const sources: Record<string, DashboardSourceDef<unknown>> = {
      fast: { intervalMs: 1_000, load: fast },
      slow: { intervalMs: 2_000, load: slow },
      layout: { intervalMs: null, load: layout },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))

    expect(result.current.initializing).toBe(true)
    await flush()

    expect(fast).toHaveBeenCalledTimes(1)
    expect(slow).toHaveBeenCalledTimes(1)
    expect(layout).toHaveBeenCalledTimes(1)
    expect(result.current.initializing).toBe(false)
    expect(result.current.sources.fast.data).toBe('fast')
    expect(result.current.sources.slow.data).toBe('slow')
    expect(result.current.sources.layout.data).toBe('layout')
    expect(result.current.lastUpdatedAt).toBe(Date.now())
    expect(result.current.hasError).toBe(false)
  })

  it('polls due sources on one shared tick and never polls a one-shot source', async () => {
    const fast = vi.fn(async () => 'fast')
    const slow = vi.fn(async () => 'slow')
    const layout = vi.fn(async () => 'layout')
    const sources: Record<string, DashboardSourceDef<unknown>> = {
      fast: { intervalMs: 1_000, load: fast },
      slow: { intervalMs: 2_000, load: slow },
      layout: { intervalMs: null, load: layout },
    }
    renderHook(() => useDashboardRefresh(sources))
    await flush()

    await advance(1_000)
    expect(fast).toHaveBeenCalledTimes(2)
    expect(slow).toHaveBeenCalledTimes(1)
    expect(layout).toHaveBeenCalledTimes(1)

    await advance(1_000)
    expect(fast).toHaveBeenCalledTimes(3)
    expect(slow).toHaveBeenCalledTimes(2)
    expect(layout).toHaveBeenCalledTimes(1)
  })

  it('re-arms after the tick work settles, so fetch latency does not double the cadence', async () => {
    const pending: Array<ReturnType<typeof deferred<string>>> = []
    const loader = vi.fn(() => {
      const d = deferred<string>()
      pending.push(d)
      return d.promise
    })
    const sources: Record<string, DashboardSourceDef<string>> = {
      live: { intervalMs: 1_000, load: loader },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))

    // Initial load resolves after 500 ms of latency.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
    })
    await act(async () => {
      pending[0].resolve('first')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(loader).toHaveBeenCalledTimes(1)
    const firstAt = result.current.sources.live.lastUpdatedAt
    expect(firstAt).toBe(Date.now())

    // Next refresh is due exactly tickMs after the applied stamp, not at the
    // next mount-anchored grid point (which would skip and wait 2x).
    await advance(999)
    expect(loader).toHaveBeenCalledTimes(1)
    await advance(1)
    expect(loader).toHaveBeenCalledTimes(2)
    expect(pending).toHaveLength(2)

    // Second load also takes 500 ms; the next refresh again lands tickMs
    // after the apply time, not 1000 ms after the previous tick grid.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500)
      pending[1].resolve('second')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.sources.live.data).toBe('second')
    await advance(999)
    expect(loader).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(loader).toHaveBeenCalledTimes(3)
  })

  it('a non-blocking source does not hold initial paint or stretch the blocking tick cadence', async () => {
    const fast = vi.fn(async () => 'fast')
    const slow = deferred<string>()
    const slowLoader = vi.fn(() => slow.promise)
    const sources: Record<string, DashboardSourceDef<unknown>> = {
      fast: { intervalMs: 1_000, load: fast },
      slow: { intervalMs: 1_000, load: slowLoader, blockInitialPaint: false },
    }
    const { result, unmount } = renderHook(() => useDashboardRefresh(sources))

    await flush()
    expect(result.current.initializing).toBe(false)
    expect(result.current.sources.fast.data).toBe('fast')
    expect(result.current.sources.slow.data).toBeNull()
    expect(slowLoader).toHaveBeenCalledTimes(1)

    await advance(1_000)
    expect(fast).toHaveBeenCalledTimes(2)
    await advance(1_000)
    expect(fast).toHaveBeenCalledTimes(3)
    // The stuck background fetch is shared, not re-fired, and never blocks ticks.
    expect(slowLoader).toHaveBeenCalledTimes(1)

    await act(async () => {
      slow.resolve('slow')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.sources.slow.data).toBe('slow')
    unmount()
  })

  it('pauses while the tab is hidden and refreshes due sources when visible again', async () => {
    const live = vi.fn(async () => 'live')
    const sources: Record<string, DashboardSourceDef<unknown>> = {
      live: { intervalMs: 1_000, load: live },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))
    await flush()
    expect(live).toHaveBeenCalledTimes(1)

    setVisibility('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(10_000)
    expect(live).toHaveBeenCalledTimes(1)

    setVisibility('visible')
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(live).toHaveBeenCalledTimes(2)

    await advance(1_000)
    expect(live).toHaveBeenCalledTimes(3)
    expect(result.current.sources.live.data).toBe('live')
  })

  it('refreshes due sources on window focus', async () => {
    const live = vi.fn(async () => 'live')
    const sources: Record<string, DashboardSourceDef<unknown>> = {
      live: { intervalMs: 1_000, load: live },
    }
    renderHook(() => useDashboardRefresh(sources))
    await flush()

    // Not due yet: focus does not duplicate a request.
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(live).toHaveBeenCalledTimes(1)

    // Hidden past the interval, then focused while still hidden: no request.
    setVisibility('hidden')
    act(() => { document.dispatchEvent(new Event('visibilitychange')) })
    await advance(5_000)
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(live).toHaveBeenCalledTimes(1)

    // Visible + focus with the source now due triggers one refresh.
    setVisibility('visible')
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(live).toHaveBeenCalledTimes(2)
  })

  it('manual refresh forces every live source but never re-runs one-shot sources', async () => {
    const fast = vi.fn(async (_signal: AbortSignal, ctx: { force: boolean }) => `fast:${ctx.force}`)
    const layout = vi.fn(async () => 'layout')
    const sources: Record<string, DashboardSourceDef<unknown>> = {
      fast: { intervalMs: 60_000, load: fast },
      layout: { intervalMs: null, load: layout },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))
    await flush()
    expect(result.current.sources.fast.data).toBe('fast:false')

    await act(async () => {
      result.current.refreshAll()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(fast).toHaveBeenCalledTimes(2)
    expect(fast.mock.calls[1][1]).toEqual({ force: true })
    expect(layout).toHaveBeenCalledTimes(1)
    expect(result.current.sources.fast.data).toBe('fast:true')
  })

  it('a forced refresh aborts an in-flight source and ignores its stale response', async () => {
    const first = deferred<string>()
    const second = deferred<string>()
    const signals: AbortSignal[] = []
    const forces: boolean[] = []
    const loader = vi.fn((signal: AbortSignal, ctx: { force: boolean }) => {
      signals.push(signal)
      forces.push(ctx.force)
      return signals.length === 1 ? first.promise : second.promise
    })
    const sources: Record<string, DashboardSourceDef<string>> = {
      live: { intervalMs: 60_000, load: loader },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))
    await flush()
    expect(loader).toHaveBeenCalledTimes(1)

    await act(async () => {
      result.current.refreshAll()
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(loader).toHaveBeenCalledTimes(2)
    expect(forces).toEqual([false, true])
    expect(signals[0].aborted).toBe(true)
    expect(signals[1].aborted).toBe(false)

    await act(async () => {
      first.resolve('stale')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.sources.live.data).toBeNull()

    await act(async () => {
      second.resolve('fresh')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(result.current.sources.live.data).toBe('fresh')
    expect(result.current.sources.live.error).toBeNull()
  })

  it('keeps the last good data on a transient error and clears the warning on recovery', async () => {
    const loader = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('good')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce('recovered')
    const sources: Record<string, DashboardSourceDef<string>> = {
      live: { intervalMs: 1_000, load: loader },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))
    await flush()
    const initialAt = result.current.sources.live.lastUpdatedAt
    expect(result.current.sources.live.data).toBe('good')
    expect(initialAt).not.toBeNull()

    await advance(1_000)
    expect(result.current.sources.live.data).toBe('good')
    expect(result.current.sources.live.lastUpdatedAt).toBe(initialAt)
    expect(result.current.sources.live.error).toBe('offline')
    expect(result.current.hasError).toBe(true)
    // Header timestamp does not advance on failure.
    expect(result.current.lastUpdatedAt).toBe(initialAt)

    await advance(1_000)
    expect(result.current.sources.live.data).toBe('recovered')
    expect(result.current.sources.live.error).toBeNull()
    expect(result.current.hasError).toBe(false)
    expect(result.current.sources.live.lastUpdatedAt).toBeGreaterThan(initialAt as number)
  })

  it('keeps the header timestamp on the fastest live cadence while a slower source waits', async () => {
    const fast = vi.fn(async () => 'fast')
    const slow = vi.fn(async () => 'slow')
    const sources: Record<string, DashboardSourceDef<unknown>> = {
      fast: { intervalMs: 1_000, load: fast },
      slow: { intervalMs: 5_000, load: slow },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))
    await flush()
    const initialAt = result.current.lastUpdatedAt
    expect(initialAt).not.toBeNull()

    await advance(1_000)
    expect(fast).toHaveBeenCalledTimes(2)
    expect(slow).toHaveBeenCalledTimes(1)
    // The slow source stays at the old apply time but does not hold the
    // header clock back; the header follows the fastest live cadence.
    expect(result.current.sources.slow.lastUpdatedAt).toBe(initialAt)
    expect(result.current.lastUpdatedAt).toBeGreaterThan(initialAt as number)
  })

  it('keeps the header timestamp at the oldest live source when one refresh fails', async () => {
    const a = vi.fn(async () => 'a')
    const b = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce('b')
      .mockRejectedValueOnce(new Error('down'))
    const sources: Record<string, DashboardSourceDef<string>> = {
      a: { intervalMs: 1_000, load: a },
      b: { intervalMs: 1_000, load: b },
    }
    const { result } = renderHook(() => useDashboardRefresh(sources))
    await flush()
    const initialAt = result.current.lastUpdatedAt

    await advance(1_000)
    expect(result.current.sources.a.error).toBeNull()
    expect(result.current.sources.b.error).toBe('down')
    expect(result.current.hasError).toBe(true)
    expect(result.current.lastUpdatedAt).toBe(initialAt)
  })

  it('unmount aborts in-flight requests, clears the timer and ignores late results', async () => {
    const pending = deferred<string>()
    const signals: AbortSignal[] = []
    const loader = vi.fn((signal: AbortSignal) => {
      signals.push(signal)
      return pending.promise
    })
    const sources: Record<string, DashboardSourceDef<string>> = {
      live: { intervalMs: 1_000, load: loader },
    }
    const { unmount } = renderHook(() => useDashboardRefresh(sources))
    await flush()
    expect(loader).toHaveBeenCalledTimes(1)
    expect(signals[0].aborted).toBe(false)

    unmount()
    expect(signals[0].aborted).toBe(true)

    await act(async () => {
      vi.advanceTimersByTime(5_000)
    })
    expect(loader).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve('late')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(loader).toHaveBeenCalledTimes(1)
  })
})
