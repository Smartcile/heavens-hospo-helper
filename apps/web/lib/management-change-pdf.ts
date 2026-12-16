// Council Notice of Management Change — prefilled PDF (#434 PR A).
//
// Pure and Prisma-free: imports only pdf-lib, so the renderer can be unit
// tested with a real template buffer. The committed template is the 2019
// Auckland Council A4 form (Section 231, Sale and Supply of Alcohol Act 2012)
// with every prefilled annotation stripped. Coordinates below are pinned to
// that template's 595.32 × 842.04 page size and converted to the actual page
// size at draw time (a template size change fails the coordinate-bounds test).
//
// The form is flat (0 AcroForm fields): values are drawn at the printed blank
// positions, the selected section gets the one tick mark, and the Signature /
// Date blanks are deliberately left empty for hand-signing. Non-WinAnsi
// characters (macrons, emoji, smart punctuation) are sanitised before drawing
// because the standard PDF font cannot encode them.

import {
  PDFDocument,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
} from 'pdf-lib'
import { isLicenceDay, licenceDayKey } from './licences'
import type { ManagerChangeKind } from './manager-changes'

/** The pinned 2019 council A4 form page size (points). */
export const NOTICE_FORM_PAGE_WIDTH = 595.32
export const NOTICE_FORM_PAGE_HEIGHT = 842.04

export interface NoticeBox {
  x: number
  y: number
  width: number
  height: number
}

/**
 * The four printed tick boxes on the template (lower-left origin, same
 * coordinates as the form's vector boxes).
 */
export const NOTICE_TICK_BOXES: Record<ManagerChangeKind, NoticeBox> = {
  NEW_CERTIFICATE_HOLDER: { x: 35.95, y: 626.14, width: 7.2, height: 8.1 },
  TEMPORARY_MANAGER: { x: 36, y: 530.74, width: 7.2, height: 8.35 },
  ACTING_MANAGER: { x: 35.95, y: 378.29, width: 7.2, height: 9.25 },
  TERMINATION: { x: 35.95, y: 238.69, width: 7.2, height: 8.1 },
}

export interface ManagementChangeNoticeVenue {
  premisesName: string | null
  licenseeName: string | null
  licenceNumber: string | null
  premisesAddress: string | null
  contactPhone: string | null
  contactFax: string | null
  signatoryName: string | null
  signatoryPosition: string | null
}

export interface ManagementChangeNoticeChange {
  kind: ManagerChangeKind
  staffName: string | null
  effectiveFrom: string | null
  effectiveTo: string | null
  replacedName: string | null
  reason: string | null
  certificateNumber: string | null
  certificateExpiry: string | null
  /** Server-only sensitive fields — drawn only on the s.229 / s.230 sections. */
  dateOfBirth: string | null
  residentialAddress: string | null
}

export interface ManagementChangeFormData {
  venue: ManagementChangeNoticeVenue
  change: ManagementChangeNoticeChange
}

export interface ManagementChangeNoticeVenueSource {
  name?: string | null
  address?: string | null
  alcoholContactPhone?: string | null
  alcoholContactFax?: string | null
  alcoholSignatoryName?: string | null
  alcoholSignatoryPosition?: string | null
}

export interface ManagementChangeNoticeLicenceSource {
  premisesName?: string | null
  licenseeName?: string | null
  licenceNumber?: string | null
  premisesAddress?: string | null
}

export interface ManagementChangeNoticeChangeSource {
  kind: ManagerChangeKind
  staffName?: string | null
  effectiveFrom?: string | null
  effectiveTo?: string | null
  replacedStaffName?: string | null
  replacesName?: string | null
  reason?: string | null
  certificateNumber?: string | null
  certificateExpiry?: string | null
  dateOfBirth?: string | null
  residentialAddress?: string | null
}

function clean(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed ? trimmed : null
}

/**
 * Map the stored venue settings + current venue licence + change detail onto
 * the form's fields. Premises name/address fall back to the venue row when the
 * venue licence has none; licensee and licence number come from the licence
 * only (never invented). `replacesName` wins over the linked staff name.
 */
