'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import {
  DEFAULT_REVIEW_REQUEST_BODY,
  DEFAULT_REVIEW_REQUEST_SUBJECT,
  REVIEW_REQUEST_CHANNELS,
  REVIEW_REQUEST_CHANNEL_LABELS,
  REVIEW_REQUEST_MERGE_FIELDS,
  extractReviewRequestMergeFields,
  renderReviewRequestCopy,
  type ReviewRequestChannel,
  type ReviewRequestTemplateView,
  type ReviewRequestView,
} from '@/lib/review-requests'

export interface ReviewRequestSubject {
  venueId: string
  customerId?: string | null
  eventId?: string | null
  bookingId?: string | null
  feedbackItemId?: string | null
  name?: string | null
  email?: string | null
  phone?: string | null
  visitDate?: string | null
  venueName?: string | null
}

interface ModalVenueSettings {
  id: string
  name: string
  googleReviewUrl: string | null
  cooldownDays: number
}

interface VoucherOption {
  id: string
  number: string
  amount: number
  status: string
  customerName: string | null
}

interface RequestsIndexResponse {
  venue?: ModalVenueSettings | null
  vouchers?: VoucherOption[]
  permissions?: {
    canManage?: boolean
    canViewGiftCards?: boolean
    canIssueGiftCards?: boolean
  }
  error?: string
}

type VoucherMode = 'NONE' | 'EXISTING' | 'ISSUE_NEW'

function newIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `rr_${crypto.randomUUID()}`
  }
  return `rr_${Date.now()}_${Math.random().toString(36).slice(2)}`
}

function dayOnly(value: string | null | undefined): string {
  const raw = String(value ?? '').trim()
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(raw)
  return match ? match[1] : ''
}

function copyToClipboard(text: string): Promise<void> {
  const promise = navigator.clipboard?.writeText?.(text)
  if (promise && typeof promise.then === 'function') return promise
  return Promise.reject(new Error('CLIPBOARD UNAVAILABLE'))
}

/**
 * Shared review-request composer (#537). Opened from the Customer drawer, the
 * BEO builder, the feedback detail view and the REQUESTS tab.
 *
 * Compliance: neutral default copy (code constant), live merge preview, no
 * review gating, optional voucher defaults to NONE and a new card is only
 * issued on the explicit confirm click (never automatically).
 */
