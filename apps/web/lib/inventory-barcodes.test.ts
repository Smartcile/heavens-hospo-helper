import { describe, expect, it } from 'vitest'
import {
  BARCODE_MAX_LENGTH,
  dedupeBarcodes,
  normaliseBarcode,
  parseBarcodeInput,
  validateBarcode,
  validateBarcodeLabel,
} from './inventory-barcodes'

describe('inventory barcode normalisation (#703)', () => {
  it('keeps leading zeros and trims whitespace / control characters', () => {
    expect(normaliseBarcode('0012345678905')).toBe('0012345678905')
    expect(normaliseBarcode('  00123456789\r\n')).toBe('00123456789')
    expect(normaliseBarcode('\tAPI-0042 \u0000')).toBe('API-0042')
    expect(validateBarcode(' 00123 ')).toEqual({ ok: true, code: '00123' })
  })

  it('zero-pads a 12-digit numeric UPC-A to 13-digit GTIN-13', () => {
    expect(normaliseBarcode('036000291452')).toBe('0036000291452')
    expect(normaliseBarcode('036000291452 ')).toBe('0036000291452')
    // A 13-digit code is kept as-is; other lengths are stored verbatim.
    expect(normaliseBarcode('0036000291452')).toBe('0036000291452')
    expect(normaliseBarcode('12345678901')).toBe('12345678901')
    expect(normaliseBarcode('ABC123')).toBe('ABC123')
    // Not all numeric-12? Letters stay verbatim; never numeric coercion.
    expect(normaliseBarcode('01234567890A')).toBe('01234567890A')
  })

  it('rejects empty, non-text, overlong and non-printable input', () => {
    expect(validateBarcode('')).toEqual({ ok: false, error: 'BARCODE REQUIRED' })
    expect(validateBarcode('   \n\t ')).toEqual({ ok: false, error: 'BARCODE REQUIRED' })
    expect(validateBarcode(123456789012)).toEqual({ ok: false, error: 'BARCODE MUST BE TEXT' })
    expect(validateBarcode(null)).toEqual({ ok: false, error: 'BARCODE MUST BE TEXT' })
    const long = '9'.repeat(BARCODE_MAX_LENGTH + 1)
    expect(validateBarcode(long)).toEqual({
      ok: false,
      error: `BARCODE TOO LONG (MAX ${BARCODE_MAX_LENGTH} CHARACTERS)`,
    })
    expect(validateBarcode('9'.repeat(BARCODE_MAX_LENGTH)).ok).toBe(true)
    expect(validateBarcode('ABC\u00E9')).toEqual({
      ok: false,
      error: 'BARCODE MUST BE PRINTABLE ASCII',
    })
    expect(normaliseBarcode('ABC\u00E9')).toBeNull()
  })

  it('normalises the optional label: trimmed, uppercase, blank becomes null', () => {
    expect(validateBarcodeLabel('  each ')).toEqual({ ok: true, label: 'EACH' })
    expect(validateBarcodeLabel('outer   case')).toEqual({ ok: true, label: 'OUTER CASE' })
    expect(validateBarcodeLabel('')).toEqual({ ok: true, label: null })
    expect(validateBarcodeLabel(null)).toEqual({ ok: true, label: null })
    expect(validateBarcodeLabel(undefined)).toEqual({ ok: true, label: null })
    expect(validateBarcodeLabel(42)).toEqual({ ok: false, error: 'LABEL MUST BE TEXT' })
    expect(validateBarcodeLabel('X'.repeat(33)).ok).toBe(false)
    // Control characters are stripped; tabs/newlines become spaces; non-ASCII
    // / non-printable characters are rejected the same way barcodes are.
    expect(validateBarcodeLabel('EAC\u0000H')).toEqual({ ok: true, label: 'EACH' })
    expect(validateBarcodeLabel(' OUTER\nCASE\t')).toEqual({ ok: true, label: 'OUTER CASE' })
    expect(validateBarcodeLabel('CAF\u00E9')).toEqual({
      ok: false,
      error: 'LABEL MUST BE PRINTABLE ASCII',
    })
  })

  it('dedupes codes, keeping the first occurrence and first non-empty label', () => {
    expect(
      dedupeBarcodes([
        { code: '111', label: null },
        { code: '111', label: 'EACH' },
        { code: '222', label: 'CASE' },
        { code: '222', label: 'OTHER' },
      ]),
    ).toEqual([
      { code: '111', label: 'EACH' },
      { code: '222', label: 'CASE' },
    ])
  })

  it('parses payload arrays, normalising codes and rejecting bad entries', () => {
    expect(parseBarcodeInput(undefined)).toEqual({ ok: true, items: [] })
    expect(parseBarcodeInput(null)).toEqual({ ok: true, items: [] })
    expect(parseBarcodeInput('00123')).toEqual({ ok: false, error: 'BARCODES MUST BE A LIST' })
    expect(parseBarcodeInput([42])).toEqual({
      ok: false,
      error: 'BARCODE ENTRY MUST BE AN OBJECT WITH A CODE',
    })
    expect(parseBarcodeInput([{ code: '' }])).toEqual({
      ok: false,
      error: 'BARCODE REQUIRED',
    })
    expect(parseBarcodeInput([{ code: '00123', label: 'each' }, { code: '001230', label: 'case' }, { code: '036000291452' }])).toEqual({
      ok: true,
      items: [
        { code: '00123', label: 'EACH' },
        { code: '001230', label: 'CASE' },
        { code: '0036000291452', label: null },
      ],
    })
    // Duplicate codes collapse after normalisation (12-digit UPC and its 13-digit GTIN).
    expect(
      parseBarcodeInput([
        { code: '036000291452', label: 'each' },
        { code: '0036000291452', label: 'CASE' },
      ]),
    ).toEqual({
      ok: true,
      items: [{ code: '0036000291452', label: 'EACH' }],
    })
    expect(parseBarcodeInput(['00123'])).toEqual({
      ok: true,
      items: [{ code: '00123', label: null }],
    })
  })
})
