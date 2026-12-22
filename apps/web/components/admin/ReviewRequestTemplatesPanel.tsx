'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Panel } from '@/components/ui/Panel'
import { Select } from '@/components/ui/Select'
import { Textarea } from '@/components/ui/Textarea'
import {
  DEFAULT_REVIEW_REQUEST_BODY,
  DEFAULT_REVIEW_REQUEST_SUBJECT,
  REVIEW_REQUEST_CHANNELS,
  REVIEW_REQUEST_CHANNEL_LABELS,
  REVIEW_REQUEST_MERGE_FIELDS,
  renderReviewRequestCopy,
  type ReviewRequestChannel,
  type ReviewRequestTemplateView,
} from '@/lib/review-requests'

interface TemplatesResponse {
  venueId: string | null
  venueIds: string[]
  templates: ReviewRequestTemplateView[]
  permissions: { canManage: boolean }
  error?: string
}

const SAMPLE_PREVIEW_CONTEXT = {
  customerName: 'ALEX GUEST',
  venueName: 'YOUR VENUE',
  visitDate: '2026-12-01',
  reviewUrl: 'https://g.page/r/review',
}

/**
 * Review-request templates manager (#537): create/edit neutral templates per
 * venue + channel, preview merge fields and copy the neutral default constant.
 * Server-side compliance enforcement returns 422 and is shown inline.
 */