export function buildManagementChangeNoticeData(input: {
  venue?: ManagementChangeNoticeVenueSource | null
  licence?: ManagementChangeNoticeLicenceSource | null
  change: ManagementChangeNoticeChangeSource
}): ManagementChangeFormData {
  const venue = input.venue ?? null
  const licence = input.licence ?? null
  const change = input.change
  return {
    venue: {
      premisesName: clean(licence?.premisesName) ?? clean(venue?.name),
      licenseeName: clean(licence?.licenseeName),
      licenceNumber: clean(licence?.licenceNumber),
      premisesAddress: clean(licence?.premisesAddress) ?? clean(venue?.address),
      contactPhone: clean(venue?.alcoholContactPhone),
      contactFax: clean(venue?.alcoholContactFax),
      signatoryName: clean(venue?.alcoholSignatoryName),
      signatoryPosition: clean(venue?.alcoholSignatoryPosition),
    },
    change: {
      kind: change.kind,
      staffName: clean(change.staffName),
      effectiveFrom: clean(change.effectiveFrom),
      effectiveTo: clean(change.effectiveTo),
      replacedName: clean(change.replacesName) ?? clean(change.replacedStaffName),
      reason: clean(change.reason),
      certificateNumber: clean(change.certificateNumber),
      certificateExpiry: clean(change.certificateExpiry),
      dateOfBirth: clean(change.dateOfBirth),
      residentialAddress: clean(change.residentialAddress),
    },
  }
}

function present(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0
}

function isTemporaryOrActing(kind: ManagerChangeKind): boolean {
  return kind === 'TEMPORARY_MANAGER' || kind === 'ACTING_MANAGER'
}

/**
 * The required fields missing for this change kind. The route returns 422
 * `{ error: 'MISSING FORM FIELDS', missing: [...] }` with these labels.
 * Fax is always optional; signature and date are left blank for hand-signing.
 */
export function missingManagementChangeFields(data: ManagementChangeFormData): string[] {
  const missing: string[] = []
  const v = data.venue
  const c = data.change

  if (!present(v.premisesName)) missing.push('PREMISES NAME')
  if (!present(v.licenseeName)) missing.push('LICENSEE')
  if (!present(v.licenceNumber)) missing.push('LICENCE NUMBER')
  if (!present(v.premisesAddress)) missing.push('PREMISES ADDRESS')
  if (!present(v.contactPhone)) missing.push('CONTACT PHONE')
  if (!present(v.signatoryName)) missing.push('SIGNATORY NAME')
  if (!present(v.signatoryPosition)) missing.push('SIGNATORY POSITION')

  if (!present(c.staffName)) missing.push('MANAGER NAME')
  if (!present(c.effectiveFrom)) missing.push('EFFECTIVE FROM')

  if (isTemporaryOrActing(c.kind)) {
    if (!present(c.effectiveTo)) missing.push('EFFECTIVE TO')
    if (!present(c.dateOfBirth)) missing.push('DATE OF BIRTH')
    if (!present(c.residentialAddress)) missing.push('RESIDENTIAL ADDRESS')
    if (!present(c.replacedName)) missing.push('REPLACING MANAGER')
    if (!present(c.reason)) missing.push('REASON')
    if (!present(c.certificateNumber)) missing.push('CERTIFICATE NUMBER')
  } else {
    if (!present(c.certificateNumber)) missing.push('CERTIFICATE NUMBER')
    if (!present(c.certificateExpiry)) missing.push('CERTIFICATE EXPIRY')
  }

  return missing
}

// ── WinAnsi sanitiser ──────────────────────────────────────────────────────

const WINANSI_MAP: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u201f': '"',
  '\u2012': '-',
  '\u2013': '-',
  '\u2014': '-',
  '\u2015': '-',
  '\u2212': '-',
  '\u2026': '...',
  '\u00a0': ' ',
  '\u00b7': '-',
  '\u2022': '-',
  '\u2192': '->',
  '\u2190': '<-',
  '\u00d7': 'x',
  '\u00f8': 'o',
  '\u00d8': 'O',
  '\u00e6': 'ae',
  '\u00c6': 'AE',
  '\u0153': 'oe',
  '\u0152': 'OE',
  '\u00df': 'ss',
  '\u0142': 'l',
  '\u0141': 'L',
  '\u0111': 'd',
  '\u0110': 'D',
}

/**
 * Reduce text to characters the PDF standard font can draw: macrons and other
 * combining accents are decomposed to their ASCII base, typographic punctuation
 * maps to ASCII, and anything else outside printable ASCII is dropped.
 */