export function ReviewRequestModal({
  isOpen,
  onClose,
  subject,
  onCreated,
}: {
  isOpen: boolean
  onClose: () => void
  subject: ReviewRequestSubject | null
  onCreated?: (request: ReviewRequestView) => void
}) {
  const venueId = subject?.venueId ?? ''
  const subjectEmail = subject?.email ?? ''
  const subjectName = subject?.name ?? ''
  const subjectPhone = subject?.phone ?? ''
  const subjectVisitDate = subject?.visitDate ?? ''
  const [loadingOptions, setLoadingOptions] = useState(false)
  const [templates, setTemplates] = useState<ReviewRequestTemplateView[]>([])
  const [vouchers, setVouchers] = useState<VoucherOption[]>([])
  const [venue, setVenue] = useState<ModalVenueSettings | null>(null)
  const [canViewGiftCards, setCanViewGiftCards] = useState(false)
  const [canIssueGiftCards, setCanIssueGiftCards] = useState(false)

  const [channel, setChannel] = useState<ReviewRequestChannel>('EMAIL')
  const [templateId, setTemplateId] = useState('')
  const [recipientName, setRecipientName] = useState('')
  const [recipientEmail, setRecipientEmail] = useState('')
  const [recipientPhone, setRecipientPhone] = useState('')
  const [visitDate, setVisitDate] = useState('')
  const [subjectText, setSubjectText] = useState(DEFAULT_REVIEW_REQUEST_SUBJECT)
  const [bodyText, setBodyText] = useState(DEFAULT_REVIEW_REQUEST_BODY)

  const [voucherMode, setVoucherMode] = useState<VoucherMode>('NONE')
  const [voucherId, setVoucherId] = useState('')
  const [voucherAmount, setVoucherAmount] = useState('')
  const [voucherMessage, setVoucherMessage] = useState('')
  const [confirmIssue, setConfirmIssue] = useState(false)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [created, setCreated] = useState<ReviewRequestView | null>(null)
  const [sentNow, setSentNow] = useState(false)

  // Delivery (EMAIL SMTP) fields — supplied per request, never stored.
  const [smtpHost, setSmtpHost] = useState('')
  const [smtpPort, setSmtpPort] = useState('587')
  const [smtpUser, setSmtpUser] = useState('')
  const [smtpPass, setSmtpPass] = useState('')
  const [smtpFrom, setSmtpFrom] = useState('')

  const idempotencyKeyRef = useRef('')
  const optionsSeq = useRef(0)

  useEffect(() => {
    if (!isOpen) return
    optionsSeq.current += 1
    const seq = optionsSeq.current
    idempotencyKeyRef.current = newIdempotencyKey()
    setLoadingOptions(true)
    setTemplates([])
    setVouchers([])
    setVenue(null)
    setCanViewGiftCards(false)
    setCanIssueGiftCards(false)
    setChannel(subjectEmail ? 'EMAIL' : 'PRINT')
    setTemplateId('')
    setRecipientName(subjectName)
    setRecipientEmail(subjectEmail)
    setRecipientPhone(subjectPhone)
    setVisitDate(dayOnly(subjectVisitDate))
    setSubjectText(DEFAULT_REVIEW_REQUEST_SUBJECT)
    setBodyText(DEFAULT_REVIEW_REQUEST_BODY)
    setVoucherMode('NONE')
    setVoucherId('')
    setVoucherAmount('')
    setVoucherMessage('')
    setConfirmIssue(false)
    setBusy(false)
    setError('')
    setNotice('')
    setCreated(null)
    setSentNow(false)
    setSmtpHost('')
    setSmtpPort('587')
    setSmtpUser('')
    setSmtpPass('')
    setSmtpFrom('')
    if (!venueId) {
      setLoadingOptions(false)
      return
    }
    const query = `venueId=${encodeURIComponent(venueId)}`
    void Promise.all([
      fetch(`/api/admin/feedback/review-requests?${query}&include=vouchers`)
        .then(async (r) => ({ ok: r.ok, body: (await r.json().catch(() => ({}))) as RequestsIndexResponse }))
        .catch(() => ({ ok: false, body: {} as RequestsIndexResponse })),
      fetch(`/api/admin/feedback/review-request-templates?${query}`)
        .then(async (r) => ({ ok: r.ok, body: (await r.json().catch(() => ({}))) as { templates?: ReviewRequestTemplateView[] } }))
        .catch(() => ({ ok: false, body: {} as { templates?: ReviewRequestTemplateView[] } })),
    ]).then(([index, templateRes]) => {
      if (seq !== optionsSeq.current) return
      if (!index.ok) {
        setError(index.body.error ?? 'COULD NOT LOAD REVIEW REQUEST OPTIONS')
      }
      setVenue(index.body.venue ?? null)
      setVouchers(Array.isArray(index.body.vouchers) ? index.body.vouchers : [])
      setCanViewGiftCards(Boolean(index.body.permissions?.canViewGiftCards))
      setCanIssueGiftCards(Boolean(index.body.permissions?.canIssueGiftCards))
      setTemplates(Array.isArray(templateRes.body.templates) ? templateRes.body.templates : [])
      setLoadingOptions(false)
    })
  }, [isOpen, subjectEmail, subjectName, subjectPhone, subjectVisitDate, venueId])

  const mergedFields = useMemo(
    () => ({
      subject: extractReviewRequestMergeFields(subjectText),
      body: extractReviewRequestMergeFields(bodyText),
    }),
    [subjectText, bodyText],
  )

  const needsReviewUrl =
    channel === 'LINK' ||
    mergedFields.subject.includes('review_url') ||
    mergedFields.body.includes('review_url')
  const reviewUrl = venue?.googleReviewUrl ?? ''
  const missingReviewUrl = needsReviewUrl && !reviewUrl

  const preview = useMemo(
    () =>
      renderReviewRequestCopy(
        { subject: subjectText, body: bodyText },
        {
          customerName: recipientName,
          venueName: venue?.name ?? subject?.venueName ?? '',
          visitDate: visitDate || '(FROM QUALIFYING RECORD)',
          reviewUrl,
        },
      ),
    [subjectText, bodyText, recipientName, venue?.name, subject?.venueName, visitDate, reviewUrl],
  )

  function applyTemplate(id: string) {
    setTemplateId(id)
    if (!id) {
      setSubjectText(DEFAULT_REVIEW_REQUEST_SUBJECT)
      setBodyText(DEFAULT_REVIEW_REQUEST_BODY)
      return
    }
    const template = templates.find((entry) => entry.id === id)
    if (!template) return
    setChannel(template.channel)
    setSubjectText(template.subject ?? '')
    setBodyText(template.body)
  }

  const issueNewUnconfirmed = voucherMode === 'ISSUE_NEW' && !confirmIssue
  const emailMissing = channel === 'EMAIL' && !recipientEmail.trim()
  const canSubmit =
    !busy &&
    !loadingOptions &&
    Boolean(venueId) &&
    !emailMissing &&
    !missingReviewUrl &&
    !issueNewUnconfirmed &&
    (channel !== 'EMAIL' || Boolean(subjectText.trim()))

  async function submit() {
    if (!subject || !canSubmit) return
    setBusy(true)
    setError('')
    setNotice('')
    const voucher =
      voucherMode === 'NONE'
        ? { mode: 'NONE' as const }
        : voucherMode === 'EXISTING'
          ? { mode: 'EXISTING' as const, giftCardId: voucherId }
          : {
              mode: 'ISSUE_NEW' as const,
              amount: Number(voucherAmount),
              message: voucherMessage.trim() || null,
              confirmIssue: true as const,
            }
    try {
      const res = await fetch('/api/admin/feedback/review-requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venueId: subject.venueId,
          channel,
          templateId: templateId || undefined,
          customerId: subject.customerId ?? undefined,
          eventId: subject.eventId ?? undefined,
          bookingId: subject.bookingId ?? undefined,
          feedbackItemId: subject.feedbackItemId ?? undefined,
          recipientName: recipientName.trim() || undefined,
          recipientEmail: recipientEmail.trim() || undefined,
          recipientPhone: recipientPhone.trim() || undefined,
          visitDate: visitDate || undefined,
          subject: subjectText,
          body: bodyText,
          voucher,
          idempotencyKey: idempotencyKeyRef.current,
        }),
      })
      const payload = (await res.json().catch(() => ({}))) as {
        request?: ReviewRequestView
        error?: string
      }
      if (!res.ok || !payload.request) {
        setError(payload.error ?? 'COULD NOT CREATE REVIEW REQUEST')
        return
      }
      setCreated(payload.request)
      setSentNow(payload.request.status === 'SENT')
      onCreated?.(payload.request)
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  async function sendOrMarkSent() {
    if (!created) return
    setBusy(true)
    setError('')
    setNotice('')
    const body: Record<string, unknown> =
      created.channel === 'EMAIL'
        ? {
            smtpHost,
            smtpPort: Number(smtpPort) || 587,
            smtpUser,
            smtpPass,
            smtpFrom,
          }
        : {}
    try {
      const res = await fetch(
        `/api/admin/feedback/review-requests/${encodeURIComponent(created.id)}/send`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      const payload = (await res.json().catch(() => ({}))) as {
        request?: ReviewRequestView
        error?: string
      }
      if (!res.ok || !payload.request) {
        setError(payload.error ?? 'COULD NOT SEND REVIEW REQUEST')
        return
      }
      setCreated(payload.request)
      setSentNow(true)
      setNotice(created.channel === 'EMAIL' ? 'EMAIL SENT' : 'MARKED SENT')
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  function copyDeliveryText(text: string, label: string) {
    copyToClipboard(text).then(
      () => setNotice(label),
      () => setError('COULD NOT COPY - SELECT THE TEXT MANUALLY'),
    )
  }

  const shareUrl =
    venue?.googleReviewUrl ||
    (() => {
      const match = /https?:\/\/\S+/.exec(created?.renderedBody ?? '')
      return match ? match[0] : ''
    })()
  const printableText = created
    ? [created.renderedSubject ? `${created.renderedSubject}\n` : '', created.renderedBody ?? '']
        .join('\n')
        .trim()
    : ''

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (busy) return
        onClose()
      }}
      title="REVIEW REQUEST"
      size="lg"
    >
      <div className="space-y-4" data-testid="review-request-modal">
        <p className="font-mono text-2xs uppercase text-grey-light">
          NEUTRAL COPY ONLY - NO REVIEW GATING OR INCENTIVE-CONDITIONAL WORDING. A VOUCHER IS AN
          UNCONDITIONAL THANK-YOU AND IS NEVER CONDITIONAL ON A REVIEW.
        </p>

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

        {loadingOptions ? (
          <p className="font-mono text-xs uppercase text-grey-light loading-cursor">
            LOADING OPTIONS
          </p>
        ) : created ? (
          <div className="space-y-4" data-testid="review-request-delivery">
            <div className="border border-grey-mid p-3 space-y-1">
              <p className="font-mono text-xs uppercase text-white">
                REQUEST LOGGED · {created.channel} · {created.status}
              </p>
              <p className="font-mono text-2xs uppercase text-grey-light">
                {created.recipientName ?? 'CUSTOMER'}
                {created.recipientEmail ? ` · ${created.recipientEmail}` : ''}
                {created.voucher ? ` · VOUCHER #${created.voucher.number} (${created.voucher.status})` : ''}
              </p>
              {created.renderedSubject && (
                <p className="font-mono text-xs text-white">{created.renderedSubject}</p>
              )}
              <p className="font-mono text-xs text-grey-light whitespace-pre-wrap">
                {created.renderedBody}
              </p>
            </div>

            {created.recipientKey && (
              <p className="font-mono text-2xs uppercase text-grey-light">
                SUPPRESSION KEY {created.recipientKey}
                {created.voucher ? ' · VOUCHER LINKED READ-ONLY (DETAILS UNCHANGED)' : ''}
              </p>
            )}

            {created.channel === 'EMAIL' && !sentNow && (
              <div className="border border-grey-mid p-3 space-y-2" data-testid="review-request-email">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  SMTP SETTINGS ARE USED FOR THIS SEND ONLY AND ARE NEVER STORED.
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <Input
                    label="SMTP host"
                    aria-label="SMTP HOST"
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder="smtp.example.com"
                  />
                  <Input
                    label="SMTP port"
                    aria-label="SMTP PORT"
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    placeholder="587"
                  />
                  <Input
                    label="SMTP user"
                    aria-label="SMTP USER"
                    value={smtpUser}
                    onChange={(e) => setSmtpUser(e.target.value)}
                  />
                  <Input
                    label="SMTP password"
                    aria-label="SMTP PASS"
                    type="password"
                    value={smtpPass}
                    onChange={(e) => setSmtpPass(e.target.value)}
                  />
                  <Input
                    label="SMTP from"
                    aria-label="SMTP FROM"
                    value={smtpFrom}
                    onChange={(e) => setSmtpFrom(e.target.value)}
                    placeholder="hello@venue.co.nz"
                  />
                </div>
                <Button size="sm" onClick={() => void sendOrMarkSent()} loading={busy}>
                  SEND EMAIL
                </Button>
              </div>
            )}

            {created.channel === 'PRINT' && (
              <div className="border border-grey-mid p-3 space-y-2" data-testid="review-request-print">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  PRINT / COPY SHEET - HAND TO THE GUEST OR COPY THE TEXT.
                </p>
                <Textarea
                  label="Print / copy sheet"
                  aria-label="PRINT SHEET"
                  readOnly
                  rows={5}
                  value={printableText}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => copyDeliveryText(printableText, 'TEXT COPIED')}
                  >
                    COPY TEXT
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      if (typeof window !== 'undefined' && typeof window.print === 'function') {
                        window.print()
                      }
                    }}
                  >
                    PRINT
                  </Button>
                  {!sentNow && (
                    <Button size="sm" onClick={() => void sendOrMarkSent()} loading={busy}>
                      MARK SENT
                    </Button>
                  )}
                </div>
              </div>
            )}

            {created.channel === 'LINK' && (
              <div className="border border-grey-mid p-3 space-y-2" data-testid="review-request-link">
                <p className="font-mono text-2xs uppercase text-grey-light">
                  PLAIN GOOGLE REVIEW LINK - COPY AND SHARE IT, THEN MARK SENT (NO TRACKED REDIRECT).
                </p>
                <div className="border border-grey-mid p-2 font-mono text-xs text-white break-all">
                  {shareUrl || 'NO GOOGLE REVIEW URL SET'}
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={!shareUrl}
                    onClick={() => copyDeliveryText(shareUrl, 'LINK COPIED')}
                  >
                    COPY LINK
                  </Button>
                  {!sentNow && (
                    <Button size="sm" onClick={() => void sendOrMarkSent()} loading={busy}>
                      MARK SENT
                    </Button>
                  )}
                </div>
              </div>
            )}

            {sentNow && (
              <p className="font-mono text-xs uppercase text-success" data-testid="review-request-sent">
                {created.channel === 'EMAIL' ? 'EMAIL SENT' : 'MARKED SENT'}
              </p>
            )}

            <div className="flex justify-end">
              <Button size="sm" onClick={onClose}>
                DONE
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <Select
                label="CHANNEL"
                aria-label="CHANNEL"
                value={channel}
                onChange={(e) => setChannel(e.target.value as ReviewRequestChannel)}
                options={REVIEW_REQUEST_CHANNELS.map((value) => ({
                  value,
                  label: REVIEW_REQUEST_CHANNEL_LABELS[value],
                }))}
              />
              <Select
                label="TEMPLATE"
                aria-label="TEMPLATE"
                value={templateId}
                onChange={(e) => applyTemplate(e.target.value)}
                options={[
                  { value: '', label: 'NEUTRAL DEFAULT (CODE COPY)' },
                  ...templates.map((template) => ({
                    value: template.id,
                    label: `${template.name} · ${template.channel}${template.isActive ? '' : ' · INACTIVE'}`,
                  })),
                ]}
              />
              <Input
                label="RECIPIENT NAME"
                aria-label="RECIPIENT NAME"
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                placeholder="GUEST NAME"
              />
              <Input
                label="RECIPIENT EMAIL"
                aria-label="RECIPIENT EMAIL"
                type="email"
                value={recipientEmail}
                onChange={(e) => setRecipientEmail(e.target.value)}
                placeholder="guest@example.com"
              />
              <Input
                label="RECIPIENT PHONE"
                aria-label="RECIPIENT PHONE"
                value={recipientPhone}
                onChange={(e) => setRecipientPhone(e.target.value)}
                placeholder="OPTIONAL"
              />
              <Input
                label="VISIT DATE"
                aria-label="VISIT DATE"
                type="date"
                value={visitDate}
                onChange={(e) => setVisitDate(e.target.value)}
              />
            </div>
            <p className="font-mono text-2xs uppercase text-grey-light">
              LEAVE THE VISIT DATE BLANK TO USE THE QUALIFYING RECORD&apos;S DATE. ONLY A COMPLETED
              BOOKING, COMPLETED EVENT OR COMPLETED/FULFILLED ORDER WITHIN THE LAST 30 DAYS IS
              ELIGIBLE.
            </p>

            {channel === 'EMAIL' && !recipientEmail.trim() && (
              <p className="font-mono text-2xs uppercase text-warning">
                EMAIL REQUIRES A RECIPIENT EMAIL ADDRESS.
              </p>
            )}
            {missingReviewUrl && (
              <p className="font-mono text-2xs uppercase text-warning" data-testid="review-url-missing">
                SET THE GOOGLE REVIEW URL IN SETTINGS BEFORE SENDING A REVIEW REQUEST.
              </p>
            )}

            {channel === 'EMAIL' && (
              <Input
                label="SUBJECT"
                aria-label="SUBJECT"
                value={subjectText}
                onChange={(e) => setSubjectText(e.target.value)}
                placeholder="EMAIL SUBJECT"
              />
            )}
            <Textarea
              label="MESSAGE"
              aria-label="MESSAGE"
              value={bodyText}
              onChange={(e) => setBodyText(e.target.value)}
              rows={4}
            />
            <p className="font-mono text-2xs uppercase text-grey-light">
              MERGE FIELDS:{' '}
              {REVIEW_REQUEST_MERGE_FIELDS.map((field) => `{{${field.key}}}`).join(' · ')}
            </p>

            <div className="border border-grey-mid p-3 space-y-1" data-testid="review-request-preview">
              <p className="font-mono text-2xs uppercase text-grey-light">PREVIEW</p>
              {preview.subject && (
                <p className="font-mono text-xs text-white">{preview.subject}</p>
              )}
              <p className="font-mono text-xs text-grey-light whitespace-pre-wrap">{preview.body}</p>
            </div>

            <div className="border border-grey-mid p-3 space-y-2" data-testid="review-request-voucher">
              <p className="font-mono text-2xs uppercase tracking-wider text-grey-light">
                OPTIONAL GIFT VOUCHER THANK-YOU (UNCONDITIONAL)
              </p>
              <Select
                label="VOUCHER"
                aria-label="VOUCHER"
                value={voucherMode}
                onChange={(e) => setVoucherMode(e.target.value as VoucherMode)}
                options={[
                  { value: 'NONE', label: 'NONE (DEFAULT)' },
                  ...(canViewGiftCards
                    ? [{ value: 'EXISTING', label: 'LINK AN EXISTING ISSUED / SENT VOUCHER' }]
                    : []),
                  ...(canIssueGiftCards
                    ? [{ value: 'ISSUE_NEW', label: 'ISSUE A NEW VOUCHER (EXPLICIT CONFIRM)' }]
                    : []),
                ]}
              />
              {voucherMode === 'EXISTING' && (
                <Select
                  label="VOUCHER CARD"
                  aria-label="VOUCHER CARD"
                  value={voucherId}
                  onChange={(e) => setVoucherId(e.target.value)}
                  options={[
                    { value: '', label: 'SELECT A VOUCHER' },
                    ...vouchers.map((card) => ({
                      value: card.id,
                      label: `#${card.number} · $${card.amount.toFixed(2)} · ${card.status}${
                        card.customerName ? ` · ${card.customerName}` : ''
                      }`,
                    })),
                  ]}
                />
              )}
              {voucherMode === 'ISSUE_NEW' && (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                    <Input
                      label="VOUCHER AMOUNT"
                      aria-label="VOUCHER AMOUNT"
                      type="number"
                      value={voucherAmount}
                      onChange={(e) => setVoucherAmount(e.target.value)}
                      placeholder="50"
                    />
                    <Input
                      label="VOUCHER MESSAGE"
                      aria-label="VOUCHER MESSAGE"
                      value={voucherMessage}
                      onChange={(e) => setVoucherMessage(e.target.value)}
                      placeholder="THANK YOU FOR VISITING"
                    />
                  </div>
                  <label className="flex items-start gap-2 font-mono text-2xs uppercase text-grey-light">
                    <input
                      type="checkbox"
                      aria-label="CONFIRM ISSUE NEW VOUCHER"
                      checked={confirmIssue}
                      onChange={(e) => setConfirmIssue(e.target.checked)}
                      className="mt-0.5"
                    />
                    CONFIRM ISSUE A NEW VOUCHER NOW - THIS USES THE NEXT PREMADE CARD AND IS NOT
                    CONDITIONAL ON A REVIEW. NEVER ISSUED AUTOMATICALLY.
                  </label>
                </div>
              )}
              {voucherMode !== 'NONE' && (
                <p className="font-mono text-2xs uppercase text-grey-light">
                  THE VOUCHER IS A THANK-YOU FOR THE VISIT REGARDLESS OF WHETHER A REVIEW IS LEFT OR
                  ITS RATING. EXISTING CARD DETAILS ARE NEVER CHANGED.
                </p>
              )}
            </div>

            <div className="flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={onClose} disabled={busy}>
                CANCEL
              </Button>
              <Button
                size="sm"
                onClick={() => void submit()}
                loading={busy}
                disabled={!canSubmit}
              >
                CREATE REQUEST
              </Button>
            </div>
          </div>
        )}
      </div>
    </Modal>
  )
}
