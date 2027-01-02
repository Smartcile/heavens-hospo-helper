// Shared validation for PDF uploads posted as base64 JSON (supplier invoice
// import, template learn-prompt, template test). No Prisma imports.

export const MAX_PDF_UPLOAD_BYTES = 25 * 1024 * 1024

export type DecodedPdfUpload =
  | { ok: true; buffer: Buffer }
  | { ok: false; status: number; error: string; detail?: string }

export function decodePdfBase64(fileBase64: string): DecodedPdfUpload {
  const base64 = String(fileBase64 ?? '').replace(/^data:[^;]*;base64,/, '')
  const buffer = Buffer.from(base64, 'base64')
  if (buffer.length === 0) return { ok: false, status: 400, error: 'Empty file' }
  if (buffer.length > MAX_PDF_UPLOAD_BYTES) {
    return { ok: false, status: 413, error: 'FILE IS TOO LARGE (MAX 25MB)' }
  }
  const head = buffer.subarray(0, 1024).toString('latin1')
  if (!head.includes('%PDF-')) {
    return { ok: false, status: 422, error: 'COULD NOT READ THE PDF', detail: 'NOT A PDF FILE' }
  }
  return { ok: true, buffer }
}

export function pdfExtractionDetail(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  const text = String(error ?? '').trim()
  return text || 'UNKNOWN ERROR'
}
