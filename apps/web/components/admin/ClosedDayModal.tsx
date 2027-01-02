'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import {
  CLOSED_DAY_AREAS,
  CLOSED_DAY_AREA_CONSEQUENCES,
  CLOSED_DAY_AREA_LABELS,
  REOPEN_CLOSED_DAY_COPY,
  areasFromFlags,
  buildClosedDayImpactCopy,
  normaliseClosedLabel,
  type ClosedDayAreas,
  type ClosedDayImpact,
} from '@/lib/closed-days'

export type ClosedDayModalMode = 'CLOSE' | 'EDIT' | 'REOPEN'

export interface ClosedDayModalValues {
  label: string | null
  areas: ClosedDayAreas
}

export interface ClosedDayModalProps {
  isOpen?: boolean
  mode: ClosedDayModalMode
  venueId: string
  date: string
  initialLabel?: string | null
  initialAreas?: Partial<ClosedDayAreas> | null
  /** Budget grid: a closed day always projects to budget, so BUDGET is locked on. */
  lockBudget?: boolean
  busy?: boolean
  error?: string
  onClose: () => void
  onConfirm: (values: ClosedDayModalValues) => void | Promise<void>
}

const TITLES: Record<ClosedDayModalMode, string> = {
  CLOSE: 'CLOSE DAY',
  EDIT: 'EDIT CLOSED DAY',
  REOPEN: 'REOPEN DAY',
}

const CONFIRM_LABELS: Record<ClosedDayModalMode, string> = {
  CLOSE: 'CLOSE DAY',
  EDIT: 'SAVE CHANGES',
  REOPEN: 'REOPEN DAY',
}

export function ClosedDayModal({
  isOpen = true,
  mode,
  venueId,
  date,
  initialLabel = null,
  initialAreas = null,
  lockBudget = false,
  busy = false,
  error = '',
  onClose,
  onConfirm,
}: ClosedDayModalProps) {
  const [label, setLabel] = useState(initialLabel ?? '')
  const [areas, setAreas] = useState<ClosedDayAreas>(() => {
    const seed = areasFromFlags(initialAreas ?? undefined)
    return lockBudget ? { ...seed, budget: true } : seed
  })
  const [impact, setImpact] = useState<ClosedDayImpact | null>(null)
  const [previewError, setPreviewError] = useState('')

  useEffect(() => {
    if (!isOpen || !venueId || !date) return
    let cancelled = false
    setImpact(null)
    setPreviewError('')
    const params = new URLSearchParams({ venueId, date })
    fetch(`/api/admin/closed-days/preview?${params.toString()}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('PREVIEW FAILED'))))
      .then((data: { impact?: ClosedDayImpact } | null) => {
        if (cancelled) return
        if (data && typeof data === 'object' && data.impact && typeof data.impact === 'object') {
          setImpact(data.impact)
        }
      })
      .catch(() => {
        if (!cancelled) setPreviewError('COULD NOT LOAD THE IMPACT PREVIEW')
      })
    return () => { cancelled = true }
  }, [isOpen, venueId, date])

  const reopened = mode === 'REOPEN'
  const effectiveAreas: ClosedDayAreas = lockBudget ? { ...areas, budget: true } : areas

  function toggleArea(area: keyof ClosedDayAreas) {
    if (reopened) return
    if (lockBudget && area === 'budget') return
    setAreas((prev) => ({ ...prev, [area]: !prev[area] }))
  }

  function confirm() {
    if (reopened) {
      onConfirm({ label: initialLabel ?? null, areas: effectiveAreas })
      return
    }
    onConfirm({ label: normaliseClosedLabel(label), areas: effectiveAreas })
  }

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`${TITLES[mode]} — ${date}`}
      size="md"
      zClassName="z-[70]"
    >
      <div className="space-y-4">
        <p className="font-mono text-xs uppercase text-grey-light">
          {reopened
            ? 'REOPENING THIS DAY RESTORES NORMAL OPERATIONS. REVIEW WHAT CHANGES:'
            : 'THIS CLOSED DAY APPLIES TO EVERY SELECTED AREA. DESELECT ANY AREA THAT STAYS OPERATIONAL.'}
        </p>

        {reopened ? (
          initialLabel ? (
            <div className="font-mono text-xs uppercase text-white">{initialLabel}</div>
          ) : null
        ) : (
          <label className="block space-y-1">
            <span className="font-mono text-xs uppercase tracking-wider text-grey-light">LABEL (OPTIONAL)</span>
            <input
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              aria-label="CLOSED DAY LABEL"
              placeholder="E.G. CHRISTMAS DAY"
              maxLength={80}
              className="w-full bg-black border border-grey-mid text-white font-mono text-xs uppercase px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light"
            />
          </label>
        )}

        <div className="space-y-2">
          {CLOSED_DAY_AREAS.map((area) => {
            const locked = lockBudget && area === 'budget'
            return (
              <label
                key={area}
                className={`flex items-start gap-2 border border-grey-mid p-2 ${
                  locked || reopened ? 'opacity-80' : 'cursor-pointer'
                }`}
              >
                <input
                  type="checkbox"
                  aria-label={`AFFECT ${CLOSED_DAY_AREA_LABELS[area]}`}
                  checked={effectiveAreas[area]}
                  disabled={reopened || locked}
                  onChange={() => toggleArea(area)}
                  className="mt-0.5 accent-danger"
                />
                <span className="min-w-0">
                  <span className="block font-mono text-xs uppercase text-white">
                    {CLOSED_DAY_AREA_LABELS[area]}
                    {locked && <span className="ml-2 text-grey-light">(LOCKED FOR BUDGET)</span>}
                  </span>
                  <span className="block font-mono text-2xs uppercase text-grey-light">
                    {CLOSED_DAY_AREA_CONSEQUENCES[area]}
                  </span>
                </span>
              </label>
            )
          })}
        </div>

        {reopened && (
          <p className="font-mono text-2xs uppercase text-warning border border-warning/40 bg-warning/10 p-2">
            {REOPEN_CLOSED_DAY_COPY}
          </p>
        )}

        <div className="border border-grey-mid p-2 space-y-1" data-testid="closed-day-impact">
          <div className="font-mono text-xs uppercase tracking-wider text-grey-light">WHAT THIS AFFECTS</div>
          {impact ? (
            buildClosedDayImpactCopy(impact).map((line) => (
              <p key={line} className="font-mono text-2xs uppercase text-white">{line}</p>
            ))
          ) : previewError ? (
            <p className="font-mono text-2xs uppercase text-warning">{previewError}</p>
          ) : (
            <p className="font-mono text-2xs uppercase text-grey-light">LOADING IMPACT…</p>
          )}
        </div>

        {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

        <div className="flex gap-2 pt-1">
          <Button size="sm" onClick={confirm} loading={busy}>{CONFIRM_LABELS[mode]}</Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>CANCEL</Button>
        </div>
      </div>
    </Modal>
  )
}