export function sanitiseWinAnsi(value: string | null | undefined): string {
  if (typeof value !== 'string' || !value) return ''
  let out = ''
  for (const rawChar of value) {
    if (rawChar === '\n' || rawChar === '\r' || rawChar === '\t') {
      out += ' '
      continue
    }
    const decoded = rawChar.normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    for (const ch of decoded) {
      const mapped = WINANSI_MAP[ch]
      if (mapped !== undefined) {
        out += mapped
        continue
      }
      const code = ch.codePointAt(0) ?? 0
      if (code >= 0x20 && code <= 0x7e) out += ch
    }
  }
  return out
}

/**
 * Split a phone/fax string across the form's two blanks: the parenthesised
 * area-code box and the main number blank. "(09) 520 0304", "09 520 0304",
 * "09-520-0304" and "021 123 4567" all split; a bare local number stays whole
 * in the second blank.
 */
export function splitPhoneForForm(value: string | null | undefined): {
  area: string
  number: string
} {
  const cleanValue = sanitiseWinAnsi(value).replace(/\s+/g, ' ').trim()
  if (!cleanValue) return { area: '', number: '' }

  const paren = cleanValue.match(/^\((\d{1,4})\)\s*(.*)$/)
  if (paren) {
    return { area: paren[1], number: (paren[2] ?? '').trim() }
  }
  const spaced = cleanValue.match(/^(\d{1,4})[\s.-]+(.+)$/)
  if (spaced) {
    return { area: spaced[1], number: spaced[2].trim() }
  }
  if (/^\d{1,3}$/.test(cleanValue)) return { area: cleanValue, number: '' }
  return { area: '', number: cleanValue }
}

// ── Text layout (shrink then wrap inside the printed blank) ────────────────

export interface NoticeTextLayoutOptions {
  measure: (text: string, fontSize: number) => number
  maxWidth: number
  maxSize: number
  minSize: number
  maxLines?: number
}

export interface NoticeTextLayout {
  fontSize: number
  lines: string[]
}

function breakLongWord(
  word: string,
  maxWidth: number,
  fontSize: number,
  measure: (text: string, fontSize: number) => number,
): string[] {
  const parts: string[] = []
  let current = ''
  for (const ch of word) {
    const next = current + ch
    if (current && measure(next, fontSize) > maxWidth) {
      parts.push(current)
      current = ch
    } else {
      current = next
    }
  }
  if (current) parts.push(current)
  return parts.length > 0 ? parts : ['']
}

/** Greedy word wrap at a fixed font size. Empty input returns no lines. */
export function wrapNoticeText(
  text: string,
  maxWidth: number,
  fontSize: number,
  measure: (text: string, fontSize: number) => number,
): string[] {
  const cleanText = sanitiseWinAnsi(text).replace(/\s+/g, ' ').trim()
  if (!cleanText) return []
  if (maxWidth <= 0) return [cleanText]
  const lines: string[] = []
  let current = ''
  for (const word of cleanText.split(' ')) {
    const candidate = current ? `${current} ${word}` : word
    if (measure(candidate, fontSize) <= maxWidth) {
      current = candidate
      continue
    }
    if (current) {
      lines.push(current)
      current = ''
    }
    if (measure(word, fontSize) <= maxWidth) {
      current = word
    } else {
      const pieces = breakLongWord(word, maxWidth, fontSize, measure)
      for (let i = 0; i < pieces.length - 1; i++) lines.push(pieces[i])
      current = pieces[pieces.length - 1] ?? ''
    }
  }
  if (current) lines.push(current)
  return lines
}

/**
 * Shrink the font from maxSize down to minSize until the text fits in at most
 * maxLines wrapped lines; otherwise wrap at minSize and ellipsize the last
 * line. Long names/addresses therefore shrink first and wrap only when needed.
 */