export function ReviewRequestTemplatesPanel({
  venueId,
  venueName,
}: {
  venueId: string
  /** Optional single venue name for the preview (aggregate views use a placeholder). */
  venueName?: string
}) {
  const [templates, setTemplates] = useState<ReviewRequestTemplateView[]>([])
  const [canManage, setCanManage] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [name, setName] = useState('')
  const [channel, setChannel] = useState<ReviewRequestChannel>('EMAIL')
  const [subject, setSubject] = useState(DEFAULT_REVIEW_REQUEST_SUBJECT)
  const [body, setBody] = useState(DEFAULT_REVIEW_REQUEST_BODY)
  const [isActive, setIsActive] = useState(true)
  const [existingDeleteId, setExistingDeleteId] = useState<string | null>(null)

  const singleVenue = Boolean(venueId && venueId !== 'all')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const query = venueId ? `?venueId=${encodeURIComponent(venueId)}` : ''
      const res = await fetch(`/api/admin/feedback/review-request-templates${query}`)
      const payload = (await res.json().catch(() => ({}))) as Partial<TemplatesResponse>
      if (!res.ok) {
        setError(payload.error ?? 'COULD NOT LOAD TEMPLATES')
        setTemplates([])
        return
      }
      setTemplates(Array.isArray(payload.templates) ? payload.templates : [])
      setCanManage(Boolean(payload.permissions?.canManage))
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setLoading(false)
    }
  }, [venueId])

  useEffect(() => {
    void load()
  }, [load])

  const preview = useMemo(
    () =>
      renderReviewRequestCopy(
        { subject, body },
        { ...SAMPLE_PREVIEW_CONTEXT, venueName: venueName || SAMPLE_PREVIEW_CONTEXT.venueName },
      ),
    [subject, body, venueName],
  )

  function openNew() {
    setEditingId(null)
    setName('')
    setChannel('EMAIL')
    setSubject(DEFAULT_REVIEW_REQUEST_SUBJECT)
    setBody(DEFAULT_REVIEW_REQUEST_BODY)
    setIsActive(true)
    setError('')
    setNotice('')
    setFormOpen(true)
  }

  function openEdit(template: ReviewRequestTemplateView) {
    setEditingId(template.id)
    setName(template.name)
    setChannel(template.channel)
    setSubject(template.subject ?? '')
    setBody(template.body)
    setIsActive(template.isActive)
    setError('')
    setNotice('')
    setFormOpen(true)
  }

  function closeForm() {
    setFormOpen(false)
    setEditingId(null)
  }

  function applyDefaultCopy() {
    setSubject(DEFAULT_REVIEW_REQUEST_SUBJECT)
    setBody(DEFAULT_REVIEW_REQUEST_BODY)
  }

  async function save() {
    if (!singleVenue) {
      setError('SELECT A VENUE IN THE LEFT PANEL TO MANAGE TEMPLATES')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const url = editingId
        ? `/api/admin/feedback/review-request-templates/${encodeURIComponent(editingId)}`
        : '/api/admin/feedback/review-request-templates'
      const res = await fetch(url, {
        method: editingId ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(editingId ? {} : { venueId }),
          name,
          channel,
          subject: subject.trim() ? subject : null,
          body,
          isActive,
        }),
      })
      const payload = (await res.json().catch(() => ({}))) as {
        template?: ReviewRequestTemplateView
        error?: string
      }
      if (!res.ok || !payload.template) {
        setError(payload.error ?? 'COULD NOT SAVE TEMPLATE')
        return
      }
      setNotice(editingId ? 'TEMPLATE UPDATED' : 'TEMPLATE CREATED')
      closeForm()
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  async function remove(id: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await fetch(`/api/admin/feedback/review-request-templates/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
      const payload = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(payload.error ?? 'COULD NOT DELETE TEMPLATE')
        return
      }
      setExistingDeleteId(null)
      setNotice('TEMPLATE DELETED')
      await load()
    } catch {
      setError('COULD NOT CONNECT - TRY AGAIN')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Panel padding="lg" className="space-y-3" data-testid="review-request-templates-panel">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="font-mono text-sm uppercase tracking-widest text-white">TEMPLATES</h3>
          <p className="font-mono text-2xs uppercase text-grey-light">
            NEUTRAL COPY ONLY - HARD-BLOCKED (422) FOR RATING GATING OR INCENTIVE-CONDITIONAL WORDING.
            THE DEFAULT TEMPLATE IS A CODE CONSTANT, NOT SEEDED.
          </p>
        </div>
        {canManage && singleVenue && (
          <Button size="sm" onClick={openNew}>
            + NEW TEMPLATE
          </Button>
        )}
      </div>

      {!singleVenue && (
        <p className="font-mono text-2xs uppercase border border-warning px-3 py-2 text-warning">
          SELECT A SINGLE VENUE IN THE LEFT PANEL TO CREATE OR EDIT TEMPLATES. AGGREGATE VIEW IS
          READ-ONLY.
        </p>
      )}

      {error && (
        <p
          role="alert"
          data-testid="review-request-template-error"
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

      {formOpen && (
        <div
          className="border border-grey-mid p-3 space-y-2"
          data-testid="review-request-template-form"
        >
          <p className="font-mono text-2xs uppercase text-grey-light">
            {editingId ? 'EDIT TEMPLATE' : 'NEW TEMPLATE'}
          </p>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <Input
              label="TEMPLATE NAME"
              aria-label="TEMPLATE NAME"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="THANK YOU EMAIL"
            />
            <Select
              label="CHANNEL"
              aria-label="TEMPLATE CHANNEL"
              value={channel}
              onChange={(e) => setChannel(e.target.value as ReviewRequestChannel)}
              options={REVIEW_REQUEST_CHANNELS.map((value) => ({
                value,
                label: REVIEW_REQUEST_CHANNEL_LABELS[value],
              }))}
            />
            <label className="flex items-end gap-2 pb-1.5 font-mono text-xs uppercase text-grey-light">
              <input
                type="checkbox"
                aria-label="TEMPLATE ACTIVE"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
              />
              ACTIVE
            </label>
          </div>
          <Input
            label="SUBJECT (EMAIL)"
            aria-label="TEMPLATE SUBJECT"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
          />
          <Textarea
            label="BODY"
            aria-label="TEMPLATE BODY"
            value={body}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
          />
          <p className="font-mono text-2xs uppercase text-grey-light">
            MERGE FIELDS:{' '}
            {REVIEW_REQUEST_MERGE_FIELDS.map((field) => `{{${field.key}}}`).join(' · ')}
          </p>
          <div className="border border-grey-mid p-2 space-y-1" data-testid="review-request-template-preview">
            <p className="font-mono text-2xs uppercase text-grey-light">MERGE PREVIEW</p>
            {preview.subject && <p className="font-mono text-xs text-white">{preview.subject}</p>}
            <p className="font-mono text-xs text-grey-light whitespace-pre-wrap">{preview.body}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" onClick={applyDefaultCopy} disabled={busy}>
              USE NEUTRAL DEFAULT COPY
            </Button>
            <Button size="sm" onClick={() => void save()} loading={busy}>
              {editingId ? 'SAVE TEMPLATE' : 'CREATE TEMPLATE'}
            </Button>
            <Button size="sm" variant="ghost" onClick={closeForm} disabled={busy}>
              CANCEL
            </Button>
          </div>
        </div>
      )}

      {loading ? (
        <p className="font-mono text-xs uppercase text-grey-light loading-cursor">LOADING TEMPLATES</p>
      ) : templates.length === 0 ? (
        <p className="font-mono text-2xs uppercase text-grey-light">
          NO VENUE TEMPLATES YET - USE THE NEUTRAL DEFAULT COPY OR CREATE ONE.
        </p>
      ) : (
        <ul className="space-y-2">
          {templates.map((template) => (
            <li
              key={template.id}
              data-testid={`review-request-template-row-${template.id}`}
              className="border border-grey-mid p-3 space-y-1"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 font-mono text-2xs uppercase">
                  <span className="text-white">{template.name}</span>
                  <span className="border border-grey-mid px-1.5 py-0.5 text-grey-light">
                    {REVIEW_REQUEST_CHANNEL_LABELS[template.channel] ?? template.channel}
                  </span>
                  <span
                    className={`border px-1.5 py-0.5 ${
                      template.isActive ? 'border-success text-success' : 'border-grey-mid text-grey-light'
                    }`}
                  >
                    {template.isActive ? 'ACTIVE' : 'INACTIVE'}
                  </span>
                </div>
                {canManage && singleVenue && (
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="ghost" onClick={() => openEdit(template)}>
                      EDIT
                    </Button>
                    {existingDeleteId === template.id ? (
                      <>
                        <Button
                          size="sm"
                          variant="danger"
                          disabled={busy}
                          onClick={() => void remove(template.id)}
                        >
                          CONFIRM DELETE
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setExistingDeleteId(null)}>
                          CANCEL
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setExistingDeleteId(template.id)}
                      >
                        DELETE
                      </Button>
                    )}
                  </div>
                )}
              </div>
              {template.subject && (
                <p className="font-mono text-xs text-white">{template.subject}</p>
              )}
              <p className="font-mono text-xs text-grey-light whitespace-pre-wrap">{template.body}</p>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
