// Page-builder block model for the A5 voucher advert/remainder area (#538).
//
// Pure and Prisma-free: the builder, route validation and the PDF renderer all
// import this one file. Blocks are an ordered, single-column stack (up/down/
// duplicate/delete — no freeform coordinates), so the layout can never place
// copy across the detachable-stub cut line. External content stays data-only:
// URLs are printed as text (never fetched), images must be uploaded raster
// filenames under UPLOAD_PATH, and QR values are generated locally.

export type PrintBlockType = 'TEXT' | 'FIELD' | 'OFFER' | 'URL' | 'IMAGE' | 'QR'

export const PRINT_BLOCK_CATALOG: { type: PrintBlockType; label: string; description: string }[] = [
  { type: 'TEXT', label: 'TEXT', description: 'CUSTOM COPY WITH ALLOWLISTED {{TOKENS}}' },
  { type: 'FIELD', label: 'FIELD', description: 'ONE PICKED INTERNAL DATA KEY' },
  { type: 'OFFER', label: 'OFFER', description: 'TITLE, BODY, VALID UNTIL AND TERMS' },
  { type: 'URL', label: 'URL', description: 'HTTP/HTTPS LINK PRINTED AS TEXT — NEVER FETCHED' },
  { type: 'IMAGE', label: 'IMAGE', description: 'UPLOADED RASTER IMAGE — NO REMOTE FETCH' },
  { type: 'QR', label: 'QR', description: 'QR CODE FROM A VALIDATED URL OR TEXT' },
]

export const MAX_PRINT_BLOCKS = 20
export const MAX_BLOCK_TEXT = 1000
export const MAX_BLOCK_LABEL = 80
export const MAX_BLOCK_CAPTION = 120
export const MAX_OFFER_TITLE = 100
export const MAX_OFFER_BODY = 800
export const MAX_OFFER_VALID_UNTIL = 80
export const MAX_OFFER_TERMS = 500
export const MAX_URL_LENGTH = 500
export const MAX_QR_VALUE = 500

/** Internal HHH data keys the builder can merge into a block. */
export type PrintDataKey =
  | 'brand.name'
  | 'brand.phone'
  | 'brand.email'
  | 'brand.website'
  | 'venue.name'
  | 'venue.address'
  | 'card.number'
  | 'card.amount'
  | 'card.customer'
  | 'card.issueDate'
  | 'card.message'
  | 'celebration.occasion'
  | 'celebration.date'
  | 'celebration.recipient'
  | 'celebration.event'

export const PRINT_DATA_FIELDS: {
  key: PrintDataKey
  label: string
  group: 'VENUE' | 'GIFT CARD' | 'CELEBRATION'
}[] = [
  { key: 'brand.name', label: 'BRAND NAME', group: 'VENUE' },
  { key: 'brand.phone', label: 'BRAND PHONE', group: 'VENUE' },
  { key: 'brand.email', label: 'BRAND EMAIL', group: 'VENUE' },
  { key: 'brand.website', label: 'BRAND WEBSITE', group: 'VENUE' },
  { key: 'venue.name', label: 'VENUE NAME', group: 'VENUE' },
  { key: 'venue.address', label: 'VENUE ADDRESS', group: 'VENUE' },
  { key: 'card.number', label: 'VOUCHER NUMBER', group: 'GIFT CARD' },
  { key: 'card.amount', label: 'VOUCHER VALUE', group: 'GIFT CARD' },
  { key: 'card.customer', label: 'CUSTOMER NAME', group: 'GIFT CARD' },
  { key: 'card.issueDate', label: 'DATE OF ISSUE', group: 'GIFT CARD' },
  { key: 'card.message', label: 'CARD MESSAGE', group: 'GIFT CARD' },
  { key: 'celebration.occasion', label: 'CELEBRATION OCCASION', group: 'CELEBRATION' },
  { key: 'celebration.date', label: 'CELEBRATION DATE', group: 'CELEBRATION' },
  { key: 'celebration.recipient', label: 'CELEBRATION RECIPIENT', group: 'CELEBRATION' },
  { key: 'celebration.event', label: 'CELEBRATION EVENT', group: 'CELEBRATION' },
]