export function layoutNoticeText(text: string, opts: NoticeTextLayoutOptions): NoticeTextLayout {
  const cleanText = sanitiseWinAnsi(text).replace(/\s+/g, ' ').trim()
  const maxLines = Math.max(1, opts.maxLines ?? 1)
  const maxSize = Math.max(1, opts.maxSize)
  const minSize = Math.min(Math.max(1, opts.minSize), maxSize)
  if (!cleanText) return { fontSize: maxSize, lines: [] }
  if (opts.maxWidth <= 0) return { fontSize: minSize, lines: [cleanText] }

  for (let size = maxSize; size >= minSize - 0.001; size -= 0.5) {
    const rounded = Math.round(size * 10) / 10
    const lines = wrapNoticeText(cleanText, opts.maxWidth, rounded, opts.measure)
    if (lines.length <= maxLines) return { fontSize: rounded, lines }
  }

  const lines = wrapNoticeText(cleanText, opts.maxWidth, minSize, opts.measure)
  if (lines.length <= maxLines) return { fontSize: minSize, lines }
  const capped = lines.slice(0, maxLines)
  let last = capped[maxLines - 1]
  while (last.length > 1 && opts.measure(`${last}...`, minSize) > opts.maxWidth) {
    last = last.slice(0, -1).trimEnd()
  }
  capped[maxLines - 1] = `${last}...`
  return { fontSize: minSize, lines: capped }
}

// ── Field plan (testable without rendering) ────────────────────────────────

export interface NoticeTextOp {
  type: 'text'
  id: string
  x: number
  y: number
  maxWidth: number
  fontSize: number
  minFontSize: number
  maxLines: number
  text: string
}

export interface NoticeTickOp {
  type: 'tick'
  id: 'tick'
  kind: ManagerChangeKind
  box: NoticeBox
}

export type NoticeDrawOp = NoticeTextOp | NoticeTickOp

const HEADER_SIZE = 10
const HEADER_MIN_SIZE = 5.5
const SECTION_SIZE = 8.5
const SECTION_MIN_SIZE = 5.5
const FOOTER_SIZE = 10
const FOOTER_MIN_SIZE = 5.5

// Printed blank anchors from the 2019 council form (x start, baseline y, width).
const HEADER_ANCHORS = {
  premisesName: { x: 171.3, y: 748.3, maxWidth: 394 },
  licenseeName: { x: 83.4, y: 724.9, maxWidth: 204 },
  licenceNumber: { x: 393.8, y: 724.9, maxWidth: 171 },
  premisesAddress: { x: 187.8, y: 701.5, maxWidth: 377 },
  phoneArea: { x: 122, y: 678, maxWidth: 22 },
  phoneNumber: { x: 158, y: 678, maxWidth: 130 },
  faxArea: { x: 375.5, y: 678, maxWidth: 30 },
  faxNumber: { x: 415.5, y: 678, maxWidth: 150 },
} as const

const NEW_HOLDER_ANCHORS = {
  staffName: { x: 79.5, y: 602.3, maxWidth: 207 },
  effectiveFromDay: { x: 358, y: 602.3, maxWidth: 62 },
  effectiveFromMonth: { x: 426.5, y: 602.3, maxWidth: 55 },
  effectiveFromYear: { x: 516.5, y: 602.3, maxWidth: 50 },
  certificateNumber: { x: 110, y: 582.5, maxWidth: 170 },
  certificateExpiry: { x: 394.9, y: 582.5, maxWidth: 167 },
} as const

const TEMP_ANCHORS = {
  effectiveFromDay: { x: 358, y: 521, maxWidth: 22 },
  effectiveFromMonth: { x: 387.1, y: 521, maxWidth: 22 },
  effectiveFromYear: { x: 432, y: 521, maxWidth: 22 },
  effectiveToDay: { x: 464, y: 521, maxWidth: 25 },
  effectiveToMonth: { x: 495.8, y: 521, maxWidth: 19 },
  effectiveToYear: { x: 546, y: 521, maxWidth: 20 },
  staffName: { x: 79.5, y: 500.8, maxWidth: 207 },
  dateOfBirth: { x: 363.2, y: 500.8, maxWidth: 203 },
  residentialAddress: { x: 113.3, y: 480.9, maxWidth: 448 },
  replacingName: { x: 132.3, y: 461, maxWidth: 156 },
  certificateNumber: { x: 379.4, y: 461, maxWidth: 180 },
  reason: { x: 61.7, y: 441.2, maxWidth: 497 },
} as const

const ACTING_ANCHORS = {
  effectiveFromDay: { x: 358, y: 365.1, maxWidth: 22 },
  effectiveFromMonth: { x: 387.1, y: 365.1, maxWidth: 22 },
  effectiveFromYear: { x: 432, y: 365.1, maxWidth: 22 },
  effectiveToDay: { x: 464, y: 365.1, maxWidth: 25 },
  effectiveToMonth: { x: 495.8, y: 365.1, maxWidth: 19 },
  effectiveToYear: { x: 546, y: 365.1, maxWidth: 20 },
  staffName: { x: 79.5, y: 345.1, maxWidth: 207 },
  dateOfBirth: { x: 363.2, y: 345.1, maxWidth: 203 },
  residentialAddress: { x: 113.3, y: 325.1, maxWidth: 448 },
  replacingName: { x: 132.3, y: 305.2, maxWidth: 156 },
  certificateNumber: { x: 379.4, y: 305.2, maxWidth: 180 },
  reason: { x: 61.7, y: 285.3, maxWidth: 497 },
} as const

