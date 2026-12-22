'use client'

// SwiftPOS missing gift cards panel (#568 Phase 4).
//
// Read-only preview of mapped gift-card-type POS members with no HHH card
// (reuses the cached `/api/members` link report). Rows are selected explicitly
// (nothing is auto-selected) and confirmed in a modal before any card is
// created: ISSUED, amount = POS points balance snapshot (1 point = $1) or $0,
// redeemedAmount 0, issuedAt null, no PDF, POS_RECONCILED history and the #581
// read-only provenance columns. Nothing is written to SwiftPOS.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import type {
  GiftCardPosMissingBalanceSignal,
  GiftCardPosMissingPreview,
  GiftCardPosMissingRow,
} from '@/lib/gift-card-pos-missing'

const STATE_LABELS: Record<GiftCardPosMissingPreview['state'], string> = {
  OK: 'CONNECTED',
  NOT_CONNECTED: 'NOT CONNECTED',
  AUTH_FAILED: 'AUTH FAILED',
  NOT_AVAILABLE: 'NOT AVAILABLE',
  IDENTITY_BLOCKED: 'IDENTITY BLOCKED',
  UNAVAILABLE: 'UNAVAILABLE',
}

const SIGNAL_LABELS: Record<GiftCardPosMissingBalanceSignal, string> = {
  POS_BALANCE: 'POS BALANCE',
  ZERO_BALANCE: 'ZERO BALANCE',
  UNKNOWN: 'NO BALANCE DATA',
}

function fmtMoney(value: number): string {
  const amount = Math.abs(value).toFixed(2)
  return value < 0 ? `-$${amount}` : `$${amount}`
}

