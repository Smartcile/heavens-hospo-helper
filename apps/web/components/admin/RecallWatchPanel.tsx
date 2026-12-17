'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/Button'
import {
  MPI_RECALLS_LAYOUT_WARNING,
  MPI_RECALLS_URL,
  recallMatchConfidenceLabel,
  recallMatchKindLabel,
  recallMatchReasonLabel,
  type RecallMatchConfidence,
  type RecallMatchKind,
  type RecallMatchReason,
  type RecallPageStatus,
} from '@/lib/mpi-recalls'

interface RecallMatch {
  recallTitle: string
  recallUrl: string
  kind: RecallMatchKind
  id: string
  name: string
  reason?: RecallMatchReason
  confidence?: RecallMatchConfidence
}

interface RecallCheckResult {
  checkedAt: string
  status?: RecallPageStatus
  recallCount: number
  recalls: { title: string; url: string; year?: string }[]
  matches: RecallMatch[]
  error?: string
  warning?: string
}

export function RecallWatchPanel({ venueId }: { venueId: string | null | undefined }) {
  const [result, setResult] = useState<RecallCheckResult | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  async function check() {
    if (!venueId) return
    setLoading(true)
    setError('')
    try {
      const r = await fetch(`/api/admin/food-safety/recalls/check?venueId=${encodeURIComponent(venueId)}`)
      const data = await r.json().catch(() => null)
      if (!r.ok) {
        setError(String(data?.error ?? 'COULD NOT CHECK THE MPI RECALLS LIST').toUpperCase())
        return
      }
      setResult(data as RecallCheckResult)
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }

  const safeNoMatches =
    !!result &&
    result.matches.length === 0 &&
    result.recallCount > 0 &&
    result.status !== 'UNEXPECTED' &&
    !result.warning &&
    !result.error

  return (
    <div className="border border-grey-mid p-3 space-y-2">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div>
          <h2 className="font-mono text-xs uppercase tracking-wider text-white">RECALL WATCH</h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            CROSS-CHECK SUPPLIERS, INVENTORY AND MENU ITEMS AGAINST THE MPI RECALLED FOOD PRODUCTS LIST
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button size="sm" onClick={check} disabled={loading || !venueId}>
            {loading ? 'CHECKING...' : 'CHECK RECALLS'}
          </Button>
          <a
            href={MPI_RECALLS_URL}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light hover:border-white hover:text-white transition-colors"
          >
            MPI RECALLS LIST ↗
          </a>
        </div>
      </div>

      <p className="font-mono text-2xs uppercase text-warning">
        THE MPI LIST IS THE AUTHORITY - VERIFY BEFORE ACTING.
      </p>

      {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

      {result && (
        <div className="space-y-2">
          <p className="font-mono text-xs text-grey-light">
            CHECKED {result.checkedAt.slice(0, 16).replace('T', ' ')} · {result.recallCount} RECALL
            {result.recallCount === 1 ? '' : 'S'} CHECKED
          </p>
          {result.error && <p className="font-mono text-xs uppercase text-warning">{result.error}</p>}
          {result.warning && !result.error && (
            <p className="font-mono text-xs uppercase text-warning">{result.warning}</p>
          )}
          {result.status === 'UNEXPECTED' && !result.error && !result.warning && (
            <p className="font-mono text-xs uppercase text-warning">{MPI_RECALLS_LAYOUT_WARNING}</p>
          )}
          {result.matches.length === 0 ? (
            safeNoMatches ? (
              <p className="font-mono text-xs text-success">NO MATCHES FOUND</p>
            ) : result.status !== 'UNEXPECTED' && !result.error && !result.warning ? (
              <p className="font-mono text-xs uppercase text-warning">
                NO RECALLS CURRENTLY LISTED - CHECK THE MPI LIST DIRECTLY
              </p>
            ) : null
          ) : (
            <div className="space-y-1">
              {result.matches.map((match, i) => (
                <div key={`${match.recallUrl}-${match.kind}-${match.id}-${i}`} className="border border-warning/50 p-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="font-mono text-xs uppercase text-white">
                      {recallMatchKindLabel(match.kind)}: {match.name}
                    </p>
                    {match.reason && (
                      <span
                        className={`font-mono text-2xs uppercase border px-1 ${
                          match.confidence === 'LOW'
                            ? 'border-warning text-warning'
                            : 'border-grey-mid text-grey-light'
                        }`}
                      >
                        {recallMatchReasonLabel(match.reason)}
                        {match.confidence === 'LOW' ? ` - ${recallMatchConfidenceLabel(match.confidence)}` : ''}
                      </span>
                    )}
                  </div>
                  <a
                    href={match.recallUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="font-mono text-xs uppercase text-info hover:text-white underline"
                  >
                    {match.recallTitle} ↗
                  </a>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