const TERMINATION_ANCHORS = {
  staffName: { x: 79.5, y: 217, maxWidth: 207 },
  effectiveFromDay: { x: 358, y: 217, maxWidth: 62 },
  effectiveFromMonth: { x: 426.5, y: 217, maxWidth: 55 },
  effectiveFromYear: { x: 516.5, y: 217, maxWidth: 50 },
  certificateNumber: { x: 110, y: 197.1, maxWidth: 170 },
  certificateExpiry: { x: 394.9, y: 197.1, maxWidth: 167 },
} as const

const FOOTER_ANCHORS = {
  signatoryName: { x: 66.4, y: 19.7, maxWidth: 224 },
  signatoryPosition: { x: 456.1, y: 19.7, maxWidth: 110 },
} as const

interface DateParts {
  day: string
  month: string
  year2: string
  full: string
}

function noticeDateParts(value: string | null | undefined): DateParts | null {
  const key = licenceDayKey(value)
  if (!key || !isLicenceDay(key)) return null
  return {
    day: key.slice(8, 10),
    month: key.slice(5, 7),
    year2: key.slice(2, 4),
    full: `${key.slice(8, 10)}/${key.slice(5, 7)}/${key.slice(0, 4)}`,
  }
}

function textOp(
  id: string,
  text: string | null | undefined,
  anchor: { x: number; y: number; maxWidth: number },
  fontSize: number,
  minFontSize: number,
  maxLines = 2,
): NoticeTextOp | null {
  const value = sanitiseWinAnsi(text).replace(/\s+/g, ' ').trim()
  if (!value) return null
  return {
    type: 'text',
    id,
    x: anchor.x,
    y: anchor.y,
    maxWidth: anchor.maxWidth,
    fontSize,
    minFontSize,
    maxLines,
    text: value,
  }
}

function pushOp(out: NoticeDrawOp[], op: NoticeTextOp | null): void {
  if (op) out.push(op)
}

function pushDateField(
  out: NoticeDrawOp[],
  prefix: string,
  value: string | null | undefined,
  anchors: {
    day: { x: number; y: number; maxWidth: number }
    month: { x: number; y: number; maxWidth: number }
    year: { x: number; y: number; maxWidth: number }
  },
): void {
  const parts = noticeDateParts(value)
  if (!parts) return
  pushOp(out, textOp(`${prefix}.day`, parts.day, anchors.day, SECTION_SIZE, SECTION_MIN_SIZE, 1))
  pushOp(out, textOp(`${prefix}.month`, parts.month, anchors.month, SECTION_SIZE, SECTION_MIN_SIZE, 1))
  pushOp(out, textOp(`${prefix}.year`, parts.year2, anchors.year, SECTION_SIZE, SECTION_MIN_SIZE, 1))
}

function pushPhoneField(
  out: NoticeDrawOp[],
  prefix: string,
  value: string | null | undefined,
  areaAnchor: { x: number; y: number; maxWidth: number },
  numberAnchor: { x: number; y: number; maxWidth: number },
): void {
  const parts = splitPhoneForForm(value)
  pushOp(out, textOp(`${prefix}.area`, parts.area, areaAnchor, HEADER_SIZE, HEADER_MIN_SIZE, 1))
  pushOp(out, textOp(`${prefix}.number`, parts.number, numberAnchor, HEADER_SIZE, HEADER_MIN_SIZE, 1))
}

/**
 * Build the complete drawing plan for one change: header venue/licence fields,
 * the single tick for the chosen kind, the kind-specific section rows and the
 * footer Name/Position. Signature and Date are intentionally absent.
 */
