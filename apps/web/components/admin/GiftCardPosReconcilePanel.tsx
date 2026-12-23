'use client'

// SwiftPOS "used numbers" reconcile panel (#581).
//
// Preview -> apply: DRAFT cards that were already sold/used in SwiftPOS (before
// HHH tracked them) can be marked ISSUED from the existing read-only link
// report. `pointsBalance > 0` (1 point = $1) is preselected; zero-balance and
// unknown-balance numbers are marked manually (row checkboxes or a number
// range). Applying never writes to SwiftPOS, generates no PDF, keeps issuedAt
// blank, and leaves the card read-only in HHH (redeem in SwiftPOS).

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import {
  parseGiftCardNumberRanges,
  selectReconcileCardIdsInRanges,
  type GiftCardPosReconcilePreview,
  type GiftCardPosReconcileSignal,
} from '@/lib/gift-card-pos-reconcile'

const SIGNAL_LABELS: Record<GiftCardPosReconcileSignal, string> = {
  POS_BALANCE: 'POS BALANCE',
  AMBIGUOUS_ZERO: 'ZERO BALANCE — CONFIRM',
  UNKNOWN: 'NO BALANCE DATA',
  NOT_IN_POS: 'NOT IN SWIFT POS',
  AMBIGUOUS: 'AMBIGUOUS MEMBER',
  NOT_CONNECTED: 'POS NOT CONNECTED',
}

const STATE_LABELS: Record<GiftCardPosReconcilePreview['state'], string> = {
  OK: 'CONNECTED',
  NOT_CONNECTED: 'NOT CONNECTED',
  AUTH_FAILED: 'AUTH FAILED',
  NOT_AVAILABLE: 'NOT AVAILABLE',
  IDENTITY_BLOCKED: 'IDENTITY BLOCKED',
  UNAVAILABLE: 'UNAVAILABLE',
}

