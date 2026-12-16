// Licence PDF text extraction (#417 PR 1). Pure and client-safe — the route
// extracts the raw PDF text (`lib/pdf-text.server.ts`) and passes it here.
//
// Rules:
// - Never invent a value. A field the parser could not read stays null so the
//   admin fills it in manually.
// - Dates are day-first (DD/MM/YYYY, D Month YYYY) or ISO YYYY-MM-DD, validated
//   as real calendar days (no month/day rollover).
// - Licence numbers are preserved exactly as printed: trim + collapse
//   whitespace only, never uppercased and never stripped of punctuation.
// - `issuingAuthority` is a hint only (StaffLicence has no authority column; it
//   lives on LicenceType).
// - Layouts are detected from the document text. The example fixtures are
//   synthetic/anonymised (no real certificates or personal data are committed).

import { isLicenceDay } from './licences'

export type LicenceExtractionLayout = 'DUTY_MANAGER' | 'DLC' | 'POLICE' | 'UNKNOWN'

export interface LicenceExtraction {
  layout: LicenceExtractionLayout
  licenceNumber: string | null
  /** YYYY-MM-DD or null. */
  issuedOn: string | null
  /** YYYY-MM-DD or null. */
  expiresOn: string | null
  holderName: string | null
  licenceTypeName: string | null
  /** Hint only — never auto-written to the licence type catalogue. */
  issuingAuthority: string | null
  warnings: string[]
}

const MONTH_NAMES: Record<string, number> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
}

function buildDayKey(year: number, month: number, day: number): string | null {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return null
  if (year < 1900 || year > 2100) return null
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return isLicenceDay(iso) ? iso : null
}

/**
 * Day-first date parser → YYYY-MM-DD (null when blank, month-first or
 * impossible). Accepts DD/MM/YYYY (also `-` / `.`), `D Month YYYY` and ISO
 * `YYYY-MM-DD`.
 */
export function parseLicenceDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.replace(/\s+/g, ' ').trim()
  if (!raw) return null

  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(raw)
  if (iso) return buildDayKey(Number(iso[1]), Number(iso[2]), Number(iso[3]))

  const dmy = /^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2}|\d{4})$/.exec(raw)
  if (dmy) {
    const day = Number(dmy[1])
    const month = Number(dmy[2])
    let year = Number(dmy[3])
    if (year < 100) year += year >= 70 ? 1900 : 2000
    return buildDayKey(year, month, day)
  }

  const named = /^(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]+)\.?,?\s+(\d{4})$/i.exec(raw)
  if (named) {
    const month = MONTH_NAMES[named[2].toLowerCase()]
    if (month) return buildDayKey(Number(named[3]), month, Number(named[1]))
  }

  return null
}

/** Pull the first date-looking token out of a printed value line. */
function dateTokenFrom(value: string): string | null {
  const patterns = [
    /\b(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})\b/,
    /\b(\d{1,2}[/\-.]\d{1,2}[/\-.]\d{2,4})\b/,
    /\b(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]+\.?,?\s+\d{4})\b/i,
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(value)
    if (match) {
      const parsed = parseLicenceDate(match[1])
      if (parsed) return parsed
    }
  }
  return null
}

function normaliseLines(text: string): string[] {
  return String(text ?? '')
    .replace(/\u00a0/g, ' ')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0)
}

