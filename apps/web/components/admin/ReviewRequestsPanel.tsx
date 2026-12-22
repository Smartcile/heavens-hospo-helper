'use client'

import { useCallback, useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'
import {
  REVIEW_REQUEST_CHANNEL_LABELS,
  REVIEW_REQUEST_STATUS_LABELS,
  allowedReviewRequestTransitions,
  type ReviewRequestOptOutView,
  type ReviewRequestStatus,
  type ReviewRequestView,
} from '@/lib/review-requests'
import type { ReviewRequestReport } from '@/lib/review-requests-report'
import {
  ReviewRequestChannelChart,
  ReviewRequestOutcomeChart,
  ReviewRequestRateBar,
  ReviewRequestTrendChart,
} from '@/components/admin/ReviewRequestCharts'
import { ReviewRequestTemplatesPanel } from '@/components/admin/ReviewRequestTemplatesPanel'
import { ReviewRequestModal, type ReviewRequestSubject } from '@/components/admin/ReviewRequestModal'

interface RequestsResponse {
  venueId: string | null
  venueIds: string[]
  venue?: { id: string; name: string; googleReviewUrl: string | null; cooldownDays: number } | null
  requests: ReviewRequestView[]
  report: ReviewRequestReport
  permissions: { canManage: boolean; canViewGiftCards: boolean; canIssueGiftCards: boolean }
  error?: string
}

interface OptOutsResponse {
  venueId: string | null
  optOuts: ReviewRequestOptOutView[]
  permissions: { canManage: boolean }
  error?: string
}

function statusLabel(status: string): string {
  return REVIEW_REQUEST_STATUS_LABELS[status as ReviewRequestStatus] ?? status
}

function channelLabel(channel: string): string {
  return (
    REVIEW_REQUEST_CHANNEL_LABELS[channel as keyof typeof REVIEW_REQUEST_CHANNEL_LABELS] ?? channel
  )
}

/**
 * REVIEW REQUESTS tab (#537): progress charts, request history with statuses,
 * opt-out list + opt-out management, and template management. Aggregate
 * `venueId=all` is read-only for writes.
 */
export function ReviewRequestsPanel({
  venueId,
  venues,
  canManage: canManageProp,
}: {
  venueId: string
  venues?: { id: string; name: string }[]
  canManage?: boolean
}) {
  const singleVenue = Boolean(venueId && venueId !== 'all')
  const [requests, setRequests] = useState<ReviewRequestView[]>([])
  const [report, setReport] = useState<ReviewRequestReport | null>(null)
  const [optOuts, setOptOuts] = useState<ReviewRequestOptOutView[]>([])
  const [venue, setVenue] = useState<RequestsResponse['venue']>(null)
  const [permissions, setPermissions] = useState({
    canManage: Boolean(canManageProp),
    canViewGiftCards: false,
    canIssueGiftCards: false,
  })
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [confirmOptOutId, setConfirmOptOutId] = useState<string | null>(null)

  const [modalOpen, setModalOpen] = useState(false)
  const [modalSubject, setModalSubject] = useState<ReviewRequestSubject | null>(null)

  const [optOutEmail, setOptOutEmail] = useState('')
  const [optOutPhone, setOptOutPhone] = useState('')
  const [optOutReason, setOptOutReason] = useState('')

  const venueName =
    (singleVenue ? venues?.find((entry) => entry.id === venueId)?.name : '') ?? venue?.name ?? ''

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
      const [requestsRes, optOutsRes] = await Promise.all([
        fetch(`/api/admin/feedback/review-requests${query}`),
        fetch(`/api/admin/feedback/review-request-opt-outs${query}`),
      ])
      const requestsBody = (await requestsRes.json().catch(() => ({}))) as Partial<RequestsResponse>
      const optOutsBody = (await optOutsRes.json().catch(() => ({}))) as Partial<OptOutsResponse>
      if (!requestsRes.ok) {
        setError(requestsBody.error ?? 'COULD NOT LOAD REVIEW REQUESTS')
        return
      }
      setRequests(Array.isArray(requestsBody.requests) ? requestsBody.requests : [])
      setReport(requestsBody.report ?? null)
      setVenue(requestsBody.venue ?? null)
      setPermissions({
        canManage: Boolean(requestsBody.permissions?.canManage),
        canViewGiftCards: Boolean(requestsBody.permissions?.canViewGiftCards),
        canIssueGiftCards: Boolean(requestsBody.permissions?.canIssueGiftCards),
      })
      if (optOutsRes.ok) {
        setOptOuts(Array.isArray(optOutsBody.optOuts) ? optOutsBody.optOuts : [])
      }
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  function openNewRequest() {
    if (!singleVenue) return
    setModalSubject({ venueId, venueName: venueName || null })
    setModalOpen(true)
  }

  async function transition(request: ReviewRequestView, next: ReviewRequestStatus) {
    setBusy(`status:${request.id}`)
    setError('')
    setNotice('')
    try {
      const res = await fetch(
        `/api/admin/feedback/review-requests/${encodeURIComponent(request.id)}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: next }),
        },
      )
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(payload.error ?? 'COULD NOT UPDATE REVIEW REQUEST')
        return
      }
      setNotice(
        next === 'DECLINED'
          ? 'MARKED DECLINED - OPT-OUT RECORDED'
          : `STATUS SET TO ${statusLabel(next)}`,
      )
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy('')
    }
  }

  async function deleteRequest(id: string) {
    setBusy(`delete:${id}`)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/admin/feedback/review-requests/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(payload.error ?? 'COULD NOT DELETE REVIEW REQUEST')
        return
      }
      setConfirmDeleteId(null)
      setNotice('REVIEW REQUEST DELETED')
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy('')
    }
  }

  async function addOptOut() {
    if (!singleVenue) {
      setError('SELECT A VENUE IN THE LEFT PANEL TO ADD AN OPT-OUT')
      return
    }
    setBusy('optout:add')
    setError('')
    setNotice('')
    try {
      const res = await fetch('/api/admin/feedback/review-request-opt-outs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId,
          email: optOutEmail.trim() || undefined,
          phone: optOutPhone.trim() || undefined,
          reason: optOutReason.trim() || undefined,
        }),
      })
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(payload.error ?? 'COULD NOT ADD OPT-OUT')
        return
      }
      setOptOutEmail('')
      setOptOutPhone('')
      setOptOutReason('')
      setNotice('OPT-OUT ADDED')
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy('')
    }
  }

  async function removeOptOut(id: string) {
    setBusy(`optout:${id}`)
    setError('')
    setNotice('')
    try {
      const res = await fetch('/api/admin/feedback/review-request-opt-outs', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(payload.error ?? 'COULD NOT REMOVE OPT-OUT')
        return
      }
      setConfirmOptOutId(null)
      setNotice('OPT-OUT REMOVED')
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="space-y-4" data-testid="review-requests-panel">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="font-mono text-sm uppercase tracking-widest text-white">REVIEW REQUESTS</h2>
          <p className="font-mono text-2xs uppercase text-grey-light">
            NEUTRAL REQUESTS FOR RECENT GUESTS · NO REVIEW GATING · OPT-OUT AND COOLDOWN ENFORCED
          </p>
        </div>
        {permissions.canManage && singleVenue && (
          <Button size="sm" onClick={openNewRequest}>
            + NEW REQUEST
          </Button>
        )}
      </div>

      {!singleVenue && (
        <p className="font-mono text-2xs uppercase border border-warning px-3 py-2 text-warning">
          SELECT A SINGLE VENUE IN THE LEFT PANEL TO CREATE REQUESTS, MANAGE TEMPLATES OR EDIT
          OPT-OUTS. AGGREGATE VIEW IS READ-ONLY.
        </p>
      )}

      {error && (
        <p
          role="alert"
          className="font-mono text-xs uppercase border border-danger px-3 py-2 text-danger"
        >
          {error}
        </p>
      )}
      {notice && (
        <p
          role="status"
          className="font-mono text-xs uppercase border border-success px-3 py-2 text-success"
        >
          {notice}
        </p>
      )}

      {loading && !report ? (
        <p className="font-mono text-xs uppercase text-grey-light loading-cursor">
          LOADING REVIEW REQUESTS
        </p>
      ) : (
        <>
          {report && report.hasData && (
            <Panel padding="lg" className="space-y-4" data-testid="review-request-progress">
              <div>
                <p className="font-mono text-xs uppercase text-white">
                  {report.total} REVIEW REQUEST{report.total === 1 ? '' : 'S'} · REQUESTED{' '}
                  {report.requested} · SENT {report.sent} · REVIEWED {report.reviewed} · DECLINED{' '}
                  {report.declined}
                </p>
                <p className="font-mono text-2xs uppercase text-grey-light">
                  SAMPLE SIZE n={report.total} · VOUCHERS LINKED {report.voucherCount} · REMINDERS
                  STORED AT 0 (NO AUTOMATION)
                </p>
              </div>
              <div className="space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  OUTCOMES BY STATUS (n={report.total})
                </p>
                <ReviewRequestOutcomeChart report={report} />
              </div>
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-1">
                  <p className="font-mono text-2xs uppercase text-grey-light">
                    REQUESTS BY CHANNEL (n={report.total})
                  </p>
                  <ReviewRequestChannelChart report={report} />
                </div>
                <div className="space-y-3">
                  <ReviewRequestRateBar
                    label="SEND RATE"
                    rate={report.sendRate}
                    detail={`${report.sent}/${report.total} SENT (n=${report.total})`}
                  />
                  <ReviewRequestRateBar
                    label="REVIEW CONVERSION"
                    rate={report.reviewRate}
                    detail={
                      report.sent > 0
                        ? `${report.reviewed}/${report.sent} SENT REQUESTS MARKED REVIEWED (n=${report.sent})`
                        : 'NO SENT REQUESTS YET'
                    }
                  />
                  <ReviewRequestRateBar
                    label="DECLINED / OPT-OUT"
                    rate={report.declineRate}
                    detail={
                      report.sent > 0
                        ? `${report.declined}/${report.sent} SENT REQUESTS DECLINED (n=${report.sent})`
                        : 'NO SENT REQUESTS YET'
                    }
                  />
                </div>
              </div>
              <div className="space-y-1">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  REQUESTS PER MONTH (n={report.total})
                </p>
                <ReviewRequestTrendChart report={report} />
              </div>
            </Panel>
          )}

          <Panel padding="lg" className="space-y-3" data-testid="review-request-history">
            <h3 className="font-mono text-sm uppercase tracking-widest text-white">
              HISTORY ({requests.length})
            </h3>
            {requests.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">
                NO REVIEW REQUESTS YET. OPEN A CUSTOMER, EVENT OR FEEDBACK ITEM AND CHOOSE REVIEW
                REQUEST.
              </p>
            ) : (
              <ul className="space-y-2">
                {requests.map((request) => {
                  const transitions = allowedReviewRequestTransitions(request.status).filter(
                    (entry) => entry !== request.status,
                  )
                  return (
                    <li
                      key={request.id}
                      data-testid={`review-request-row-${request.id}`}
                      className="border border-grey-mid p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 font-mono text-2xs uppercase">
                          <span
                            className="border border-grey-mid px-1.5 py-0.5 text-white"
                            data-testid={`review-request-status-${request.id}`}
                          >
                            {statusLabel(request.status)}
                          </span>
                          <span className="border border-grey-mid px-1.5 py-0.5 text-grey-light">
                            {channelLabel(request.channel)}
                          </span>
                          <span className="text-white">
                            {request.recipientName || 'CUSTOMER'}
                          </span>
                          {request.recipientEmail && (
                            <span className="text-grey-light">{request.recipientEmail}</span>
                          )}
                          {request.voucher && (
                            <span className="border border-grey-mid px-1.5 py-0.5 text-grey-light">
                              VOUCHER #{request.voucher.number} · {request.voucher.status}
                            </span>
                          )}
                        </div>
                        {permissions.canManage && (
                          <div className="flex flex-wrap gap-1.5">
                            {transitions.map((next) => (
                              <Button
                                key={next}
                                size="sm"
                                variant={next === 'DECLINED' ? 'danger' : 'ghost'}
                                disabled={busy !== ''}
                                onClick={() => void transition(request, next)}
                              >
                                MARK {statusLabel(next)}
                              </Button>
                            ))}
                            {confirmDeleteId === request.id ? (
                              <>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  disabled={busy !== ''}
                                  onClick={() => void deleteRequest(request.id)}
                                >
                                  CONFIRM DELETE
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setConfirmDeleteId(null)}
                                >
                                  CANCEL
                                </Button>
                              </>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={busy !== ''}
                                onClick={() => setConfirmDeleteId(request.id)}
                              >
                                DELETE
                              </Button>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-3 font-mono text-2xs uppercase text-grey-light">
                        <span>CREATED {request.createdAt.slice(0, 10)}</span>
                        {request.sentAt && <span>SENT {request.sentAt.slice(0, 10)}</span>}
                        {request.cooldownUntil && (
                          <span>COOLDOWN UNTIL {request.cooldownUntil.slice(0, 10)}</span>
                        )}
                        {request.templateName && <span>TEMPLATE {request.templateName}</span>}
                        {request.links.customer && <span>CUSTOMER {request.links.customer.label}</span>}
                        {request.links.event && <span>EVENT {request.links.event.label}</span>}
                        {request.links.booking && <span>BOOKING {request.links.booking.label}</span>}
                        {request.links.feedbackItem && (
                          <span>FEEDBACK {request.links.feedbackItem.label}</span>
                        )}
                      </div>
                      {request.renderedBody && (
                        <p className="font-mono text-xs text-grey-light whitespace-pre-wrap">
                          {request.renderedBody}
                        </p>
                      )}
                      {request.history.length > 0 && (
                        <details className="font-mono text-2xs uppercase text-grey-light">
                          <summary className="cursor-pointer text-white">
                            HISTORY ({request.history.length})
                          </summary>
                          <ul className="mt-1 space-y-0.5">
                            {request.history.map((entry, index) => (
                              <li key={`${entry.at}-${index}`}>
                                <span className="text-white">{entry.type}</span> ·{' '}
                                {entry.at.slice(0, 16).replace('T', ' ')}
                                {entry.byName ? ` · ${entry.byName}` : ''}
                                {entry.from || entry.to
                                  ? ` · ${entry.from ?? '?'} → ${entry.to ?? '?'}`
                                  : ''}
                                {entry.note ? ` · ${entry.note}` : ''}
                              </li>
                            ))}
                          </ul>
                        </details>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </Panel>

          <Panel padding="lg" className="space-y-3" data-testid="review-request-opt-outs">
            <div>
              <h3 className="font-mono text-sm uppercase tracking-widest text-white">
                OPT-OUTS ({optOuts.length})
              </h3>
              <p className="font-mono text-2xs uppercase text-grey-light">
                OPT-OUTS ARE KEYED BY NORMALISED EMAIL / PHONE PER VENUE AND BLOCK EVERY REQUEST.
                A DECLINED RESPONSE AUTOMATICALLY CREATES AN OPT-OUT.
              </p>
            </div>
            {permissions.canManage && singleVenue && (
              <div className="flex flex-wrap items-end gap-2">
                <Input
                  label="OPT-OUT EMAIL"
                  aria-label="OPT-OUT EMAIL"
                  type="email"
                  value={optOutEmail}
                  onChange={(e) => setOptOutEmail(e.target.value)}
                  placeholder="guest@example.com"
                />
                <Input
                  label="OPT-OUT PHONE"
                  aria-label="OPT-OUT PHONE"
                  value={optOutPhone}
                  onChange={(e) => setOptOutPhone(e.target.value)}
                  placeholder="021 555 1234"
                />
                <Input
                  label="REASON (OPTIONAL)"
                  aria-label="OPT-OUT REASON"
                  value={optOutReason}
                  onChange={(e) => setOptOutReason(e.target.value)}
                  placeholder="ASKED NOT TO BE CONTACTED"
                />
                <Button
                  size="sm"
                  onClick={() => void addOptOut()}
                  loading={busy === 'optout:add'}
                  disabled={!optOutEmail.trim() && !optOutPhone.trim()}
                >
                  ADD OPT-OUT
                </Button>
              </div>
            )}
            {optOuts.length === 0 ? (
              <p className="font-mono text-2xs uppercase text-grey-light">NO OPT-OUTS RECORDED</p>
            ) : (
              <ul className="space-y-1">
                {optOuts.map((optOut) => (
                  <li
                    key={optOut.id}
                    data-testid={`review-request-opt-out-${optOut.id}`}
                    className="border border-grey-mid px-2 py-1.5 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="font-mono text-2xs uppercase text-grey-light">
                      <span className="text-white">{optOut.recipientKey}</span>
                      {optOut.customerName ? ` · ${optOut.customerName}` : ''}
                      {optOut.reason ? ` · ${optOut.reason}` : ''}
                      {` · ${optOut.createdAt.slice(0, 10)}`}
                    </div>
                    {permissions.canManage && (
                      <div className="flex gap-1.5">
                        {confirmOptOutId === optOut.id ? (
                          <>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={busy !== ''}
                              onClick={() => void removeOptOut(optOut.id)}
                            >
                              CONFIRM REMOVE
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmOptOutId(null)}
                            >
                              CANCEL
                            </Button>
                          </>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy !== ''}
                            onClick={() => setConfirmOptOutId(optOut.id)}
                          >
                            REMOVE
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </>
      )}

      <ReviewRequestTemplatesPanel venueId={venueId} venueName={venueName || undefined} />

      <ReviewRequestModal
        isOpen={modalOpen}
        onClose={() => {
          setModalOpen(false)
          void load()
        }}
        subject={modalSubject}
        onCreated={() => void load()}
      />
    </div>
  )
}
