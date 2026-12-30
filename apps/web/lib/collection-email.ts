// Collection request email template (#662). Pure — copy/mailto only, never
// sends. Unlike `lib/licence-email.ts`, the venue template values live here as
// exported defaults (single place to edit); callers may pass a `venue` override
// once per-venue collection settings exist. Missing optionals are omitted.

import { formatDateDMY } from './date-nav'
import { resolvePartnerContact, type LinkedSupplierContact } from './collection-pickups'
import { formatKegSize } from './keg-tally'

export const COLLECTION_REQUEST_SUBJECT = 'Akarana Collection'

export interface CollectionVenueDetails {
  name?: string | null
  address?: string | null
  building?: string | null
  hours?: string | null
  contactEmail?: string | null
}

/**
 * Approved Akarana collection template values (#662). Kept out of the UI and
 * API so there is exactly one place to change them; callers may pass a
 * `venue` override once per-venue settings exist.
 */
export interface CollectionVenueTemplate {
  name: string
  address: string
  building: string
  hours: string
  contactEmail: string
}

export const AKARANA_COLLECTION_VENUE: CollectionVenueTemplate = {
  name: 'Akarana Eatery',
  address: '10 Tamaki Drive, Orakei, Auckland, 1071',
  building: 'Hyundai Marine Sports Centre',
  hours: 'Mon-Wed 7:00am-3:00pm, Thu-Sat 7:00am-9:00pm, Sun 7:00am-5:00pm',
  contactEmail: 'manager@akaranaeatery.co.nz',
}

export interface CollectionEmailPartner {
  name?: string | null
  email?: string | null
  portalUrl?: string | null
  supplier?: LinkedSupplierContact | null
}

export interface CollectionEmailLine {
  qty: number
  name?: string | null
  kegSizeLitres?: number | null
  kegBrand?: string | null
  note?: string | null
}

export interface BuildCollectionRequestEmailInput {
  partner: CollectionEmailPartner | null | undefined
  lines: readonly CollectionEmailLine[]
  pickupDate?: string | Date | null
  reference?: string | null
  notes?: string | null
  pickupGuideUrl?: string | null
  venue?: CollectionVenueDetails | null
}

export interface CollectionRequestEmail {
  to: string | null
  subject: string
  body: string
  mailto: string | null
}

function cleanText(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = value.trim()
  return clean ? clean : null
}

function resolveVenue(overrides?: CollectionVenueDetails | null): CollectionVenueTemplate {
  return {
    name: cleanText(overrides?.name) ?? AKARANA_COLLECTION_VENUE.name,
    address: cleanText(overrides?.address) ?? AKARANA_COLLECTION_VENUE.address,
    building: cleanText(overrides?.building) ?? AKARANA_COLLECTION_VENUE.building,
    hours: cleanText(overrides?.hours) ?? AKARANA_COLLECTION_VENUE.hours,
    contactEmail: cleanText(overrides?.contactEmail) ?? AKARANA_COLLECTION_VENUE.contactEmail,
  }
}

function formatPickupDate(value: string | Date | null | undefined): string | null {
  if (value == null) return null
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null
    const key = value.toISOString().slice(0, 10)
    try {
      return formatDateDMY(key)
    } catch {
      return key
    }
  }
  const raw = String(value).trim()
  if (!raw) return null
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!match) return raw
  const key = `${match[1]}-${match[2]}-${match[3]}`
  try {
    return formatDateDMY(key)
  } catch {
    return key
  }
}

function formatLine(line: CollectionEmailLine): string | null {
  const qty = Number(line.qty)
  if (!Number.isFinite(qty) || qty <= 0) return null
  const sizeLitres = line.kegSizeLitres == null ? null : Number(line.kegSizeLitres)
  let label: string | null = null
  if (sizeLitres != null && Number.isFinite(sizeLitres) && sizeLitres > 0) {
    const size = formatKegSize(sizeLitres)
    const brand = cleanText(line.kegBrand)?.toUpperCase() ?? null
    const name = cleanText(line.name)?.toUpperCase() ?? null
    const tail = brand ?? name
    if (tail) {
      label = tail.endsWith('KEG') ? `${size} ${tail}` : `${size} ${tail} KEG`
    } else {
      label = `${size} KEG`
    }
  } else {
    const name = cleanText(line.name)?.toUpperCase() ?? null
    if (name) label = name
  }
  if (!label) return null
  const note = cleanText(line.note)
  return `${Math.trunc(qty)} x ${label}${note ? ` — ${note}` : ''}`
}

/**
 * Build the copyable Akarana collection request email for a partner + selected
 * pickup lines. Returns `to`, the exact subject, the plain-text body and a
 * `mailto:` link (null when the partner/supplier has no email). Never sends.
 */
export function buildCollectionRequestEmail(
  input: BuildCollectionRequestEmailInput,
): CollectionRequestEmail {
  const venue = resolveVenue(input.venue)
  const partnerName = cleanText(input.partner?.name)
  const contact = resolvePartnerContact(input.partner, input.partner?.supplier)
  const to = contact.email

  const itemLines = (input.lines ?? [])
    .map(formatLine)
    .filter((line): line is string => line !== null)

  const details: string[] = []
  const pickupDate = formatPickupDate(input.pickupDate)
  if (pickupDate) details.push(`Pickup date: ${pickupDate}`)
  const reference = cleanText(input.reference)
  if (reference) details.push(`Reference: ${reference}`)
  const notes = cleanText(input.notes)
  if (notes) details.push(`Notes: ${notes}`)

  const guideUrl = cleanText(input.pickupGuideUrl)

  const bodyLines: string[] = [
    partnerName ? `Hi ${partnerName},` : 'Hi,',
    '',
    itemLines.length
      ? 'Please arrange collection of the following:'
      : 'Please arrange a collection.',
    ...itemLines,
  ]

  if (details.length > 0) {
    bodyLines.push('', ...details)
  }

  bodyLines.push('', 'Please follow the pickup guide for where to leave the collection.')
  if (guideUrl) bodyLines.push(`Pickup guide: ${guideUrl}`)

  bodyLines.push(
    '',
    `Address: ${venue.address}`,
    `Building: ${venue.building}`,
    `Operating hours: ${venue.hours}`,
    `Contact: ${venue.contactEmail}`,
    '',
    'Thanks,',
    venue.name,
  )

  const body = bodyLines.join('\n')
  const mailto = to
    ? `mailto:${to}?subject=${encodeURIComponent(COLLECTION_REQUEST_SUBJECT)}&body=${encodeURIComponent(body)}`
    : null

  return { to, subject: COLLECTION_REQUEST_SUBJECT, body, mailto }
}
