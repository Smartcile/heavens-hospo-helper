import { describe, expect, it } from 'vitest'
import {
  MAX_PDF_UPLOAD_BYTES,
  decodePdfBase64,
  pdfExtractionDetail,
} from './pdf-upload'

describe('decodePdfBase64', () => {
  it('decodes a base64 PDF (with or without a data URL prefix)', () => {
    const pdf = Buffer.from('%PDF-1.4\nhello')
    const plain = decodePdfBase64(pdf.toString('base64'))
    expect(plain.ok).toBe(true)
    if (plain.ok) expect(plain.buffer.equals(pdf)).toBe(true)

    const dataUrl = decodePdfBase64(`data:application/pdf;base64,${pdf.toString('base64')}`)
    expect(dataUrl.ok).toBe(true)
  })

  it('rejects an empty upload with 400', () => {
    const result = decodePdfBase64('')
    expect(result).toMatchObject({ ok: false, status: 400, error: 'Empty file' })
  })

  it('rejects a non-PDF upload with 422 and a detail', () => {
    const result = decodePdfBase64(Buffer.from('just some text').toString('base64'))
    expect(result).toMatchObject({
      ok: false,
      status: 422,
      error: 'COULD NOT READ THE PDF',
      detail: 'NOT A PDF FILE',
    })
  })

  it('rejects an upload over the 25 MB cap with 413', () => {
    const big = Buffer.alloc(MAX_PDF_UPLOAD_BYTES + 1)
    big.write('%PDF-', 0, 'latin1')
    const result = decodePdfBase64(big.toString('base64'))
    expect(result).toMatchObject({
      ok: false,
      status: 413,
      error: 'FILE IS TOO LARGE (MAX 25MB)',
    })
  })
})

describe('pdfExtractionDetail', () => {
  it('returns the error message or a string fallback', () => {
    expect(pdfExtractionDetail(new Error('boom'))).toBe('boom')
    expect(pdfExtractionDetail('plain failure')).toBe('plain failure')
    expect(pdfExtractionDetail(null)).toBe('UNKNOWN ERROR')
  })
})
