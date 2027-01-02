// Inventory barcode helpers (#703). Pure and Prisma-free so the admin form,
// the worker inventory client and the server routes share one rule.
//
// Barcodes are strings end to end: leading zeros are preserved and nothing is
// ever coerced to a number. A 12-digit numeric UPC-A is normalised to its
// 13-digit GTIN-13 equivalent (zero-padded) so a 12-digit scan and a 13-digit
// EAN-13 label resolve to the same code; every other format (Code 128, Code 39,
// QR, ...) is stored verbatim.

export const BARCODE_MAX_LENGTH = 64
export const BARCODE_LABEL_MAX_LENGTH = 32
export const BARCODE_IN_USE_ERROR = 'BARCODE IN USE'
export const BARCODE_IN_USE_CODE = 'BARCODE_IN_USE'

export interface InventoryBarcode {
  id: string
  code: string
  label: string | null
}

export interface ParsedBarcode {
  code: string
  label: string | null
}

export type BarcodeValidationResult =
  | { ok: true; code: string }
  | { ok: false; error: string }

/**
 * Trim, strip control characters and whitespace, keep leading zeros, reject
 * empty / overlong / non-printable input, and zero-pad a 12-digit numeric
 * UPC-A to GTIN-13.
 */
export function validateBarcode(value: unknown): BarcodeValidationResult {
  if (typeof value !== 'string') return { ok: false, error: 'BARCODE MUST BE TEXT' }
  const cleaned = value.replace(/[\s\u0000-\u001F\u007F]/g, '')
  if (!cleaned) return { ok: false, error: 'BARCODE REQUIRED' }
  if (cleaned.length > BARCODE_MAX_LENGTH) {
    return { ok: false, error: `BARCODE TOO LONG (MAX ${BARCODE_MAX_LENGTH} CHARACTERS)` }
  }
  if (!/^[\x21-\x7E]+$/.test(cleaned)) {
    return { ok: false, error: 'BARCODE MUST BE PRINTABLE ASCII' }
  }
  const code = /^\d{12}$/.test(cleaned) ? `0${cleaned}` : cleaned
  return { ok: true, code }
}

/** Normalised code, or null when the input is not a valid barcode. */
export function normaliseBarcode(value: unknown): string | null {
  const result = validateBarcode(value)
  return result.ok ? result.code : null
}

export type BarcodeLabelResult =
  | { ok: true; label: string | null }
  | { ok: false; error: string }

/**
 * Optional free-text label (e.g. EACH / CASE): trimmed, uppercased, blank → null.
 * Control characters are stripped the same way `validateBarcode` does (tabs and
 * newlines become word spaces) and non-printable / non-ASCII characters are
 * rejected.
 */
export function validateBarcodeLabel(value: unknown): BarcodeLabelResult {
  if (value === null || value === undefined) return { ok: true, label: null }
  if (typeof value !== 'string') return { ok: false, error: 'LABEL MUST BE TEXT' }
  const label = value
    .replace(/[\u0000-\u001F\u007F]/g, (ch) =>
      ch === '\t' || ch === '\n' || ch === '\r' ? ' ' : '',
    )
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase()
  if (!label) return { ok: true, label: null }
  if (label.length > BARCODE_LABEL_MAX_LENGTH) {
    return { ok: false, error: `LABEL TOO LONG (MAX ${BARCODE_LABEL_MAX_LENGTH} CHARACTERS)` }
  }
  if (!/^[\x20-\x7E]+$/.test(label)) {
    return { ok: false, error: 'LABEL MUST BE PRINTABLE ASCII' }
  }
  return { ok: true, label }
}

/** Collapse duplicate codes (first occurrence wins, keeping the first label). */
export function dedupeBarcodes(input: readonly ParsedBarcode[]): ParsedBarcode[] {
  const seen = new Map<string, ParsedBarcode>()
  for (const entry of input) {
    if (!entry || typeof entry.code !== 'string' || !entry.code) continue
    const existing = seen.get(entry.code)
    if (!existing) {
      seen.set(entry.code, { code: entry.code, label: entry.label ?? null })
    } else if (!existing.label && entry.label) {
      seen.set(entry.code, { code: entry.code, label: entry.label })
    }
  }
  return [...seen.values()]
}

export type ParseBarcodeInputResult =
  | { ok: true; items: ParsedBarcode[] }
  | { ok: false; error: string }

/**
 * Parse an admin/worker payload array of `{ code, label? }` (a bare code string
 * is also accepted) into normalised, deduped entries. Missing/null input means
 * "no barcodes" — callers decide whether an omitted field means untouched.
 */
export function parseBarcodeInput(input: unknown): ParseBarcodeInputResult {
  if (input === null || input === undefined) return { ok: true, items: [] }
  if (!Array.isArray(input)) return { ok: false, error: 'BARCODES MUST BE A LIST' }
  const items: ParsedBarcode[] = []
  for (const raw of input) {
    let rawCode: unknown
    let rawLabel: unknown = null
    if (typeof raw === 'string') {
      rawCode = raw
    } else if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      rawCode = (raw as { code?: unknown }).code
      rawLabel = (raw as { label?: unknown }).label ?? null
    } else {
      return { ok: false, error: 'BARCODE ENTRY MUST BE AN OBJECT WITH A CODE' }
    }
    const codeResult = validateBarcode(rawCode)
    if (!codeResult.ok) return { ok: false, error: codeResult.error }
    const labelResult = validateBarcodeLabel(rawLabel)
    if (!labelResult.ok) return { ok: false, error: labelResult.error }
    items.push({ code: codeResult.code, label: labelResult.label })
  }
  return { ok: true, items: dedupeBarcodes(items) }
}