function fmtCheckedAt(value: string | null): string {
  if (!value) return 'NO POS CHECK PERFORMED'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

function SummaryChip({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
      {`${label}: ${value}`}
    </span>
  )
}

interface SkippedRow {
  memberNumber?: number
  number?: string
  reason?: string
}

interface CreateResult {
  error?: string
  created?: number
  skipped?: SkippedRow[]
}

export function GiftCardPosMissingPanel({
  venueId,
  onCreated,
}: {
  venueId: string
  onCreated?: () => void
}) {
  // Remount per venue so a previous venue's preview/selection can never render
  // beside the next venue's loading or error state.
  return <GiftCardPosMissingPanelForVenue key={venueId} venueId={venueId} onCreated={onCreated} />
}

function GiftCardPosMissingPanelForVenue({
  venueId,
  onCreated,
}: {
  venueId: string
  onCreated?: () => void
}) {
  const [preview, setPreview] = useState<GiftCardPosMissingPreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [modalOpen, setModalOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')
  const [notice, setNotice] = useState('')
  const requestSeq = useRef(0)

  const load = useCallback(
    async (force = false) => {
      const seq = ++requestSeq.current
      if (force) setRefreshing(true)
      else setLoading(true)
      setError('')
      try {
        const params = new URLSearchParams({ venueId })
        if (force) params.set('refresh', '1')
        const res = await fetch(`/api/admin/gift-cards/missing-pos?${params.toString()}`)
        const body = (await res.json().catch(() => null)) as
          | (GiftCardPosMissingPreview & { error?: string })
          | null
        if (seq !== requestSeq.current) return
        if (!res.ok) {
          setError(body?.error ?? `MISSING CARDS PREVIEW FAILED (${res.status ?? 'ERROR'})`)
          return
        }
        if (!body || typeof body !== 'object' || !Array.isArray(body.rows) || !body.summary) {
          setError('MISSING CARDS PREVIEW RETURNED AN UNEXPECTED RESPONSE')
          return
        }
        setPreview(body)
        setSelected(new Set())
      } catch {
        if (seq !== requestSeq.current) return
        setError('COULD NOT REACH THE SERVER')
      } finally {
        if (seq === requestSeq.current) {
          setLoading(false)
          setRefreshing(false)
        }
      }
    },
    [venueId],
  )

  useEffect(() => {
    void load()
    return () => {
      requestSeq.current += 1
    }
  }, [load])

  function toggleRow(memberNumber: number) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(memberNumber)) next.delete(memberNumber)
      else next.add(memberNumber)
      return next
    })
  }

  function selectAllCreatable() {
    if (!preview) return
    setSelected(new Set(preview.rows.filter((row) => row.creatable).map((row) => row.memberNumber)))
  }

  function clearSelection() {
    setSelected(new Set())
  }

  async function confirmCreate() {
    if (!preview || selected.size === 0) return
    setCreating(true)
    setCreateError('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/missing-pos?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ memberNumbers: [...selected] }),
        },
      )
      const body = (await res.json().catch(() => null)) as CreateResult | null
      if (!res.ok) {
        setCreateError(body?.error ?? `CREATE FAILED (${res.status ?? 'ERROR'})`)
        return
      }
      const created = Number(body?.created ?? 0)
      const skipped = Array.isArray(body?.skipped) ? body!.skipped : []
      setNotice(
        skipped.length > 0
          ? `CREATED ${created} GIFT CARD${created === 1 ? '' : 'S'} — SKIPPED ${skipped.length}: ${skipped
              .map((row) => `#${row.number ?? row.memberNumber ?? '?'} (${row.reason ?? '?'})`)
              .join(', ')}`
          : `CREATED ${created} GIFT CARD${created === 1 ? '' : 'S'} FROM SWIFT POS`,
      )
      setModalOpen(false)
      setSelected(new Set())
      await load()
      onCreated?.()
    } catch {
      setCreateError('COULD NOT REACH THE SERVER')
    } finally {
      setCreating(false)
    }
  }

  const selectedRows: GiftCardPosMissingRow[] = preview
    ? preview.rows.filter((row) => selected.has(row.memberNumber))
    : []
  const selectedAmount = selectedRows.reduce((total, row) => total + row.amount, 0)

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            SWIFT POS MISSING CARDS
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SWIFT POS GIFT-CARD MEMBERS WITH NO HHH CARD. SELECT AND CONFIRM TO CREATE THEM AS
            ISSUED — AMOUNT = POS POINTS BALANCE (1 POINT = $1) OR $0, NO PDF, NOTHING IS WRITTEN
            TO SWIFT POS.
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void load(true)}
          disabled={loading || refreshing}
        >
          {refreshing ? 'CHECKING' : '↻ REFRESH'}
        </Button>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {loading && !preview && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      )}

      {preview && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            <SummaryChip label="MISSING" value={preview.summary.missing} />
            <SummaryChip label="CREATABLE" value={preview.summary.creatable} />
            {preview.summary.collisions > 0 && (
              <SummaryChip label="COLLISIONS" value={preview.summary.collisions} />
            )}
            <SummaryChip label="WITH BALANCE" value={preview.summary.posBalance} />
            <SummaryChip label="ZERO BALANCE" value={preview.summary.zeroBalance} />
            <SummaryChip label="NO BALANCE DATA" value={preview.summary.unknownBalance} />
          </div>

          {preview.state !== 'OK' && (
            <div className="border border-warning px-2 py-1.5 space-y-0.5">
              <p className="font-mono text-xs uppercase text-warning">
                {`SWIFT POS: ${STATE_LABELS[preview.state] ?? preview.state}`}
              </p>
              {preview.error && (
                <p className="font-mono text-xs text-grey-light">{preview.error}</p>
              )}
              <p className="font-mono text-2xs uppercase text-grey-light">
                MISSING CARDS NEED A LIVE SWIFT POS READ — REFRESH WHEN CONNECTED.
              </p>
            </div>
          )}

          <p className="font-mono text-2xs uppercase text-grey-light">
            {`CHECKED: ${fmtCheckedAt(preview.fetchedAt)}${preview.cached ? ' (CACHED)' : ''}`}
          </p>

          {preview.rows.length === 0 ? (
            <p className="font-mono text-xs text-grey-light px-1 py-2">
              {preview.state === 'OK'
                ? 'NO MISSING SWIFT POS GIFT CARDS.'
                : 'NO MISSING CARDS AVAILABLE UNTIL SWIFT POS IS CONNECTED.'}
            </p>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={selectAllCreatable}
                  disabled={preview.summary.creatable === 0}
                >
                  SELECT ALL CREATABLE
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={clearSelection}
                  disabled={selected.size === 0}
                >
                  CLEAR
                </Button>
                <span className="font-mono text-2xs uppercase text-grey-light">
                  {`${selected.size} SELECTED OF ${preview.summary.creatable} CREATABLE`}
                </span>
              </div>
              <div className="space-y-1 max-h-[420px] overflow-y-auto">
                {preview.rows.map((row) => (
                  <label
                    key={row.memberNumber}
                    className={`flex items-center justify-between gap-2 border border-grey-mid px-2 py-1.5 flex-wrap ${
                      row.creatable ? 'cursor-pointer' : 'opacity-70'
                    }`}
                  >
                    <span className="flex items-center gap-2 flex-wrap">
                      <input
                        type="checkbox"
                        aria-label={`SELECT ${row.number}`}
                        checked={selected.has(row.memberNumber)}
                        disabled={!row.creatable}
                        onChange={() => toggleRow(row.memberNumber)}
                        className="bg-grey-dark border border-grey-mid accent-white shrink-0"
                      />
                      <span className="font-mono text-xs text-white">{row.number}</span>
                      <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
                        {SIGNAL_LABELS[row.signal]}
                      </span>
                      {row.collision && (
                        <span className="font-mono text-2xs uppercase border border-danger text-danger px-1.5 py-0.5">
                          {row.collision.deleted
                            ? `COLLISION: DELETED ${row.collision.status}`
                            : `COLLISION: ${row.collision.status}`}
                        </span>
                      )}
                    </span>
                    <span className="flex items-center gap-2 flex-wrap font-mono text-2xs uppercase text-grey-light">
                      <span>
                        {`TYPE ${row.membershipType ?? '?'} / STATUS ${row.membershipStatus ?? '?'}`}
                      </span>
                      <span>
                        {row.pointsBalance === null
                          ? 'POINTS: NOT PROVIDED'
                          : `POINTS: ${fmtMoney(row.pointsBalance)}`}
                      </span>
                      <span className="text-white">{`AMOUNT ${fmtMoney(row.amount)}`}</span>
                    </span>
                  </label>
                ))}
              </div>
            </>
          )}

          <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              onClick={() => {
                setCreateError('')
                setNotice('')
                setModalOpen(true)
              }}
              disabled={creating || selected.size === 0}
            >
              {`CREATE SELECTED (${selected.size})`}
            </Button>
            <span className="font-mono text-2xs uppercase text-grey-light">
              EXPLICIT PREVIEW / CONFIRM — NOTHING IS AUTO-CREATED.
            </span>
          </div>
          {notice && <p className="font-mono text-xs text-success">{notice}</p>}
        </div>
      )}

      {modalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70"
          onClick={() => {
            if (!creating) setModalOpen(false)
          }}
        >
          <Panel
            padding="xl"
            className="w-full max-w-md space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-mono text-sm uppercase tracking-widest text-white">
              CREATE MISSING SWIFT POS CARDS
            </h3>
            <p className="font-mono text-xs uppercase text-white">
              {`CREATE ${selected.size} GIFT CARD${selected.size === 1 ? '' : 'S'} AS ISSUED?`}
            </p>
            <p className="font-mono text-xs uppercase text-grey-light">
              {`TOTAL AMOUNT ${fmtMoney(selectedAmount)} — EACH CARD IS CREATED ISSUED WITH AMOUNT = POS POINTS BALANCE (1 POINT = $1) OR $0, REDEEMED $0, ISSUED DATE BLANK, NO PDF, POS_RECONCILED HISTORY AND THE USED IN SWIFT POS READ-ONLY FLAG. NOTHING IS WRITTEN TO SWIFT POS.`}
            </p>
            {createError && <p className="font-mono text-xs text-danger">{createError}</p>}
            <div className="border-t border-grey-mid pt-3 flex items-center justify-end gap-2">
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setModalOpen(false)}
                disabled={creating}
              >
                CANCEL
              </Button>
              <Button size="sm" loading={creating} onClick={() => void confirmCreate()}>
                {`CONFIRM CREATE (${selected.size})`}
              </Button>
            </div>
          </Panel>
        </div>
      )}
    </Panel>
  )
}
