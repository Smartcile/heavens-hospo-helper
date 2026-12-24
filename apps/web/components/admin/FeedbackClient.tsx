'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'
import { Select } from '@/components/ui/Select'
import {
  FEEDBACK_RATING_ONLY_PLACEHOLDER,
  FEEDBACK_SOURCES,
  FEEDBACK_SOURCE_LABELS,
  FEEDBACK_STATUSES,
  FEEDBACK_STATUS_LABELS,
  formatRating,
  type FeedbackCounts,
  type FeedbackItemView,
  type FeedbackSource,
  type FeedbackStatus,
} from '@/lib/feedback'
import { FEEDBACK_THEMES } from '@/lib/feedback-themes'
import { FeedbackCaptureModal, type FeedbackVenueOption } from '@/components/admin/FeedbackCaptureModal'
import { FeedbackDetail } from '@/components/admin/FeedbackDetail'
import { FeedbackImportModal } from '@/components/admin/FeedbackImportModal'
import { FeedbackStars } from '@/components/admin/FeedbackStars'
import { FeedbackReportsPanel } from '@/components/admin/FeedbackReportsPanel'
import { FeedbackConnectorsPanel } from '@/components/admin/FeedbackConnectorsPanel'
import { ReviewRequestsPanel } from '@/components/admin/ReviewRequestsPanel'

interface InboxResponse {
  venueId: string | null
  venueIds: string[]
  items: FeedbackItemView[]
  counts: FeedbackCounts
  total: number
  returned: number
  truncated: boolean
  permissions: {
    canTriage: boolean
    canImport: boolean
    canRespond: boolean
    canViewRequests?: boolean
    canManageRequests?: boolean
  }
}

const EMPTY_PERMISSIONS = {
  canTriage: false,
  canImport: false,
  canRespond: false,
  canViewRequests: false,
  canManageRequests: false,
}

function sourceLabel(source: string): string {
  return FEEDBACK_SOURCE_LABELS[source as FeedbackSource] ?? source
}

function statusLabel(status: string): string {
  return FEEDBACK_STATUS_LABELS[status as FeedbackStatus] ?? status
}

