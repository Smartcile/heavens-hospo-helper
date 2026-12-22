'use client'

// SwiftPOS gift-card activity sync panel (#568 Phase 3, #595).
//
// Shows the persisted last-sync state (status/trigger/duration, APPLIED /
// SKIPPED / CONFLICT / UNMAPPED counts), unmapped finalisers, drift rows and
// the last error from `GET /api/admin/gift-cards/pos-sync`. PREVIEW performs
// read-only vendor GETs + a pure plan (writes nothing); SYNC NOW confirms and
// applies. Nothing is ever written to SwiftPOS.

import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Panel } from '@/components/ui/Panel'
import type {
  GiftCardPosDriftRow,
  GiftCardPosPreview,
  GiftCardPosSyncRunView,
  GiftCardPosSyncStatus,
  GiftCardPosUnmappedFinaliser,
} from '@/lib/gift-card-pos-activity'

function fmtMoney(value: number): string {
  const amount = Math.abs(value).toFixed(2)
  return value < 0 ? `-$${amount}` : `$${amount}`
}

function fmtDelta(value: number): string {
  return value > 0 ? `+$${value.toFixed(2)}` : `-$${Math.abs(value).toFixed(2)}`
}

function fmtDateTime(value: string | null): string {
  if (!value) return 'NEVER'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value
  return `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC`
}

function fmtDuration(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  if (value < 1000) return ` — ${value}MS`
  return ` — ${(value / 1000).toFixed(1)}S`
}

function SummaryChip({ label, value }: { label: string; value: number | string }) {
  return (
    <span className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light">
      {`${label}: ${value}`}
    </span>
  )
}

const RUN_STATUS_COLORS: Record<string, string> = {
  COMPLETE: 'text-success',
  PARTIAL: 'text-warning',
  FAILED: 'text-danger',
  RUNNING: 'text-info',
  SKIPPED: 'text-grey-light',
}

function LastRunLine({ run }: { run: GiftCardPosSyncRunView | null }) {
  if (!run) {
    return (
      <p className="font-mono text-2xs uppercase text-grey-light">NO SYNC HAS RUN YET.</p>
    )
  }
  return (
    <p className="font-mono text-2xs uppercase text-grey-light">
      {`LAST RUN: ${run.status} — ${run.trigger} — ${fmtDateTime(run.startedAt)}${fmtDuration(run.durationMs)}${
        run.triggeredByName ? ` — BY ${run.triggeredByName}` : ''
      }`}
    </p>
  )
}

function UnmappedList({ rows }: { rows: readonly GiftCardPosUnmappedFinaliser[] }) {
  if (rows.length === 0) {
    return (
      <p className="font-mono text-2xs uppercase text-grey-light">
        NO UNMAPPED FINALISERS.
      </p>
    )
  }
  return (
    <div className="space-y-1">
      {rows.map((row) => (
        <div
          key={row.mediaType}
          className="flex items-center justify-between gap-2 flex-wrap border border-warning/60 px-2 py-1"
        >
          <span className="font-mono text-2xs uppercase text-warning">
            {`MEDIA ${row.mediaType}${row.mediaDescription ? ` — ${row.mediaDescription}` : ''}`}
          </span>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {`${row.events} EVENT${row.events === 1 ? '' : 'S'} — ${fmtMoney(row.amount)}`}
          </span>
        </div>
      ))}
      <p className="font-mono text-2xs uppercase text-grey-light">
        MAP EACH FINALISER TO A FUNDING SOURCE IN SETTINGS → SWIFT POS → GIFT CARDS.
      </p>
    </div>
  )
}

function DriftList({ rows }: { rows: readonly GiftCardPosDriftRow[] }) {
  if (rows.length === 0) {
    return (
      <p className="font-mono text-2xs uppercase text-grey-light">NO BALANCE DRIFT.</p>
    )
  }
  return (
    <div className="space-y-1">
      {rows.map((row) => (
        <div
          key={`${row.cardId ?? 'pending'}-${row.number}`}
          className={`flex items-center justify-between gap-2 flex-wrap border px-2 py-1 ${
            row.negativeBalance ? 'border-danger' : 'border-warning/60'
          }`}
        >
          <span className="font-mono text-2xs uppercase text-white">
            {`CARD #${row.number}`}
          </span>
          <span className="font-mono text-2xs uppercase text-grey-light">
            {`LOCAL ${fmtMoney(row.localBalance)} / SWIFT POS ${fmtMoney(row.posBalance)} (Δ ${fmtDelta(row.delta)})`}
          </span>
        </div>
      ))}
    </div>
  )
}

