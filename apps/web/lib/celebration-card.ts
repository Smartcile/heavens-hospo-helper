// Pure celebration-card model for #538 PR 2.
//
// Prisma-free and client-safe: the modal imports occasions/defaults/validation
// and the route handler validates the request with the same parser. The PDF
// renderer lives in `lib/celebration-card-pdf.ts` so jsPDF never enters the
// client bundle.

import { sanitisePdfFilename } from '@/lib/pdf-actions'
import { pdfSafe } from '@/lib/pdf-safe'

export type CelebrationOccasion = 'BIRTHDAY' | 'ANNIVERSARY' | 'WEDDING' | 'OTHER'
export type CelebrationSubjectType = 'CUSTOMER' | 'EVENT'

export const CELEBRATION_OCCASIONS: { value: CelebrationOccasion; label: string }[] = [
  { value: 'BIRTHDAY', label: 'BIRTHDAY' },
  { value: 'ANNIVERSARY', label: 'ANNIVERSARY' },
  { value: 'WEDDING', label: 'WEDDING' },
  { value: 'OTHER', label: 'OTHER' },
]

export const CELEBRATION_LIMITS = {
  recipientMax: 100,
  customOccasionMax: 60,
  messageMax: 800,
  idMax: 80,
} as const

const OCCASION_SET = new Set<string>(CELEBRATION_OCCASIONS.map((o) => o.value))

export interface CelebrationCardRequest {
  subjectType: CelebrationSubjectType
  subjectId: string
  occasion: CelebrationOccasion
  customOccasion: string
  recipientName: string
  date: string
  message: string
  profileId: string
  voucherId: string
}

export type CelebrationCardParseResult =
  | { ok: true; value: CelebrationCardRequest }
  | { ok: false; error: string }

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/

function parseOptionalText(
  value: unknown,
  label: string,
  opts: { max: number; singleLine?: boolean },
): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: '' }
  if (typeof value !== 'string') return { ok: false, error: `${label} MUST BE TEXT` }
  const clean = value.trim()
  if (clean.length > opts.max) {
    return { ok: false, error: `${label} MUST BE ${opts.max} CHARACTERS OR FEWER` }
  }
  if (opts.singleLine && /[\r\n\t]/.test(clean)) {
    return { ok: false, error: `${label} MUST BE A SINGLE LINE` }
  }
  if (CONTROL_CHARS.test(clean)) {
    return { ok: false, error: `${label} CONTAINS INVALID CHARACTERS` }
  }
  return { ok: true, value: clean }
}

function parseId(value: unknown, label: string, required: boolean): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') {
    return required ? { ok: false, error: `${label} IS REQUIRED` } : { ok: true, value: '' }
  }
  if (typeof value !== 'string') return { ok: false, error: `${label} MUST BE TEXT` }
  const clean = value.trim()
  if (required && !clean) return { ok: false, error: `${label} IS REQUIRED` }
  if (clean.length > CELEBRATION_LIMITS.idMax) {
    return { ok: false, error: `${label} MUST BE ${CELEBRATION_LIMITS.idMax} CHARACTERS OR FEWER` }
  }
  if (CONTROL_CHARS.test(clean)) {
    return { ok: false, error: `${label} CONTAINS INVALID CHARACTERS` }
  }
  return { ok: true, value: clean }
}

/** True only for a real calendar date in `YYYY-MM-DD` form. */
export function isValidIsoDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1900 || year > 2999 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

const MONTHS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
]

