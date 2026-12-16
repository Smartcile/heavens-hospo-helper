'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'

// HEALTH for the 4-hour vPermit types. BROWSER checks load the claim page and
// use no parking slot; FULL checks submit a real test claim and use one slot.
// The 5-minute claim pipeline is the app's own save path, not a vendor call.

interface FtpHealthType {
  id: string
  name: string
  healthCheckMode: string
  lastCheckAt: string | null
  lastCheckOk: boolean | null
  lastCheckMessage: string | null
  pipelineCheckAt: string | null
  pipelineCheckOk: boolean | null
  pipelineCheckMessage: string | null
}

function formatDateTime(value: string | null, timezone: string): string {
  if (!value) return '—'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  return new Intl.DateTimeFormat('en-NZ', {
    timeZone: timezone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

export function FtpHealthPanel({
  venueId,
  readOnly: readOnlyProp = false,
}: {
  venueId: string
  /** #424: shared receiver — manual health checks are owner-only. */
  readOnly?: boolean
}) {
  const [types, setTypes] = useState<FtpHealthType[]>([])
  const [timezone, setTimezone] = useState('Pacific/Auckland')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [shared, setShared] = useState(false)
  const [canEdit, setCanEdit] = useState(true)
  const [sharedFrom, setSharedFrom] = useState<{ venueId: string; venueName: string } | null>(null)

  const readOnly = readOnlyProp || shared || canEdit === false
  const sharedBanner =
    readOnly && sharedFrom?.venueName
      ? `SHARED FROM ${sharedFrom.venueName} - MANAGE FREE THE PARKING IN ${sharedFrom.venueName}`
      : null

  const load = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/admin/parking/ftp/types?venueId=${encodeURIComponent(venueId)}`,
      )
      if (!res.ok) {
        setError('COULD NOT LOAD PARKING TYPES')
        return
      }
      const body = await res.json()
      setTypes(body.types ?? [])
      setTimezone(body.timezone || 'Pacific/Auckland')
      if (typeof body.shared === 'boolean') setShared(body.shared)
      if (typeof body.canEdit === 'boolean') setCanEdit(body.canEdit)
      if (body.sharedFrom !== undefined) setSharedFrom(body.sharedFrom)
      setError('')
    } catch {
      setError('COULD NOT LOAD PARKING TYPES')
    }
  }, [venueId])

  useEffect(() => {
    void (async () => {
      setLoading(true)
      await load()
      setLoading(false)
    })()
  }, [load])

  async function runHealth(typeId: string | null, mode: 'BROWSER' | 'FULL') {
    if (readOnly) return
    if (mode === 'FULL' && !window.confirm('FULL CHECK USES ONE REAL PARKING SLOT. CONTINUE?')) {
      return
    }
    setBusy(`health-${typeId ?? 'all'}-${mode}`)
    setMessage('')
    setError('')
    try {
      const res = await fetch('/api/admin/parking/ftp/health', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          ...(typeId ? { typeId } : {}),
          mode,
          confirm: mode === 'FULL' ? true : undefined,
        }),
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(payload.error || 'CHECK FAILED')
        return
      }
      const results = (payload.results ?? []) as { typeName: string; ok: boolean; message: string }[]
      setMessage(
        results.length
          ? results.map((result) => `${result.typeName}: ${result.ok ? 'OK' : result.message}`).join(' · ')
          : 'CHECK COMPLETE',
      )
      await load()
    } catch {
      setError('CHECK FAILED')
    } finally {
      setBusy('')
    }
  }

  if (loading) {
    return <p className="font-mono text-xs text-grey-light loading-cursor">LOADING</p>
  }

  return (
    <div className="space-y-3" id="ftp-health-panel">
      {sharedBanner && (
        <div
          data-testid="ftp-health-shared-banner"
          className="border border-warning/50 bg-warning/10 px-3 py-2 font-mono text-xs uppercase text-warning"
        >
          {sharedBanner}
        </div>
      )}
      <p className="font-mono text-xs text-grey-light">
        BROWSER CHECKS LOAD THE CLAIM PAGE (NO SLOT). FULL CHECKS SUBMIT A REAL TEST CLAIM AND
        USE ONE SLOT. THE CLAIM PIPELINE RUNS EVERY 5 MINUTES AND CHECKS THE APP&apos;S OWN CLAIM
        SAVE PATH — IT NEVER CALLS VPERMIT OR USES A SLOT.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void runHealth(null, 'BROWSER')}
          loading={busy === 'health-all-BROWSER'}
          disabled={readOnly}
        >
          CHECK ALL (BROWSER)
        </Button>
        <Button
          size="sm"
          variant="danger"
          onClick={() => void runHealth(null, 'FULL')}
          loading={busy === 'health-all-FULL'}
          disabled={readOnly}
        >
          CHECK ALL (FULL — USES SLOTS)
        </Button>
        <Button size="sm" variant="ghost" onClick={() => void load()}>
          ↻ RELOAD
        </Button>
      </div>
      <div className="space-y-2">
        {types.length === 0 ? (
          <p className="font-mono text-xs text-grey-light">
            NO PARKING TYPES YET. ADD ONE UNDER 4 HOUR PARKING TYPES.
          </p>
        ) : (
          types.map((type) => (
            <div key={type.id} className="border border-grey-mid p-3 space-y-1">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-mono text-sm text-white">{type.name}</p>
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    {type.lastCheckAt
                      ? `LAST CHECK ${formatDateTime(type.lastCheckAt, timezone)}`
                      : 'NEVER CHECKED'}
                    {type.lastCheckMessage ? ` · ${type.lastCheckMessage}` : ''}
                  </p>
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    CLAIM PIPELINE{' '}
                    {type.pipelineCheckAt
                      ? `${type.pipelineCheckOk === true ? 'OK' : 'FAILED'} · ${formatDateTime(
                          type.pipelineCheckAt,
                          timezone,
                        )}${type.pipelineCheckMessage ? ` · ${type.pipelineCheckMessage}` : ''}`
                      : 'NOT RUN YET'}
                  </p>
                </div>
                <span
                  className={`border px-2 py-0.5 font-mono text-2xs uppercase ${
                    type.lastCheckOk === true
                      ? 'border-success/40 text-success'
                      : type.lastCheckOk === false
                        ? 'border-danger/40 text-danger'
                        : 'border-grey-mid text-grey-light'
                  }`}
                >
                  {type.lastCheckOk === true ? 'OK' : type.lastCheckOk === false ? 'FAILED' : 'UNKNOWN'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => void runHealth(type.id, 'BROWSER')}
                  loading={busy === `health-${type.id}-BROWSER`}
                  disabled={readOnly}
                >
                  BROWSER CHECK
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => void runHealth(type.id, 'FULL')}
                  loading={busy === `health-${type.id}-FULL`}
                  disabled={readOnly}
                >
                  FULL CHECK (USES A SLOT)
                </Button>
              </div>
            </div>
          ))
        )}
      </div>

      {(message || error) && (
        <div className="border-t border-grey-mid pt-2">
          {message && <p className="font-mono text-xs text-success">{message}</p>}
          {error && <p className="font-mono text-xs text-danger">{error}</p>}
        </div>
      )}
    </div>
  )
}