export function noticeDrawOps(data: ManagementChangeFormData): NoticeDrawOp[] {
  const ops: NoticeDrawOp[] = []
  const v = data.venue
  const c = data.change

  // Header
  pushOp(ops, textOp('header.premisesName', v.premisesName, HEADER_ANCHORS.premisesName, HEADER_SIZE, HEADER_MIN_SIZE))
  pushOp(ops, textOp('header.licenseeName', v.licenseeName, HEADER_ANCHORS.licenseeName, HEADER_SIZE, HEADER_MIN_SIZE))
  pushOp(ops, textOp('header.licenceNumber', v.licenceNumber, HEADER_ANCHORS.licenceNumber, HEADER_SIZE, HEADER_MIN_SIZE))
  pushOp(ops, textOp('header.premisesAddress', v.premisesAddress, HEADER_ANCHORS.premisesAddress, HEADER_SIZE, HEADER_MIN_SIZE))
  pushPhoneField(ops, 'header.phone', v.contactPhone, HEADER_ANCHORS.phoneArea, HEADER_ANCHORS.phoneNumber)
  pushPhoneField(ops, 'header.fax', v.contactFax, HEADER_ANCHORS.faxArea, HEADER_ANCHORS.faxNumber)

  // Exactly one tick for the chosen kind.
  ops.push({
    type: 'tick',
    id: 'tick',
    kind: c.kind,
    box: { ...NOTICE_TICK_BOXES[c.kind] },
  })

  // Section rows
  if (c.kind === 'NEW_CERTIFICATE_HOLDER') {
    pushOp(ops, textOp('change.staffName', c.staffName, NEW_HOLDER_ANCHORS.staffName, SECTION_SIZE, SECTION_MIN_SIZE))
    pushDateField(ops, 'change.effectiveFrom', c.effectiveFrom, {
      day: NEW_HOLDER_ANCHORS.effectiveFromDay,
      month: NEW_HOLDER_ANCHORS.effectiveFromMonth,
      year: NEW_HOLDER_ANCHORS.effectiveFromYear,
    })
    pushOp(
      ops,
      textOp('change.certificateNumber', c.certificateNumber, NEW_HOLDER_ANCHORS.certificateNumber, SECTION_SIZE, SECTION_MIN_SIZE),
    )
    const expiry = noticeDateParts(c.certificateExpiry)
    if (expiry) {
      pushOp(
        ops,
        textOp('change.certificateExpiry', expiry.full, NEW_HOLDER_ANCHORS.certificateExpiry, SECTION_SIZE, SECTION_MIN_SIZE),
      )
    }
  } else if (c.kind === 'TEMPORARY_MANAGER' || c.kind === 'ACTING_MANAGER') {
    const anchors = c.kind === 'TEMPORARY_MANAGER' ? TEMP_ANCHORS : ACTING_ANCHORS
    pushDateField(ops, 'change.effectiveFrom', c.effectiveFrom, {
      day: anchors.effectiveFromDay,
      month: anchors.effectiveFromMonth,
      year: anchors.effectiveFromYear,
    })
    pushDateField(ops, 'change.effectiveTo', c.effectiveTo, {
      day: anchors.effectiveToDay,
      month: anchors.effectiveToMonth,
      year: anchors.effectiveToYear,
    })
    pushOp(ops, textOp('change.staffName', c.staffName, anchors.staffName, SECTION_SIZE, SECTION_MIN_SIZE))
    const dob = noticeDateParts(c.dateOfBirth)
    if (dob) {
      pushOp(ops, textOp('change.dateOfBirth', dob.full, anchors.dateOfBirth, SECTION_SIZE, SECTION_MIN_SIZE))
    }
    pushOp(ops, textOp('change.residentialAddress', c.residentialAddress, anchors.residentialAddress, SECTION_SIZE, SECTION_MIN_SIZE))
    pushOp(ops, textOp('change.replacingName', c.replacedName, anchors.replacingName, SECTION_SIZE, SECTION_MIN_SIZE))
    pushOp(ops, textOp('change.certificateNumber', c.certificateNumber, anchors.certificateNumber, SECTION_SIZE, SECTION_MIN_SIZE))
    pushOp(ops, textOp('change.reason', c.reason, anchors.reason, SECTION_SIZE, SECTION_MIN_SIZE))
  } else {
    // TERMINATION
    pushOp(ops, textOp('change.staffName', c.staffName, TERMINATION_ANCHORS.staffName, SECTION_SIZE, SECTION_MIN_SIZE))
    pushDateField(ops, 'change.effectiveFrom', c.effectiveFrom, {
      day: TERMINATION_ANCHORS.effectiveFromDay,
      month: TERMINATION_ANCHORS.effectiveFromMonth,
      year: TERMINATION_ANCHORS.effectiveFromYear,
    })
    pushOp(
      ops,
      textOp('change.certificateNumber', c.certificateNumber, TERMINATION_ANCHORS.certificateNumber, SECTION_SIZE, SECTION_MIN_SIZE),
    )
    const expiry = noticeDateParts(c.certificateExpiry)
    if (expiry) {
      pushOp(
        ops,
        textOp('change.certificateExpiry', expiry.full, TERMINATION_ANCHORS.certificateExpiry, SECTION_SIZE, SECTION_MIN_SIZE),
      )
    }
  }

  // Footer: Name + Position only. Signature of licensee / Date stay blank.
  pushOp(ops, textOp('footer.signatoryName', v.signatoryName, FOOTER_ANCHORS.signatoryName, FOOTER_SIZE, FOOTER_MIN_SIZE))
  pushOp(
    ops,
    textOp('footer.signatoryPosition', v.signatoryPosition, FOOTER_ANCHORS.signatoryPosition, FOOTER_SIZE, FOOTER_MIN_SIZE),
  )

  return ops
}

