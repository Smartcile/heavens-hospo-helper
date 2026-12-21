// Customer email capture parser (#536). Pure and client-safe — no Node-only
// APIs, no dependencies. Handles a pasted email or an uploaded `.eml`:
// folded headers, RFC 2047 encoded words, multipart/alternative boundaries,
// quoted-printable / base64 transfer encodings, and HTML-only bodies (stripped
// to plain text). Nothing here renders HTML: the text is data.
//
// Automatic mailbox forwarding is out of scope (see #536 / #539).

export interface ParsedEmailMessage {
  subject: string | null
  fromName: string | null
  fromEmail: string | null
  /** Raw Date header when present. */
  dateHeader: string | null
  /** Message-ID header when present (audit only). */
  messageId: string | null
  /** Plain-text body, whitespace-normalised. */
  body: string
  /** Non-fatal notes (e.g. HTML stripped, truncated). */
  issues: string[]
}

export interface ParsedEmailResult {
  message: ParsedEmailMessage | null
  error: string | null
}

export const MAX_EMAIL_BODY_CHARS = 20_000

// ─── Byte/encoding helpers (browser + Node 20) ─────────────────────────────

function decodeUtf8(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes)
  } catch {
    let out = ''
    for (const byte of bytes) out += String.fromCharCode(byte)
    return out
  }
}

function latin1ToUtf8(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += String.fromCharCode(byte)
  return out
}

function base64ToBytes(input: string): Uint8Array | null {
  const cleaned = input.replace(/\s+/g, '').replace(/[^A-Za-z0-9+/=]/g, '')
  if (!cleaned) return null
  try {
    const padded = cleaned + '='.repeat((4 - (cleaned.length % 4)) % 4)
    if (typeof atob !== 'function') return null
    const binary = atob(padded)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i)
    return bytes
  } catch {
    return null
  }
}

function decodeBase64Text(input: string): string | null {
  const bytes = base64ToBytes(input)
  return bytes ? decodeUtf8(bytes) : null
}

function decodeQuotedPrintable(input: string): string {
  const withoutSoftBreaks = input.replace(/=\r?\n/g, '')
  const bytes: number[] = []
  const encoder = new TextEncoder()
  for (let i = 0; i < withoutSoftBreaks.length; i += 1) {
    const ch = withoutSoftBreaks[i]
    if (ch === '=' && /^[0-9A-Fa-f]{2}$/.test(withoutSoftBreaks.slice(i + 1, i + 3))) {
      bytes.push(parseInt(withoutSoftBreaks.slice(i + 1, i + 3), 16))
      i += 2
      continue
    }
    const code = withoutSoftBreaks.charCodeAt(i)
    if (code < 128) bytes.push(code)
    else for (const b of encoder.encode(ch)) bytes.push(b)
  }
  return decodeUtf8(new Uint8Array(bytes))
}

function decodeTransfer(body: string, encoding: string | null | undefined): string {
  const enc = (encoding ?? '').trim().toLowerCase()
  if (enc === 'base64') return decodeBase64Text(body) ?? body
  if (enc === 'quoted-printable') return decodeQuotedPrintable(body)
  return body
}

/** Decode RFC 2047 encoded words like `=?UTF-8?B?...?=` / `=?utf-8?Q?...?=`. */
export function decodeEncodedWords(value: string): string {
  return value.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (whole, charset: string, encoding: string, data: string) => {
    try {
      const utf8 = /^utf-?8$/i.test(charset) || /^us-ascii$/i.test(charset)
      if (encoding.toLowerCase() === 'b') {
        const bytes = base64ToBytes(data)
        if (!bytes) return whole
        return utf8 ? decodeUtf8(bytes) : latin1ToUtf8(bytes)
      }
      const qp = data.replace(/_/g, ' ')
      const bytes: number[] = []
      for (let i = 0; i < qp.length; i += 1) {
        if (qp[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(qp.slice(i + 1, i + 3))) {
          bytes.push(parseInt(qp.slice(i + 1, i + 3), 16))
          i += 2
        } else {
          bytes.push(qp.charCodeAt(i) & 0xff)
        }
      }
      return utf8 ? decodeUtf8(new Uint8Array(bytes)) : latin1ToUtf8(new Uint8Array(bytes))
    } catch {
      return whole
    }
  })
}

