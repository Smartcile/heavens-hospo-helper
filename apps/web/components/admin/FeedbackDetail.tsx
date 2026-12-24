'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'
import { Textarea } from '@/components/ui/Textarea'
import {
  FEEDBACK_RATING_ONLY_PLACEHOLDER,
  FEEDBACK_SOURCE_LABELS,
  FEEDBACK_STATUS_LABELS,
  formatRating,
  type FeedbackItemView,
  type FeedbackSource,
  type FeedbackStatus,
} from '@/lib/feedback'
import {
  FEEDBACK_LINK_FIELDS,
  type FeedbackLinkKind,
  type LinkSuggestion,
} from '@/lib/feedback-links'
import { ReviewRequestModal } from '@/components/admin/ReviewRequestModal'
import { FeedbackStars } from '@/components/admin/FeedbackStars'

interface DetailResponse {
  item: FeedbackItemView
  suggestions: LinkSuggestion[]
  assignees: { id: string; name: string }[]
  transitions: string[]
  permissions: { canTriage: boolean; canRespond: boolean; canManageRequests?: boolean }
}

function emailMetadataOf(payload: Record<string, unknown> | null | undefined): { label: string; value: string }[] {
  if (!payload) return []
  const fields: [label: string, key: string][] = [
    ['SUBJECT', 'subject'],
    ['FROM NAME', 'fromName'],
    ['FROM EMAIL', 'fromEmail'],
    ['EMAIL DATE', 'dateHeader'],
    ['MESSAGE ID', 'messageId'],
  ]
  const out: { label: string; value: string }[] = []
  for (const [label, key] of fields) {
    const value = payload[key]
    if (typeof value === 'string' && value.trim()) out.push({ label, value: value.trim() })
  }
  return out
}

function sourceLabel(source: string): string {
  return FEEDBACK_SOURCE_LABELS[source as FeedbackSource] ?? source
}

function statusLabel(status: string): string {
  return FEEDBACK_STATUS_LABELS[status as FeedbackStatus] ?? status
}

