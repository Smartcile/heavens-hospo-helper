'use client'

import { useMemo, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import {
  buildLicenceNotificationEmail,
  type LicenceEmailRecipient,
} from '@/lib/licence-email'

export interface LicenceEmailTemplateLicence {
  staffName: string
  typeName: string
  licenceNumber: string | null
  issuedOn: string | null
  expiresOn: string | null
}

export interface LicenceEmailTemplateVenue {
  name: string | null
  address: string | null
}

export interface LicenceEmailTemplateModalProps {
  licence: LicenceEmailTemplateLicence
  venue: LicenceEmailTemplateVenue
  notificationEmails: { dlc: string | null; police: string | null }
  onClose: () => void
}

/**
 * Copyable DLC / police notification email template (#417 PR 1). Nothing is
 * sent from the app — the recipient comes from Settings and COPY / mailto are
 * the actions. `mailto:` truncates long bodies, so the copy buttons are primary.
 */
export function LicenceEmailTemplateModal({
  licence,
  venue,
  notificationEmails,
  onClose,
}: LicenceEmailTemplateModalProps) {
  const [recipient, setRecipient] = useState<LicenceEmailRecipient>('DLC')
  const [copied, setCopied] = useState<'subject' | 'body' | null>(null)
  const [error, setError] = useState('')

  const recipientEmail = recipient === 'DLC' ? notificationEmails.dlc : notificationEmails.police
  const email = useMemo(
    () =>
      buildLicenceNotificationEmail({
        recipient,
        licence,
        venue,
        recipientEmail,
      }),
    [recipient, licence, venue, recipientEmail],
  )

  async function copyText(value: string, which: 'subject' | 'body') {
    setError('')
    try {
      await navigator.clipboard.writeText(value)
      setCopied(which)
      setTimeout(() => setCopied((current) => (current === which ? null : current)), 1500)
    } catch {
      setError('COULD NOT COPY - SELECT THE TEXT MANUALLY')
    }
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="EMAIL TEMPLATE"
      size="lg"
      zClassName="z-[70]"
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          {(['DLC', 'POLICE'] as const).map((tab) => (
            <button
              key={tab}
              type="button"
              aria-pressed={recipient === tab}
              onClick={() => {
                setRecipient(tab)
                setCopied(null)
                setError('')
              }}
              className={`font-mono text-xs uppercase px-3 py-1.5 border transition-colors ${
                recipient === tab
                  ? 'border-white bg-white text-black'
                  : 'border-grey-mid text-grey-light hover:border-white hover:text-white'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>

        <p className="font-mono text-2xs uppercase text-grey-light">
          NOTHING IS SENT FROM THE APP. COPY THE TEXT OR OPEN IT IN YOUR EMAIL APP — ADDRESSES COME FROM
          SETTINGS → GENERAL → LICENCE NOTIFICATIONS.
        </p>

        <div className="border border-grey-mid p-3">
          <div className="font-mono text-xs uppercase text-grey-light">TO</div>
          {email.to ? (
            <div className="font-mono text-xs text-white break-all mt-1">{email.to}</div>
          ) : (
            <div className="font-mono text-xs uppercase text-warning mt-1">
              SET IN SETTINGS
              <a
                href="/admin/settings?tab=general"
                className="ml-2 text-grey-light underline hover:text-white"
              >
                OPEN SETTINGS
              </a>
            </div>
          )}
        </div>

        <div className="space-y-1">
          <label className="block font-mono text-xs uppercase text-grey-light" htmlFor="licence-email-subject">
            SUBJECT
          </label>
          <textarea
            id="licence-email-subject"
            aria-label="Email subject"
            readOnly
            value={email.subject}
            rows={2}
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none resize-none"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => copyText(email.subject, 'subject')}>
              {copied === 'subject' ? 'COPIED' : 'COPY SUBJECT'}
            </Button>
          </div>
        </div>

        <div className="space-y-1">
          <label className="block font-mono text-xs uppercase text-grey-light" htmlFor="licence-email-body">
            BODY
          </label>
          <textarea
            id="licence-email-body"
            aria-label="Email body"
            readOnly
            value={email.body}
            rows={12}
            className="w-full bg-black border border-grey-mid text-white font-mono text-xs px-2 py-1.5 outline-none resize-y"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => copyText(email.body, 'body')}>
              {copied === 'body' ? 'COPIED' : 'COPY BODY'}
            </Button>
            {email.mailto ? (
              <a
                href={email.mailto}
                className="font-mono text-xs font-semibold uppercase tracking-wider border border-grey-mid px-3 py-1.5 text-white hover:border-white transition-colors"
              >
                MAILTO
              </a>
            ) : null}
          </div>
        </div>

        {error && <p className="font-mono text-xs uppercase text-danger">{error}</p>}

        <div className="border-t border-grey-mid pt-3">
          <Button size="sm" variant="ghost" onClick={onClose}>
            CLOSE
          </Button>
        </div>
      </div>
    </Modal>
  )
}
