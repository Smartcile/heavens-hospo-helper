'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'
import { ProgressBar } from '@/components/ui/ProgressBar'
import { canRevertTipsShareIssue, type TipsProgress, type TipsShareValue } from '@/lib/tips'

interface WorkerNote {
  id: string
  body: string
  createdAt: string
}

type TipsShareWithNotes = TipsShareValue & { notes?: WorkerNote[] }

interface TipsPeriodView {
  id: string
  label: string | null
  fromDate: string
  toDate: string
  notes: string | null
  fullyIssuedAt: string | null
  poolTotal: number
  progress: TipsProgress
  shares: TipsShareWithNotes[]
}

interface WorkerTipsClientProps {
  /** `performance.tips.approve` (PLANNED → APPROVED). */
  canApprove: boolean
  /** `performance.tips.issue` (APPROVED → ISSUED). */
  canIssue: boolean
}

function money(n: number): string {
  const value = Number.isFinite(n) ? n : 0
  return `$${value.toLocaleString('en-NZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

const day = (iso: string) => (iso ? iso.slice(0, 10) : '')

const STATUS_TONE: Record<string, string> = {
  PLANNED: 'border-grey-mid text-grey-light',
  APPROVED: 'border-warning text-warning',
  ISSUED: 'border-success text-success',
  FULLY_ISSUED: 'border-success text-success',
}

export function WorkerTipsClient({ canApprove, canIssue }: WorkerTipsClientProps) {
  const [periods, setPeriods] = useState<TipsPeriodView[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [showNotes, setShowNotes] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [flash, setFlash] = useState('')
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkNote, setBulkNote] = useState('')
  const [bulkBusy, setBulkBusy] = useState(false)
  const [bulkError, setBulkError] = useState('')
  const [revertShare, setRevertShare] = useState<TipsShareWithNotes | null>(null)
  const [revertReason, setRevertReason] = useState('')
  const [revertError, setRevertError] = useState('')
  const [revertBusy, setRevertBusy] = useState(false)

  const load = useCallback(async (withNotes: boolean) => {
    const r = await fetch(`/api/worker/tips${withNotes ? '?notes=1' : ''}`).catch(() => null)
    if (!r) {
      setError('COULD NOT CONNECT')
      setLoading(false)
      return
    }
    if (r.status === 403) {
      setError('ACCESS DENIED — MANAGERS ONLY')
      setLoading(false)
      return
    }
    if (!r.ok) {
      setError('COULD NOT LOAD TIPS')
      setLoading(false)
      return
    }
    const data = await r.json().catch(() => ({ periods: [] }))
    const list: TipsPeriodView[] = Array.isArray(data?.periods) ? data.periods : []
    setPeriods(list)
    setSelectedId((prev) => {
      if (prev && list.some((p) => p.id === prev)) return prev
      return list[0]?.id ?? null
    })
    setError('')
    setLoading(false)
  }, [])

  useEffect(() => {
    void load(showNotes)
  }, [load, showNotes])

  function clearNote(shareId: string | undefined) {
    if (!shareId) return
    setNotes((prev) => {
      const next = { ...prev }
      delete next[shareId]
      return next
    })
  }

  async function approve(share: TipsShareValue) {
    setBusyId(share.id ?? null)
    setError('')
    setFlash('')
    const r = await fetch(`/api/worker/tips/${share.id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: notes[share.id ?? ''] ?? '' }),
    }).catch(() => null)
    setBusyId(null)
    if (!r || !r.ok) {
      const body = r ? await r.json().catch(() => ({})) : {}
      setError(body.error || 'COULD NOT APPROVE')
      return
    }
    clearNote(share.id)
    await load(showNotes)
  }

  async function issue(share: TipsShareValue) {
    setBusyId(share.id ?? null)
    setError('')
    setFlash('')
    const r = await fetch(`/api/worker/tips/${share.id}/issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: notes[share.id ?? ''] ?? '' }),
    }).catch(() => null)
    setBusyId(null)
    if (!r || !r.ok) {
      const body = r ? await r.json().catch(() => ({})) : {}
      setError(body.error || 'COULD NOT MARK ISSUED')
      return
    }
    clearNote(share.id)
    await load(showNotes)
  }

  async function approveAll() {
    const period = periods.find((p) => p.id === selectedId) ?? periods[0] ?? null
    if (!period) return
    setBulkBusy(true)
    setBulkError('')
    const r = await fetch(`/api/worker/tips/periods/${period.id}/approve-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ note: bulkNote }),
    }).catch(() => null)
    setBulkBusy(false)
    if (!r || !r.ok) {
      const body = r ? await r.json().catch(() => ({})) : {}
      setBulkError(body.error || 'COULD NOT APPROVE ALL')
      return
    }
    const data = await r.json().catch(() => ({}))
    setFlash(`${data.approved ?? 0} APPROVED · ${data.skipped ?? 0} SKIPPED`)
    setBulkOpen(false)
    setBulkNote('')
    await load(showNotes)
  }

  function openRevert(share: TipsShareWithNotes) {
    setRevertShare(share)
    setRevertReason('')
    setRevertError('')
    setFlash('')
    setError('')
  }

  async function revert() {
    if (!revertShare?.id) return
    const reason = revertReason.trim()
    if (!reason) {
      setRevertError('A REASON IS REQUIRED')
      return
    }
    setRevertBusy(true)
    setRevertError('')
    const r = await fetch(`/api/worker/tips/${revertShare.id}/revert-issue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    }).catch(() => null)
    setRevertBusy(false)
    if (!r || !r.ok) {
      const body = r ? await r.json().catch(() => ({})) : {}
      setRevertError(body.error || 'COULD NOT REVERT')
      return
    }
    setFlash(`${revertShare.name} REVERTED TO APPROVED`)
    setRevertShare(null)
    setRevertReason('')
    await load(showNotes)
  }

  const selected = periods.find((p) => p.id === selectedId) ?? periods[0] ?? null
  // Mirrors `isTipsPeriodLocked`: any payout locks the whole period, so approval
  // (per person or APPROVE ALL) is refused until the period is reopened.
  const locked = !!selected && selected.progress.issuedCount > 0

  return (
    <div className="min-h-screen bg-black p-4 pb-28">
      <div className="mx-auto max-w-3xl space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h1 className="font-mono text-xl font-bold uppercase tracking-widest text-white">TIPS</h1>
            <p className="font-mono text-xs uppercase tracking-wider text-grey-light">
              MANAGER ISSUANCE DESK — APPROVE, THEN MARK EACH PERSON AS PAID
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowNotes((prev) => !prev)}
            aria-pressed={showNotes}
            className="h-11 border border-grey-mid px-3 font-mono text-xs uppercase text-grey-light transition-colors hover:border-white hover:text-white"
          >
            {showNotes ? 'HIDE NOTES' : 'SHOW NOTES'}
          </button>
        </div>

        {loading ? (
          <p className="font-mono text-sm text-grey-light loading-cursor">LOADING</p>
        ) : error && periods.length === 0 ? (
          <Panel>
            <p className="font-mono text-sm text-danger">{error}</p>
          </Panel>
        ) : periods.length === 0 ? (
          <Panel>
            <p className="font-mono text-sm text-grey-light">NO TIPS PERIODS YET.</p>
          </Panel>
        ) : (
          <>
            {periods.length > 1 && (
              <div className="flex flex-wrap gap-1">
                {periods.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSelectedId(p.id)
                      setFlash('')
                      setBulkOpen(false)
                    }}
                    className={`h-11 border px-2 font-mono text-xs uppercase transition-colors ${
                      p.id === selected?.id
                        ? 'border-white bg-grey-dark text-white'
                        : 'border-grey-mid text-grey-light hover:border-white'
                    }`}
                  >
                    {p.label || `${day(p.fromDate)} → ${day(p.toDate)}`}
                  </button>
                ))}
              </div>
            )}

            {selected && (
              <Panel className="space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-mono text-sm font-bold uppercase text-white">
                      {selected.label || `${day(selected.fromDate)} → ${day(selected.toDate)}`}
                    </h2>
                    <p className="font-mono text-xs text-grey-light">
                      {day(selected.fromDate)} → {day(selected.toDate)} · POOL {money(selected.poolTotal)}
                    </p>
                    <p className="mt-1 font-mono text-xs uppercase text-grey-light">
                      {selected.progress.planned} PLANNED · {selected.progress.approved} APPROVED ·{' '}
                      {selected.progress.issuedCount} ISSUED
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-2">
                    <span
                      className={`border px-2 py-1 font-mono text-xs uppercase ${
                        STATUS_TONE[selected.progress.stage] ?? STATUS_TONE.PLANNED
                      }`}
                    >
                      {selected.progress.stage.replace('_', ' ')}
                    </span>
                    {canApprove && !locked && selected.progress.planned > 0 && (
                      <Button
                        size="lg"
                        variant="ghost"
                        className="h-11"
                        onClick={() => {
                          setBulkError('')
                          setBulkNote('')
                          setBulkOpen(true)
                        }}
                      >
                        APPROVE ALL ({selected.progress.planned})
                      </Button>
                    )}
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between font-mono text-xs uppercase text-grey-light">
                    <span>ISSUED</span>
                    <span>
                      {selected.progress.issuedCount} / {selected.progress.total}
                    </span>
                  </div>
                  <ProgressBar value={selected.progress.issuedCount} max={Math.max(1, selected.progress.total)} />
                </div>

                {flash && (
                  <p className="border border-success px-3 py-2 font-mono text-xs uppercase text-success">
                    {flash}
                  </p>
                )}

                {selected.progress.stage === 'FULLY_ISSUED' && (
                  <p className="border border-success px-3 py-2 font-mono text-xs uppercase text-success">
                    FULLY ISSUED — EVERY PERSON HAS BEEN MARKED PAID.
                  </p>
                )}

                <div className="space-y-2">
                  {selected.shares.length === 0 ? (
                    <p className="font-mono text-sm text-grey-light">NOBODY ON THIS PERIOD YET.</p>
                  ) : (
                    selected.shares.map((share) => (
                      <div key={share.id} className="border border-grey-mid p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <span className="font-mono text-sm font-bold uppercase text-white">{share.name}</span>
                            <span className="ml-2 font-mono text-xs text-grey-light">
                              {share.departmentName ? `${share.departmentName} · ` : ''}
                              {share.hours} HRS · WEIGHT {share.shareWeight}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm text-white">{money(share.amount)}</span>
                            <span
                              className={`border px-1.5 py-0.5 font-mono text-xs uppercase ${
                                STATUS_TONE[share.status] ?? STATUS_TONE.PLANNED
                              }`}
                            >
                              {share.status.replace('_', ' ')}
                            </span>
                          </div>
                        </div>

                        {share.approvalNote && (
                          <p className="mt-1 font-mono text-xs text-grey-light">APPROVAL: {share.approvalNote}</p>
                        )}
                        {share.issueNote && (
                          <p className="mt-1 font-mono text-xs text-grey-light">ISSUE: {share.issueNote}</p>
                        )}

                        {showNotes && (
                          share.notes && share.notes.length > 0 ? (
                            <div className="mt-1 space-y-0.5 border-l border-grey-mid pl-2">
                              {share.notes.map((note) => (
                                <p key={note.id} className="font-mono text-xs text-grey-light">
                                  {note.body}
                                </p>
                              ))}
                            </div>
                          ) : (
                            <p className="mt-1 font-mono text-xs text-grey-light">NO NOTES.</p>
                          )
                        )}

                        {share.status === 'PLANNED' && canApprove && !locked && (
                          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end">
                            <Input
                              label="Approval note (optional)"
                              value={notes[share.id ?? ''] ?? ''}
                              onChange={(e) =>
                                setNotes((prev) => ({ ...prev, [share.id ?? '']: e.target.value }))
                              }
                              placeholder="APPROVED BY PHONE"
                              aria-label={`Approval note for ${share.name}`}
                            />
                            <Button
                              size="lg"
                              variant="ghost"
                              className="h-11"
                              onClick={() => approve(share)}
                              loading={busyId === share.id}
                              disabled={!!busyId}
                            >
                              APPROVE
                            </Button>
                          </div>
                        )}

                        {share.status === 'APPROVED' && canIssue && (
                          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:items-end">
                            <Input
                              label="Note (optional)"
                              value={notes[share.id ?? ''] ?? ''}
                              onChange={(e) =>
                                setNotes((prev) => ({ ...prev, [share.id ?? '']: e.target.value }))
                              }
                              placeholder="CASH HANDED"
                              aria-label={`Issue note for ${share.name}`}
                            />
                            <Button
                              size="lg"
                              className="h-11"
                              onClick={() => issue(share)}
                              loading={busyId === share.id}
                              disabled={!!busyId}
                            >
                              MARK ISSUED
                            </Button>
                          </div>
                        )}

                        {canRevertTipsShareIssue(share.status) && canIssue && (
                          <div className="mt-2">
                            <Button
                              size="lg"
                              variant="ghost"
                              className="h-11"
                              onClick={() => openRevert(share)}
                              disabled={!!busyId}
                            >
                              REVERT TO APPROVED
                            </Button>
                          </div>
                        )}
                      </div>
                    ))
                  )}
                </div>

                {error && <p className="font-mono text-sm text-danger">{error}</p>}
              </Panel>
            )}
          </>
        )}
      </div>

      {bulkOpen && selected && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md space-y-3 border border-grey-mid bg-grey-dark p-4">
            <div className="font-mono text-xs font-bold uppercase tracking-widest text-white">
              APPROVE ALL ({selected.progress.planned})?
            </div>
            <p className="font-sans text-xs text-grey-light">
              This approves every PLANNED share on this period. Approval is the first stage only —
              each person still has to be marked paid.
            </p>
            <Input
              label="Bulk note (optional)"
              value={bulkNote}
              onChange={(e) => setBulkNote(e.target.value)}
              placeholder="APPROVED BY PHONE"
              aria-label="Bulk approval note"
            />
            {bulkError && <p className="font-mono text-xs text-danger">{bulkError}</p>}
            <div className="flex gap-2 pt-1">
              <Button
                size="lg"
                variant="ghost"
                className="h-11 flex-1"
                onClick={() => setBulkOpen(false)}
                disabled={bulkBusy}
              >
                CANCEL
              </Button>
              <Button size="lg" className="h-11 flex-1" onClick={approveAll} loading={bulkBusy}>
                CONFIRM
              </Button>
            </div>
          </div>
        </div>
      )}

      {revertShare && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="w-full max-w-md space-y-3 border border-grey-mid bg-grey-dark p-4">
            <div className="font-mono text-xs font-bold uppercase tracking-widest text-white">
              REVERT {revertShare.name} · {money(revertShare.amount)}?
            </div>
            <p className="border border-danger px-2 py-1 font-mono text-xs uppercase text-danger">
              ONLY IF THE MONEY WAS NOT HANDED OUT. THIS MARKS THE PAYOUT BACK TO APPROVED.
            </p>
            <Input
              label="Reason (required)"
              value={revertReason}
              onChange={(e) => setRevertReason(e.target.value)}
              placeholder="MARKED ISSUED BY MISTAKE"
              aria-label="Revert reason"
            />
            {revertError && <p className="font-mono text-xs text-danger">{revertError}</p>}
            <div className="flex gap-2 pt-1">
              <Button
                size="lg"
                variant="ghost"
                className="h-11 flex-1"
                onClick={() => setRevertShare(null)}
                disabled={revertBusy}
              >
                CANCEL
              </Button>
              <Button
                size="lg"
                variant="danger"
                className="h-11 flex-1"
                onClick={revert}
                loading={revertBusy}
              >
                REVERT
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
