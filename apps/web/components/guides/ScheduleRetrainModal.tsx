'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { formatWarningDate } from '@/lib/guide-warnings'

export interface RetrainPreview {
  guideId: string
  guideTitle: string
  guideStatus: string
  isTracked: boolean
  changeAt: string
  applicable: number
  willAsk: number
  alreadyCompleted: number
  alreadyRequested: number
  canSchedule: boolean
  blockedReason: string | null
  canAssign?: boolean
}

export interface ScheduleRetrainModalProps {
  /** The guide whose change is being declared significant. */
  guideTitle: string
  /** Preview + schedule endpoint: `/api/admin/guides/<id>/retrain` or the worker mirror. */
  endpoint: string
  /** The auto "what changed" summary from the save, editable before scheduling. */
  initialSummary?: string | null
  onClose: () => void
  /** Called once scheduling succeeded (refresh the guide list). */
  onScheduled?: () => void
}

const FIELD =
  'w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none focus:border-white placeholder:text-grey-light'

/**
 * The prompt between "a guide changed" and "the floor is retrained".
 *
 * NOT NOW writes nothing — no version bump, no significant stamp, no requests,
 * no notice — so a typo can never mass-retrain the venue. SCHEDULE RETRAINING
 * declares THIS change and asks exactly the people the guide applies to.
 */
export function ScheduleRetrainModal({
  guideTitle,
  endpoint,
  initialSummary,
  onClose,
  onScheduled,
}: ScheduleRetrainModalProps) {
  const [loading, setLoading] = useState(true)
  const [preview, setPreview] = useState<RetrainPreview | null>(null)
  const [summary, setSummary] = useState(initialSummary ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ scheduled: number; message: string | null } | null>(null)

  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        const res = await fetch(endpoint)
        if (!res.ok) {
          if (!cancelled) setError('COULD NOT LOAD WHO THIS GUIDE APPLIES TO')
          return
        }
        const data = (await res.json()) as RetrainPreview & { canAssign?: boolean }
        if (!cancelled) setPreview(data)
      } catch {
        if (!cancelled) setError('COULD NOT LOAD WHO THIS GUIDE APPLIES TO')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => { cancelled = true }
  }, [endpoint])

  async function schedule() {
    setSaving(true)
    setError('')
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: summary.trim() || null }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(String(data?.error ?? 'COULD NOT SCHEDULE RETRAINING'))
        return
      }
      setResult({ scheduled: Number(data?.scheduled ?? 0), message: data?.message ?? null })
      onScheduled?.()
    } catch {
      setError('COULD NOT SCHEDULE RETRAINING')
    } finally {
      setSaving(false)
    }
  }

  const blocked =
    preview?.blockedReason ??
    (preview && preview.canAssign === false
      ? 'YOU CANNOT SCHEDULE RETRAINING — ASK A MANAGER WITH TRAINING ACCESS'
      : null)
  const canSchedule = !!preview?.canSchedule && !blocked && !result
  const changeAt = formatWarningDate(preview?.changeAt ?? null)

  return (
    <Modal isOpen onClose={onClose} title="SCHEDULE RETRAINING" size="md">
      <div className="space-y-4">
        <div>
          <p className="font-mono text-xs uppercase text-grey-light">GUIDE</p>
          <p className="font-mono text-sm text-white">{guideTitle}</p>
          <p className="font-mono text-xs text-grey-light">
            THE CONTENT CHANGE IS BEING DECLARED. ONLY PEOPLE THIS GUIDE APPLIES TO ARE ASKED.
          </p>
        </div>

        {loading && <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>}

        {preview && (
          <>
            <div className="grid grid-cols-3 gap-3 border border-grey-mid p-3">
              <div>
                <div className="font-mono text-xs uppercase text-grey-light mb-0.5">WILL BE ASKED</div>
                <div className="font-mono text-lg text-white">{preview.willAsk}</div>
              </div>
              <div>
                <div className="font-mono text-xs uppercase text-grey-light mb-0.5">ALREADY CURRENT</div>
                <div className="font-mono text-lg text-white">{preview.alreadyCompleted}</div>
              </div>
              <div>
                <div className="font-mono text-xs uppercase text-grey-light mb-0.5">ALREADY ASKED</div>
                <div className="font-mono text-lg text-white">{preview.alreadyRequested}</div>
              </div>
            </div>

            <p className="font-mono text-xs uppercase text-grey-light">
              CHANGE DATED {changeAt ?? 'UNKNOWN'} · {preview.applicable} PEOPLE SEE THIS GUIDE
            </p>

            <label className="block space-y-1">
              <span className="font-mono text-xs uppercase text-grey-light">WHAT CHANGED</span>
              <textarea
                value={summary}
                onChange={(e) => setSummary(e.target.value)}
                rows={2}
                placeholder="e.g. NEW GLASS-RINSE STEP ADDED"
                className={FIELD}
              />
            </label>

            {blocked && <p className="font-mono text-xs uppercase text-warning">{blocked}</p>}
            {preview.willAsk === 0 && !blocked && !result && (
              <p className="font-mono text-xs uppercase text-warning">
                NOBODY NEEDS ASKING — EVERYONE WHO SEES THIS GUIDE IS ALREADY CURRENT.
              </p>
            )}
          </>
        )}

        {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

        {result && (
          <p className="font-mono text-xs uppercase text-success">
            {result.scheduled > 0
              ? `RETRAINING SCHEDULED FOR ${result.scheduled} ${result.scheduled === 1 ? 'PERSON' : 'PEOPLE'}.`
              : result.message ?? 'NOTHING WAS SCHEDULED.'}
          </p>
        )}

        <div className="border-t border-grey-mid pt-3 flex items-center gap-2 flex-wrap">
          <Button variant="primary" size="sm" onClick={schedule} loading={saving} disabled={!canSchedule}>
            SCHEDULE RETRAINING
          </Button>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={saving}>
            {result ? 'CLOSE' : 'NOT NOW'}
          </Button>
          <span className="font-mono text-xs uppercase text-grey-light">
            {result
              ? 'THE GUIDE LIST REFRESHES WITH THE NEW REQUESTS.'
              : 'NOT NOW CHANGES NOTHING — NO NOTICE, NO RETRAINING.'}
          </span>
        </div>
      </div>
    </Modal>
  )
}