/** Format a validated `YYYY-MM-DD` date for print, e.g. `14 NOVEMBER 2026`. */
export function formatCelebrationDate(isoDate: string): string {
  if (!isValidIsoDate(isoDate)) return ''
  const [year, month, day] = isoDate.split('-')
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`
}

/** Short human label for the occasion (custom text wins for OTHER). */
export function celebrationOccasionLabel(
  occasion: CelebrationOccasion,
  customOccasion?: string | null,
): string {
  if (occasion === 'OTHER') return (customOccasion ?? '').trim() || 'CELEBRATION'
  const found = CELEBRATION_OCCASIONS.find((o) => o.value === occasion)
  return found?.label ?? 'CELEBRATION'
}

/** Large card heading, e.g. `HAPPY BIRTHDAY` or the custom occasion copy. */
export function celebrationHeading(
  occasion: CelebrationOccasion,
  customOccasion?: string | null,
): string {
  if (occasion === 'BIRTHDAY') return 'HAPPY BIRTHDAY'
  if (occasion === 'ANNIVERSARY') return 'HAPPY ANNIVERSARY'
  if (occasion === 'WEDDING') return 'HAPPY WEDDING DAY'
  return (customOccasion ?? '').trim() || 'CELEBRATION'
}

/** Starter message the modal pre-fills; fully editable before rendering. */
export function defaultCelebrationMessage(
  occasion: CelebrationOccasion,
  recipientName: string,
): string {
  const name = recipientName.trim()
  const greeting = name ? `, ${name}` : ''
  if (occasion === 'BIRTHDAY') {
    return `Happy birthday${greeting}! Wishing you a wonderful day and a fantastic year ahead.`
  }
  if (occasion === 'ANNIVERSARY') {
    return `Happy anniversary${greeting}! Congratulations on another wonderful year together.`
  }
  if (occasion === 'WEDDING') {
    return `Congratulations${greeting}! Wishing you a lifetime of love and happiness together.`
  }
  return `Best wishes${greeting}!`
}

/** ASCII-safe, filesystem-safe PDF filename for the celebration card. */
export function celebrationCardFilename(input: {
  occasion: CelebrationOccasion
  customOccasion?: string | null
  recipientName: string
}): string {
  // Replace path separators before sanitisePdfFilename (which would otherwise
  // treat user copy containing "/" as a path and keep only the last segment).
  const part = (value: string): string =>
    pdfSafe(value.trim()).replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim()
  const recipient = part(input.recipientName) || 'GUEST'
  const label = part(celebrationOccasionLabel(input.occasion, input.customOccasion))
  return sanitisePdfFilename(`Celebration Card - ${recipient} - ${label}`)
}

/**
 * Strictly validate a celebration-card render request. Unknown fields are
 * ignored; bad enums/dates/lengths return ok:false (the route answers 422).
 */
export function parseCelebrationCardRequest(input: unknown): CelebrationCardParseResult {
  if (!isPlainObject(input)) return { ok: false, error: 'REQUEST MUST BE AN OBJECT' }

  const subjectType = input.subjectType
  if (subjectType !== 'CUSTOMER' && subjectType !== 'EVENT') {
    return { ok: false, error: 'SUBJECT TYPE MUST BE CUSTOMER OR EVENT' }
  }
  const subjectId = parseId(input.subjectId, 'SUBJECT', true)
  if (!subjectId.ok) return subjectId

  const occasionRaw = input.occasion
  if (typeof occasionRaw !== 'string' || !OCCASION_SET.has(occasionRaw)) {
    return {
      ok: false,
      error: `OCCASION MUST BE ONE OF ${CELEBRATION_OCCASIONS.map((o) => o.value).join(', ')}`,
    }
  }
  const occasion = occasionRaw as CelebrationOccasion

  const custom = parseOptionalText(input.customOccasion, 'CUSTOM OCCASION', {
    max: CELEBRATION_LIMITS.customOccasionMax,
    singleLine: true,
  })
  if (!custom.ok) return custom
  if (occasion === 'OTHER' && !custom.value) {
    return { ok: false, error: 'CUSTOM OCCASION IS REQUIRED FOR OTHER' }
  }

  const recipient = parseOptionalText(input.recipientName, 'RECIPIENT NAME', {
    max: CELEBRATION_LIMITS.recipientMax,
    singleLine: true,
  })
  if (!recipient.ok) return recipient

  if (typeof input.date !== 'string' || !input.date.trim()) {
    return { ok: false, error: 'DATE IS REQUIRED' }
  }
  const date = input.date.trim()
  if (!isValidIsoDate(date)) {
    return { ok: false, error: 'DATE MUST BE A REAL DATE IN YYYY-MM-DD FORMAT' }
  }

  if (typeof input.message !== 'string') {
    return { ok: false, error: 'MESSAGE IS REQUIRED' }
  }
  const message = input.message.replace(/\r\n?/g, '\n').trim()
  if (!message) return { ok: false, error: 'MESSAGE IS REQUIRED' }
  if (message.length > CELEBRATION_LIMITS.messageMax) {
    return {
      ok: false,
      error: `MESSAGE MUST BE ${CELEBRATION_LIMITS.messageMax} CHARACTERS OR FEWER`,
    }
  }
  if (CONTROL_CHARS.test(message)) {
    return { ok: false, error: 'MESSAGE CONTAINS INVALID CHARACTERS' }
  }

  const profileId = parseId(input.profileId, 'PROFILE ID', false)
  if (!profileId.ok) return profileId
  const voucherId = parseId(input.voucherId, 'VOUCHER ID', false)
  if (!voucherId.ok) return voucherId

  return {
    ok: true,
    value: {
      subjectType,
      subjectId: subjectId.value,
      occasion,
      customOccasion: occasion === 'OTHER' ? custom.value : '',
      recipientName: recipient.value,
      date,
      message,
      profileId: profileId.value,
      voucherId: voucherId.value,
    },
  }
}
