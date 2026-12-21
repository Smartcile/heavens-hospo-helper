'use client'

// SOURCES tab inside /admin/feedback (#539). Per-venue source connectors:
// configured public URL + ENABLE + SAVE + SYNC NOW, last sync/error/next retry,
// recent SyncLog FEEDBACK runs. RESDIARY is a CSV-only note. Writes are guarded
// server-side by feedback.inbox.import and venue scope.

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'
import { Select } from '@/components/ui/Select'
import {
  CONNECTOR_SOURCES,
  CONNECTOR_SOURCE_INFO,
  CONNECTOR_UNOFFICIAL_NOTICE,
  RESDIARY_CSV_ONLY_NOTE,
  connectorResultLabel,
  connectorStatusLabel,
  type ConnectorSyncCounts,
  type FeedbackConnectorSource,
} from '@/lib/feedback-connectors'

interface ConnectorCardState {
  id: string | null
  source: FeedbackConnectorSource
  url: string
  isEnabled: boolean
  lastAttemptAt: string | null
  lastSyncAt: string | null
  lastStatus: string | null
  lastError: string | null
  lastResult: ConnectorSyncCounts | null
  consecutiveFailures: number
  nextAttemptAt: string | null
}

interface RecentRun {
  id: string
  status: string
  message: string
  externalId: string | null
  createdAt: string
}

interface ConnectorsResponse {
  venueId?: string
  connectors?: Array<Partial<ConnectorCardState> & { source: FeedbackConnectorSource }>
  resdiary?: { csvOnly: boolean; note: string }
  notice?: string
  recentRuns?: RecentRun[]
  error?: string
}

function emptyCard(source: FeedbackConnectorSource): ConnectorCardState {
  return {
    id: null,
    source,
    url: '',
    isEnabled: false,
    lastAttemptAt: null,
    lastSyncAt: null,
    lastStatus: null,
    lastError: null,
    lastResult: null,
    consecutiveFailures: 0,
    nextAttemptAt: null,
  }
}

function emptyCards(): Record<FeedbackConnectorSource, ConnectorCardState> {
  const out = {} as Record<FeedbackConnectorSource, ConnectorCardState>
  for (const source of CONNECTOR_SOURCES) out[source] = emptyCard(source)
  return out
}

function cardsFromResponse(response: ConnectorsResponse): Record<FeedbackConnectorSource, ConnectorCardState> {
  const out = {} as Record<FeedbackConnectorSource, ConnectorCardState>
  for (const source of CONNECTOR_SOURCES) {
    const row = response.connectors?.find((entry) => entry.source === source)
    out[source] = row ? { ...emptyCard(source), ...row, source } : emptyCard(source)
  }
  return out
}

function formatWhen(value: string | null | undefined): string {
  if (!value) return 'NEVER'
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return 'UNKNOWN'
  return d.toISOString().slice(0, 16).replace('T', ' ')
}

function syncResultLine(result: {
  status?: string
  fetched?: number
  created?: number
  skipped?: number
  warnings?: number
  error?: string | null
}): string {
  if (result.status === 'ERROR' || result.error) return result.error ?? 'SYNC FAILED'
  if (result.status === 'SKIPPED') return 'SYNC SKIPPED'
  return `SYNCED · FETCHED ${result.fetched ?? 0} · NEW ${result.created ?? 0} · SKIPPED ${result.skipped ?? 0} · WARNINGS ${result.warnings ?? 0}`
}

