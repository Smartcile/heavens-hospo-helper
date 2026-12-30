'use client'

// Copy controls for guide templates (#664), shared by the guide reader and the
// TEMPLATES index. Uses the existing clipboard convention: navigator.clipboard
// with a COPIED confirmation (~1.5 s) and a manual-select fallback message.
// Templates with manual placeholders or missing record values open a compact
// fill-in modal; blank fields leave the literal `{{token}}` — nothing invented.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import {
  substituteTemplate,
  templateFields,
  usesSupplierTokens,
  type GuideTemplateContext,
} from '@/lib/guide-templates'

type CopyTarget = 'subject' | 'body'

function writeClipboard(text: string): Promise<void> {
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined
  const promise = clipboard?.writeText?.(text)
  if (promise && typeof promise.then === 'function') return promise
  return Promise.reject(new Error('CLIPBOARD UNAVAILABLE'))
}

const COPY_FAILED = 'COULD NOT COPY - SELECT THE TEXT MANUALLY'
const BUTTON =
  'font-mono text-xs uppercase border border-grey-mid px-2 py-1 text-white hover:border-white transition-colors disabled:opacity-40'

/** Plain verbatim copy button (non-template guide steps). */
export function CopyTextButton({
  text,
  label = 'COPY',
  className = BUTTON,
}: {
  text: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)
  const [error, setError] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  async function copy() {
    setError('')
    try {
      await writeClipboard(text)
      setCopied(true)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1500)
    } catch {
      setError(COPY_FAILED)
    }
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" onClick={() => void copy()} className={className}>
        {copied ? 'COPIED' : label}
      </button>
      {error && <span role="alert" className="font-mono text-2xs uppercase text-danger">{error}</span>}
    </span>
  )
}

export interface GuideTemplateCopyProps {
  /** Template body (a guide step's content). */
  body: string
  /** Optional email subject. */
  subject?: string | null
  /** Server-built token context; null/missing values become fill-ins. */
  context?: GuideTemplateContext | null
  subjectLabel?: string
  bodyLabel?: string
  showBodyCopy?: boolean
  className?: string
  onCopied?: (target: CopyTarget) => void
}

