'use client'

// Worker kitchen pass (#120). The pass moves each dish through
// COOK -> READY -> SERVED; the header counts what is still outstanding and an
// over-threshold line turns amber. Refreshes every 15 s while visible.
// See lib/kitchen-status.ts for the shared rules.

import { useCallback, useEffect, useRef, useState } from 'react'
import { useLiveRefresh } from '@/lib/use-live-refresh'
import {
  isWaitingTooLong,
  kitchenCounts,
  waitingMinutes,
  type KitchenStatusValue,
} from '@/lib/kitchen-status'

interface KitchenLine {
  id: string
  orderRef: string
  name: string
  dietaryInfo: string | null
  qty: number
  kitchenStatus: string
  kitchenStatusAt: string | null
  byName: string | null
}

interface KitchenTable {
  tableNumber: string
  items: KitchenLine[]
}

interface ItemTotal {
  name: string
  qty: number
  dietaryInfo: string | null
}

interface LineState {
  kitchenStatus: string
  kitchenStatusAt: string | null
  byName: string | null
}

const REFRESH_MS = 15_000

// COOK is the button; the stored enum stays COOKING.
const SEGMENTS: { status: KitchenStatusValue; label: string }[] = [
  { status: 'COOKING', label: 'COOK' },
  { status: 'READY', label: 'READY' },
  { status: 'SERVED', label: 'SERVED' },
]

function timestamp(value: string | null | undefined): number {
  if (!value) return 0
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? 0 : ms
}

function segmentClass(status: KitchenStatusValue, active: boolean): string {
  const base =
    'min-h-11 px-2.5 py-2 font-mono text-xs uppercase tracking-wider border-r border-grey-mid last:border-r-0'
  if (!active) return `${base} text-grey-light hover:text-white`
  if (status === 'COOKING') return `${base} bg-warning text-black`
  if (status === 'READY') return `${base} bg-success text-black`
  return `${base} bg-grey-light text-black`
}