function fmtCheckedAt(value: string | null): string {
  if (!value) return 'NO POS CHECK PERFORMED'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

function fmtMoney(value: number): string {
  return `$${Number(value ?? 0).toFixed(2)}`
}

function SummaryChip({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
      {`${label}: ${value}`}
    </span>
  )
}

interface ApplyResult {
  error?: string
  reconciled?: number
  skipped?: { number?: string; status?: string }[]
}

export function GiftCardPosReconcilePanel({
  venueId,
  onReconciled,
  bare,
}: {
  venueId: string
  onReconciled?: () => void
  bare?: boolean
}) {
  // Remount per venue so a previous venue's preview/selection can never render
  // beside the next venue's loading or error state.
  return <GiftCardPosReconcilePanelForVenue key={venueId} venueId={venueId} onReconciled={onReconciled} bare={bare} />
}

function GiftCardPosReconcilePanelForVenue({
  venueId,
  onReconciled,
  bare = false,
}: {
  venueId: string
  onReconciled?: () => void
  bare?: boolean
}) {
  const [preview, setPreview] = useState<GiftCardPosReconcilePreview | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [allYears, setAllYears] = useState(false)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [rangeInput, setRangeInput] = useState('')
  const [rangeError, setRangeError] = useState('')
  const [applying, setApplying] = useState(false)
  const [applyError, setApplyError] = useState('')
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
        if (allYears) params.set('allYears', '1')
        if (force) params.set('refresh', '1')
        const res = await fetch(`/api/admin/gift-cards/reconcile-pos?${params.toString()}`)
        const body = (await res.json().catch(() => null)) as
          | (GiftCardPosReconcilePreview & { error?: string })
          | null
        if (seq !== requestSeq.current) return
        if (!res.ok) {
          setError(body?.error ?? `RECONCILE PREVIEW FAILED (${res.status ?? 'ERROR'})`)
          return
        }
        if (!body || typeof body !== 'object' || !Array.isArray(body.rows) || !body.summary) {
          setError('RECONCILE PREVIEW RETURNED AN UNEXPECTED RESPONSE')
          return
        }
        setPreview(body)
        setSelectedIds(new Set(body.rows.filter((row) => row.preselected).map((row) => row.cardId)))
        setRangeError('')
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
    [allYears, venueId],
  )

  useEffect(() => {
    void load()
    return () => {
      requestSeq.current += 1
    }
  }, [load])

  function toggleScope() {
    setAllYears((value) => !value)
    setPreview(null)
    setSelectedIds(new Set())
    setRangeError('')
    setApplyError('')
    setNotice('')
  }

  function toggleRow(cardId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(cardId)) next.delete(cardId)
      else next.add(cardId)
      return next
    })
  }

  function selectRange() {
    if (!preview) return
    const parsed = parseGiftCardNumberRanges(rangeInput)
    if (!parsed.ok) {
      setRangeError(parsed.error)
      return
    }
    const ids = selectReconcileCardIdsInRanges(preview.rows, parsed.ranges)
    if (ids.length === 0) {
      setRangeError('NO DRAFT CARDS IN THAT RANGE')
      return
    }
    setRangeError('')
    setSelectedIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.add(id)
      return next
    })
  }

  async function applySelected() {
    if (!preview || selectedIds.size === 0) return
    const ids = [...selectedIds]
    const confirmText = [
      `MARK ${ids.length} DRAFT CARD${ids.length === 1 ? '' : 'S'} AS USED IN SWIFT POS?`,
      '',
      'THEY BECOME ISSUED (AMOUNT = POS POINTS BALANCE OR $0), NO PDF IS GENERATED, ISSUED DATE STAYS BLANK AND THE CARDS ARE READ-ONLY IN HHH — REDEEM IN SWIFT POS.',
      'NOTHING IS WRITTEN TO SWIFT POS.',
    ].join('\n')
    if (!window.confirm(confirmText)) return
    setApplying(true)
    setApplyError('')
    setNotice('')
    try {
      const res = await fetch(
        `/api/admin/gift-cards/reconcile-pos?venueId=${encodeURIComponent(venueId)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cardIds: ids }),
        },
      )
      const body = (await res.json().catch(() => null)) as ApplyResult | null
      if (!res.ok) {
        setApplyError(body?.error ?? `RECONCILE FAILED (${res.status ?? 'ERROR'})`)
        return
      }
      const reconciled = Number(body?.reconciled ?? 0)
      const skipped = Array.isArray(body?.skipped) ? body!.skipped : []
      setNotice(
        skipped.length > 0
          ? `RECONCILED ${reconciled} CARD${reconciled === 1 ? '' : 'S'} — SKIPPED ${skipped.length}: ${skipped
              .map((row) => `#${row.number ?? '?'} (${row.status ?? '?'})`)
              .join(', ')}`
          : `RECONCILED ${reconciled} CARD${reconciled === 1 ? '' : 'S'} — MARKED USED IN SWIFT POS`,
      )
      setSelectedIds(new Set())
      await load()
      onReconciled?.()
    } catch {
      setApplyError('COULD NOT REACH THE SERVER')
    } finally {
      setApplying(false)
    }
  }

  const content = (
    <>
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            SWIFT POS RECONCILE
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            MARK BLANK DRAFT CARDS ALREADY USED IN SWIFT POS AS ISSUED — NOTHING IS WRITTEN TO
            SWIFT POS. POS POINTS BALANCE {'>'} 0 (1 POINT = $1) IS PRESELECTED; ZERO/UNKNOWN
            BALANCE NUMBERS MUST BE SELECTED MANUALLY.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            onClick={toggleScope}
            disabled={loading || refreshing}
            title="SWITCH BETWEEN THE CURRENT YEAR SERIES AND EVERY YEAR"
          >
            {allYears ? 'CURRENT YEAR ONLY' : 'ALL YEARS'}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => void load(true)}
            disabled={loading || refreshing}
          >
            {refreshing ? 'CHECKING' : '↻ REFRESH'}
          </Button>
        </div>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {loading && !preview && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
      )}

      {preview && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            <SummaryChip
              label="SCOPE"
              value={
                preview.allYears
                  ? 'ALL YEARS'
                  : `${preview.year ?? preview.currentYear} SERIES`
              }
            />
            <SummaryChip label="DRAFTS" value={preview.summary.drafts} />
            <SummaryChip label="POS BALANCE" value={preview.summary.posBalance} />
            <SummaryChip label="ZERO BALANCE" value={preview.summary.ambiguousZero} />
            <SummaryChip label="UNKNOWN" value={preview.summary.unknown} />
            <SummaryChip label="NOT IN POS" value={preview.summary.notInPos} />
            {preview.summary.ambiguous > 0 && (
              <SummaryChip label="AMBIGUOUS" value={preview.summary.ambiguous} />
            )}
            {preview.summary.notConnected > 0 && (
              <SummaryChip label="NOT CONNECTED" value={preview.summary.notConnected} />
            )}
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
                MANUAL SELECTION STILL WORKS — SELECTED CARDS ARE MARKED WITH A $0 AMOUNT SNAPSHOT.
              </p>
            </div>
          )}

          <p className="font-mono text-2xs uppercase text-grey-light">
            {`CHECKED: ${fmtCheckedAt(preview.fetchedAt)}${preview.cached ? ' (CACHED)' : ''}`}
          </p>

          {preview.cardsTruncated && (
            <p className="font-mono text-2xs uppercase text-warning">
              CARDS TRUNCATED — ONLY THE 2,000 HIGHEST-NUMBERED CARDS WERE CHECKED
            </p>
          )}

          <div className="flex items-end gap-2 flex-wrap">
            <div className="flex-1 min-w-[220px]">
              <label
                htmlFor="gift-card-reconcile-range"
                className="font-mono text-xs uppercase text-grey-light block mb-1"
              >
                NUMBER OR RANGE (E.G. 20260001-20260111)
              </label>
              <input
                id="gift-card-reconcile-range"
                type="text"
                value={rangeInput}
                onChange={(e) => setRangeInput(e.target.value)}
                placeholder="20260001-20260111"
                aria-label="CARD NUMBER RANGE"
                className="bg-grey-dark border border-grey-mid text-white font-mono text-xs px-2 py-1 outline-none focus:border-white w-full"
              />
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={selectRange}
              disabled={preview.rows.length === 0}
            >
              SELECT RANGE
            </Button>
          </div>
          {rangeError && <p className="font-mono text-xs text-danger">{rangeError}</p>}

          {preview.rows.length === 0 ? (
            <p className="font-mono text-xs text-grey-light px-1 py-2">
              {preview.allYears
                ? 'NO DRAFT CARDS IN THIS VENUE.'
                : `NO DRAFT CARDS IN THE ${preview.year ?? preview.currentYear} SERIES.`}
            </p>
          ) : (
            <div className="space-y-1 max-h-[420px] overflow-y-auto">
              {preview.rows.map((row) => (
                <label
                  key={row.cardId}
                  className="flex items-center justify-between gap-2 border border-grey-mid px-2 py-1.5 cursor-pointer"
                >
                  <span className="flex items-center gap-2 flex-wrap">
                    <input
                      type="checkbox"
                      aria-label={`SELECT ${row.number}`}
                      checked={selectedIds.has(row.cardId)}
                      onChange={() => toggleRow(row.cardId)}
                      className="bg-grey-dark border border-grey-mid accent-white shrink-0"
                    />
                    <span className="font-mono text-xs text-white">{row.number}</span>
                    <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
                      {SIGNAL_LABELS[row.signal]}
                    </span>
                    {row.linkedManually && (
                      <span className="font-mono text-2xs uppercase border border-info text-info px-1 py-0.5">
                        MANUAL LINK
                      </span>
                    )}
                  </span>
                  <span className="flex items-center gap-2 flex-wrap font-mono text-2xs uppercase text-grey-light">
                    <span>
                      {row.memberNumber === null
                        ? 'NO MATCHED MEMBER'
                        : `MEMBER #${row.memberNumber}`}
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
          )}

          <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              onClick={() => void applySelected()}
              disabled={applying || selectedIds.size === 0}
            >
              {applying ? 'APPLYING' : `APPLY SELECTED (${selectedIds.size})`}
            </Button>
            <span className="font-mono text-2xs uppercase text-grey-light">
              {`${selectedIds.size} SELECTED OF ${preview.summary.drafts} DRAFT CARDS`}
            </span>
          </div>
          {applyError && <p className="font-mono text-xs text-danger">{applyError}</p>}
          {notice && <p className="font-mono text-xs text-success">{notice}</p>}
        </div>
      )}
    </>
  )

  if (bare) return <div className="space-y-3">{content}</div>

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      {content}
    </Panel>
  )
}
