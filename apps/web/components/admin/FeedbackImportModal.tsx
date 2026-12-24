'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import { rowsToPayload, setRowInclude } from '@/lib/import/framework'
import type { ImportExisting, ImportIssue, ImportRow, ImportSummary } from '@/lib/import/types'
import {
  FEEDBACK_CSV_PRESETS,
  feedbackCsvPreset,
  feedbackImportRowSummary,
  parseFeedbackCsv,
  type FeedbackCsvPreset,
  type FeedbackImportValues,
} from '@/lib/feedback-sources'
import { FeedbackStars } from '@/components/admin/FeedbackStars'

const MAX_CSV_FILE_BYTES = 2 * 1024 * 1024

export function FeedbackImportModal({
  isOpen,
  onClose,
  venueId,
  venues,
  onImported,
}: {
  isOpen: boolean
  onClose: () => void
  venueId: string
  venues: { id: string; name: string }[]
  onImported: () => void
}) {
  const defaultVenueId = venueId || venues[0]?.id || ''
  const [targetVenue, setTargetVenue] = useState(defaultVenueId)
  const [preset, setPreset] = useState<FeedbackCsvPreset>('GOOGLE')
  const [rawText, setRawText] = useState('')
  const [existing, setExisting] = useState<ImportExisting[]>([])
  const [existingLoaded, setExistingLoaded] = useState(false)
  const [rows, setRows] = useState<ImportRow<FeedbackImportValues>[]>([])
  const [issues, setIssues] = useState<ImportIssue[]>([])
  const [stage, setStage] = useState<'INPUT' | 'PREVIEW'>('INPUT')
  const [summary, setSummary] = useState<ImportSummary | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const fetchExisting = useCallback(async (v: string): Promise<ImportExisting[]> => {
    const res = await fetch(`/api/admin/feedback/import?venueId=${encodeURIComponent(v)}`)
    const data = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(data.error ?? 'COULD NOT LOAD EXISTING FEEDBACK')
    const list = Array.isArray(data.existing) ? (data.existing as ImportExisting[]) : []
    return list
  }, [])

  useEffect(() => {
    if (!isOpen) return
    setTargetVenue(defaultVenueId)
    setPreset('GOOGLE')
    setRawText('')
    setExisting([])
    setExistingLoaded(false)
    setRows([])
    setIssues([])
    setStage('INPUT')
    setSummary(null)
    setBusy(false)
    setError('')
    if (defaultVenueId) {
      void fetchExisting(defaultVenueId)
        .then((list) => {
          setExisting(list)
          setExistingLoaded(true)
        })
        .catch(() => setError('COULD NOT LOAD EXISTING FEEDBACK'))
    }
  }, [isOpen, defaultVenueId, fetchExisting])

  async function changeVenue(next: string) {
    setTargetVenue(next)
    setExisting([])
    setExistingLoaded(false)
    setStage('INPUT')
    setRows([])
    setSummary(null)
    setError('')
    if (!next) return
    try {
      const list = await fetchExisting(next)
      setExisting(list)
      setExistingLoaded(true)
    } catch {
      setError('COULD NOT LOAD EXISTING FEEDBACK')
    }
  }

  async function loadCsvFile(file: File | undefined) {
    if (!file) return
    if (file.size > MAX_CSV_FILE_BYTES) {
      setError('CSV FILE IS TOO LARGE - MAX 2 MB')
      return
    }
    try {
      setRawText(await file.text())
      setError('')
    } catch {
      setError('COULD NOT READ THE CSV FILE')
    }
  }

  async function preview() {
    setError('')
    if (!rawText.trim()) {
      setError('PASTE A CSV OR LOAD A .CSV FILE FIRST')
      return
    }
    setBusy(true)
    try {
      let currentExisting = existing
      if (!existingLoaded && targetVenue) {
        currentExisting = await fetchExisting(targetVenue)
        setExisting(currentExisting)
        setExistingLoaded(true)
      }
      const result = parseFeedbackCsv(rawText, { preset, existing: currentExisting })
      if ('error' in result) {
        setError(result.error)
        return
      }
      setRows(result.rows)
      setIssues(result.issues)
      setSummary(null)
      setStage('PREVIEW')
    } catch {
      setError('COULD NOT PARSE THE CSV')
    } finally {
      setBusy(false)
    }
  }

  async function commit() {
    setError('')
    if (!targetVenue) {
      setError('SELECT A VENUE FIRST')
      return
    }
    const payloadRows = rowsToPayload(rows)
    if (payloadRows.length === 0) {
      setError('NO ROWS SELECTED FOR IMPORT')
      return
    }
    setBusy(true)
    try {
      const res = await fetch('/api/admin/feedback/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId: targetVenue, rows: payloadRows }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'IMPORT FAILED')
        return
      }
      setSummary(data as ImportSummary)
      onImported()
      // Refresh the existing keys so previewing the same CSV again shows the
      // rows as ALREADY IMPORTED before the server even re-checks them.
      try {
        const refreshed = await fetchExisting(targetVenue)
        setExisting(refreshed)
      } catch {
        // The server still re-checks keys on commit; a stale preview is safe.
      }
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  const includedCount = rows.filter((row) => row.include && row.action !== 'SKIP').length
  const skippedCount = rows.length - includedCount
  const warningCount = issues.filter((issue) => issue.severity !== 'INFO').length
  const activePreset = feedbackCsvPreset(preset)
  const presetOptions = FEEDBACK_CSV_PRESETS.map((entry) => ({ value: entry.key, label: entry.label }))
  const rowLabel = (row: ImportRow<FeedbackImportValues>) => {
    if (row.action !== 'SKIP') return 'NEW'
    if (row.match?.status === 'MATCH') return 'ALREADY IMPORTED'
    if (row.match?.status === 'DUPLICATE_IN_FILE') return 'DUPLICATE'
    return 'SKIPPED'
  }

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="IMPORT FEEDBACK FROM CSV" size="xl">
      <div className="space-y-4">
        {venues.length > 0 && (
          <div className="max-w-sm">
            <Select
              label="IMPORT INTO VENUE"
              aria-label="IMPORT VENUE"
              value={targetVenue}
              onChange={(event) => void changeVenue(event.target.value)}
              options={venues.map((venue) => ({ value: venue.id, label: venue.name }))}
            />
          </div>
        )}

        {stage === 'INPUT' ? (
          <>
            <Select
              label="CSV PRESET"
              aria-label="CSV PRESET"
              value={preset}
              onChange={(event) => setPreset(event.target.value as FeedbackCsvPreset)}
              options={presetOptions}
            />
            <p className="font-mono text-2xs uppercase text-grey-light">{activePreset.description}</p>
            <Textarea
              label="CSV TEXT"
              aria-label="CSV TEXT"
              value={rawText}
              onChange={(event) => setRawText(event.target.value)}
              rows={10}
              placeholder="PASTE CSV HERE (FIRST ROW MUST BE HEADERS)..."
            />
            <div className="flex flex-wrap items-center gap-2">
              <label className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light hover:border-white hover:text-white cursor-pointer transition-colors">
                LOAD .CSV FILE
                <input
                  type="file"
                  accept=".csv,text/csv,.txt,text/plain"
                  className="hidden"
                  aria-label="LOAD .CSV FILE"
                  onChange={(event) => void loadCsvFile(event.target.files?.[0])}
                />
              </label>
              <Button size="sm" onClick={() => void preview()} loading={busy} disabled={busy || !rawText.trim()}>
                PREVIEW
              </Button>
              <Button size="sm" variant="ghost" onClick={onClose}>
                CANCEL
              </Button>
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              PREVIEW FIRST: UNKNOWN RATINGS ARE LEFT BLANK WITH A WARNING, AND ROWS WITHOUT A RECOGNISED DATE ARE
              SKIPPED. RE-IMPORTING THE SAME CSV SKIPS ROWS THAT ALREADY EXIST.
            </p>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-mono text-xs uppercase text-grey-light">
                {activePreset.label} · {rows.length} ROWS · {includedCount} SELECTED · {skippedCount} SKIPPED ·{' '}
                {warningCount} WARNING{warningCount === 1 ? '' : 'S'}
              </p>
              <span className="font-mono text-2xs uppercase text-grey-light">SAMPLE SIZE: {rows.length}</span>
            </div>

            {summary && (
              <div className="border border-success p-3 space-y-1" data-testid="feedback-import-summary">
                <p className="font-mono text-xs uppercase text-success">
                  IMPORTED {summary.created} · SKIPPED {summary.skipped} · WARNINGS {summary.warnings.length}
                </p>
                {summary.warnings.length > 0 && (
                  <ul className="space-y-1">
                    {summary.warnings.map((warning, index) => (
                      <li key={`summary-warning-${index}`} className="font-mono text-2xs uppercase text-warning">
                        {warning}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {issues.filter((issue) => issue.severity !== 'INFO').length > 0 && !summary && (
              <div className="border border-warning p-3 space-y-1" data-testid="feedback-import-warnings">
                <p className="font-mono text-2xs uppercase text-warning">
                  ROW WARNINGS - NOTHING UNKNOWN IS INVENTED
                </p>
                <ul className="space-y-1">
                  {issues
                    .filter((issue) => issue.severity !== 'INFO')
                    .slice(0, 50)
                    .map((issue, index) => (
                      <li key={`${issue.rowId ?? 'row'}-${index}`} className="font-mono text-2xs uppercase text-warning">
                        {issue.rowId ? `${issue.rowId}: ` : ''}
                        {issue.message}
                      </li>
                    ))}
                </ul>
              </div>
            )}

            <div className="border border-grey-mid max-h-[50vh] overflow-y-auto divide-y divide-grey-mid">
              {rows.map((row) => {
                const summaryLine = feedbackImportRowSummary(row.values)
                const skipped = row.action === 'SKIP'
                return (
                  <div key={row.id} className="p-2 space-y-1" data-testid={`feedback-import-row-${row.id}`}>
                    <div className="flex items-center gap-2 flex-wrap">
                      <input
                        type="checkbox"
                        aria-label={`INCLUDE ${row.id}`}
                        checked={row.include}
                        disabled={skipped || Boolean(summary)}
                        onChange={(event) => setRows((prev) => setRowInclude(prev, row.id, event.target.checked))}
                      />
                      <span className="font-mono text-xs uppercase text-white">{summaryLine.title}</span>
                      <span className="font-mono text-xs">
                        <FeedbackStars rating={row.values.rating} ratingScale={row.values.ratingScale} />
                      </span>
                      <span
                        className={`font-mono text-2xs uppercase border px-1.5 py-0.5 ${
                          skipped ? 'border-grey-mid text-grey-light' : 'border-success text-success'
                        }`}
                      >
                        {rowLabel(row)}
                      </span>
                    </div>
                    <p className="font-mono text-2xs uppercase text-grey-light">
                      {[summaryLine.meta, row.values.rating == null ? 'NO RATING' : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                    {row.values.subscores && Object.keys(row.values.subscores).length > 0 && (
                      <div
                        className="flex flex-wrap gap-1"
                        data-testid={`feedback-import-subscores-${row.id}`}
                      >
                        {Object.entries(row.values.subscores).map(([name, score]) => (
                          <span
                            key={name}
                            className="font-mono text-2xs uppercase border border-grey-mid px-1.5 py-0.5 text-grey-light"
                          >
                            {name}: {score}
                          </span>
                        ))}
                      </div>
                    )}
                    {row.issues.length > 0 && (
                      <ul className="space-y-0.5">
                        {row.issues.map((issue, index) => (
                          <li
                            key={`${row.id}-issue-${index}`}
                            className={`font-mono text-2xs uppercase ${
                              issue.severity === 'ERROR' ? 'text-danger' : 'text-warning'
                            }`}
                          >
                            {issue.message}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )
              })}
            </div>

            {error && (
              <p role="alert" className="font-mono text-xs uppercase text-danger">
                {error}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {summary ? (
                <Button onClick={onClose}>DONE</Button>
              ) : (
                <>
                  <Button onClick={() => void commit()} loading={busy} disabled={busy || includedCount === 0}>
                    IMPORT SELECTED
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setStage('INPUT')
                      setSummary(null)
                      setError('')
                    }}
                  >
                    BACK
                  </Button>
                  <Button variant="ghost" onClick={onClose}>
                    CANCEL
                  </Button>
                </>
              )}
            </div>
          </>
        )}

        {stage === 'INPUT' && error && (
          <p role="alert" className="font-mono text-xs uppercase text-danger">
            {error}
          </p>
        )}
      </div>
    </Modal>
  )
}
