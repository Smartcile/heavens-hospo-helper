'use client'

import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import {
  FEEDBACK_SOURCES,
  FEEDBACK_SOURCE_LABELS,
  parseFeedbackDay,
  type FeedbackSource,
} from '@/lib/feedback'
import { parseEmailMessage } from '@/lib/feedback-email'

export interface FeedbackVenueOption {
  id: string
  name: string
}

const MANUAL_SOURCES: FeedbackSource[] = ['MANUAL', 'GOOGLE', 'TRIPADVISOR', 'DISHCULT', 'RESDIARY', 'OTHER']
const MAX_EMAIL_FILE_BYTES = 2 * 1024 * 1024

export function FeedbackCaptureModal({
  isOpen,
  onClose,
  venueId,
  venues,
  today,
  onSaved,
}: {
  isOpen: boolean
  onClose: () => void
  venueId: string
  venues: FeedbackVenueOption[]
  today: string
  onSaved: (itemId?: string) => void
}) {
  const defaultVenueId = venueId || venues[0]?.id || ''
  const [mode, setMode] = useState<'MANUAL' | 'EMAIL'>('MANUAL')
  const [targetVenue, setTargetVenue] = useState(defaultVenueId)
  const [source, setSource] = useState<FeedbackSource>('MANUAL')
  const [authorLabel, setAuthorLabel] = useState('')
  const [authorEmail, setAuthorEmail] = useState('')
  const [authorPhone, setAuthorPhone] = useState('')
  const [rating, setRating] = useState('')
  const [ratingScale, setRatingScale] = useState('5')
  const [receivedAt, setReceivedAt] = useState(today)
  const [serviceDate, setServiceDate] = useState('')
  const [sourceUrl, setSourceUrl] = useState('')
  const [externalId, setExternalId] = useState('')
  const [body, setBody] = useState('')
  const [riskFlag, setRiskFlag] = useState(false)

  const [emailRaw, setEmailRaw] = useState('')
  const [emailIssues, setEmailIssues] = useState<string[]>([])
  const [emailPayload, setEmailPayload] = useState<Record<string, unknown> | null>(null)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!isOpen) return
    setMode('MANUAL')
    setTargetVenue(defaultVenueId)
    setSource('MANUAL')
    setAuthorLabel('')
    setAuthorEmail('')
    setAuthorPhone('')
    setRating('')
    setRatingScale('5')
    setReceivedAt(today)
    setServiceDate('')
    setSourceUrl('')
    setExternalId('')
    setBody('')
    setRiskFlag(false)
    setEmailRaw('')
    setEmailIssues([])
    setEmailPayload(null)
    setBusy(false)
    setError('')
  }, [isOpen, defaultVenueId, today])

  function switchMode(next: 'MANUAL' | 'EMAIL') {
    setMode(next)
    setSource(next === 'EMAIL' ? 'EMAIL' : 'MANUAL')
    setError('')
  }

  function parseEmail() {
    setError('')
    const result = parseEmailMessage(emailRaw)
    if (result.error || !result.message) {
      setError(result.error ?? 'COULD NOT READ THAT EMAIL')
      return
    }
    const message = result.message
    const parsedDate = parseFeedbackDay(message.dateHeader)
    const dateIssues: string[] = []
    if (!message.dateHeader) {
      dateIssues.push('NO DATE HEADER FOUND - PICK THE RECEIVED DATE BEFORE SAVING')
    } else if (!parsedDate) {
      dateIssues.push('EMAIL DATE NOT RECOGNISED - PICK THE RECEIVED DATE BEFORE SAVING')
    }
    setSource('EMAIL')
    setAuthorLabel(message.fromName ?? '')
    setAuthorEmail(message.fromEmail ?? '')
    setReceivedAt(parsedDate ?? '')
    setBody(message.body)
    setExternalId(message.messageId ?? '')
    setEmailIssues([...message.issues, ...dateIssues])
    const audit: Record<string, unknown> = {}
    if (message.subject) audit.subject = message.subject
    if (message.fromName) audit.fromName = message.fromName
    if (message.fromEmail) audit.fromEmail = message.fromEmail
    if (message.dateHeader) audit.dateHeader = message.dateHeader
    if (message.messageId) audit.messageId = message.messageId
    setEmailPayload(Object.keys(audit).length > 0 ? audit : null)
  }

  async function loadEmailFile(file: File | undefined) {
    if (!file) return
    if (file.size > MAX_EMAIL_FILE_BYTES) {
      setError('EMAIL FILE IS TOO LARGE - MAX 2 MB')
      return
    }
    try {
      setEmailRaw(await file.text())
      setError('')
    } catch {
      setError('COULD NOT READ THE .EML FILE')
    }
  }

  async function submit() {
    setError('')
    if (!targetVenue) {
      setError('SELECT A VENUE FIRST')
      return
    }
    if (!body.trim()) {
      setError('REVIEW TEXT IS REQUIRED')
      return
    }
    if (!receivedAt || !parseFeedbackDay(receivedAt)) {
      setError('RECEIVED DATE IS REQUIRED - PICK THE DATE BEFORE SAVING')
      return
    }
    setBusy(true)
    try {
      const payload: Record<string, unknown> = {
        venueId: targetVenue,
        source: mode === 'EMAIL' ? 'EMAIL' : source,
        authorLabel: authorLabel.trim() || null,
        authorEmail: authorEmail.trim() || null,
        authorPhone: authorPhone.trim() || null,
        rating: rating.trim() === '' ? null : rating.trim(),
        ratingScale: rating.trim() === '' ? null : Number(ratingScale),
        receivedAt,
        serviceDate: serviceDate || null,
        sourceUrl: sourceUrl.trim() || null,
        externalId: externalId.trim() || null,
        body,
        riskFlag,
      }
      if (mode === 'EMAIL' && emailPayload) payload.payload = emailPayload
      const res = await fetch('/api/admin/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data.error ?? 'COULD NOT SAVE FEEDBACK')
        return
      }
      onSaved(data?.item?.id)
      onClose()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  const manualSourceOptions = FEEDBACK_SOURCES.filter((value) => MANUAL_SOURCES.includes(value)).map((value) => ({
    value,
    label: FEEDBACK_SOURCE_LABELS[value],
  }))
  const scaleOptions = ['5', '10', '100'].map((value) => ({ value, label: `${value}-POINT` }))

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="ADD FEEDBACK" size="xl">
      <div className="space-y-4">
        <div className="flex gap-2">
          <Button
            size="sm"
            variant={mode === 'MANUAL' ? 'primary' : 'ghost'}
            onClick={() => switchMode('MANUAL')}
          >
            MANUAL / PASTE
          </Button>
          <Button
            size="sm"
            variant={mode === 'EMAIL' ? 'primary' : 'ghost'}
            onClick={() => switchMode('EMAIL')}
          >
            EMAIL / .EML
          </Button>
        </div>

        {venues.length > 0 && (
          <div className="max-w-sm">
            <Select
              label="VENUE"
              aria-label="VENUE"
              value={targetVenue}
              onChange={(event) => setTargetVenue(event.target.value)}
              options={venues.map((venue) => ({ value: venue.id, label: venue.name }))}
            />
          </div>
        )}

        {mode === 'EMAIL' && (
          <div className="space-y-2 border border-grey-mid p-3">
            <p className="font-mono text-2xs uppercase text-grey-light">
              PASTE AN EMAIL OR LOAD A .EML FILE, THEN PARSE. THE PARSED FIELDS BELOW STAY EDITABLE BEFORE SAVING.
            </p>
            <Textarea
              label="EMAIL CONTENT"
              aria-label="EMAIL CONTENT"
              value={emailRaw}
              onChange={(event) => setEmailRaw(event.target.value)}
              rows={6}
              placeholder="PASTE THE EMAIL OR .EML CONTENT HERE..."
            />
            <div className="flex flex-wrap items-center gap-2">
              <label className="font-mono text-xs uppercase border border-grey-mid px-3 py-1.5 text-grey-light hover:border-white hover:text-white cursor-pointer transition-colors">
                LOAD .EML FILE
                <input
                  type="file"
                  accept=".eml,.txt,text/plain,message/rfc822"
                  className="hidden"
                  aria-label="LOAD .EML FILE"
                  onChange={(event) => void loadEmailFile(event.target.files?.[0])}
                />
              </label>
              <Button size="sm" onClick={parseEmail} disabled={!emailRaw.trim()}>
                PARSE EMAIL
              </Button>
            </div>
            {emailIssues.length > 0 && (
              <ul className="space-y-1">
                {emailIssues.map((issue, index) => (
                  <li key={`email-issue-${index}`} className="font-mono text-2xs uppercase text-warning">
                    {issue}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        <div className="grid gap-3 md:grid-cols-2">
          {mode === 'MANUAL' && (
            <Select
              label="SOURCE"
              aria-label="SOURCE"
              value={source}
              onChange={(event) => setSource(event.target.value as FeedbackSource)}
              options={manualSourceOptions}
            />
          )}
          <Input
            label="AUTHOR / REVIEWER"
            aria-label="AUTHOR"
            value={authorLabel}
            onChange={(event) => setAuthorLabel(event.target.value)}
          />
          <Input
            label="AUTHOR EMAIL (FOR LINK SUGGESTIONS)"
            aria-label="AUTHOR EMAIL"
            type="email"
            value={authorEmail}
            onChange={(event) => setAuthorEmail(event.target.value)}
          />
          <Input
            label="AUTHOR PHONE (FOR LINK SUGGESTIONS)"
            aria-label="AUTHOR PHONE"
            value={authorPhone}
            onChange={(event) => setAuthorPhone(event.target.value)}
          />
          <Input
            label="RATING (OPTIONAL)"
            aria-label="RATING"
            type="number"
            step="0.1"
            min="1"
            value={rating}
            onChange={(event) => setRating(event.target.value)}
          />
          <Select
            label="RATING SCALE"
            aria-label="RATING SCALE"
            value={ratingScale}
            onChange={(event) => setRatingScale(event.target.value)}
            options={scaleOptions}
          />
          <Input
            label="RECEIVED DATE"
            aria-label="RECEIVED DATE"
            type="date"
            value={receivedAt}
            onChange={(event) => setReceivedAt(event.target.value)}
          />
          <Input
            label="SERVICE / VISIT DATE (OPTIONAL)"
            aria-label="SERVICE DATE"
            type="date"
            value={serviceDate}
            onChange={(event) => setServiceDate(event.target.value)}
          />
          <Input
            label="SOURCE URL (OPTIONAL)"
            aria-label="SOURCE URL"
            placeholder="https://..."
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
          />
          <Input
            label="EXTERNAL ID (OPTIONAL)"
            aria-label="EXTERNAL ID"
            value={externalId}
            onChange={(event) => setExternalId(event.target.value)}
          />
        </div>

        <Textarea
          label="FEEDBACK TEXT"
          aria-label="FEEDBACK TEXT"
          value={body}
          onChange={(event) => setBody(event.target.value)}
          rows={8}
          placeholder="PASTE WHAT THE CUSTOMER WROTE..."
        />

        <label className="flex items-start gap-2 font-mono text-xs uppercase text-grey-light">
          <input
            type="checkbox"
            aria-label="RISK FLAG"
            checked={riskFlag}
            onChange={(event) => setRiskFlag(event.target.checked)}
            className="mt-0.5"
          />
          <span>
            FLAG AS CUSTOMER ALLEGATION (HEALTH/SAFETY OR LEGAL WORDING - NOT CONFIRMED). Health, safety or legal
            wording is stored as the customer&apos;s allegation and routed to a human; it is never treated as a
            confirmed incident.
          </span>
        </label>

        {error && (
          <p role="alert" className="font-mono text-xs uppercase text-danger">
            {error}
          </p>
        )}

        <div className="flex items-center gap-2">
          <Button onClick={() => void submit()} loading={busy} disabled={busy}>
            SAVE FEEDBACK
          </Button>
          <Button variant="ghost" onClick={onClose}>
            CANCEL
          </Button>
        </div>
      </div>
    </Modal>
  )
}
