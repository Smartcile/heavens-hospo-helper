// Shared feedback connector adapter contract + pure parsing helpers (#539).
// Plain HTTP/HTML/JSON parsing only - no Prisma, no DOM, no new dependencies.
//
// Every parser returns a classified result:
//  - OK      — the expected page/JSON shape was recognised (reviews may be 0)
//  - BLOCKED — a bot/challenge/consent page was returned
//  - LAYOUT  — the page did not look like the expected source layout
// A layout change or block must surface as an error, never as a silent "0
// reviews" success.

import {
  FEEDBACK_MAX_BODY,
  buildFeedbackImportIdempotencyKey,
  cleanFeedbackLine,
  cleanFeedbackText,
  normaliseFeedbackSourceUrl,
  parseFeedbackDay,
  parseFeedbackRating,
  parseFeedbackSubscores,
} from '@/lib/feedback'
import type { FeedbackConnectorSource } from '@/lib/feedback-connectors'

export type FeedbackAdapterErrorCode =
  | 'HTTP'
  | 'TIMEOUT'
  | 'BLOCKED'
  | 'LAYOUT'
  | 'PARSE'
  | 'NETWORK'
  | 'TOO_LARGE'
  | 'REDIRECT'
  | 'CONFIG'
  | 'AUTH'
  | 'API'
  | 'BUDGET'

export const FEEDBACK_LAYOUT_WARNING =
  'SOURCE PAGE LAYOUT NOT RECOGNISED - 0 REVIEWS PARSED - USE CSV IMPORT OR CHECK THE PAGE'

export const FEEDBACK_BLOCKED_WARNING =
  'SOURCE RETURNED A BOT, CAPTCHA OR CONSENT PAGE - USE CSV IMPORT OR RETRY LATER'

export interface NormalisedReview {
  externalId: string | null
  authorLabel: string | null
  rating: number | null
  ratingScale: number | null
  subscores: Record<string, number> | null
  /** Venue-local received day, YYYY-MM-DD. Never invented. */
  receivedDay: string
  serviceDate: string | null
  body: string
  sourceUrl: string | null
  /** Deterministic venue-scoped key (same helper as CSV import). */
  idempotencyKey: string
  /** Capped, sanitised raw source fields for audit (never the full page). */
  raw: Record<string, string> | null
}

export type FeedbackParseStatus = 'OK' | 'BLOCKED' | 'LAYOUT'

export interface FeedbackParseResult {
  status: FeedbackParseStatus
  reviews: NormalisedReview[]
  warnings: string[]
  error?: string
}

export interface FeedbackParseInput {
  text: string
  contentType: string | null
  pageUrl: string
}

export interface FeedbackAdapter {
  source: FeedbackConnectorSource
  label: string
  parse(input: FeedbackParseInput): FeedbackParseResult
}

// ─── HTML / JSON helpers ─────────────────────────────────────────────────────

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '-',
  mdash: '-',
  hellip: '...',
  lsquo: "'",
  rsquo: "'",
  ldquo: '"',
  rdquo: '"',
  copy: '(c)',
  reg: '(R)',
  trade: '(TM)',
}

export function decodeHtmlEntities(input: string): string {
  if (!input) return ''
  return input
    .replace(/&#x([0-9a-f]+);/gi, (whole, hex: string) => {
      const code = parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    })
    .replace(/&#(\d+);/g, (whole, dec: string) => {
      const code = parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
    })
    .replace(/&([a-z]+);/gi, (whole, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? whole)
}

/** Strip tags, decode entities and collapse whitespace. Never renders HTML. */
export function htmlToText(html: string): string {
  if (!html) return ''
  return decodeHtmlEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

export function attrValue(attrs: string, name: string): string | null {
  if (!attrs) return null
  const doubleQuoted = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, 'i').exec(attrs)
  if (doubleQuoted) return decodeHtmlEntities(doubleQuoted[1])
  const singleQuoted = new RegExp(`\\b${name}\\s*=\\s*'([^']*)'`, 'i').exec(attrs)
  if (singleQuoted) return decodeHtmlEntities(singleQuoted[1])
  const bare = new RegExp(`\\b${name}\\s*=\\s*([^\\s>]+)`, 'i').exec(attrs)
  return bare ? decodeHtmlEntities(bare[1]) : null
}