export function FeedbackConnectorsPanel({
  venueId,
  venues,
  role,
}: {
  venueId: string
  venues: { id: string; name: string }[]
  role: string
}) {
  const initialVenue = venueId || venues[0]?.id || ''
  const [selectedVenue, setSelectedVenue] = useState(initialVenue)
  const [cards, setCards] = useState<Record<FeedbackConnectorSource, ConnectorCardState>>(emptyCards)
  const [notice, setNotice] = useState(CONNECTOR_UNOFFICIAL_NOTICE)
  const [resdiaryNote, setResdiaryNote] = useState(RESDIARY_CSV_ONLY_NOTE)
  const [recentRuns, setRecentRuns] = useState<RecentRun[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [savingSource, setSavingSource] = useState<FeedbackConnectorSource | null>(null)
  const [syncingSource, setSyncingSource] = useState<FeedbackConnectorSource | null>(null)
  const [cardMessages, setCardMessages] = useState<Partial<Record<FeedbackConnectorSource, string>>>({})
  const [cardErrors, setCardErrors] = useState<Partial<Record<FeedbackConnectorSource, string>>>({})

  useEffect(() => {
    if (venueId) setSelectedVenue(venueId)
  }, [venueId])

  const load = useCallback(async (venue: string) => {
    if (!venue) {
      setLoading(false)
      setCards(emptyCards())
      setRecentRuns([])
      setCardMessages({})
      setCardErrors({})
      setError('SELECT A VENUE TO CONFIGURE SOURCES')
      return
    }
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/admin/feedback/connectors?venueId=${encodeURIComponent(venue)}`)
      const data = (await res.json().catch(() => ({}))) as ConnectorsResponse
      if (!res.ok) {
        setError(data.error ?? 'COULD NOT LOAD SOURCES')
        // Never leave the previous venue's connector ids/URLs on screen.
        setCards(emptyCards())
        setRecentRuns([])
        return
      }
      setCards(cardsFromResponse(data))
      setNotice(data.notice || CONNECTOR_UNOFFICIAL_NOTICE)
      setResdiaryNote(data.resdiary?.note || RESDIARY_CSV_ONLY_NOTE)
      setRecentRuns(Array.isArray(data.recentRuns) ? data.recentRuns : [])
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
      setCards(emptyCards())
      setRecentRuns([])
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    // Clear the previous venue's cards/messages immediately on venue switch
    // (and before the first load) so stale connector ids are never actionable.
    setCards(emptyCards())
    setRecentRuns([])
    setCardMessages({})
    setCardErrors({})
    void load(selectedVenue)
  }, [load, selectedVenue])

  function updateCard(source: FeedbackConnectorSource, patch: Partial<ConnectorCardState>) {
    setCards((prev) => ({ ...prev, [source]: { ...prev[source], ...patch } }))
  }

  function clearCardFeedback(source: FeedbackConnectorSource) {
    setCardMessages((prev) => ({ ...prev, [source]: '' }))
    setCardErrors((prev) => ({ ...prev, [source]: '' }))
  }

  async function save(source: FeedbackConnectorSource) {
    if (!selectedVenue) {
      setError('SELECT A VENUE TO CONFIGURE SOURCES')
      return
    }
    clearCardFeedback(source)
    setSavingSource(source)
    try {
      const res = await fetch('/api/admin/feedback/connectors', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId: selectedVenue,
          source,
          url: cards[source].url,
          isEnabled: cards[source].isEnabled,
        }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        connector?: Partial<ConnectorCardState> & { source: FeedbackConnectorSource }
        error?: string
      }
      if (!res.ok) {
        setCardErrors((prev) => ({ ...prev, [source]: data.error ?? 'COULD NOT SAVE THE SOURCE' }))
        return
      }
      if (data.connector) {
        updateCard(source, { ...emptyCard(source), ...data.connector, source })
      }
      setCardMessages((prev) => ({ ...prev, [source]: 'SAVED' }))
    } catch {
      setCardErrors((prev) => ({ ...prev, [source]: 'COULD NOT CONNECT - TRY AGAIN' }))
    } finally {
      setSavingSource(null)
    }
  }

  async function syncNow(source: FeedbackConnectorSource) {
    const card = cards[source]
    if (!selectedVenue || !card.id) return
    clearCardFeedback(source)
    setSyncingSource(source)
    try {
      const res = await fetch(`/api/admin/feedback/connectors/${encodeURIComponent(card.id)}/sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ venueId: selectedVenue }),
      })
      const data = (await res.json().catch(() => ({}))) as {
        status?: string
        fetched?: number
        created?: number
        skipped?: number
        warnings?: number
        error?: string | null
        result?: { status?: string; fetched?: number; created?: number; skipped?: number; warnings?: number; error?: string | null }
      }
      if (!res.ok) {
        setCardErrors((prev) => ({ ...prev, [source]: data.error ?? 'SYNC FAILED' }))
        return
      }
      if (data.status === 'ERROR' || data.error) {
        setCardErrors((prev) => ({ ...prev, [source]: data.error ?? 'SYNC FAILED' }))
      } else {
        setCardMessages((prev) => ({ ...prev, [source]: syncResultLine(data) }))
      }
      await load(selectedVenue)
    } catch {
      setCardErrors((prev) => ({ ...prev, [source]: 'COULD NOT CONNECT - TRY AGAIN' }))
    } finally {
      setSyncingSource(null)
    }
  }

  const lockedVenue = role !== 'ADMIN'

  return (
    <div className="space-y-4">
      <Panel padding="lg" className="space-y-2">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2 className="font-mono text-sm uppercase tracking-widest text-white">SOURCES</h2>
            <p className="font-mono text-2xs uppercase text-grey-light">
              SCHEDULED AUTO-IMPORT CONNECTORS · DAILY 09:00 · ONE REQUEST PER SOURCE PER RUN
            </p>
          </div>
          {venues.length > 1 && (
            <Select
              label="VENUE"
              aria-label="SOURCES VENUE"
              value={selectedVenue}
              disabled={lockedVenue}
              onChange={(event) => setSelectedVenue(event.target.value)}
              options={venues.map((venue) => ({ value: venue.id, label: venue.name }))}
            />
          )}
        </div>
        <p
          data-testid="feedback-connectors-notice"
          className="font-mono text-2xs uppercase border border-warning px-3 py-2 text-warning"
        >
          {notice}
        </p>
      </Panel>

      {error && (
        <p role="alert" className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger">
          {error}
        </p>
      )}

      {loading ? (
        <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING SOURCES</p>
      ) : (
        <div className="space-y-3">
          {CONNECTOR_SOURCES.map((source) => {
            const card = cards[source]
            const info = CONNECTOR_SOURCE_INFO[source]
            const busy = savingSource === source || syncingSource === source
            return (
              <Panel key={source} padding="lg" className="space-y-3" data-testid={`feedback-connector-${source}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-mono text-xs uppercase tracking-widest text-white">{info.label}</h3>
                    <p className="font-mono text-2xs uppercase text-grey-light">{info.description}</p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-2xs uppercase">
                    <span
                      className={`border px-1.5 py-0.5 ${
                        card.isEnabled ? 'border-success text-success' : 'border-grey-mid text-grey-light'
                      }`}
                    >
                      {card.isEnabled ? 'ENABLED' : 'DISABLED'}
                    </span>
                    {card.lastStatus && (
                      <span
                        className={`border px-1.5 py-0.5 ${
                          card.lastStatus === 'SUCCESS'
                            ? 'border-success text-success'
                            : card.lastStatus === 'ERROR'
                              ? 'border-danger text-danger'
                              : 'border-grey-mid text-grey-light'
                        }`}
                      >
                        {connectorStatusLabel(card.lastStatus)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-end gap-3">
                  <Input
                    label="PROFILE URL"
                    aria-label={`${source} URL`}
                    value={card.url}
                    onChange={(event) => updateCard(source, { url: event.target.value })}
                    placeholder={info.placeholder}
                    className="min-w-[280px] flex-1"
                    disabled={busy}
                  />
                  <label className="flex items-center gap-2 pb-2 font-mono text-2xs uppercase text-grey-light">
                    <input
                      type="checkbox"
                      aria-label={`ENABLE ${source}`}
                      checked={card.isEnabled}
                      disabled={busy}
                      onChange={(event) => updateCard(source, { isEnabled: event.target.checked })}
                    />
                    ENABLE
                  </label>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || !selectedVenue}
                    loading={savingSource === source}
                    onClick={() => void save(source)}
                  >
                    SAVE
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy || !card.id || !card.isEnabled || !selectedVenue}
                    loading={syncingSource === source}
                    onClick={() => void syncNow(source)}
                  >
                    SYNC NOW
                  </Button>
                </div>

                {!card.id && (
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    SAVE AND ENABLE THIS SOURCE TO RUN A MANUAL SYNC.
                  </p>
                )}

                <div className="space-y-0.5 font-mono text-2xs uppercase text-grey-light">
                  <p>
                    LAST SYNC: {formatWhen(card.lastSyncAt)}
                    {card.lastStatus ? ` · ${connectorStatusLabel(card.lastStatus)}` : ''}
                    {card.lastResult ? ` · ${connectorResultLabel(card.lastResult)}` : ''}
                  </p>
                  {card.lastAttemptAt && <p>LAST ATTEMPT: {formatWhen(card.lastAttemptAt)}</p>}
                  {card.nextAttemptAt && <p>NEXT RETRY: {formatWhen(card.nextAttemptAt)}</p>}
                  {card.consecutiveFailures > 0 && (
                    <p className="text-warning">CONSECUTIVE FAILURES: {card.consecutiveFailures}</p>
                  )}
                  {card.lastError && (
                    <p
                      role="alert"
                      data-testid={`feedback-connector-last-error-${source}`}
                      className="text-danger"
                    >
                      LAST ERROR: {card.lastError}
                    </p>
                  )}
                </div>

                {cardMessages[source] && (
                  <p
                    data-testid={`feedback-connector-message-${source}`}
                    className="font-mono text-2xs uppercase text-success"
                  >
                    {cardMessages[source]}
                  </p>
                )}
                {cardErrors[source] && (
                  <p
                    role="alert"
                    data-testid={`feedback-connector-card-error-${source}`}
                    className="font-mono text-2xs uppercase text-danger"
                  >
                    {cardErrors[source]}
                  </p>
                )}
              </Panel>
            )
          })}

          <Panel padding="lg" className="space-y-2" data-testid="feedback-connector-resdiary">
            <h3 className="font-mono text-xs uppercase tracking-widest text-white">RESDIARY</h3>
            <p className="font-mono text-2xs uppercase text-grey-light">{resdiaryNote}</p>
          </Panel>

          <Panel padding="lg" className="space-y-2" data-testid="feedback-connector-runs">
            <h3 className="font-mono text-xs uppercase tracking-widest text-white">RECENT SYNC RUNS</h3>
            {recentRuns.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">NO SYNC RUNS YET.</p>
            ) : (
              <ul className="space-y-1">
                {recentRuns.slice(0, 10).map((run) => (
                  <li
                    key={run.id}
                    className="flex flex-wrap items-center gap-2 font-mono text-2xs uppercase text-grey-light"
                  >
                    <span
                      className={`border px-1.5 py-0.5 ${
                        run.status === 'SUCCESS'
                          ? 'border-success text-success'
                          : run.status === 'ERROR'
                            ? 'border-danger text-danger'
                            : 'border-grey-mid text-grey-light'
                      }`}
                    >
                      {run.status}
                    </span>
                    <span>{formatWhen(run.createdAt)}</span>
                    {run.externalId && <span className="text-white">{run.externalId}</span>}
                    <span>{run.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}
    </div>
  )
}