function decodeHtmlEntities(value: string): string {
  const named: Record<string, string> = {
    amp: '&',
    lt: '<',
    gt: '>',
    quot: '"',
    apos: "'",
    nbsp: ' ',
    ndash: '-',
    mdash: '-',
    rsquo: "'",
    lsquo: "'",
    rdquo: '"',
    ldquo: '"',
    hellip: '...',
  }
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&#(\d+);/g, (_, dec: string) => {
      const code = parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    })
    .replace(/&([a-z]+);/gi, (whole, name: string) => named[name.toLowerCase()] ?? whole)
}

/** Convert an HTML email body to readable plain text (never rendered). */
export function htmlToText(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|head|title)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|li|tr|h[1-6]|blockquote|section|article)>/gi, '\n')
      .replace(/<li\b[^>]*>/gi, '- ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ─── Header parsing ─────────────────────────────────────────────────────────

interface EmailPart {
  headers: Record<string, string>
  rawBody: string
}

function splitHeadBody(raw: string): { head: string; body: string } {
  const normalised = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const index = normalised.indexOf('\n\n')
  if (index < 0) return { head: '', body: normalised }
  return { head: normalised.slice(0, index), body: normalised.slice(index + 2) }
}

function parseHeaderBlock(head: string): Record<string, string> {
  const headers: Record<string, string> = {}
  let currentKey: string | null = null
  let currentValue = ''
  const flush = () => {
    if (!currentKey) return
    headers[currentKey] = currentValue.trim()
  }
  for (const line of head.split('\n')) {
    if (/^[ \t]/.test(line) && currentKey) {
      currentValue += ` ${line.trim()}`
      continue
    }
    flush()
    const colon = line.indexOf(':')
    if (colon <= 0) {
      currentKey = null
      currentValue = ''
      continue
    }
    currentKey = line.slice(0, colon).trim().toLowerCase()
    currentValue = line.slice(colon + 1).trim()
  }
  flush()
  return headers
}

function getBoundary(contentType: string | undefined): string | null {
  if (!contentType) return null
  const match = /boundary\s*=\s*(?:"([^"]+)"|([^;\s]+))/i.exec(contentType)
  return match ? (match[1] ?? match[2] ?? null) : null
}

function splitMultipart(body: string, boundary: string): EmailPart[] {
  const escaped = boundary.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const delimiter = new RegExp(`(?:^|\\n)--${escaped}(?:--)?[ \\t]*(?:\\n|$)`)
  const parts = body.split(delimiter)
  const out: EmailPart[] = []
  for (const part of parts.slice(1)) {
    const trimmed = part.replace(/^[ \t]*\n/, '')
    if (!trimmed.trim()) continue
    const { head, body: partBody } = splitHeadBody(trimmed)
    out.push({ headers: parseHeaderBlock(head), rawBody: partBody })
  }
  return out
}

function extractTextFromPart(part: EmailPart, depth: number): { text: string | null; kind: 'plain' | 'html' | null } {
  const contentType = (part.headers['content-type'] ?? 'text/plain').toLowerCase()
  const disposition = (part.headers['content-disposition'] ?? '').toLowerCase()
  if (disposition.startsWith('attachment')) return { text: null, kind: null }
  if (contentType.startsWith('multipart/') && depth < 3) {
    const boundary = getBoundary(part.headers['content-type'])
    if (!boundary) return { text: null, kind: null }
    const children = splitMultipart(part.rawBody, boundary)
    let htmlFallback: string | null = null
    for (const child of children) {
      const result = extractTextFromPart(child, depth + 1)
      if (result.kind === 'plain' && result.text?.trim()) return result
      if (result.kind === 'html' && result.text?.trim() && !htmlFallback) htmlFallback = result.text
    }
    return htmlFallback ? { text: htmlFallback, kind: 'html' } : { text: null, kind: null }
  }
  const decoded = decodeTransfer(part.rawBody, part.headers['content-transfer-encoding'])
  if (contentType.startsWith('text/html')) return { text: htmlToText(decoded), kind: 'html' }
  if (contentType.startsWith('text/plain') || contentType === '') return { text: decoded, kind: 'plain' }
  return { text: null, kind: null }
}

