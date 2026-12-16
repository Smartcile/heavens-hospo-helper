'use client'

// Stock ledger preview drawer (#116 Phase 0) — READ ONLY.
//
// A manager opens this from the inventory toolbar to review what an order day,
// a SwiftPOS sales range or a completed stocktake WOULD deduct before anything
// is posted. It never writes stock: there is deliberately no POST/apply button
// here (P1 adds posting + reversal behind ops.inventory.adjust).
//
// The lines, balances and warnings come from
// GET /api/admin/stock-posting/preview.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Drawer } from '@/components/ui/Drawer'
import { Input } from '@/components/ui/Input'
import { Select } from '@/components/ui/Select'
import { formatStockQty, type StockPreview, type StockPreviewLine } from '@/lib/stock-ledger'
import { localDayKey } from '@/lib/date-nav'

type PreviewSource = 'ORDER' | 'SWIFTPOS_SALES' | 'STOCKTAKE'

const SOURCE_TABS: { id: PreviewSource; label: string }[] = [
  { id: 'ORDER', label: 'ORDER DAY' },
  { id: 'SWIFTPOS_SALES', label: 'SWIFTPOS SALES' },
  { id: 'STOCKTAKE', label: 'STOCKTAKE' },
]

interface StocktakeRecordOption {
  id: string
  date: string
  status: string
  lineItems?: number
}

interface StockPostingPreviewDrawerProps {
  isOpen: boolean
  onClose: () => void
  /** The venue the preview is scoped to (the active venue). */
  venueId?: string | null
  /** ops.inventory.view — without it the drawer never opens. */
  canView: boolean
}