/** Extract a single attribute value from the first matching tag in a block. */
export function findAttrInHtml(html: string, tagName: string, attr: string): string | null {
  const re = new RegExp(`<${tagName}\\b([^>]*)>`, 'i')
  const match = re.exec(html)
  return match ? attrValue(match[1] ?? '', attr) : null
}

/** Extract inner text of elements matching a class containing `className`. */
export function textByClass(html: string, className: string, max = 20_000): string {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(
    `<([a-z0-9]+)\\b[^>]*class\\s*=\\s*["'][^"']*\\b${escaped}\\b[^"']*["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i',
  )
  const match = re.exec(html)
  return match ? htmlToText(match[2] ?? '').slice(0, max) : ''
}

export function textByAnyClass(html: string, classes: readonly string[], max = 20_000): string {
  for (const className of classes) {
    const text = textByClass(html, className, max)
    if (text) return text
  }
  return ''
}

export function textByItemprop(html: string, itemprop: string, max = 20_000): string {
  const escaped = itemprop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Handles both content="..." meta/link forms and inner text.
  const metaRe = new RegExp(
    `<[a-z0-9]+\\b[^>]*itemprop\\s*=\\s*["']${escaped}["'][^>]*content\\s*=\\s*["']([^"']*)["'][^>]*>`,
    'i',
  )
  const meta = metaRe.exec(html)
  if (meta) return decodeHtmlEntities(meta[1] ?? '').trim().slice(0, max)
  const contentBefore = new RegExp(
    `<[a-z0-9]+\\b[^>]*content\\s*=\\s*["']([^"']*)["'][^>]*itemprop\\s*=\\s*["']${escaped}["'][^>]*>`,
    'i',
  )
  const metaAlt = contentBefore.exec(html)
  if (metaAlt) return decodeHtmlEntities(metaAlt[1] ?? '').trim().slice(0, max)
  const re = new RegExp(
    `<([a-z0-9]+)\\b[^>]*itemprop\\s*=\\s*["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i',
  )
  const match = re.exec(html)
  return match ? htmlToText(match[2] ?? '').slice(0, max) : ''
}

/** Split HTML into schema.org review blocks (itemprop="review"). */
export function microdataReviewBlocks(html: string): string[] {
  if (!html) return []
  const re = /<[a-z0-9]+\b[^>]*itemprop\s*=\s*["']review["'][^>]*>/gi
  const starts: number[] = []
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    starts.push(match.index)
    if (starts.length >= 200) break
  }
  return starts.map((start, index) => html.slice(start, starts[index + 1] ?? html.length))
}

/** Attributes of the first opening tag in a block. */
export function firstTagAttrs(block: string): string {
  const match = /<[a-z0-9]+\b([^>]*)>/i.exec(block)
  return match ? match[1] ?? '' : ''
}

/** Parse every application/ld+json (and id="__NEXT_DATA__") script block. */
export function extractJsonScripts(html: string): unknown[] {
  const out: unknown[] = []
  if (!html) return out
  const re =
    /<script\b([^>]*)>([\s\S]*?)<\/script>/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(html))) {
    const attrs = match[1] ?? ''
    const type = (attrValue(attrs, 'type') ?? '').toLowerCase()
    const id = attrValue(attrs, 'id') ?? ''
    if (type !== 'application/ld+json' && type !== 'application/json' && id !== '__NEXT_DATA__') continue
    const raw = (match[2] ?? '').trim()
    if (!raw) continue
    try {
      out.push(JSON.parse(raw))
    } catch {
      // Malformed embedded JSON is ignored; the parser reports LAYOUT.
    }
  }
  return out
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function typeIncludesReview(value: unknown): boolean {
  if (typeof value === 'string') return value.toLowerCase().includes('review')
  if (Array.isArray(value)) return value.some((entry) => typeIncludesReview(entry))
  return false
}

/**
 * Recursively collect Review objects from JSON-LD / embedded JSON. Also
 * reports `sawContainer` only for an explicit empty `review` / `reviews` array
 * so a genuinely empty collection can be distinguished from a layout change;
 * non-empty containers only contribute review-like items (or @type Review).
 */
export function collectJsonReviews(
  payload: unknown,
  options: { max?: number } = {},
): { reviews: Record<string, unknown>[]; sawContainer: boolean } {
  const max = options.max ?? 200
  const reviews: Record<string, unknown>[] = []
  let sawContainer = false
  const visit = (node: unknown, depth: number) => {
    if (depth > 8 || reviews.length >= max) return
    if (Array.isArray(node)) {
      for (const entry of node) visit(entry, depth + 1)
      return
    }
    if (!isRecord(node)) return
    if (typeIncludesReview(node['@type']) && !Array.isArray(node.review) && !Array.isArray(node.reviews)) {
      reviews.push(node)
      return
    }
    for (const key of ['review', 'reviews']) {
      const container = node[key]
      if (!Array.isArray(container)) continue
      if (container.length === 0) {
        // Explicit empty container under a review key (not a generic empty array).
        sawContainer = true
        continue
      }
      for (const entry of container) {
        if (reviews.length >= max) break
        if (!isRecord(entry)) continue
        if (typeIncludesReview(entry['@type']) || looksLikeReviewItem(entry)) reviews.push(entry)
      }
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === 'review' || key === 'reviews') continue
      if (value && typeof value === 'object') visit(value, depth + 1)
    }
  }
  visit(payload, 0)
  return { reviews, sawContainer }
}

/** Only explicit review-like keys count as list containers. */
const REVIEW_LIST_KEYS = new Set([
  'reviews',
  'reviewlist',
  'review_list',
  'ratings',
  'comments',
  'feedback',
])

/** Any one of these keys on an item marks it as review-like (not e.g. a photo/tag). */
const REVIEW_ITEM_SIGNAL_KEYS = new Set([
  'body',
  'text',
  'reviewbody',
  'reviewtext',
  'content',
  'review',
  'comment',
  'commenttext',
  'message',
  'description',
  'quote',
  'excerpt',
  'rating',
  'ratingvalue',
  'reviewrating',
  'score',
  'stars',
  'overall',
  'overallrating',
  'ratings',
  'date',
  'datepublished',
  'publishedat',
  'createdat',
  'reviewdate',
  'author',
  'authorname',
  'reviewer',
  'reviewername',
  'user',
  'username',
  'customer',
])

function looksLikeReviewItem(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false
  return Object.keys(value).some((key) => REVIEW_ITEM_SIGNAL_KEYS.has(key.toLowerCase()))
}

function reviewRecordsOrNull(
  arr: unknown[],
  requireSignal: boolean,
): Record<string, unknown>[] | null {
  const records = arr.filter(isRecord)
  if (records.length === 0) return null
  if (requireSignal && !records.some(looksLikeReviewItem)) return null
  return records
}

/**
 * Find a review list in a generic JSON payload (DishCult endpoint). Only
 * explicit review-like keys (`reviews`, `reviewList`, `ratings`, `comments`,
 * `feedback`) count as containers; generic payloads like `{ data: { items: [] } }`,
 * `{ errors: [...] }` or arbitrary photo/tag arrays are NOT reviews and return
 * `found: false` so the adapter reports LAYOUT instead of a false 0 reviews.
 * An empty array under a review-like key is an explicit empty list; a
 * non-empty list must contain at least one review-like item.
 */
export function findJsonReviewList(
  payload: unknown,
  options: { max?: number } = {},
): { found: boolean; items: Record<string, unknown>[] } {
  const max = options.max ?? 200
  const visit = (node: unknown, depth: number): { found: boolean; items: Record<string, unknown>[] } | null => {
    if (depth > 5) return null
    if (Array.isArray(node)) {
      // A bare root array is only a review list when non-empty and review-like.
      const records = reviewRecordsOrNull(node, true)
      return records ? { found: true, items: records.slice(0, max) } : null
    }
    if (!isRecord(node)) return null
    for (const [key, value] of Object.entries(node)) {
      if (!REVIEW_LIST_KEYS.has(key.toLowerCase())) continue
      if (Array.isArray(value)) {
        if (value.length === 0) return { found: true, items: [] }
        const records = reviewRecordsOrNull(value, true)
        if (records) return { found: true, items: records.slice(0, max) }
        continue
      }
      if (isRecord(value)) {
        const nested = visit(value, depth + 1)
        if (nested) return nested
      }
    }
    // Walk object wrappers (data/restaurant/payload/...) but never arbitrary arrays.
    for (const value of Object.values(node)) {
      if (isRecord(value)) {
        const nested = visit(value, depth + 1)
        if (nested) return nested
      }
    }
    return null
  }
  return visit(payload, 0) ?? { found: false, items: [] }
}

// ─── Field extraction ───────────────────────────────────────────────────────

function readPath(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split('.')
  let current: unknown = obj
  for (const part of parts) {
    if (!isRecord(current)) return undefined
    // Case-insensitive key fallback helps tolerate JSON shape variants.
    const exact = current[part]
    if (exact !== undefined) {
      current = exact
      continue
    }
    const key = Object.keys(current).find((candidate) => candidate.toLowerCase() === part.toLowerCase())
    if (!key) return undefined
    current = current[key]
  }
  return current
}

export function pickNested(obj: Record<string, unknown>, paths: readonly string[]): unknown {
  for (const path of paths) {
    const value = readPath(obj, path)
    if (value === undefined || value === null) continue
    if (typeof value === 'string' && !value.trim()) continue
    if (typeof value === 'number' && !Number.isFinite(value)) continue
    return value
  }
  return undefined
}

function extractAuthor(raw: Record<string, unknown>): string | null {
  const candidates = [
    'author',
    'author.name',
    'author.displayName',
    'authorName',
    'reviewer',
    'reviewer.name',
    'reviewerName',
    'user',
    'user.name',
    'username',
    'customer',
    'customer.name',
    'guest',
    'guest.name',
    'memberName',
    'displayName',
    'fullName',
    'name',
  ]
  for (const path of candidates) {
    const value = readPath(raw, path)
    if (typeof value === 'string' && value.trim()) return cleanFeedbackLine(value, 200) || null
    if (typeof value === 'number' && Number.isFinite(value)) return cleanFeedbackLine(value, 200) || null
    if (isRecord(value)) {
      const nested = pickNested(value, ['name', 'displayName', 'authorName', 'username', 'fullName', 'title'])
      if (typeof nested === 'string' && nested.trim()) return cleanFeedbackLine(nested, 200) || null
    }
  }
  return null
}

function normaliseEpochDate(value: unknown): unknown {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value > 1e8 ? value * 1000 : null
    if (ms != null) {
      const d = new Date(ms)
      if (!Number.isNaN(d.getTime())) return d
    }
  }
  if (typeof value === 'string' && /^\d{10,13}$/.test(value.trim())) {
    const n = Number(value.trim())
    const ms = n > 1e12 ? n : n * 1000
    const d = new Date(ms)
    if (!Number.isNaN(d.getTime())) return d
  }
  return value
}

/** Strip UI date labels like "Reviewed on 12 December 2026" before parsing. */
export function stripDateLabel(value: string): string {
  return value
    .replace(/^\s*(?:reviewed|written|posted|visited|date of experience|review date)\s*(?:on)?\s*:?\s*/i, '')
    .replace(/\s+[·|]\s+.*$/, '')
    .trim()
}

function extractDateRaw(raw: Record<string, unknown>, service = false): unknown {
  const paths = service
    ? ['serviceDate', 'visitDate', 'dateOfExperience', 'visitedAt', 'visit_date']
    : [
        'datePublished',
        'receivedAt',
        'reviewDate',
        'review_date',
        'createdAt',
        'created_at',
        'publishedAt',
        'published_at',
        'published',
        'date',
        'timestamp',
        'created',
        'time',
      ]
  return normaliseEpochDate(pickNested(raw, paths))
}

function extractRating(raw: Record<string, unknown>): { raw: unknown; scale: number | null } {
  let ratingRaw = pickNested(raw, [
    'rating',
    'ratingValue',
    'overallRating',
    'overall_rating',
    'overall',
    'score',
    'stars',
    'ratingScore',
    'reviewRating.ratingValue',
    'rating.ratingValue',
    'ratings.overall',
    'ratings.overallRating',
    'ratings.rating',
  ])
  let scaleRaw = pickNested(raw, [
    'ratingScale',
    'rating_scale',
    'scale',
    'bestRating',
    'maxRating',
    'outOf',
    'reviewRating.bestRating',
    'rating.bestRating',
    'ratings.scale',
    'ratings.max',
    'ratings.bestRating',
  ])
  if (isRecord(ratingRaw)) {
    const value =
      ratingRaw.ratingValue ?? ratingRaw.value ?? ratingRaw.rating ?? ratingRaw.score ?? ratingRaw.overall
    const scale = ratingRaw.bestRating ?? ratingRaw.maxRating ?? ratingRaw.scale ?? scaleRaw
    if (scale !== undefined) scaleRaw = scale
    ratingRaw = value
  }
  if (isRecord(scaleRaw)) {
    scaleRaw = scaleRaw.value ?? scaleRaw.max ?? scaleRaw.ratingValue
  }
  const scaleNum = Number(scaleRaw)
  const scale =
    scaleRaw != null && Number.isFinite(scaleNum) && scaleNum > 0 && scaleNum <= 100
      ? Math.round(scaleNum)
      : null
  return { raw: ratingRaw, scale }
}

function extractSubscores(raw: Record<string, unknown>): Record<string, number> | null {
  const container = pickNested(raw, [
    'subscores',
    'subScores',
    'subRatings',
    'categoryRatings',
    'ratings',
    'scores',
    'categories',
  ])
  if (!isRecord(container)) return null
  const skip = new Set([
    'overall',
    'overallrating',
    'overall_rating',
    'rating',
    'ratingvalue',
    'score',
    'scale',
    'bestrating',
    'maxrating',
    'outof',
    'max',
    'average',
    'count',
  ])
  const filtered: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(container)) {
    if (skip.has(key.toLowerCase())) continue
    filtered[key] = value
  }
  return parseFeedbackSubscores(filtered)
}

function extractBody(raw: Record<string, unknown>): { body: unknown; title: unknown } {
  const body = pickNested(raw, [
    'body',
    'reviewBody',
    'reviewText',
    'text',
    'content',
    'review',
    'comment',
    'commentText',
    'message',
    'description',
    'quote',
    'excerpt',
  ])
  const title = pickNested(raw, ['title', 'reviewTitle', 'headline', 'subject'])
  return { body, title }
}

function resolveSourceUrl(value: unknown, pageUrl: string): unknown {
  if (typeof value !== 'string' || !value.trim()) return value
  const raw = value.trim()
  if (/^https?:\/\//i.test(raw) || raw.startsWith('//')) {
    return raw.startsWith('//') ? `https:${raw}` : raw
  }
  try {
    return new URL(raw, pageUrl).toString()
  } catch {
    return raw
  }
}

function extractExternalId(raw: Record<string, unknown>): unknown {
  return pickNested(raw, ['externalId', 'reviewId', 'review_id', 'id', '_id', 'uuid', 'data-review-id', 'reviewid'])
}

function extractSourceUrl(raw: Record<string, unknown>, pageUrl: string): unknown {
  return resolveSourceUrl(
    pickNested(raw, ['sourceUrl', 'url', 'permalink', 'link', 'reviewUrl', 'canonicalUrl']),
    pageUrl,
  )
}

function sanitiseReviewRaw(raw: Record<string, unknown> | null | undefined): Record<string, string> | null {
  if (!raw) return null
  const out: Record<string, string> = {}
  let count = 0
  for (const [rawKey, rawValue] of Object.entries(raw)) {
    if (count >= 20) break
    if (typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean') continue
    const key = rawKey.replace(/\s+/g, ' ').trim().slice(0, 60)
    if (!key) continue
    const value = String(rawValue).replace(/\s+/g, ' ').trim().slice(0, 500)
    if (!value) continue
    out[key] = value
    count += 1
  }
  return count > 0 ? out : null
}

// ─── Review builder ─────────────────────────────────────────────────────────

export interface BuildReviewInput {
  source: FeedbackConnectorSource
  externalId?: unknown
  authorLabel?: unknown
  rating?: unknown
  ratingScale?: number | null
  subscores?: unknown
  date?: unknown
  serviceDate?: unknown
  body?: unknown
  title?: unknown
  sourceUrl?: unknown
  pageUrl?: string
  raw?: Record<string, unknown> | null
}

export interface BuildReviewResult {
  review: NormalisedReview | null
  warnings: string[]
}

/** Clean, validate and key one extracted review. Missing date or both text and rating skips it. */
export function buildReview(input: BuildReviewInput): BuildReviewResult {
  const warnings: string[] = []
  const externalId = cleanFeedbackLine(input.externalId, 200) || null
  const authorLabel = cleanFeedbackLine(input.authorLabel, 200) || null

  let bodyText = cleanFeedbackText(input.body, FEEDBACK_MAX_BODY * 2)
  const title = cleanFeedbackText(input.title, 400)
  if (title && !bodyText.toLowerCase().includes(title.toLowerCase())) {
    bodyText = bodyText ? `${title}\n${bodyText}` : title
  }

  const defaultScale = input.ratingScale != null && Number.isFinite(input.ratingScale) ? input.ratingScale : 5
  const parsedRating = parseFeedbackRating(input.rating, defaultScale)
  if (parsedRating.warning) warnings.push(parsedRating.warning)
  const rating = parsedRating.rating
  const ratingScale = parsedRating.scale ?? defaultScale

  if (!bodyText && rating == null) {
    return { review: null, warnings: [...warnings, 'NO REVIEW TEXT OR RATING - SKIPPED'] }
  }
  if (bodyText.length > FEEDBACK_MAX_BODY) {
    bodyText = bodyText.slice(0, FEEDBACK_MAX_BODY)
    warnings.push(`REVIEW TEXT TRUNCATED TO ${FEEDBACK_MAX_BODY} CHARACTERS`)
  }

  const dateRaw = normaliseEpochDate(input.date)
  if (dateRaw == null || String(dateRaw).trim() === '') {
    return { review: null, warnings: ['REVIEW DATE IS MISSING - SKIPPED (NO DATE INVENTED)'] }
  }
  const dateValue = typeof dateRaw === 'string' ? stripDateLabel(dateRaw) : dateRaw
  const receivedDay = parseFeedbackDay(dateValue)
  if (!receivedDay) {
    return {
      review: null,
      warnings: [`REVIEW DATE "${String(dateRaw).slice(0, 40)}" IS NOT RECOGNISED - SKIPPED`],
    }
  }

  let serviceDay: string | null = null
  if (input.serviceDate != null && String(input.serviceDate).trim() !== '') {
    const serviceRaw = normaliseEpochDate(input.serviceDate)
    const serviceValue = typeof serviceRaw === 'string' ? stripDateLabel(serviceRaw) : serviceRaw
    const serviceParsed = parseFeedbackDay(serviceValue)
    if (serviceParsed) serviceDay = serviceParsed
    else warnings.push(`VISIT DATE "${String(input.serviceDate).slice(0, 40)}" IS NOT RECOGNISED - LEFT BLANK`)
  }

  let sourceUrl: string | null = normaliseFeedbackSourceUrl(input.sourceUrl) ?? null
  if (normaliseFeedbackSourceUrl(input.sourceUrl) === undefined) {
    warnings.push('SOURCE URL MUST START WITH HTTP:// OR HTTPS:// - LEFT BLANK')
    sourceUrl = null
  }
  if (!sourceUrl && input.pageUrl) {
    const fallback = normaliseFeedbackSourceUrl(input.pageUrl)
    sourceUrl = fallback ?? null
  }

  const subscores = parseFeedbackSubscores(input.subscores)
  const raw = sanitiseReviewRaw(input.raw)
  const idempotencyKey = buildFeedbackImportIdempotencyKey({
    source: input.source,
    externalId,
    authorLabel,
    rating,
    ratingScale,
    receivedAt: receivedDay,
    body: bodyText,
    sourceUrl,
  })

  return {
    review: {
      externalId,
      authorLabel,
      rating,
      ratingScale,
      subscores,
      receivedDay,
      serviceDate: serviceDay,
      body: bodyText,
      sourceUrl,
      idempotencyKey,
      raw,
    },
    warnings,
  }
}

/** Map a JSON/JSON-LD review object into the shared review builder. */
export function reviewFromJsonObject(
  source: FeedbackConnectorSource,
  raw: Record<string, unknown>,
  options: { pageUrl: string; defaultScale?: number; externalIdFallback?: unknown; rawForAudit?: Record<string, unknown> | null },
): BuildReviewResult {
  const { body, title } = extractBody(raw)
  const rating = extractRating(raw)
  return buildReview({
    source,
    externalId: extractExternalId(raw) ?? options.externalIdFallback ?? null,
    authorLabel: extractAuthor(raw),
    rating: rating.raw,
    ratingScale: rating.scale ?? options.defaultScale ?? 5,
    subscores: extractSubscores(raw),
    date: extractDateRaw(raw, false),
    serviceDate: extractDateRaw(raw, true),
    body,
    title,
    sourceUrl: extractSourceUrl(raw, options.pageUrl),
    pageUrl: options.pageUrl,
    raw: options.rawForAudit ?? raw,
  })
}

// ─── Challenge / blocked detection ──────────────────────────────────────────

const CHALLENGE_PATTERNS: readonly RegExp[] = [
  /before you continue to google/i,
  /consent\.google\.com/i,
  /our systems have detected unusual traffic/i,
  /g-recaptcha|recaptcha\/api|h-captcha/i,
  /verify you are human/i,
  /are you a robot/i,
  /press\s*&\s*hold/i,
  /checking your browser/i,
  /cf-chl-|cf-browser-verification|attention required!\s*\|\s*cloudflare|just a moment\.\.\./i,
  /captcha/i,
  /access denied/i,
  /request unsuccessful/i,
  /incapsula|_incapsula_resource/i,
  /errors\.edgesuite\.net/i,
  /too many requests/i,
  /enable javascript and cookies to continue/i,
  /automated access|bot detection|bot protection/i,
  /datadome|perimeterx|px-captcha/i,
  /unusual activity|can't complete your request/i,
]

export function looksLikeChallengePage(text: string): boolean {
  if (!text) return false
  const sample = text.slice(0, 100_000)
  return CHALLENGE_PATTERNS.some((re) => re.test(sample))
}

export function blockedParseResult(): FeedbackParseResult {
  return { status: 'BLOCKED', reviews: [], warnings: [FEEDBACK_BLOCKED_WARNING], error: FEEDBACK_BLOCKED_WARNING }
}

export function layoutParseResult(detail?: string): FeedbackParseResult {
  const error = detail ? `${FEEDBACK_LAYOUT_WARNING} (${detail})` : FEEDBACK_LAYOUT_WARNING
  return { status: 'LAYOUT', reviews: [], warnings: [error], error }
}

export function collectReviews(
  results: BuildReviewResult[],
): { reviews: NormalisedReview[]; warnings: string[] } {
  const reviews: NormalisedReview[] = []
  const warnings: string[] = []
  for (const result of results) {
    warnings.push(...result.warnings)
    if (result.review) reviews.push(result.review)
  }
  return { reviews, warnings }
}