const DATA_KEY_SET = new Set<string>(PRINT_DATA_FIELDS.map((f) => f.key))

export type PrintTextStyle = 'HEADING' | 'BODY' | 'SMALL' | 'ACCENT'

export const PRINT_TEXT_STYLES: { value: PrintTextStyle; label: string }[] = [
  { value: 'HEADING', label: 'HEADING' },
  { value: 'BODY', label: 'BODY' },
  { value: 'ACCENT', label: 'ACCENT' },
  { value: 'SMALL', label: 'SMALL' },
]

const STYLE_SET = new Set<string>(PRINT_TEXT_STYLES.map((s) => s.value))

export interface PrintTextBlock {
  id: string
  type: 'TEXT'
  text: string
  style: PrintTextStyle
}

export interface PrintFieldBlock {
  id: string
  type: 'FIELD'
  key: PrintDataKey
  label: string
  style: PrintTextStyle
}

export interface PrintOfferBlock {
  id: string
  type: 'OFFER'
  title: string
  body: string
  validUntil: string
  terms: string
}

export interface PrintUrlBlock {
  id: string
  type: 'URL'
  label: string
  url: string
}

export interface PrintImageBlock {
  id: string
  type: 'IMAGE'
  file: string
  caption: string
}

export interface PrintQrBlock {
  id: string
  type: 'QR'
  value: string
  label: string
}

export type PrintBlock =
  | PrintTextBlock
  | PrintFieldBlock
  | PrintOfferBlock
  | PrintUrlBlock
  | PrintImageBlock
  | PrintQrBlock

/** A locally uploaded raster image ready for jsPDF embedding. */
export interface PrintImageAsset {
  dataUrl: string
  format: 'PNG' | 'JPEG'
  width: number
  height: number
}

export type PrintBlockValidation =
  | { ok: true; value: PrintBlock[] }
  | { ok: false; error: string }

let blockSeq = 0

export function newPrintBlockId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto
  if (c && typeof c.randomUUID === 'function') return `blk-${c.randomUUID()}`
  blockSeq += 1
  return `blk-${Date.now().toString(36)}-${blockSeq}`
}

/** A fresh block with sensible starter content for the builder. */
export function newPrintBlock(type: PrintBlockType): PrintBlock {
  const id = newPrintBlockId()
  switch (type) {
    case 'TEXT':
      return { id, type: 'TEXT', text: 'YOUR ADVERT HEADLINE', style: 'HEADING' }
    case 'FIELD':
      return { id, type: 'FIELD', key: 'card.number', label: 'VOUCHER NUMBER', style: 'BODY' }
    case 'OFFER':
      return { id, type: 'OFFER', title: 'SPECIAL OFFER', body: 'Add your offer details here.', validUntil: '', terms: '' }
    case 'URL':
      return { id, type: 'URL', label: 'VISIT US', url: 'https://example.com' }
    case 'IMAGE':
      return { id, type: 'IMAGE', file: '', caption: '' }
    case 'QR':
      return { id, type: 'QR', value: 'https://example.com', label: '' }
  }
}

/** Move one block up (-1) or down (+1); returns a new array. */
export function movePrintBlock(blocks: PrintBlock[], index: number, delta: number): PrintBlock[] {
  const target = index + delta
  if (index < 0 || index >= blocks.length || target < 0 || target >= blocks.length) return blocks
  const next = [...blocks]
  const [item] = next.splice(index, 1)
  next.splice(target, 0, item)
  return next
}

/** Duplicate one block directly after the original. */
export function duplicatePrintBlock(blocks: PrintBlock[], index: number): PrintBlock[] {
  if (index < 0 || index >= blocks.length) return blocks
  const copy = { ...blocks[index], id: newPrintBlockId() } as PrintBlock
  return [...blocks.slice(0, index + 1), copy, ...blocks.slice(index + 1)]
}

// ── Venue branding + data context ────────────────────────────────────────

export interface PrintVenueSource {
  name?: string | null
  address?: string | null
  brandName?: string | null
  brandPhone?: string | null
  brandEmail?: string | null
  brandWebsite?: string | null
  brandLogoFile?: string | null
}

