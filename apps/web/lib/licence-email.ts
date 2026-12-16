// DLC / police licence notification email template (#417 PR 1). Pure — no
// sending, no SMTP. Builds the copyable subject/body and a mailto: link.
// Missing licence/venue fields are omitted — never invented.

import { formatDateDMY } from './date-nav'
import { licenceDayKey } from './licences'

export type LicenceEmailRecipient = 'DLC' | 'POLICE'

export interface LicenceEmailLicence {
  staffName?: string | null
  typeName?: string | null
  licenceNumber?: string | null
  issuedOn?: string | null
  expiresOn?: string | null
}

export interface LicenceEmailVenue {
  name?: string | null
  address?: string | null
}

export interface BuildLicenceNotificationEmailInput {
  recipient: LicenceEmailRecipient
  licence: LicenceEmailLicence
  venue: LicenceEmailVenue
  recipientEmail?: string | null
}

export interface LicenceNotificationEmail {
  to: string | null
  subject: string
  body: string
  mailto: string | null
}

export const LICENCE_NOTIFICATION_EMAIL_MAX = 254

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type NotificationEmailParse = { ok: true; value: string | null } | { ok: false }

/** Blank/null clears; a malformed email address is rejected. */
export function parseLicenceNotificationEmail(value: unknown): NotificationEmailParse {
  if (value === null || value === undefined) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false }
  const clean = value.trim()
  if (!clean) return { ok: true, value: null }
  if (clean.length > LICENCE_NOTIFICATION_EMAIL_MAX) return { ok: false }
  if (!EMAIL_RE.test(clean)) return { ok: false }
  return { ok: true, value: clean }
}

function text(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean ? clean : null
}

function displayDate(value: unknown): string | null {
  const raw = text(value)
  if (!raw) return null
  const key = licenceDayKey(raw)
  return key ? formatDateDMY(key) : raw
}

function recipientLabel(recipient: LicenceEmailRecipient): string {
  return recipient === 'DLC' ? 'DISTRICT LICENSING COMMITTEE (DLC)' : 'NEW ZEALAND POLICE'
}

export function buildLicenceNotificationEmail(
  input: BuildLicenceNotificationEmailInput,
): LicenceNotificationEmail {
  const holder = text(input.licence.staffName)
  const typeName = text(input.licence.typeName)
  const licenceNumber = text(input.licence.licenceNumber)
  const issued = displayDate(input.licence.issuedOn)
  const expires = displayDate(input.licence.expiresOn)
  const venueName = text(input.venue.name)
  const venueAddress = text(input.venue.address)
  const to = text(input.recipientEmail)

  const subject = `${input.recipient === 'DLC' ? 'DLC' : 'POLICE'} notification: ${
    holder ? `${holder} — ` : ''
  }${typeName ?? 'Licence'}`

  const details: string[] = []
  if (holder) details.push(`Holder: ${holder}`)
  if (typeName) details.push(`Licence type: ${typeName}`)
  if (licenceNumber) details.push(`Licence number: ${licenceNumber}`)
  if (issued) details.push(`Issued: ${issued}`)
  if (expires) details.push(`Expires: ${expires}`)
  if (venueName) details.push(`Venue: ${venueName}`)
  if (venueAddress) details.push(`Address: ${venueAddress}`)

  const body = [
    `To: ${recipientLabel(input.recipient)}`,
    '',
    'Please find the details of the following licence.',
    '',
    ...details,
    '',
    'Regards,',
    ...(venueName ? [venueName] : []),
  ].join('\n')

  const mailto = to
    ? `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    : null

  return { to, subject, body, mailto }
}