// ── Rendering ──────────────────────────────────────────────────────────────

function drawTickMark(page: PDFPage, box: NoticeBox, sx: number, sy: number): void {
  const x = box.x * sx
  const y = box.y * sy
  const w = box.width * sx
  const h = box.height * sy
  const color = rgb(0, 0, 0)
  const thickness = Math.max(1, Math.min(1.4, 1.2 * Math.min(sx, sy)))
  page.drawLine({
    start: { x: x + w * 0.16, y: y + h * 0.42 },
    end: { x: x + w * 0.4, y: y + h * 0.16 },
    thickness,
    color,
  })
  page.drawLine({
    start: { x: x + w * 0.4, y: y + h * 0.16 },
    end: { x: x + w * 0.88, y: y + h * 0.86 },
    thickness,
    color,
  })
}

function drawNoticeTextOp(
  page: PDFPage,
  font: PDFFont,
  op: NoticeTextOp,
  sx: number,
  sy: number,
): void {
  const scale = Math.min(sx, sy)
  const maxWidth = Math.max(1, op.maxWidth * sx)
  const layout = layoutNoticeText(op.text, {
    measure: (text, size) => font.widthOfTextAtSize(text, size),
    maxWidth,
    maxSize: op.fontSize * scale,
    minSize: op.minFontSize * scale,
    maxLines: op.maxLines,
  })
  if (layout.lines.length === 0) return
  const lineHeight = layout.fontSize * 1.12
  const baseY = op.y * sy
  const startY = baseY + (layout.lines.length - 1) * lineHeight
  layout.lines.forEach((line, index) => {
    page.drawText(line, {
      x: op.x * sx,
      y: startY - index * lineHeight,
      size: layout.fontSize,
      font,
      color: rgb(0, 0, 0),
    })
  })
}

/**
 * Draw the form onto the committed template buffer and return the saved PDF
 * bytes. The template is never modified on disk and no result is persisted.
 */
export async function renderManagementChangeNoticePdf(
  templateBytes: Uint8Array,
  data: ManagementChangeFormData,
): Promise<Uint8Array> {
  const doc = await PDFDocument.load(templateBytes)
  if (doc.getPageCount() !== 1) {
    throw new Error('NOTICE TEMPLATE MUST BE A SINGLE PAGE')
  }
  const page = doc.getPage(0)
  const { width, height } = page.getSize()
  const sx = width / NOTICE_FORM_PAGE_WIDTH
  const sy = height / NOTICE_FORM_PAGE_HEIGHT
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const ops = noticeDrawOps(data)
  for (const op of ops) {
    if (op.type === 'tick') {
      drawTickMark(page, op.box, sx, sy)
    } else {
      drawNoticeTextOp(page, font, op, sx, sy)
    }
  }
  return doc.save({ useObjectStreams: false })
}

/** Safe download filename: staff-name slug + effective date, no private data. */
export function noticePdfFilename(input: {
  staffName?: string | null
  effectiveFrom?: string | null
}): string {
  const slug = sanitiseWinAnsi(input.staffName ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  const date = licenceDayKey(input.effectiveFrom) ?? ''
  return `notice-of-management-change-${slug || 'manager'}${date ? `-${date}` : ''}.pdf`
}