function PreviewBlock({ preview }: { preview: GiftCardPosPreview }) {
  return (
    <div className="border border-grey-mid px-3 py-2 space-y-2">
      <p className="font-mono text-2xs uppercase text-info tracking-wider">
        PREVIEW — READ ONLY, NOTHING WRITTEN
      </p>
      <div className="flex flex-wrap gap-1.5">
        <SummaryChip label="TO APPLY" value={preview.fetch.applied} />
        <SummaryChip label="SKIPPED" value={preview.fetch.skipped} />
        <SummaryChip label="CONFLICT" value={preview.fetch.conflicts} />
        <SummaryChip label="UNMAPPED" value={preview.fetch.unmapped} />
        <SummaryChip label="EVENTS" value={preview.fetch.eventsTotal} />
        <SummaryChip label="DUPLICATES" value={preview.fetch.duplicates} />
        <SummaryChip label="ROWS" value={preview.fetch.fetchedRows} />
      </div>
      <p className="font-mono text-2xs uppercase text-grey-light">
        {`WINDOW FROM ${fmtDateTime(preview.windowFrom)} — ${preview.fetch.pages} PAGE${preview.fetch.pages === 1 ? '' : 'S'}${
          preview.fetch.pageCapReached ? ' — PAGE CAP REACHED' : ''
        }`}
      </p>
      {preview.unmapped.length > 0 && (
        <div className="space-y-1">
          <p className="font-mono text-2xs uppercase text-grey-light">UNMAPPED FINALISERS</p>
          <UnmappedList rows={preview.unmapped} />
        </div>
      )}
      {preview.drift.length > 0 && (
        <div className="space-y-1">
          <p className="font-mono text-2xs uppercase text-grey-light">BALANCE DRIFT</p>
          <DriftList rows={preview.drift} />
        </div>
      )}
      {preview.sample.length > 0 && (
        <div className="space-y-1 max-h-[220px] overflow-y-auto">
          <p className="font-mono text-2xs uppercase text-grey-light">SAMPLE EVENTS</p>
          {preview.sample.slice(0, 12).map((row) => (
            <div
              key={row.externalKey}
              className="flex items-center justify-between gap-2 flex-wrap font-mono text-2xs uppercase"
            >
              <span className="text-white">
                {`${row.kind}${row.cardNumber ? ` #${row.cardNumber}` : ''} ${fmtMoney(row.amount)}`}
              </span>
              <span className="text-grey-light">
                {`${row.status}${row.reason ? ` (${row.reason})` : ''}${row.fundingSource ? ` — ${row.fundingLabel ?? row.fundingSource}` : ''}`}
              </span>
            </div>
          ))}
        </div>
      )}
      {preview.warnings.length > 0 && (
        <div className="space-y-0.5">
          {preview.warnings.slice(0, 6).map((warning) => (
            <p key={warning} className="font-mono text-2xs uppercase text-warning">
              {warning}
            </p>
          ))}
        </div>
      )}
    </div>
  )
}

interface ActionFailure {
  error?: string
  state?: string
  build?: string
  run?: GiftCardPosSyncRunView
}

export function GiftCardPosSyncPanel({
  venueId,
  onSynced,
}: {
  venueId: string
  onSynced?: () => void
}) {
  // Remount per venue so a previous venue's preview/error never renders
  // beside the next venue's loading state.
  return <GiftCardPosSyncPanelForVenue key={venueId} venueId={venueId} onSynced={onSynced} />
}

function GiftCardPosSyncPanelForVenue({
  venueId,
  onSynced,
}: {
  venueId: string
  onSynced?: () => void
}) {
  const [status, setStatus] = useState<GiftCardPosSyncStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [preview, setPreview] = useState<GiftCardPosPreview | null>(null)
  const [previewing, setPreviewing] = useState(false)
  const [applying, setApplying] = useState(false)
  const [actionError, setActionError] = useState('')
  const [notice, setNotice] = useState('')
  const requestSeq = useRef(0)

  const load = useCallback(
    async (force = false) => {
      const seq = ++requestSeq.current
      if (force) setRefreshing(true)
      else setLoading(true)
      setError('')
      try {
        const res = await fetch(
          `/api/admin/gift-cards/pos-sync?venueId=${encodeURIComponent(venueId)}`,
        )
        const body = (await res.json().catch(() => null)) as
          | (GiftCardPosSyncStatus & { error?: string })
          | null
        if (seq !== requestSeq.current) return
        if (!res.ok) {
          setError(body?.error ?? `GIFT-CARD ACTIVITY STATUS FAILED (${res.status})`)
          return
        }
        if (
          !body ||
          typeof body !== 'object' ||
          typeof body.state !== 'string' ||
          typeof body.venueId !== 'string'
        ) {
          setError('GIFT-CARD ACTIVITY STATUS RETURNED AN UNEXPECTED RESPONSE')
          return
        }
        setStatus(body)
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

  const busy = loading || refreshing || previewing || applying
  const canRun =
    !busy &&
    status !== null &&
    (status.state === 'READY' || status.state === 'LAST_FAILED')

  async function runPreview() {
    if (!canRun) return
    setPreviewing(true)
    setActionError('')
    setNotice('')
    try {
      const res = await fetch('/api/admin/gift-cards/pos-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'PREVIEW', venueId }),
      })
      const body = (await res.json().catch(() => null)) as
        | { preview?: GiftCardPosPreview; error?: string }
        | null
      if (!res.ok) {
        setPreview(null)
        setActionError(body?.error ?? `PREVIEW FAILED (${res.status})`)
        return
      }
      if (!body?.preview || !body.preview.fetch) {
        setActionError('PREVIEW RETURNED AN UNEXPECTED RESPONSE')
        return
      }
      setPreview(body.preview)
    } catch {
      setActionError('COULD NOT REACH THE SERVER')
    } finally {
      setPreviewing(false)
    }
  }

  async function runApply() {
    if (!canRun) return
    const confirmed = window.confirm(
      [
        'RUN SWIFT POS GIFT-CARD ACTIVITY SYNC NOW?',
        '',
        'APPLIES NEW GIFT-CARD PURCHASES, REDEMPTIONS AND REVERSALS FROM THE SWIFTDOSNET FEED TO HHH CARDS.',
        'NOTHING IS WRITTEN TO SWIFT POS.',
      ].join('\n'),
    )
    if (!confirmed) return
    setApplying(true)
    setActionError('')
    setNotice('')
    try {
      const res = await fetch('/api/admin/gift-cards/pos-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'APPLY', venueId }),
      })
      const body = (await res.json().catch(() => null)) as
        | { run?: GiftCardPosSyncRunView; error?: string }
        | null
      if (!res.ok) {
        setActionError(body?.error ?? `SYNC FAILED (${res.status})`)
        await load(true)
        return
      }
      const run = body?.run
      if (!run) {
        setActionError('SYNC RETURNED AN UNEXPECTED RESPONSE')
        return
      }
      setPreview(null)
      setNotice(
        `SYNC ${run.status} — APPLIED ${run.applied}, SKIPPED ${run.skipped}, CONFLICT ${run.conflicts}, UNMAPPED ${run.unmapped}`,
      )
      await load(true)
      onSynced?.()
    } catch {
      setActionError('COULD NOT REACH THE SERVER')
    } finally {
      setApplying(false)
    }
  }

  const lastRun = status?.lastRun ?? null
  const counts = {
    applied: lastRun?.applied ?? 0,
    skipped: lastRun?.skipped ?? 0,
    conflicts: lastRun?.conflicts ?? 0,
    unmapped: lastRun?.unmapped ?? 0,
  }

  return (
    <Panel variant="outline" padding="lg" className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs font-bold uppercase text-white tracking-wider">
            SWIFT POS GIFT-CARD ACTIVITY
          </h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SYNCS SWIFTPOS PURCHASES, REDEMPTIONS AND REVERSALS INTO HHH CARDS FROM THE
            READ-ONLY SWIFTDOSNET ACTIVITY FEED. NOTHING IS WRITTEN TO SWIFT POS.
          </p>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void load(true)}
          disabled={loading || refreshing || applying}
        >
          {refreshing ? 'CHECKING' : '↻ REFRESH'}
        </Button>
      </div>

      {error && <p className="font-mono text-xs text-danger">{error}</p>}
      {loading && !status && !error && (
        <p className="font-mono text-xs text-grey-light loading-cursor">LOADING ACTIVITY</p>
      )}

      {status && (
        <div className="space-y-3">
          <div className="flex flex-wrap gap-1.5">
            <SummaryChip label="LAST SYNC" value={fmtDateTime(status.persistence.lastSuccessAt ?? lastRun?.startedAt ?? null)} />
            <SummaryChip label="APPLIED" value={counts.applied} />
            <SummaryChip label="SKIPPED" value={counts.skipped} />
            <SummaryChip label="CONFLICT" value={counts.conflicts} />
            <SummaryChip label="UNMAPPED" value={counts.unmapped} />
          </div>

          {status.state !== 'READY' && (
            <div
              className={`border px-2 py-1.5 space-y-0.5 ${
                status.state === 'LAST_FAILED'
                  ? 'border-warning'
                  : status.state === 'RUNNING'
                    ? 'border-info'
                    : 'border-warning'
              }`}
            >
              <p className="font-mono text-xs uppercase text-warning">
                {`SWIFT POS GIFT-CARD ACTIVITY: ${status.state.replace(/_/g, ' ')}`}
              </p>
              {status.stateMessage && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  {status.stateMessage}
                </p>
              )}
            </div>
          )}

          <div className="space-y-0.5">
            <LastRunLine run={lastRun} />
            {lastRun && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                {`EVENTS ${lastRun.eventsTotal} / ROWS ${lastRun.fetchedRows} / PAGES ${lastRun.pages} / CALLS ${lastRun.calls}`}
              </p>
            )}
            {status.persistence.lastSuccessAt && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                {`LAST SUCCESS: ${fmtDateTime(status.persistence.lastSuccessAt)} — CURSORS: PURCHASE ${status.persistence.purchaseCursor ?? '—'} / REDEMPTION ${status.persistence.redemptionCursor ?? '—'}`}
              </p>
            )}
            {lastRun?.error && (
              <p className="font-mono text-xs text-danger">{`LAST ERROR: ${lastRun.error}`}</p>
            )}
            {!lastRun?.error && status.persistence.lastError && (
              <p className="font-mono text-xs text-danger">{`LAST ERROR: ${status.persistence.lastError}`}</p>
            )}
          </div>

          <div className="space-y-1">
            <p className="font-mono text-2xs uppercase text-grey-light tracking-wider">
              UNMAPPED FINALISERS
            </p>
            <UnmappedList rows={status.unmapped} />
          </div>

          <div className="space-y-1">
            <p className="font-mono text-2xs uppercase text-grey-light tracking-wider">
              BALANCE DRIFT (HHH vs SWIFT POS POINTS)
            </p>
            <DriftList rows={status.drift} />
          </div>

          {status.warnings.length > 0 && (
            <div className="space-y-0.5">
              <p className="font-mono text-2xs uppercase text-grey-light tracking-wider">
                LAST RUN WARNINGS
              </p>
              {status.warnings.slice(0, 8).map((warning) => (
                <p key={warning} className="font-mono text-2xs uppercase text-warning">
                  {warning}
                </p>
              ))}
            </div>
          )}

          <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => void runPreview()}
              disabled={!canRun}
              title={
                canRun
                  ? 'READ-ONLY PREVIEW — FETCHES THE FEED AND PLANS WITHOUT WRITING'
                  : 'ENABLE THE MAPPING AND CONNECT SWIFT POS FIRST'
              }
            >
              {previewing ? 'PREVIEWING' : 'PREVIEW'}
            </Button>
            <Button
              size="sm"
              onClick={() => void runApply()}
              disabled={!canRun}
              title={
                canRun
                  ? 'APPLY THE SWIFT POS GIFT-CARD ACTIVITY FEED'
                  : 'ENABLE THE MAPPING AND CONNECT SWIFT POS FIRST'
              }
            >
              {applying ? 'SYNCING' : 'SYNC NOW'}
            </Button>
            <span className="font-mono text-2xs uppercase text-grey-light">
              PREVIEW IS READ-ONLY. SYNC NOW WRITES HHH CARDS ONLY — NEVER SWIFT POS.
            </span>
          </div>

          {actionError && <p className="font-mono text-xs text-danger">{actionError}</p>}
          {notice && <p className="font-mono text-xs text-success">{notice}</p>}
          {preview && <PreviewBlock preview={preview} />}
        </div>
      )}
    </Panel>
  )
}