export function FeedbackDetail({
  itemId,
  onBack,
  onChanged,
}: {
  itemId: string
  onBack: () => void
  onChanged: () => void
}) {
  const [data, setData] = useState<DetailResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [assigneeId, setAssigneeId] = useState('')
  const [dueAt, setDueAt] = useState('')
  const [riskFlag, setRiskFlag] = useState(false)
  const [riskReason, setRiskReason] = useState('')
  const [note, setNote] = useState('')
  const [response, setResponse] = useState('')
  const [followUpNote, setFollowUpNote] = useState('')
  const [followUpDue, setFollowUpDue] = useState('')
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [reviewRequestOpen, setReviewRequestOpen] = useState(false)

  const syncForm = useCallback((item: FeedbackItemView) => {
    setAssigneeId(item.assigneeId ?? '')
    setDueAt(item.dueAt ?? '')
    setRiskFlag(Boolean(item.riskFlag))
    setRiskReason(item.riskReason ?? '')
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch(`/api/admin/feedback/${encodeURIComponent(itemId)}`)
      const body = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(body.error ?? 'COULD NOT LOAD FEEDBACK')
        setData(null)
        return
      }
      setData(body as DetailResponse)
      syncForm((body as DetailResponse).item)
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }, [itemId, syncForm])

  useEffect(() => {
    setError('')
    setNotice('')
    void load()
  }, [load])

  async function request(url: string, method: string, body?: unknown): Promise<boolean> {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(url, {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })
      const payload = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(payload.error ?? 'REQUEST FAILED')
        return false
      }
      return true
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
      return false
    } finally {
      setBusy(false)
    }
  }

  async function patchItem(patch: Record<string, unknown>, message?: string): Promise<boolean> {
    const ok = await request(`/api/admin/feedback/${encodeURIComponent(itemId)}`, 'PATCH', patch)
    if (!ok) return false
    if (message) setNotice(message)
    onChanged()
    await load()
    return true
  }

  async function restoreItem() {
    const ok = await patchItem({ action: 'RESTORE' }, 'FEEDBACK RESTORED')
    if (ok) setConfirmDelete(false)
  }

  async function patchLink(field: string, id: string | null, method?: string) {
    const body: Record<string, unknown> = { [field]: id }
    if (method) body.method = method
    const ok = await request(`/api/admin/feedback/${encodeURIComponent(itemId)}/link`, 'POST', body)
    if (!ok) return
    setNotice(id ? 'LINK CONFIRMED' : 'LINK CLEARED')
    onChanged()
    await load()
  }

  async function deleteItem() {
    const ok = await request(`/api/admin/feedback/${encodeURIComponent(itemId)}`, 'DELETE')
    if (!ok) return
    onChanged()
    onBack()
  }

  if (loading && !data) {
    return (
      <div className="space-y-3">
        <Button size="sm" variant="ghost" onClick={onBack}>← BACK TO INBOX</Button>
        <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING FEEDBACK</p>
      </div>
    )
  }

  if (!data) {
    return (
      <div className="space-y-3">
        <Button size="sm" variant="ghost" onClick={onBack}>← BACK TO INBOX</Button>
        {error && (
          <p role="alert" className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger">
            {error}
          </p>
        )}
      </div>
    )
  }

  const { item, suggestions, assignees, transitions, permissions } = data
  const canTriage = permissions.canTriage
  const canRespond = permissions.canRespond
  const canManageRequests = Boolean(permissions.canManageRequests)
  const isDeleted = Boolean(item.deletedAt)
  const emailMetadata = item.source === 'EMAIL' ? emailMetadataOf(item.payload) : []
  const nextRiskReason = riskFlag ? riskReason.trim() || null : null
  const riskChanged =
    riskFlag !== Boolean(item.riskFlag) || nextRiskReason !== (item.riskReason ?? null)
  const statusButtons = transitions
    .filter((transition) => transition !== item.status)
    .filter((transition) => transition !== 'RESPONDED' || canRespond)

  const currentLinks: { kind: FeedbackLinkKind; label: string; value: { id: string; label: string } }[] = []
  if (item.links.customer) currentLinks.push({ kind: 'CUSTOMER', label: 'CUSTOMER', value: item.links.customer })
  if (item.links.booking) currentLinks.push({ kind: 'BOOKING', label: 'BOOKING', value: item.links.booking })
  if (item.links.event) currentLinks.push({ kind: 'EVENT', label: 'EVENT', value: item.links.event })
  if (item.links.wooOrder) currentLinks.push({ kind: 'WOO_ORDER', label: 'WOO ORDER', value: item.links.wooOrder })

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button size="sm" variant="ghost" onClick={onBack}>← BACK TO INBOX</Button>
        <div className="flex flex-wrap items-center gap-2 font-mono text-2xs uppercase">
          {canManageRequests && !isDeleted && (
            <Button size="sm" variant="ghost" onClick={() => setReviewRequestOpen(true)}>
              REVIEW REQUEST
            </Button>
          )}
          <span className="border border-grey-mid px-2 py-0.5 text-white">{sourceLabel(item.source)}</span>
          <span className="border border-grey-mid px-2 py-0.5 text-white">{statusLabel(item.status)}</span>
          {item.deletedAt && <span className="border border-danger px-2 py-0.5 text-danger">DELETED</span>}
          {item.riskFlag && (
            <span className="border border-warning px-2 py-0.5 text-warning">CUSTOMER ALLEGATION - NOT CONFIRMED</span>
          )}
        </div>
      </div>

      <ReviewRequestModal
        isOpen={reviewRequestOpen}
        onClose={() => setReviewRequestOpen(false)}
        subject={{
          venueId: item.venueId,
          customerId: item.customerId,
          bookingId: item.bookingId,
          eventId: item.eventId,
          feedbackItemId: item.id,
          name: item.authorLabel ?? item.links.customer?.label ?? null,
          email: item.authorEmail,
          phone: item.authorPhone,
          visitDate: item.serviceDate ?? item.receivedDay,
        }}
        onCreated={() => {
          void load()
          onChanged()
        }}
      />

      {error && (
        <p role="alert" className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="font-mono text-xs uppercase border border-success px-3 py-2 text-success">
          {notice}
        </p>
      )}

      {isDeleted && (
        <div className="border border-danger p-3 space-y-2" data-testid="deleted-banner">
          <p className="font-mono text-xs uppercase text-danger">THIS FEEDBACK ITEM IS DELETED</p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            SOFT DELETED {item.deletedAt?.slice(0, 10) ?? ''} · HISTORY IS KEPT. RESTORE TO RETURN IT TO THE INBOX.
          </p>
          {canTriage ? (
            <Button size="sm" disabled={busy} onClick={() => void restoreItem()}>
              RESTORE FEEDBACK
            </Button>
          ) : (
            <p className="font-mono text-2xs uppercase text-grey-light">
              TRIAGE PERMISSION REQUIRED TO RESTORE FEEDBACK
            </p>
          )}
        </div>
      )}

      <Panel padding="lg" className="space-y-2" data-testid="feedback-detail">
        <h2 className="font-mono text-sm uppercase tracking-widest text-white">
          {item.authorLabel || 'UNKNOWN AUTHOR'}
        </h2>
        <div className="flex flex-wrap gap-3 font-mono text-2xs uppercase text-grey-light">
          <span className="inline-flex items-center gap-1">
            RATING {formatRating(item.rating, item.ratingScale)}
            <FeedbackStars rating={item.rating} ratingScale={item.ratingScale} />
          </span>
          <span>RECEIVED {item.receivedDay ?? 'UNKNOWN DATE'}</span>
          {item.serviceDate && <span>SERVICE {item.serviceDate}</span>}
          {item.assigneeName && <span>ASSIGNEE {item.assigneeName}</span>}
          {item.dueAt && <span>DUE {item.dueAt}</span>}
          {item.authorEmail && <span>EMAIL {item.authorEmail}</span>}
          {item.authorPhone && <span>PHONE {item.authorPhone}</span>}
          {item.externalId && <span>EXTERNAL ID {item.externalId}</span>}
          {item.hasResponse && <span className="text-success">RESPONSE LOGGED</span>}
        </div>
        {item.sourceUrl && (
          <a
            href={item.sourceUrl}
            target="_blank"
            rel="noreferrer noopener"
            className="font-mono text-2xs uppercase text-info underline break-all"
          >
            {item.sourceUrl}
          </a>
        )}
        {item.subscores && Object.keys(item.subscores).length > 0 && (
          <div className="flex flex-wrap gap-2 pt-1">
            {Object.entries(item.subscores).map(([name, value]) => (
              <span key={name} className="font-mono text-2xs uppercase border border-grey-mid px-2 py-0.5 text-grey-light">
                {name}: {value}
              </span>
            ))}
          </div>
        )}
      </Panel>

      {item.riskFlag && (
        <div className="border border-warning p-3 space-y-1" data-testid="risk-banner">
          <p className="font-mono text-xs uppercase text-warning">
            RISK FLAG - CUSTOMER ALLEGATION (NOT CONFIRMED)
          </p>
          <p className="font-mono text-xs text-warning">{item.riskReason ?? 'HEALTH/SAFETY OR LEGAL WORDING'}</p>
          <p className="font-mono text-2xs uppercase text-grey-light">
            TREAT AS THE CUSTOMER&apos;S ALLEGATION AND ROUTE TO A HUMAN - NEVER A CONFIRMED INCIDENT.
          </p>
        </div>
      )}

      {emailMetadata.length > 0 && (
        <Panel padding="lg" className="space-y-1" data-testid="feedback-email-metadata">
          <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">EMAIL DETAILS</p>
          <dl className="space-y-0.5 font-mono text-2xs uppercase text-grey-light">
            {emailMetadata.map((field) => (
              <div key={field.label} className="flex flex-wrap gap-2">
                <dt className="text-white">{field.label}</dt>
                <dd className="break-all">{field.value}</dd>
              </div>
            ))}
          </dl>
        </Panel>
      )}

      <Panel padding="lg" className="space-y-2">
        <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">CUSTOMER FEEDBACK</p>
        <p className="font-mono text-xs text-white whitespace-pre-wrap">
          {item.body.trim() ? item.body : FEEDBACK_RATING_ONLY_PLACEHOLDER}
        </p>
      </Panel>

      {!isDeleted && (
      <Panel padding="lg" className="space-y-4">
        <h3 className="font-mono text-sm uppercase tracking-widest text-white">TRIAGE</h3>

        <div className="space-y-1">
          <p className="font-mono text-2xs uppercase text-grey-light">STATUS</p>
          {canTriage ? (
            <div className="flex flex-wrap gap-2">
              {statusButtons.length === 0 ? (
                <span className="font-mono text-2xs uppercase text-grey-light">NO FURTHER STATUS TRANSITIONS</span>
              ) : (
                statusButtons.map((transition) => (
                  <Button
                    key={transition}
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void patchItem({ status: transition }, `STATUS SET TO ${statusLabel(transition)}`)}
                  >
                    MARK {statusLabel(transition)}
                  </Button>
                ))
              )}
            </div>
          ) : (
            <p className="font-mono text-2xs uppercase text-grey-light">
              TRIAGE PERMISSION REQUIRED TO CHANGE STATUS
            </p>
          )}
        </div>

        {canTriage && (
          <>
            <div className="flex flex-wrap items-end gap-2">
              <label className="flex flex-col gap-1">
                <span className="label">ASSIGNEE</span>
                <select
                  aria-label="ASSIGNEE"
                  className="field"
                  value={assigneeId}
                  onChange={(event) => setAssigneeId(event.target.value)}
                >
                  <option value="">UNASSIGNED</option>
                  {assignees.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </select>
              </label>
              <Button
                size="sm"
                disabled={busy || assigneeId === (item.assigneeId ?? '')}
                onClick={() => void patchItem({ assigneeId: assigneeId || null }, 'ASSIGNEE UPDATED')}
              >
                SAVE ASSIGNEE
              </Button>
            </div>

            <div className="flex flex-wrap items-end gap-2">
              <Input
                label="DUE DATE"
                aria-label="DUE DATE"
                type="date"
                value={dueAt}
                onChange={(event) => setDueAt(event.target.value)}
                className="w-44"
              />
              <Button
                size="sm"
                disabled={busy || dueAt === (item.dueAt ?? '')}
                onClick={() => void patchItem({ dueAt: dueAt || null }, 'DUE DATE UPDATED')}
              >
                SAVE DUE DATE
              </Button>
            </div>

            <div className="space-y-2">
              <label className="flex items-start gap-2 font-mono text-xs uppercase text-grey-light">
                <input
                  type="checkbox"
                  aria-label="RISK FLAG"
                  checked={riskFlag}
                  onChange={(event) => setRiskFlag(event.target.checked)}
                  className="mt-0.5"
                />
                RISK FLAG (HEALTH/SAFETY OR LEGAL WORDING - CUSTOMER ALLEGATION, NOT CONFIRMED)
              </label>
              <div className="flex flex-wrap items-end gap-2">
                <Input
                  label="RISK REASON"
                  aria-label="RISK REASON"
                  value={riskReason}
                  onChange={(event) => setRiskReason(event.target.value)}
                  placeholder="E.G. ILLNESS, FOREIGN OBJECT, LEGAL WORDING"
                  className="flex-1 min-w-[220px]"
                />
                <Button
                  size="sm"
                  disabled={busy || !riskChanged}
                  onClick={() =>
                    void patchItem(
                      { riskFlag, riskReason: riskFlag ? riskReason.trim() || null : null },
                      'RISK FLAG UPDATED',
                    )
                  }
                >
                  SAVE RISK
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <Textarea
                label="ADD NOTE"
                aria-label="ADD NOTE"
                value={note}
                onChange={(event) => setNote(event.target.value)}
                rows={2}
                placeholder="INTERNAL TRIAGE NOTE..."
              />
              <Button
                size="sm"
                disabled={busy || !note.trim()}
                onClick={() => {
                  const text = note.trim()
                  void patchItem({ note: text }, 'NOTE ADDED').then((ok) => {
                    if (ok) setNote('')
                  })
                }}
              >
                ADD NOTE
              </Button>
            </div>

            <div className="space-y-2">
              <p className="font-mono text-2xs uppercase text-grey-light">FOLLOW-UPS</p>
              {item.openFollowUps.length === 0 ? (
                <p className="font-mono text-2xs uppercase text-grey-light">NO OPEN FOLLOW-UPS</p>
              ) : (
                <ul className="space-y-2">
                  {item.openFollowUps.map((followUp) => (
                    <li key={followUp.id} className="border border-grey-mid p-2 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="font-mono text-xs text-white">{followUp.note}</p>
                        <p className="font-mono text-2xs uppercase text-grey-light">
                          {followUp.dueAt ? `DUE ${followUp.dueAt}` : 'NO DUE DATE'}
                          {followUp.createdBy ? ` · ${followUp.createdBy}` : ''}
                          {` · ${followUp.createdAt.slice(0, 10)}`}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        aria-label={`CLOSE FOLLOW-UP ${followUp.id}`}
                        onClick={() => void patchItem({ closeFollowUpId: followUp.id }, 'FOLLOW-UP CLOSED')}
                      >
                        CLOSE
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <Textarea
                label="RAISE FOLLOW-UP"
                aria-label="FOLLOW-UP NOTE"
                value={followUpNote}
                onChange={(event) => setFollowUpNote(event.target.value)}
                rows={2}
                placeholder="WHAT NEEDS FOLLOWING UP..."
              />
              <div className="flex flex-wrap items-end gap-2">
                <Input
                  label="FOLLOW-UP DUE (OPTIONAL)"
                  aria-label="FOLLOW-UP DUE"
                  type="date"
                  value={followUpDue}
                  onChange={(event) => setFollowUpDue(event.target.value)}
                  className="w-44"
                />
                <Button
                  size="sm"
                  disabled={busy || !followUpNote.trim()}
                  onClick={() => {
                    const text = followUpNote.trim()
                    const due = followUpDue || null
                    void patchItem({ followUp: { note: text, dueAt: due } }, 'FOLLOW-UP RAISED').then((ok) => {
                      if (ok) {
                        setFollowUpNote('')
                        setFollowUpDue('')
                      }
                    })
                  }}
                >
                  RAISE FOLLOW-UP
                </Button>
              </div>
            </div>
          </>
        )}

        {canRespond ? (
          <div className="space-y-2">
            <Textarea
              label="LOG A RESPONSE POSTED ELSEWHERE"
              aria-label="RESPONSE"
              value={response}
              onChange={(event) => setResponse(event.target.value)}
              rows={3}
              placeholder="PASTE OR DESCRIBE THE RESPONSE YOU POSTED ON THE SOURCE SITE..."
            />
            <p className="font-mono text-2xs uppercase text-grey-light">
              RECORDS A RESPONSE POSTED ELSEWHERE - THE APP NEVER POSTS PUBLICLY.
            </p>
            <Button
              size="sm"
              disabled={busy || !response.trim()}
              onClick={() => {
                const text = response.trim()
                void patchItem({ response: text }, 'RESPONSE LOGGED').then((ok) => {
                  if (ok) setResponse('')
                })
              }}
            >
              LOG RESPONSE
            </Button>
          </div>
        ) : (
          <p className="font-mono text-2xs uppercase text-grey-light">
            LOG RESPONSES GRANT REQUIRED TO RECORD A RESPONSE POSTED ELSEWHERE.
          </p>
        )}
      </Panel>
      )}

      {!isDeleted && (
      <Panel padding="lg" className="space-y-3" data-testid="feedback-links">
        <h3 className="font-mono text-sm uppercase tracking-widest text-white">LINKS</h3>
        <p className="font-mono text-2xs uppercase text-grey-light">
          LINK SUGGESTIONS MATCH ON EMAIL OR PHONE ONLY - CONFIRM TO LINK. NEVER AUTO-LINKED BY NAME.
        </p>
        <div className="space-y-1">
          {currentLinks.length === 0 ? (
            <p className="font-mono text-2xs uppercase text-grey-light">NO LINKED RECORDS</p>
          ) : (
            currentLinks.map((link) => (
              <div key={link.kind} className="flex flex-wrap items-center justify-between gap-2 border border-grey-mid px-2 py-1">
                <span className="font-mono text-xs text-white">
                  {link.label}: {link.value.label}
                </span>
                {canTriage && (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    aria-label={`UNLINK ${link.label}`}
                    onClick={() => void patchLink(FEEDBACK_LINK_FIELDS[link.kind], null)}
                  >
                    UNLINK
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
        <div className="space-y-1">
          <p className="font-mono text-2xs uppercase text-grey-light">SUGGESTIONS (NEED CONFIRMATION)</p>
          {suggestions.length === 0 ? (
            <p className="font-mono text-2xs uppercase text-grey-light">NO EMAIL/PHONE MATCHES IN THIS VENUE</p>
          ) : (
            <ul className="space-y-1">
              {suggestions.map((suggestion) => (
                <li
                  key={`${suggestion.kind}:${suggestion.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 border border-grey-mid px-2 py-1"
                >
                  <span className="font-mono text-xs text-white">
                    {suggestion.kind} · {suggestion.label} · MATCHED BY {suggestion.method} ({suggestion.confidence})
                  </span>
                  {canTriage && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      aria-label={`LINK ${suggestion.kind} ${suggestion.label}`}
                      onClick={() =>
                        void patchLink(FEEDBACK_LINK_FIELDS[suggestion.kind], suggestion.id, suggestion.method)
                      }
                    >
                      LINK
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </Panel>
      )}

      <Panel padding="lg" className="space-y-2">
        <h3 className="font-mono text-sm uppercase tracking-widest text-white">
          HISTORY ({item.history.length})
        </h3>
        {item.history.length === 0 ? (
          <p className="font-mono text-2xs uppercase text-grey-light">NO HISTORY YET</p>
        ) : (
          <ul className="space-y-1">
            {item.history.map((entry, index) => (
              <li key={`${entry.at}-${index}`} className="font-mono text-2xs uppercase text-grey-light">
                <span className="text-white">{entry.type}</span>
                {' · '}
                {entry.at.slice(0, 16).replace('T', ' ')}
                {entry.byName ? ` · ${entry.byName}` : ''}
                {entry.from || entry.to ? ` · ${entry.from ?? '?'} → ${entry.to ?? '?'}` : ''}
                {entry.dueAt ? ` · DUE ${entry.dueAt}` : ''}
                {entry.note ? ` · ${entry.note}` : ''}
              </li>
            ))}
          </ul>
        )}
      </Panel>

      {canTriage && !isDeleted && (
        <div className="flex flex-wrap items-center gap-2">
          {confirmDelete ? (
            <>
              <Button variant="danger" size="sm" disabled={busy} onClick={() => void deleteItem()}>
                CONFIRM DELETE
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>
                CANCEL
              </Button>
            </>
          ) : (
            <Button variant="danger" size="sm" onClick={() => setConfirmDelete(true)}>
              DELETE FEEDBACK
            </Button>
          )}
        </div>
      )}
    </div>
  )
}