export interface PrintBranding {
  name: string
  address: string
  phone: string
  email: string
  website: string
  logoFile: string | null
}

/** Resolve venue print branding, falling back to the venue name/address. */
export function resolvePrintBranding(venue: PrintVenueSource | null | undefined): PrintBranding {
  const v = venue ?? {}
  return {
    name: (v.brandName?.trim() || v.name?.trim() || ''),
    address: v.address?.trim() || '',
    phone: v.brandPhone?.trim() || '',
    email: v.brandEmail?.trim() || '',
    website: v.brandWebsite?.trim() || '',
    logoFile: normaliseImageFileRef(v.brandLogoFile),
  }
}

export interface PrintCardSource {
  number: string
  amount: number
  customerName?: string | null
  issueDate?: string | null
  message?: string | null
}

export interface PrintCelebrationSource {
  occasion?: string | null
  date?: string | null
  recipient?: string | null
  event?: string | null
}

export function buildPrintTokenData(input: {
  venue?: PrintVenueSource | null
  card?: PrintCardSource | null
  celebration?: PrintCelebrationSource | null
}): Record<PrintDataKey, string> {
  const branding = resolvePrintBranding(input.venue)
  const card = input.card
  const c = input.celebration ?? {}
  const amount = card && Number.isFinite(Number(card.amount)) ? Number(card.amount) : 0
  return {
    'brand.name': branding.name,
    'brand.phone': branding.phone,
    'brand.email': branding.email,
    'brand.website': branding.website,
    'venue.name': input.venue?.name?.trim() || '',
    'venue.address': branding.address,
    'card.number': card?.number?.trim() || '',
    'card.amount': card ? `$${amount.toFixed(2)}` : '',
    'card.customer': card?.customerName?.trim() || '',
    'card.issueDate': card?.issueDate?.trim() || '',
    'card.message': card?.message?.trim() || '',
    'celebration.occasion': c.occasion?.trim() || '',
    'celebration.date': c.date?.trim() || '',
    'celebration.recipient': c.recipient?.trim() || '',
    'celebration.event': c.event?.trim() || '',
  }
}

const TOKEN_RE = /\{\{\s*([^{}]*?)\s*\}\}/g

/** Replace allowlisted `{{key}}` tokens with the current values. Unknown tokens stay as-is. */
export function renderPrintTokens(text: string, data: Record<PrintDataKey, string>): string {
  return text.replace(TOKEN_RE, (match, rawKey: string) => {
    const key = rawKey.trim()
    return Object.prototype.hasOwnProperty.call(data, key)
      ? data[key as PrintDataKey]
      : match
  })
}

/** Extract every `{{token}}` key referenced in a string. */
export function extractPrintTokens(text: string): string[] {
  const keys: string[] = []
  for (const match of text.matchAll(TOKEN_RE)) {
    const key = match[1].trim()
    if (!keys.includes(key)) keys.push(key)
  }
  return keys
}

export function formatPrintField(key: PrintDataKey, data: Record<PrintDataKey, string>): string {
  return data[key] ?? ''
}

// ── Validation ────────────────────────────────────────────────────────────

function parseText(
  value: unknown,
  label: string,
  opts: { max: number; required?: boolean; allowNewlines?: boolean },
): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null) {
    if (opts.required) return { ok: false, error: `${label} IS REQUIRED` }
    return { ok: true, value: '' }
  }
  if (typeof value !== 'string') return { ok: false, error: `${label} MUST BE TEXT` }
  const clean = value.trim()
  if (opts.required && !clean) return { ok: false, error: `${label} IS REQUIRED` }
  if (clean.length > opts.max) {
    return { ok: false, error: `${label} MUST BE ${opts.max} CHARACTERS OR FEWER` }
  }
  if (opts.allowNewlines === false && /[\r\n\t]/.test(clean)) {
    return { ok: false, error: `${label} MUST BE A SINGLE LINE` }
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(clean)) {
    return { ok: false, error: `${label} CONTAINS INVALID CHARACTERS` }
  }
  return { ok: true, value: clean }
}