export function GuideTemplateCopy({
  body,
  subject = null,
  context = null,
  subjectLabel = 'COPY SUBJECT',
  bodyLabel = 'COPY BODY',
  showBodyCopy = true,
  className = '',
  onCopied,
}: GuideTemplateCopyProps) {
  const [copied, setCopied] = useState<CopyTarget | null>(null)
  const [error, setError] = useState('')
  const [dialog, setDialog] = useState<{ target: CopyTarget; text: string } | null>(null)
  const [fills, setFills] = useState<Record<string, string>>({})
  const [supplierId, setSupplierId] = useState('')
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const idPrefix = useRef(`tpl-${Math.random().toString(36).slice(2, 8)}`).current

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current) }, [])

  // Reset transient copy feedback if the text/context changes underneath.
  useEffect(() => {
    setCopied(null)
    setError('')
  }, [body, subject, context])

  const subjectText = (subject ?? '').trim()
  const supplierChoices = context?.suppliers ?? []

  async function copyResolved(text: string, target: CopyTarget) {
    setError('')
    try {
      await writeClipboard(text)
      setDialog(null)
      setCopied(target)
      if (timer.current) clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(null), 1500)
      onCopied?.(target)
    } catch {
      setError(COPY_FAILED)
    }
  }

  function requestCopy(target: CopyTarget) {
    const text = target === 'subject' ? subjectText : body
    setError('')
    const fields = templateFields(text, context, supplierId || null)
    if (fields.length === 0) {
      const resolved = substituteTemplate(text, context, {}, { supplierId: supplierId || null })
      void copyResolved(resolved.text, target)
      return
    }
    setFills({})
    setDialog({ target, text })
  }

  const fields = useMemo(
    () => (dialog ? templateFields(dialog.text, context, supplierId || null) : []),
    [dialog, context, supplierId],
  )
  const preview = useMemo(
    () => (dialog ? substituteTemplate(dialog.text, context, fills, { supplierId: supplierId || null }).text : ''),
    [dialog, context, fills, supplierId],
  )

  const needsSupplierPicker = !!dialog && usesSupplierTokens(dialog.text) && supplierChoices.length > 1

  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      {subjectText && (
        <button type="button" onClick={() => requestCopy('subject')} className={BUTTON}>
          {copied === 'subject' ? 'COPIED' : subjectLabel}
        </button>
      )}
      {showBodyCopy && (
        <button type="button" onClick={() => requestCopy('body')} className={BUTTON}>
          {copied === 'body' ? 'COPIED' : bodyLabel}
        </button>
      )}
      {error && !dialog && (
        <span role="alert" className="font-mono text-2xs uppercase text-danger">{error}</span>
      )}

      {dialog && (
        <Modal
          isOpen
          onClose={() => { setDialog(null); setError('') }}
          title="FILL IN PLACEHOLDERS"
          size="md"
        >
          <div className="space-y-3">
            <p className="font-mono text-2xs uppercase text-grey-light">
              FILL IN THE FIELDS BELOW. BLANK FIELDS STAY AS {'{{TOKEN}}'} — NOTHING IS INVENTED.
            </p>

            {needsSupplierPicker && (
              <div className="space-y-1">
                <label htmlFor={`${idPrefix}-supplier`} className="block font-mono text-xs uppercase text-grey-light">
                  SUPPLIER
                </label>
                <select
                  id={`${idPrefix}-supplier`}
                  value={supplierId}
                  onChange={(e) => setSupplierId(e.target.value)}
                  className="w-full bg-black border border-grey-mid text-white font-mono text-sm px-2 py-2 outline-none focus:border-white"
                >
                  <option value="">SELECT SUPPLIER</option>
                  {supplierChoices.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
            )}

            {!needsSupplierPicker && supplierChoices.length === 0 && usesSupplierTokens(dialog.text) && (
              <p className="font-mono text-2xs uppercase text-warning">
                NO SUPPLIER LINKED TO THIS GUIDE — FILL IN THE SUPPLIER DETAILS BELOW.
              </p>
            )}

            {fields.map((field) => {
              const inputId = `${idPrefix}-${field.key}`
              return (
                <div key={field.key} className="space-y-1">
                  <label htmlFor={inputId} className="block font-mono text-xs uppercase text-grey-light">
                    {field.label}
                  </label>
                  {field.missingNote && (
                    <p className="font-mono text-2xs uppercase text-warning">{field.missingNote}</p>
                  )}
                  <input
                    id={inputId}
                    aria-label={field.label}
                    value={fills[field.key] ?? ''}
                    onChange={(e) => setFills((f) => ({ ...f, [field.key]: e.target.value }))}
                    placeholder={field.missingNote ?? field.label}
                    className="w-full bg-black border border-grey-mid text-white font-mono text-sm px-2 py-2 outline-none focus:border-white"
                  />
                </div>
              )
            })}

            <div className="space-y-1">
              <div className="font-mono text-xs uppercase text-grey-light">PREVIEW</div>
              <pre
                data-testid="template-copy-preview"
                className="whitespace-pre-wrap break-words bg-black border border-grey-mid p-2 font-mono text-xs text-white max-h-48 overflow-y-auto"
              >
                {preview}
              </pre>
            </div>

            {error && <p role="alert" className="font-mono text-xs uppercase text-danger">{error}</p>}

            <div className="flex flex-wrap gap-2 border-t border-grey-mid pt-3">
              <button
                type="button"
                data-testid="template-copy-confirm"
                onClick={() => void copyResolved(preview, dialog.target)}
                className={BUTTON}
              >
                COPY
              </button>
              <button
                type="button"
                onClick={() => { setDialog(null); setError('') }}
                className={BUTTON}
              >
                CANCEL
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