export function StockPostingPreviewDrawer({
  isOpen,
  onClose,
  venueId,
  canView,
}: StockPostingPreviewDrawerProps) {
  const [source, setSource] = useState<PreviewSource>('ORDER')
  const [date, setDate] = useState(() => localDayKey())
  const [from, setFrom] = useState(() => localDayKey())
  const [to, setTo] = useState(() => localDayKey())
  const [recordId, setRecordId] = useState('')
  const [records, setRecords] = useState<StocktakeRecordOption[]>([])
  const [recordsVenueId, setRecordsVenueId] = useState<string | null>(null)
  const [recordsError, setRecordsError] = useState<string | null>(null)
  const [preview, setPreview] = useState<StockPreview | null>(null)
  const [loading, setLoading] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const query = useCallback((): string => {
    const params = new URLSearchParams({ source })
    if (venueId) params.set('venueId', venueId)
    if (source === 'ORDER') params.set('date', date)
    if (source === 'SWIFTPOS_SALES') {
      params.set('from', from)
      params.set('to', to)
    }
    if (source === 'STOCKTAKE' && recordId) params.set('recordId', recordId)
    return params.toString()
  }, [source, venueId, date, from, to, recordId])

  // Load the stocktake picker lazily — a viewer without the stocktake grant
  // still gets the order / POS tabs, so the failure is shown, never thrown.
  // A stocktake belongs to ONE venue: ALL VENUES (no venueId) cannot list, and
  // changing venue while the drawer is open reloads for the new venue rather
  // than reusing the old venue's records.
  useEffect(() => {
    if (!isOpen || source !== 'STOCKTAKE') return

    if (!venueId) {
      setRecords([])
      setRecordId('')
      setRecordsVenueId(null)
      setRecordsError(null)
      return
    }

    if (recordsVenueId === venueId) return

    // First open / venue change: the previous picker and its chosen record are stale.
    setRecords([])
    setRecordId('')
    setRecordsError(null)

    let cancelled = false
    const url = `/api/admin/stocktake?venueId=${encodeURIComponent(venueId)}`
    fetch(url)
      .then(async (res) => {
        if (!res.ok) throw new Error('STOCKTAKE LIST NEEDS THE STOCKTAKE VIEW GRANT')
        const rows = (await res.json()) as {
          id: string
          date: string
          status: string
          _count?: { lineItems?: number }
        }[]
        if (cancelled) return
        const completed = rows
          .filter((row) => row.status === 'COMPLETED')
          .map((row) => ({
            id: row.id,
            date: String(row.date).slice(0, 10),
            status: row.status,
            lineItems: row._count?.lineItems ?? 0,
          }))
        setRecords(completed)
        setRecordsError(null)
        setRecordsVenueId(venueId)
        if (completed.length > 0) setRecordId(completed[0].id)
      })
      .catch((e: Error) => {
        if (cancelled) return
        setRecordsVenueId(venueId)
        setRecordsError(e.message)
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, source, venueId, recordsVenueId])

  useEffect(() => {
    if (!isOpen || !canView) return
    // A stocktake preview waits for a chosen record.
    if (source === 'STOCKTAKE' && !recordId) {
      setPreview(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    fetch(`/api/admin/stock-posting/preview?${query()}`)
      .then(async (res) => {
        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as { error?: string } | null
          throw new Error(body?.error || `PREVIEW FAILED (${res.status})`)
        }
        return (await res.json()) as StockPreview
      })
      .then((data) => {
        if (!cancelled) setPreview(data)
      })
      .catch((e: Error) => {
        if (!cancelled) {
          setPreview(null)
          setError(e.message)
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [isOpen, canView, source, recordId, query, reloadToken])

  if (!isOpen || !canView) return null

  return (
    <Drawer isOpen={isOpen} onClose={onClose} title="STOCK LEDGER — PREVIEW" width="full">
      <div className="space-y-4" data-testid="stock-preview-drawer">
        <div data-testid="preview-only-banner" className="border border-gold/60 bg-gold/10 px-3 py-2 space-y-1">
          <p className="font-mono text-xs font-bold uppercase tracking-wider text-gold">
            PREVIEW ONLY — NO STOCK HAS BEEN CHANGED
          </p>
          <p className="font-mono text-xs text-grey-light leading-relaxed">
            THIS SHOWS WHAT A POSTING WOULD DEDUCT AND THE BALANCE IT WOULD LEAVE. POSTING ARRIVES IN A
            LATER RELEASE. NOTHING HERE WRITES A POSTING, A MOVEMENT OR A BALANCE, AND THE PHYSICAL
            COUNT (QTY) IS NEVER DECREMENTED.
          </p>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <div className="flex items-center border border-grey-mid">
            {SOURCE_TABS.map((tab, index) => (
              <button
                key={tab.id}
                onClick={() => setSource(tab.id)}
                aria-pressed={source === tab.id}
                className={`font-mono text-xs uppercase px-3 py-1.5 ${index > 0 ? 'border-l border-grey-mid' : ''} ${
                  source === tab.id ? 'bg-grey-mid/30 text-white' : 'text-grey-light hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {source === 'ORDER' && (
            <div className="w-44">
              <Input type="date" label="ORDER DAY" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
          )}
          {source === 'SWIFTPOS_SALES' && (
            <>
              <div className="w-44">
                <Input type="date" label="FROM" value={from} onChange={(e) => setFrom(e.target.value)} />
              </div>
              <div className="w-44">
                <Input type="date" label="TO" value={to} onChange={(e) => setTo(e.target.value)} />
              </div>
            </>
          )}
          {source === 'STOCKTAKE' && (
            <div className="w-72">
              <Select
                label="COMPLETED STOCKTAKE"
                value={recordId}
                onChange={(e) => setRecordId(e.target.value)}
                placeholder="SELECT A STOCKTAKE"
                options={records.map((row) => ({
                  value: row.id,
                  label: `${row.date} · ${row.status} · ${row.lineItems} ITEMS`,
                }))}
              />
            </div>
          )}

          <Button
            size="sm"
            variant="ghost"
            onClick={() => setReloadToken((n) => n + 1)}
            disabled={loading}
            title="RELOAD THE PREVIEW (IT ALSO RELOADS WHEN THE SOURCE OR DATE CHANGES)"
          >
            RELOAD
          </Button>
        </div>

        {recordsError && source === 'STOCKTAKE' && (
          <p className="font-mono text-xs text-danger">{recordsError}</p>
        )}
        {source === 'STOCKTAKE' && !venueId && (
          <p className="font-mono text-xs text-grey-light">SELECT A VENUE IN THE LEFT PANEL</p>
        )}
        {source === 'STOCKTAKE' && venueId && !recordsError && recordsVenueId === venueId && records.length === 0 && (
          <p className="font-mono text-xs text-grey-light">NO COMPLETED STOCKTAKE TO PREVIEW.</p>
        )}

        {loading && <p className="font-mono text-xs text-grey-light loading-cursor">BUILDING PREVIEW</p>}
        {error && <p className="font-mono text-xs text-danger">{error}</p>}

        {preview && !loading && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 border border-grey-mid p-3">
              <Stat label="ITEMS" value={String(preview.totals.items)} />
              <Stat label="WARNINGS" value={String(preview.warnings.length)} />
              <Stat
                label="GOES NEGATIVE"
                value={String(preview.totals.negative)}
                tone={preview.totals.negative > 0 ? 'danger' : 'default'}
              />
              <div>
                <div className="font-mono text-xs uppercase text-grey-light mb-0.5">SOURCES</div>
                <div className="font-mono text-sm text-white truncate">
                  {preview.context.orders != null
                    ? `${preview.context.orders}/${preview.context.ordersScanned ?? preview.context.orders} ORDERS`
                    : preview.context.recordId
                      ? 'STOCKTAKE'
                      : `${preview.context.from ?? ''} → ${preview.context.to ?? ''}`}
                </div>
              </div>
            </div>

            <div className="border border-grey-mid p-2">
              <div className="font-mono text-xs uppercase text-grey-light">PROPOSED POSTING KEY</div>
              <div className="font-mono text-xs text-white break-all">{preview.postingKey}</div>
            </div>

            {preview.warnings.length > 0 && (
              <div className="border border-gold/50 divide-y divide-grey-mid/50">
                {preview.warnings.map((warning, index) => (
                  <div key={`${warning.kind}-${index}`} className="flex items-start gap-2 px-3 py-1.5">
                    <span className="font-mono text-xs uppercase text-gold shrink-0">{warning.kind}</span>
                    <span className="font-mono text-xs text-white">{warning.message}</span>
                  </div>
                ))}
              </div>
            )}

            {preview.lines.length === 0 ? (
              <p className="font-mono text-xs text-grey-light">
                NOTHING TO PREVIEW — NO FINALISED ORDERS WITH MAPPED RECIPES (OR NO COUNTED DIFFERENCE).
              </p>
            ) : (
              <div className="border border-grey-mid overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-grey-mid bg-grey-dark/30">
                      {['ITEM', 'UNIT', 'REQUIRED', 'MOVEMENT', 'ON HAND', 'AFTER'].map((heading) => (
                        <th
                          key={heading}
                          className="font-mono text-xs uppercase text-grey-light px-2 py-1 whitespace-nowrap"
                        >
                          {heading}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-grey-mid/40">
                    {preview.lines.map((line) => (
                      <PreviewRow key={line.inventoryItemId} line={line} />
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <p className="font-mono text-xs text-grey-light">
              THE LEDGER IS AUTHORITATIVE. AN ITEM WITH NO LEDGER ROW OPENS FROM ITS PHYSICAL COUNT
              (OPENING TOTAL QTY).
            </p>
          </div>
        )}
      </div>
    </Drawer>
  )
}

function PreviewRow({ line }: { line: StockPreviewLine }) {
  const tone = line.balanceAfter < 0 ? 'text-danger' : 'text-white'
  return (
    <tr>
      <td className="font-mono text-xs text-white px-2 py-1">{line.name}</td>
      <td className="font-mono text-xs text-grey-light px-2 py-1 whitespace-nowrap">
        {line.unit}
        <span className="ml-1 text-2xs border border-grey-mid px-1 py-px">
          {line.balanceSource === 'LEDGER' ? 'LEDGER' : 'OPENING'}
        </span>
      </td>
      <td className="font-mono text-xs text-grey-light px-2 py-1 text-right whitespace-nowrap">
        {formatStockQty(line.requiredQty, line.unit)}
      </td>
      <td className={`font-mono text-xs px-2 py-1 text-right whitespace-nowrap ${line.movementQty < 0 ? 'text-white' : 'text-success'}`}>
        {formatStockQty(line.movementQty, line.unit)}
      </td>
      <td className="font-mono text-xs text-grey-light px-2 py-1 text-right whitespace-nowrap">
        {formatStockQty(line.onHandQty, line.unit)}
      </td>
      <td className={`font-mono text-xs px-2 py-1 text-right whitespace-nowrap ${tone}`}>
        {formatStockQty(line.balanceAfter, line.unit)}
      </td>
    </tr>
  )
}

function Stat({ label, value, tone = 'default' }: { label: string; value: string; tone?: 'default' | 'danger' }) {
  return (
    <div>
      <div className="font-mono text-xs uppercase text-grey-light mb-0.5">{label}</div>
      <div className={`font-mono text-sm ${tone === 'danger' ? 'text-danger' : 'text-white'}`}>{value}</div>
    </div>
  )
}