function parseStyle(
  value: unknown,
  label: string,
): { ok: true; value: PrintTextStyle } | { ok: false; error: string } {
  if (value === undefined || value === null || value === '') return { ok: true, value: 'BODY' }
  if (typeof value !== 'string' || !STYLE_SET.has(value)) {
    return { ok: false, error: `${label} MUST BE HEADING, BODY, ACCENT OR SMALL` }
  }
  return { ok: true, value: value as PrintTextStyle }
}

/** True only for an absolute http/https URL with no embedded credentials. */
export function validateHttpUrl(value: string): { ok: true; url: string } | { ok: false; error: string } {
  const clean = value.trim()
  if (!clean) return { ok: false, error: 'URL IS REQUIRED' }
  if (clean.length > MAX_URL_LENGTH) {
    return { ok: false, error: `URL MUST BE ${MAX_URL_LENGTH} CHARACTERS OR FEWER` }
  }
  if (/\s/.test(clean)) return { ok: false, error: 'URL MUST NOT CONTAIN SPACES' }
  let parsed: URL
  try {
    parsed = new URL(clean)
  } catch {
    return { ok: false, error: 'URL IS NOT VALID — USE HTTP:// OR HTTPS://' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, error: 'URL MUST START WITH HTTP:// OR HTTPS://' }
  }
  if (!parsed.hostname) return { ok: false, error: 'URL IS NOT VALID — USE HTTP:// OR HTTPS://' }
  return { ok: true, url: clean }
}

/** True when the QR payload is a validated http/https URL or plain printable text. */
export function validateQrValue(value: string): { ok: true; value: string } | { ok: false; error: string } {
  const clean = value.trim()
  if (!clean) return { ok: false, error: 'QR VALUE IS REQUIRED' }
  if (clean.length > MAX_QR_VALUE) {
    return { ok: false, error: `QR VALUE MUST BE ${MAX_QR_VALUE} CHARACTERS OR FEWER` }
  }
  if (/[\u0000-\u001f\u007f]/.test(clean)) {
    return { ok: false, error: 'QR VALUE CONTAINS INVALID CHARACTERS' }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) {
    const url = validateHttpUrl(clean)
    if (!url.ok) return { ok: false, error: 'QR URL MUST START WITH HTTP:// OR HTTPS://' }
    return { ok: true, value: url.url }
  }
  return { ok: true, value: clean }
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp)$/i
const IMAGE_NAME_RE = /^[A-Za-z0-9._-]+$/

/**
 * Normalise an uploaded raster reference to a bare filename. Accepts either a
 * stored filename or `/api/upload/<filename>`; rejects remote URLs, SVG,
 * path separators and traversal.
 */
export function normaliseImageFileRef(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let ref = value.trim()
  if (!ref) return null
  if (ref.length > 300) return null
  const uploadPrefix = '/api/upload/'
  if (ref.startsWith(uploadPrefix)) ref = ref.slice(uploadPrefix.length)
  if (ref.includes('/') || ref.includes('\\') || ref.includes('..')) return null
  if (!IMAGE_NAME_RE.test(ref)) return null
  if (!IMAGE_EXT_RE.test(ref)) return null
  return ref
}