function cleanValue(raw: string): string {
  let value = raw.replace(/\u00a0/g, ' ').replace(/[ \t]+/g, ' ').trim()
  // Cut before another printed label/value pair on the same line.
  const nextLabel =
    /\s+(?=(?:licen[cs]e\s+(?:number|no\.?|type|class|category)|certificate\s+(?:number|no\.?|type)|holder'?s?\s+name|name\s+of\s+holder|issued(?:\s+on|\s+by)?|issue\s+date|date\s+of\s+issue|expiry(?:\s+date)?|expires(?:\s+on)?|valid\s+until|issuing\s+authority|licen[cs]ee)\b\s*[:#])/i
  const cut = value.search(nextLabel)
  if (cut > 0) value = value.slice(0, cut).trim()
  const pipe = value.indexOf('|')
  if (pipe > 0) value = value.slice(0, pipe).trim()
  return value.trim()
}

function looksLikeLabelOnly(line: string): boolean {
  return /^[A-Za-z][A-Za-z .'()/–-]{0,45}:\s*$/.test(line)
}

function findLabelValue(lines: string[], labelPattern: string): string | null {
  const sameLine = new RegExp(`^(?:${labelPattern})(?:\\s*[:#]\\s*|\\s+)(.+)$`, 'i')
  const labelOnly = new RegExp(`^(?:${labelPattern})\\s*[:#]?\\s*$`, 'i')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const same = sameLine.exec(line)
    if (same) {
      const value = cleanValue(same[1])
      if (value) return value
    }
    if (labelOnly.test(line) && i + 1 < lines.length) {
      const next = lines[i + 1]
      if (!looksLikeLabelOnly(next)) {
        const value = cleanValue(next)
        if (value) return value
      }
    }
  }
  return null
}

const LICENCE_NUMBER_LABELS =
  "(?:licen[cs]e\\s*(?:number|no\\.?)|certificate\\s*(?:number|no\\.?)|manager'?s?\\s+certificate\\s*(?:number|no\\.?)|reference\\s*(?:number|no\\.?))"
const ISSUED_LABELS =
  '(?:date\\s+of\\s+issue|issue\\s+date|issued\\s+on|issued\\s+date|date\\s+issued|issued(?!\\s+(?:by|on|date)\\b))'
const EXPIRES_LABELS =
  '(?:date\\s+of\\s+expiry|expiry\\s+date|expiration\\s+date|expires\\s+on|valid\\s+until|expires(?!\\s+on\\b)|expiry(?!\\s+date\\b))'
const HOLDER_LABELS =
  "(?:holder'?s?\\s+name|name\\s+of\\s+holder|certificate\\s+holder|full\\s+name|licen[cs]ee\\s+name|holder(?!'?s?\\s+name\\b)|licen[cs]ee(?!\\s+name\\b)|name(?!\\s+of\\s+holder\\b))"
const TYPE_LABELS =
  '(?:licen[cs]e\\s+type|type\\s+of\\s+licen[cs]e|licen[cs]e\\s+class|class\\s+of\\s+licen[cs]e|certificate\\s+type|licen[cs]e\\s+category)'
const AUTHORITY_LABELS = '(?:issuing\\s+authority|issued\\s+by|licensing\\s+authority|authority)'

function detectLayout(text: string): LicenceExtractionLayout {
  if (/district\s+licensing\s+committee|\bDLC\b/i.test(text)) return 'DLC'
  if (
    /new\s+zealand\s+police|\bnz\s+police\b|\bpolice\s+(?:vetting|clearance|certificate|licen[cs]e|notification)\b/i.test(
      text,
    )
  ) {
    return 'POLICE'
  }
  if (/duty\s+manager|manager'?s?\s+certificate/i.test(text)) return 'DUTY_MANAGER'
  return 'UNKNOWN'
}

function lineContaining(lines: string[], pattern: RegExp): string | null {
  for (const line of lines) {
    if (pattern.test(line) && line.length <= 120) return line
  }
  return null
}

function firstLineMatch(lines: string[], pattern: RegExp): string | null {
  for (const line of lines) {
    const match = pattern.exec(line)
    if (match?.[1]) {
      const value = match[1].replace(/[.,;]\s*$/, '').trim()
      if (value) return value
    }
  }
  return null
}

function layoutFallbacks(
  layout: LicenceExtractionLayout,
  lines: string[],
  text: string,
): {
  holderName: string | null
  licenceTypeName: string | null
  issuingAuthority: string | null
} {
  const fallback = { holderName: null as string | null, licenceTypeName: null as string | null, issuingAuthority: null as string | null }
  if (layout === 'DUTY_MANAGER') {
    fallback.holderName = firstLineMatch(lines, /certif(?:y|ies)\s+that\s+(.+)$/i)
    const typeMatch = /(?:new\s+zealand\s+)?(?:duty\s+manager(?:'s)?\s+certificate|manager'?s?\s+certificate)/i.exec(text)
    if (typeMatch) fallback.licenceTypeName = typeMatch[0].replace(/\s+/g, ' ').trim()
  } else if (layout === 'DLC') {
    fallback.issuingAuthority = lineContaining(lines, /district\s+licensing\s+committee/i)
    const typeMatch = /manager'?s?\s+certificate(?:\s*\([^)]+\))?/i.exec(text)
    if (typeMatch) fallback.licenceTypeName = typeMatch[0].replace(/\s+/g, ' ').trim()
  } else if (layout === 'POLICE') {
    fallback.issuingAuthority = lineContaining(lines, /new\s+zealand\s+police|\bnz\s+police\b/i)
    const typeMatch = /(?:new\s+zealand\s+)?(?:duty\s+manager(?:'s)?\s+certificate|manager'?s?\s+certificate)/i.exec(text)
    if (typeMatch) fallback.licenceTypeName = typeMatch[0].replace(/\s+/g, ' ').trim()
  }
  return fallback
}

/**
 * Parse licence details from raw PDF text. Layout-agnostic label/value
 * extraction runs first, then layout-specific fallbacks fill any gaps from
 * printed phrases. Unknown fields stay null.
 */
export function parseLicenceText(text: string): LicenceExtraction {
  const warnings: string[] = []
  const trimmed = String(text ?? '').trim()
  if (!trimmed) {
    return {
      layout: 'UNKNOWN',
      licenceNumber: null,
      issuedOn: null,
      expiresOn: null,
      holderName: null,
      licenceTypeName: null,
      issuingAuthority: null,
      warnings: ['NO TEXT WAS FOUND IN THE PDF - ENTER THE DETAILS MANUALLY'],
    }
  }

  const lines = normaliseLines(trimmed)
  const layout = detectLayout(trimmed)
  if (layout === 'UNKNOWN') {
    warnings.push('COULD NOT RECOGNISE THIS CERTIFICATE LAYOUT - CHECK EVERY FIELD')
  }

  const rawNumber = findLabelValue(lines, LICENCE_NUMBER_LABELS)
  // Licence numbers are preserved exactly as printed — whitespace collapsed
  // and trimmed only, never uppercased or stripped of punctuation.
  const licenceNumber = rawNumber ? rawNumber.replace(/\s+/g, ' ').trim() || null : null

  const rawIssued = findLabelValue(lines, ISSUED_LABELS)
  let issuedOn: string | null = null
  if (rawIssued) {
    issuedOn = dateTokenFrom(rawIssued)
    if (!issuedOn) warnings.push('THE ISSUED DATE COULD NOT BE READ - CHECK IT')
  }

  const rawExpires = findLabelValue(lines, EXPIRES_LABELS)
  let expiresOn: string | null = null
  if (rawExpires) {
    expiresOn = dateTokenFrom(rawExpires)
    if (!expiresOn) warnings.push('THE EXPIRY DATE COULD NOT BE READ - CHECK IT')
  }

  const fallback = layoutFallbacks(layout, lines, trimmed)

  const holderName = findLabelValue(lines, HOLDER_LABELS) ?? fallback.holderName
  const licenceTypeName =
    findLabelValue(lines, TYPE_LABELS) ??
    findLabelValue(lines, '(?:type|class)') ??
    fallback.licenceTypeName
  const issuingAuthority = findLabelValue(lines, AUTHORITY_LABELS) ?? fallback.issuingAuthority

  const result: LicenceExtraction = {
    layout,
    licenceNumber,
    issuedOn,
    expiresOn,
    holderName: holderName ? holderName.replace(/\s+/g, ' ').trim() || null : null,
    licenceTypeName: licenceTypeName ? licenceTypeName.replace(/\s+/g, ' ').trim() || null : null,
    issuingAuthority: issuingAuthority ? issuingAuthority.replace(/\s+/g, ' ').trim() || null : null,
    warnings,
  }

  if (
    !result.licenceNumber &&
    !result.issuedOn &&
    !result.expiresOn &&
    !result.holderName &&
    !result.licenceTypeName
  ) {
    warnings.push('NO LICENCE DETAILS COULD BE READ - ENTER THEM MANUALLY')
  }

  return result
}

/** Normalised comparison key for matching printed names to staff/type options. */
export function normaliseLicenceName(value: unknown): string {
  return String(value ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
}

/**
 * Match a printed name against the venue's picker options. Returns the option
 * only when exactly one normalised name matches — ambiguous or missing → null
 * so the form stays blank for the admin to choose.
 */
export function matchUniqueLicenceOption<T extends { id: string; name: string }>(
  options: readonly T[],
  printedName: string | null | undefined,
): T | null {
  const key = normaliseLicenceName(printedName)
  if (!key) return null
  const matches = options.filter((option) => normaliseLicenceName(option.name) === key)
  return matches.length === 1 ? matches[0] : null
}