export function WorkerKitchenClient() {
  const [tables, setTables] = useState<KitchenTable[]>([])
  const [unassigned, setUnassigned] = useState<KitchenLine[]>([])
  const [itemTotals, setItemTotals] = useState<ItemTotal[]>([])
  const [statusById, setStatusById] = useState<Record<string, LineState>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Local writes layered over the polled payload. `atMs` is the server stamp
  // of our write once it lands, so a poll that started before the PATCH cannot
  // flip the button back.
  const overridesRef = useRef(new Map<string, { state: LineState; atMs: number }>())
  const inflightRef = useRef(new Set<string>())

  const syncStatusState = useCallback(() => {
    const next: Record<string, LineState> = {}
    for (const [id, override] of overridesRef.current) next[id] = override.state
    setStatusById(next)
  }, [])

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/worker/kitchen')
      if (!res.ok) return
      const data = await res.json().catch(() => null)
      if (!data) return
      const nextTables: KitchenTable[] = Array.isArray(data.tables) ? data.tables : []
      const nextUnassigned: KitchenLine[] = Array.isArray(data.unassigned) ? data.unassigned : []
      setTables(nextTables)
      setUnassigned(nextUnassigned)
      setItemTotals(Array.isArray(data.itemTotals) ? data.itemTotals : [])

      // Drop local overrides the server has caught up with; keep ones a stale
      // poll would otherwise undo.
      const seen = new Set<string>()
      for (const line of [...nextTables.flatMap((t) => t.items), ...nextUnassigned]) {
        if (seen.has(line.id)) continue
        seen.add(line.id)
        const override = overridesRef.current.get(line.id)
        if (!override) continue
        if (inflightRef.current.has(line.id)) continue
        if (timestamp(line.kitchenStatusAt) >= override.atMs) overridesRef.current.delete(line.id)
      }
      syncStatusState()
    } catch {
      // Keep the last payload on a network failure — the 15 s poll retries.
    } finally {
      setLoading(false)
    }
  }, [syncStatusState])

  useEffect(() => {
    void load()
  }, [load])

  useLiveRefresh(load, { intervalMs: REFRESH_MS })

  const setOverride = (id: string, state: LineState, atMs: number) => {
    overridesRef.current.set(id, { state, atMs })
    setStatusById((prev) => ({ ...prev, [id]: state }))
  }

  const clearOverride = (id: string) => {
    overridesRef.current.delete(id)
    setStatusById((prev) => {
      if (!(id in prev)) return prev
      const next = { ...prev }
      delete next[id]
      return next
    })
  }

  const setStatus = async (line: KitchenLine, next: KitchenStatusValue) => {
    if (inflightRef.current.has(line.id)) return
    const current = (statusById[line.id] ?? line).kitchenStatus
    // Tapping the active segment undoes it; otherwise move to that stage.
    const target: KitchenStatusValue = current === next ? 'PENDING' : next

    setOverride(
      line.id,
      { kitchenStatus: target, kitchenStatusAt: new Date().toISOString(), byName: null },
      Date.now(),
    )
    inflightRef.current.add(line.id)
    setError('')

    try {
      const res = await fetch(`/api/worker/kitchen/${line.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ status: target }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok || !body) throw new Error('UPDATE FAILED')
      setOverride(
        line.id,
        {
          kitchenStatus: String(body.kitchenStatus),
          kitchenStatusAt: body.kitchenStatusAt ?? null,
          byName: body.byName ?? null,
        },
        timestamp(body.kitchenStatusAt),
      )
    } catch {
      clearOverride(line.id)
      setError('COULD NOT UPDATE — TRY AGAIN')
    } finally {
      inflightRef.current.delete(line.id)
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-black flex items-center justify-center">
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING KITCHEN</p>
      </div>
    )
  }

  // One entry per line, applying any local write, for the header counts.
  const lineMap = new Map<string, KitchenLine>()
  for (const table of tables) for (const line of table.items) if (!lineMap.has(line.id)) lineMap.set(line.id, line)
  for (const line of unassigned) if (!lineMap.has(line.id)) lineMap.set(line.id, line)
  const counts = kitchenCounts(
    [...lineMap.values()].map((line) => {
      const state = statusById[line.id] ?? line
      return { id: line.id, qty: line.qty, kitchenStatus: state.kitchenStatus }
    }),
  )

  const hasData = tables.length > 0 || unassigned.length > 0
  const nowMs = Date.now()

  const renderLine = (line: KitchenLine, index: number) => {
    const state = statusById[line.id] ?? line
    const late = isWaitingTooLong(state.kitchenStatus, state.kitchenStatusAt, nowMs)
    const minutes = late ? waitingMinutes(state.kitchenStatusAt, nowMs) : null

    return (
      <div key={`${line.id}-${index}`} className="px-3 py-2 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <span className="font-mono text-sm text-white uppercase">{line.name}</span>
            {line.dietaryInfo && (
              <span className="font-mono text-xs text-gold border border-gold px-1 ml-1 uppercase">
                {line.dietaryInfo}
              </span>
            )}
          </div>
          <div className="shrink-0 text-right">
            <span className="font-mono text-sm text-white">×{line.qty}</span>
            {late && minutes !== null && (
              <span className="block font-mono text-xs text-warning uppercase">WAITING {minutes}M</span>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex border border-grey-mid" role="group" aria-label={`STATUS ${line.name}`}>
            {SEGMENTS.map((segment) => {
              const active = state.kitchenStatus === segment.status
              return (
                <button
                  key={segment.status}
                  type="button"
                  aria-pressed={active}
                  onClick={() => void setStatus(line, segment.status)}
                  className={segmentClass(segment.status, active)}
                >
                  {segment.label}
                </button>
              )
            })}
          </div>
          {state.byName && (
            <span className="font-mono text-xs text-grey-light uppercase">BY {state.byName}</span>
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-black p-4 space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="font-mono text-lg font-bold uppercase tracking-widest text-white">KITCHEN</h1>
        <div className="flex items-center gap-3 flex-wrap">
          <span className="font-mono text-xs text-white uppercase tracking-wider">
            OUTSTANDING {counts.outstanding} · READY {counts.ready} · SERVED {counts.served}
          </span>
          <span className="font-mono text-xs text-grey-light uppercase">AUTO-REFRESH 15S</span>
          <span className="font-mono text-xs text-white">{itemTotals.reduce((s, t) => s + t.qty, 0)} ITEMS</span>
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger uppercase">{error}</p>}

      {!hasData ? (
        <div className="border border-grey-mid p-8 text-center">
          <p className="font-mono text-xs text-grey-light uppercase">NO ORDERS FOR TODAY</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="border border-grey-mid p-4">
            <h2 className="font-mono text-xs uppercase text-grey-light tracking-wider mb-3">PREP TOTALS</h2>
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
              {itemTotals.map((t) => (
                <div key={t.name} className="flex items-center justify-between gap-2 bg-grey-dark/30 border border-grey-mid px-3 py-2">
                  <div className="min-w-0">
                    <span className="font-mono text-sm text-white uppercase truncate block">{t.name}</span>
                    {t.dietaryInfo && (
                      <span className="font-mono text-xs text-gold uppercase">{t.dietaryInfo}</span>
                    )}
                  </div>
                  <span className="font-mono text-xl text-white shrink-0">×{t.qty}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {tables.map((t) => (
              <div key={t.tableNumber} className="border border-grey-mid">
                <div className="px-3 py-2 bg-grey-dark/30 border-b border-grey-mid">
                  <span className="font-mono text-xs font-bold text-white uppercase">TABLE {t.tableNumber}</span>
                  <span className="font-mono text-xs text-grey-light ml-2">
                    {t.items.reduce((s, i) => s + i.qty, 0)} ITEMS
                  </span>
                </div>
                <div className="divide-y divide-grey-mid">{t.items.map(renderLine)}</div>
              </div>
            ))}

            {unassigned.length > 0 && (
              <div className="border border-grey-mid border-dashed">
                <div className="px-3 py-2 bg-grey-dark/30 border-b border-grey-mid border-dashed">
                  <span className="font-mono text-xs font-bold text-grey-light uppercase">UNASSIGNED</span>
                  <span className="font-mono text-xs text-grey-light ml-2">
                    {unassigned.reduce((s, i) => s + i.qty, 0)} ITEMS
                  </span>
                </div>
                <div className="divide-y divide-grey-mid">{unassigned.map(renderLine)}</div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