function parseBlock(raw: unknown, index: number): { ok: true; block: PrintBlock } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: `BLOCK ${index + 1} IS NOT AN OBJECT` }
  }
  const b = raw as Record<string, unknown>
  const type = b.type
  if (
    type !== 'TEXT' &&
    type !== 'FIELD' &&
    type !== 'OFFER' &&
    type !== 'URL' &&
    type !== 'IMAGE' &&
    type !== 'QR'
  ) {
    return { ok: false, error: `UNKNOWN BLOCK TYPE "${String(type ?? '')}"` }
  }
  const idRaw = typeof b.id === 'string' ? b.id.trim() : ''
  const id = idRaw && idRaw.length <= 80 ? idRaw : newPrintBlockId()
  const prefix = `BLOCK ${index + 1} (${type})`

  if (type === 'TEXT') {
    const text = parseText(b.text, `${prefix} TEXT`, { max: MAX_BLOCK_TEXT, required: true })
    if (!text.ok) return text
    for (const token of extractPrintTokens(text.value)) {
      if (!DATA_KEY_SET.has(token)) {
        return { ok: false, error: `UNKNOWN TOKEN "{{${token}}}"` }
      }
    }
    const style = parseStyle(b.style, `${prefix} STYLE`)
    if (!style.ok) return style
    return { ok: true, block: { id, type, text: text.value, style: style.value } }
  }

  if (type === 'FIELD') {
    const key = typeof b.key === 'string' ? b.key.trim() : ''
    if (!DATA_KEY_SET.has(key)) {
      return { ok: false, error: `UNKNOWN FIELD KEY "${String(b.key ?? '')}"` }
    }
    const label = parseText(b.label, `${prefix} LABEL`, { max: MAX_BLOCK_LABEL })
    if (!label.ok) return label
    const style = parseStyle(b.style, `${prefix} STYLE`)
    if (!style.ok) return style
    return { ok: true, block: { id, type, key: key as PrintDataKey, label: label.value, style: style.value } }
  }

  if (type === 'OFFER') {
    const title = parseText(b.title, `${prefix} TITLE`, { max: MAX_OFFER_TITLE, required: true })
    if (!title.ok) return title
    const body = parseText(b.body, `${prefix} BODY`, { max: MAX_OFFER_BODY })
    if (!body.ok) return body
    const validUntil = parseText(b.validUntil, `${prefix} VALID UNTIL`, {
      max: MAX_OFFER_VALID_UNTIL,
      allowNewlines: false,
    })
    if (!validUntil.ok) return validUntil
    const terms = parseText(b.terms, `${prefix} TERMS`, { max: MAX_OFFER_TERMS })
    if (!terms.ok) return terms
    return {
      ok: true,
      block: { id, type, title: title.value, body: body.value, validUntil: validUntil.value, terms: terms.value },
    }
  }

  if (type === 'URL') {
    if (typeof b.url !== 'string') return { ok: false, error: `${prefix} URL IS REQUIRED` }
    const url = validateHttpUrl(b.url)
    if (!url.ok) return { ok: false, error: `${prefix} ${url.error}` }
    const label = parseText(b.label, `${prefix} LABEL`, { max: MAX_BLOCK_LABEL, allowNewlines: false })
    if (!label.ok) return label
    return { ok: true, block: { id, type, label: label.value, url: url.url } }
  }

  if (type === 'IMAGE') {
    const file = normaliseImageFileRef(b.file)
    if (!file) {
      return {
        ok: false,
        error: `${prefix} REQUIRES AN UPLOADED PNG/JPEG/WEBP IMAGE FILE`,
      }
    }
    const caption = parseText(b.caption, `${prefix} CAPTION`, { max: MAX_BLOCK_CAPTION })
    if (!caption.ok) return caption
    return { ok: true, block: { id, type, file, caption: caption.value } }
  }

  // QR
  if (typeof b.value !== 'string') return { ok: false, error: `${prefix} VALUE IS REQUIRED` }
  const qrValue = validateQrValue(b.value)
  if (!qrValue.ok) return { ok: false, error: `${prefix} ${qrValue.error}` }
  const label = parseText(b.label, `${prefix} LABEL`, { max: MAX_BLOCK_LABEL })
  if (!label.ok) return label
  return { ok: true, block: { id, type, value: qrValue.value, label: label.value } }
}

/** Strictly validate and normalise a block stack. Unknown types/keys return ok:false. */
export function normalisePrintBlocks(input: unknown): PrintBlockValidation {
  if (input === undefined || input === null) return { ok: true, value: [] }
  if (!Array.isArray(input)) return { ok: false, error: 'BLOCKS MUST BE AN ARRAY' }
  if (input.length > MAX_PRINT_BLOCKS) {
    return { ok: false, error: `AT MOST ${MAX_PRINT_BLOCKS} BLOCKS ARE ALLOWED` }
  }
  const blocks: PrintBlock[] = []
  for (let i = 0; i < input.length; i++) {
    const parsed = parseBlock(input[i], i)
    if (!parsed.ok) return parsed
    blocks.push(parsed.block)
  }
  return { ok: true, value: blocks }
}