export function FeedbackClient({
  venueId,
  venues,
  today,
  role,
  initialTab,
  initialCanViewRequests = false,
  initialCanManageRequests = false,
}: {
  venueId: string
  venues: FeedbackVenueOption[]
  today: string
  role: string
  initialTab?: 'inbox' | 'reports' | 'sources' | 'requests'
  /** Server-computed grants so a requests-only manager still sees the tab. */
  initialCanViewRequests?: boolean
  initialCanManageRequests?: boolean
}) {
  const [tab, setTab] = useState<'INBOX' | 'REPORTS' | 'SOURCES' | 'REQUESTS'>(
    initialTab === 'reports'
      ? 'REPORTS'
      : initialTab === 'sources'
        ? 'SOURCES'
        : initialTab === 'requests'
          ? 'REQUESTS'
          : 'INBOX',
  )
  const defaultVenueFilter = venueId || 'all'
  const [venueFilter, setVenueFilter] = useState(defaultVenueFilter)
  const [source, setSource] = useState('')
  const [status, setStatus] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [rating, setRating] = useState('')
  const [theme, setTheme] = useState('')
  const [risk, setRisk] = useState('')
  const [linked, setLinked] = useState('')
  const [includeDeleted, setIncludeDeleted] = useState(false)
  const [search, setSearch] = useState('')

  const [items, setItems] = useState<FeedbackItemView[]>([])
  const [counts, setCounts] = useState<FeedbackCounts | null>(null)
  const [permissions, setPermissions] = useState({
    ...EMPTY_PERMISSIONS,
    canViewRequests: Boolean(initialCanViewRequests),
    canManageRequests: Boolean(initialCanManageRequests),
  })
  const [total, setTotal] = useState(0)
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [captureOpen, setCaptureOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [restoringId, setRestoringId] = useState<string | null>(null)
  const requestSeq = useRef(0)

  const scopeVenue = role === 'ADMIN' ? venueFilter || 'all' : venueId || 'all'
  // Write routes venue-lock a MANAGER to their active venue, so capture/import
  // only offer that one venue rather than an option the server will refuse.
  // Memoised: the modals reset their forms when their `venues` prop identity
  // changes, so recomputing this per render would wipe a MANAGER's open import
  // summary/capture draft whenever the parent reloads the inbox.
  const writableVenues = useMemo(
    () => (role === 'ADMIN' ? venues : venues.filter((venue) => venue.id === venueId)),
    [venues, role, venueId],
  )

  const load = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams()
      if (scopeVenue) params.set('venueId', scopeVenue)
      if (source) params.set('source', source)
      if (status) params.set('status', status)
      if (from) params.set('from', from)
      if (to) params.set('to', to)
      if (rating) {
        const [ratingValue, scaleValue] = rating.split('|')
        if (ratingValue) params.set('rating', ratingValue)
        if (scaleValue) params.set('ratingScale', scaleValue)
      }
      if (theme) params.set('theme', theme)
      if (risk) params.set('risk', risk)
      if (linked) params.set('linked', linked)
      if (includeDeleted) params.set('includeDeleted', '1')
      if (search.trim()) params.set('search', search.trim())
      const res = await fetch(`/api/admin/feedback?${params}`)
      const data = (await res.json().catch(() => ({}))) as Partial<InboxResponse> & { error?: string }
      if (seq !== requestSeq.current) return
      if (!res.ok) {
        setError(
          res.status === 403 && data.error === 'Forbidden'
            ? 'FEEDBACK INBOX REQUIRES THE feedback.inbox.view GRANT'
            : data.error ?? 'COULD NOT LOAD FEEDBACK',
        )
        return
      }
      setItems(Array.isArray(data.items) ? data.items : [])
      setCounts(data.counts ?? null)
      setPermissions({
        canTriage: Boolean(data.permissions?.canTriage),
        canImport: Boolean(data.permissions?.canImport),
        canRespond: Boolean(data.permissions?.canRespond),
        canViewRequests: Boolean(data.permissions?.canViewRequests),
        canManageRequests: Boolean(data.permissions?.canManageRequests),
      })
      setTotal(data.total ?? 0)
      setTruncated(Boolean(data.truncated))
    } catch {
      if (seq === requestSeq.current) setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [scopeVenue, source, status, from, to, rating, theme, risk, linked, includeDeleted, search])

  async function restoreItem(id: string) {
    setRestoringId(id)
    setError('')
    try {
      const res = await fetch(`/api/admin/feedback/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'RESTORE' }),
      })
      const data = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(data.error ?? 'COULD NOT RESTORE FEEDBACK')
        return
      }
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setRestoringId(null)
    }
  }

  useEffect(() => {
    void load()
  }, [load])

  function resetFilters() {
    setSource('')
    setStatus('')
    setFrom('')
    setTo('')
    setRating('')
    setTheme('')
    setRisk('')
    setLinked('')
    setIncludeDeleted(false)
    setSearch('')
    if (role === 'ADMIN') setVenueFilter(defaultVenueFilter)
  }

  const sourceOptions = [
    { value: '', label: 'ANY' },
    ...FEEDBACK_SOURCES.map((value) => ({ value, label: FEEDBACK_SOURCE_LABELS[value] })),
  ]
  const statusOptions = [
    { value: '', label: 'ANY' },
    ...FEEDBACK_STATUSES.map((value) => ({ value, label: FEEDBACK_STATUS_LABELS[value] })),
  ]
  const themeOptions = [
    { value: '', label: 'ANY' },
    ...FEEDBACK_THEMES.map((entry) => ({ value: entry.key, label: entry.label })),
  ]
  const ratingOptions = [
    { value: '', label: 'ANY' },
    ...[5, 10].flatMap((scale) =>
      Array.from({ length: scale }, (_, index) => {
        const value = index + 1
        return { value: `${value}|${scale}`, label: `${value}/${scale}` }
      }),
    ),
  ]
  // SOURCES reuses the IMPORT CSV grant server-side; hide both the tab and
  // panel for view-only users so they never hit a 403 connectors panel.
  const showingSources = tab === 'SOURCES' && permissions.canImport
  // REQUESTS requires the additive feedback.requests.view grant; without it the
  // tab is hidden and the view falls back to the inbox.
  const showingRequests = tab === 'REQUESTS' && Boolean(permissions.canViewRequests)
  const showingInbox =
    tab === 'INBOX' ||
    (tab === 'SOURCES' && !permissions.canImport) ||
    (tab === 'REQUESTS' && !permissions.canViewRequests)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="font-mono text-lg uppercase tracking-widest text-white">FEEDBACK</h1>
          <p className="font-mono text-2xs uppercase text-grey-light">
            INBOX · TRIAGE · IMPORT · REPORTS - RISK FLAGS ARE CUSTOMER ALLEGATIONS, NEVER CONFIRMED INCIDENTS
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {role === 'ADMIN' && venues.length > 1 && !showingSources && (
            <Select
              label="VENUE"
              aria-label="VENUE FILTER"
              value={venueFilter}
              onChange={(event) => setVenueFilter(event.target.value)}
              options={[
                { value: 'all', label: 'ALL VENUES' },
                ...venues.map((venue) => ({ value: venue.id, label: venue.name })),
              ]}
            />
          )}
          <Button
            size="sm"
            variant={showingInbox ? 'primary' : 'ghost'}
            onClick={() => {
              setSelectedId(null)
              setTab('INBOX')
            }}
          >
            INBOX
          </Button>
          <Button size="sm" variant={tab === 'REPORTS' ? 'primary' : 'ghost'} onClick={() => setTab('REPORTS')}>
            REPORTS
          </Button>
          {permissions.canImport && (
            <Button size="sm" variant={tab === 'SOURCES' ? 'primary' : 'ghost'} onClick={() => setTab('SOURCES')}>
              SOURCES
            </Button>
          )}
          {permissions.canViewRequests && (
            <Button
              size="sm"
              variant={tab === 'REQUESTS' ? 'primary' : 'ghost'}
              onClick={() => {
                setSelectedId(null)
                setTab('REQUESTS')
              }}
            >
              REQUESTS
            </Button>
          )}
        </div>
      </div>

      {showingSources ? (
        <FeedbackConnectorsPanel
          venueId={role === 'ADMIN' ? (venueFilter === 'all' ? '' : venueFilter) : venueId}
          venues={venues}
          role={role}
        />
      ) : showingRequests ? (
        <ReviewRequestsPanel
          venueId={scopeVenue}
          venues={venues}
          canManage={Boolean(permissions.canManageRequests)}
        />
      ) : tab === 'REPORTS' ? (
        <FeedbackReportsPanel venueId={scopeVenue} />
      ) : selectedId ? (
        <FeedbackDetail
          itemId={selectedId}
          onBack={() => {
            setSelectedId(null)
            void load()
          }}
          onChanged={() => void load()}
        />
      ) : (
        <>
          <Panel padding="lg" className="space-y-3">
            <div className="flex flex-wrap items-end gap-2">
              <Select
                label="SOURCE"
                aria-label="SOURCE FILTER"
                value={source}
                onChange={(event) => setSource(event.target.value)}
                options={sourceOptions}
              />
              <Select
                label="STATUS"
                aria-label="STATUS FILTER"
                value={status}
                onChange={(event) => setStatus(event.target.value)}
                options={statusOptions}
              />
              <Input
                label="FROM"
                aria-label="FROM FILTER"
                type="date"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                className="w-40"
              />
              <Input
                label="TO"
                aria-label="TO FILTER"
                type="date"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                className="w-40"
              />
              <Select
                label="RATING"
                aria-label="RATING FILTER"
                value={rating}
                onChange={(event) => setRating(event.target.value)}
                options={ratingOptions}
              />
              <Select
                label="THEME"
                aria-label="THEME FILTER"
                value={theme}
                onChange={(event) => setTheme(event.target.value)}
                options={themeOptions}
              />
              <Select
                label="RISK"
                aria-label="RISK FILTER"
                value={risk}
                onChange={(event) => setRisk(event.target.value)}
                options={[
                  { value: '', label: 'ANY' },
                  { value: 'risk', label: 'RISK FLAGGED' },
                  { value: 'clear', label: 'NOT FLAGGED' },
                ]}
              />
              <Select
                label="LINKED RECORD"
                aria-label="LINKED FILTER"
                value={linked}
                onChange={(event) => setLinked(event.target.value)}
                options={[
                  { value: '', label: 'ANY' },
                  { value: 'linked', label: 'LINKED' },
                  { value: 'unlinked', label: 'UNLINKED' },
                ]}
              />
              <Input
                label="SEARCH"
                aria-label="SEARCH FILTER"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="AUTHOR / TEXT / EMAIL"
                className="w-56"
              />
              <label className="flex items-center gap-2 pb-2 font-mono text-2xs uppercase text-grey-light">
                <input
                  type="checkbox"
                  aria-label="SHOW DELETED"
                  checked={includeDeleted}
                  onChange={(event) => setIncludeDeleted(event.target.checked)}
                />
                SHOW DELETED
              </label>
              <Button size="sm" variant="ghost" onClick={resetFilters}>
                RESET
              </Button>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-2xs uppercase text-grey-light" data-testid="feedback-counts">
                {counts
                  ? `TOTAL ${counts.total} · NEW ${counts.new} · OPEN ${counts.open} · NEEDS RESPONSE ${counts.needsResponse} · RISK ${counts.risk} · RESPONDED ${counts.responded} · RESOLVED ${counts.resolved} · ARCHIVED ${counts.archived}`
                  : 'COUNTS LOADING'}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {permissions.canTriage && (
                  <Button size="sm" onClick={() => setCaptureOpen(true)}>
                    + ADD FEEDBACK
                  </Button>
                )}
                {permissions.canImport && (
                  <Button size="sm" variant="ghost" onClick={() => setImportOpen(true)}>
                    IMPORT CSV
                  </Button>
                )}
              </div>
            </div>
          </Panel>

          {error && (
            <p role="alert" className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger">
              {error}
            </p>
          )}

          {truncated && (
            <p className="font-mono text-2xs uppercase border border-warning px-3 py-2 text-warning">
              SHOWING THE FIRST {items.length} OF {total} MATCHING ITEMS - NARROW THE FILTERS TO SEE THE REST.
            </p>
          )}

          {loading && items.length === 0 ? (
            <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING FEEDBACK</p>
          ) : items.length === 0 ? (
            <Panel padding="lg">
              <p className="font-mono text-xs uppercase text-grey-light">
                NO FEEDBACK MATCHES THESE FILTERS. ADD FEEDBACK MANUALLY, PASTE AN EMAIL OR IMPORT A CSV.
              </p>
            </Panel>
          ) : (
            <div className="space-y-2" data-testid="feedback-list">
              {items.map((item) => {
                const linkedCount = Object.values(item.links).filter(Boolean).length
                const bodyExcerpt = item.body.trim()
                  ? item.body.replace(/\s+/g, ' ').slice(0, 200)
                  : FEEDBACK_RATING_ONLY_PLACEHOLDER
                return (
                  <div
                    key={item.id}
                    className="panel p-3 space-y-1 hover:border-white transition-colors"
                    data-testid={`feedback-row-wrap-${item.id}`}
                  >
                    <button
                      type="button"
                      data-testid={`feedback-row-${item.id}`}
                      onClick={() => setSelectedId(item.id)}
                      className="w-full text-left space-y-1"
                    >
                      <span className="flex flex-wrap items-center gap-2 font-mono text-2xs uppercase">
                        <span className="border border-grey-mid px-1.5 py-0.5 text-white">{sourceLabel(item.source)}</span>
                        <span className="border border-grey-mid px-1.5 py-0.5 text-grey-light">
                          {statusLabel(item.status)}
                        </span>
                        {item.deletedAt && (
                          <span className="border border-danger px-1.5 py-0.5 text-danger">DELETED</span>
                        )}
                        {item.riskFlag && (
                          <span className="border border-warning px-1.5 py-0.5 text-warning">
                            RISK ALLEGATION - NOT CONFIRMED
                          </span>
                        )}
                        <span className="inline-flex items-center gap-1 text-grey-light">
                          <FeedbackStars rating={item.rating} ratingScale={item.ratingScale} />
                          {formatRating(item.rating, item.ratingScale)}
                        </span>
                        <span className="text-grey-light">{item.receivedDay ?? 'NO DATE'}</span>
                        {linkedCount > 0 && <span className="text-info">LINKED</span>}
                        {item.openFollowUps.length > 0 && (
                          <span className="text-warning">{item.openFollowUps.length} FOLLOW-UP OPEN</span>
                        )}
                        {item.hasResponse && <span className="text-success">RESPONSE LOGGED</span>}
                      </span>
                      <span className="block font-mono text-xs text-white">
                        {item.authorLabel || 'UNKNOWN AUTHOR'}
                        {item.assigneeName ? ` · ${item.assigneeName}` : ''}
                        {item.dueAt ? ` · DUE ${item.dueAt}` : ''}
                      </span>
                      <span className="block font-mono text-xs text-grey-light line-clamp-2">
                        {bodyExcerpt}
                      </span>
                    </button>
                    {item.deletedAt && permissions.canTriage && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={restoringId === item.id}
                        aria-label={`RESTORE FEEDBACK ${item.id}`}
                        onClick={() => void restoreItem(item.id)}
                      >
                        RESTORE
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}

      <FeedbackCaptureModal
        isOpen={captureOpen}
        onClose={() => setCaptureOpen(false)}
        venueId={venueId}
        venues={writableVenues}
        today={today}
        onSaved={(itemId) => {
          if (itemId) setSelectedId(itemId)
          void load()
        }}
      />
      <FeedbackImportModal
        isOpen={importOpen}
        onClose={() => setImportOpen(false)}
        venueId={venueId}
        venues={writableVenues}
        onImported={() => void load()}
      />
    </div>
  )
}