function parseAddress(value: string | undefined): { name: string | null; email: string | null } {
  if (!value) return { name: null, email: null }
  const decoded = decodeEncodedWords(value).trim()
  const angle = /^(.*)<([^<>]+)>/.exec(decoded)
  if (angle) {
    const name = angle[1].replace(/^["'\s]+|["'\s]+$/g, '').trim()
    const email = angle[2].trim().toLowerCase()
    return { name: name || null, email: email.includes('@') ? email : null }
  }
  const bare = /[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+/.exec(decoded)
  return { name: null, email: bare ? bare[0].toLowerCase() : null }
}

function normaliseBody(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Parse a raw `.eml` message or a pasted email. Never throws; returns a
 * readable error for empty input. A pasted email without headers is accepted
 * as a plain body (flagged in `issues`) so a review copy-paste still works.
 */
export function parseEmailMessage(raw: string): ParsedEmailResult {
  const input = String(raw ?? '').replace(/^\ufeff/, '')
  if (!input.trim()) return { message: null, error: 'PASTE AN EMAIL OR LOAD A .EML FILE FIRST' }

  const { head, body } = splitHeadBody(input)
  const headers = head.trim() ? parseHeaderBlock(head) : {}
  const issues: string[] = []

  if (!headers.from && !headers.subject && !headers['content-type']) {
    // Plain paste with no headers — treat the whole text as the review body.
    issues.push('NO EMAIL HEADERS FOUND - USING THE TEXT AS THE REVIEW BODY')
    const text = normaliseBody(input)
    if (!text) return { message: null, error: 'THE EMAIL BODY IS EMPTY' }
    const truncated = text.length > MAX_EMAIL_BODY_CHARS
    if (truncated) issues.push(`BODY TRUNCATED TO ${MAX_EMAIL_BODY_CHARS} CHARACTERS`)
    return {
      message: {
        subject: null,
        fromName: null,
        fromEmail: null,
        dateHeader: null,
        messageId: null,
        body: text.slice(0, MAX_EMAIL_BODY_CHARS),
        issues,
      },
      error: null,
    }
  }

  let extracted: { text: string | null; kind: 'plain' | 'html' | null } = { text: null, kind: null }
  const contentType = headers['content-type']
  const boundary = getBoundary(contentType)
  if (contentType && contentType.toLowerCase().startsWith('multipart/') && boundary) {
    const parts = splitMultipart(body, boundary)
    let htmlFallback: string | null = null
    for (const part of parts) {
      const result = extractTextFromPart(part, 0)
      if (result.kind === 'plain' && result.text?.trim()) {
        extracted = result
        break
      }
      if (result.kind === 'html' && result.text?.trim() && !htmlFallback) htmlFallback = result.text
    }
    if (!extracted.text && htmlFallback) {
      extracted = { text: htmlFallback, kind: 'html' }
      issues.push('HTML-ONLY EMAIL - TAGS STRIPPED TO PLAIN TEXT')
    }
  } else {
    const disposition = (headers['content-disposition'] ?? '').toLowerCase()
    const type = (contentType ?? '').toLowerCase()
    // A single-part attachment (or a non-text payload) is not a readable body.
    if (disposition.startsWith('attachment') || (type && !type.startsWith('text/'))) {
      extracted = { text: null, kind: null }
    } else {
      let text = decodeTransfer(body, headers['content-transfer-encoding'])
      if (type.startsWith('text/html')) {
        text = htmlToText(text)
        issues.push('HTML EMAIL - TAGS STRIPPED TO PLAIN TEXT')
      }
      extracted = { text, kind: 'plain' }
    }
  }

  const normalised = normaliseBody(extracted.text ?? '')
  if (!normalised) return { message: null, error: 'THE EMAIL BODY IS EMPTY' }
  const bodyText = normalised.length > MAX_EMAIL_BODY_CHARS ? normalised.slice(0, MAX_EMAIL_BODY_CHARS) : normalised
  if (normalised.length > MAX_EMAIL_BODY_CHARS) issues.push(`BODY TRUNCATED TO ${MAX_EMAIL_BODY_CHARS} CHARACTERS`)

  const from = parseAddress(headers.from)
  const subject = headers.subject ? decodeEncodedWords(headers.subject).trim() || null : null
  const dateHeader = headers.date ? decodeEncodedWords(headers.date).trim() || null : null
  const messageId = headers['message-id']?.trim() || null

  return {
    message: {
      subject,
      fromName: from.name,
      fromEmail: from.email,
      dateHeader,
      messageId,
      body: bodyText,
      issues,
    },
    error: null,
  }
}

export function parseEmailPaste(raw: string): ParsedEmailResult {
  return parseEmailMessage(raw)
}
