// TripAdvisor feedback adapter (#539). Plain HTTP only: TripAdvisor often
// answers with a bot challenge / access denied page, which surfaces as BLOCKED
// so CSV import stays the reliable path. Parses JSON-LD / embedded JSON,
// review cards (data-reviewid) and schema.org microdata.
//
// Rating scales: TripAdvisor bubbles are 5-point (bubble_50 => 5/5, bubble_45
// => 4.5/5). A fixture or JSON-LD rating that is explicitly out of 10 (e.g.
// bestRating: 10 or "8/10") keeps ratingScale 10; it is never blended with
// 5-point scores.

import {
  attrValue,
  blockedParseResult,
  buildReview,
  collectJsonReviews,
  collectReviews,
  extractJsonScripts,
  firstTagAttrs,
  layoutParseResult,
  looksLikeChallengePage,
  microdataReviewBlocks,
  reviewFromJsonObject,
  textByAnyClass,
  textByItemprop,
  type FeedbackAdapter,
  type FeedbackParseInput,
  type FeedbackParseResult,
} from '@/lib/feedback-adapter'
import { cleanFeedbackLine } from '@/lib/feedback'

const CARD_START_RE =
  /<[a-z0-9]+\b[^>]*(?:data-reviewid\s*=\s*["']([^"']+)["']|id\s*=\s*["']review_([^"']+)["']|data-test-target\s*=\s*["']review-card["'])[^>]*>/gi

function reviewCardBlocks(html: string): { id: string | null; block: string }[] {
  const starts: { index: number; id: string | null }[] = []
  let match: RegExpExecArray | null
  while ((match = CARD_START_RE.exec(html))) {
    const attrs = match[0] ?? ''
    const id =
      match[1] ??
      match[2] ??
      attrValue(attrs, 'data-reviewid') ??
      attrValue(attrs, 'data-review-id') ??
      null
    starts.push({ index: match.index, id })
    if (starts.length >= 200) break
  }
  return starts.map((start, index) => ({
    id: start.id,
    block: html.slice(start.index, starts[index + 1]?.index ?? html.length),
  }))
}

function textByDataTestTarget(html: string, target: string): string {
  const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(
    `<([a-z0-9]+)\\b[^>]*data-test-target\\s*=\\s*["']${escaped}["'][^>]*>([\\s\\S]*?)<\\/\\1>`,
    'i',
  )
  const match = re.exec(html)
  if (!match) return ''
  return (match[2] ?? '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

function extractCardRating(block: string): { raw: string | null; scale: number } {
  const bubble = /\bbubble_(\d{2})\b/i.exec(block)
  if (bubble) {
    const hundredths = Number(bubble[1])
    if (Number.isFinite(hundredths) && hundredths > 0) {
      return { raw: String(Math.round((hundredths / 10) * 10) / 10), scale: 5 }
    }
  }
  const ariaMatches = block.matchAll(/aria-label\s*=\s*["']([^"']*)["']/gi)
  for (const match of ariaMatches) {
    const label = match[1] ?? ''
    const ofScale = /(\d+(?:\.\d+)?)\s*(?:of|\/)\s*(\d+(?:\.\d+)?)/i.exec(label)
    if (ofScale) {
      const value = Number(ofScale[1])
      const scale = Number(ofScale[2])
      if (Number.isFinite(value) && Number.isFinite(scale) && scale > 0) {
        // "4.5 of 5 bubbles" is 5-point; "8 of 10" stays 10-point.
        return { raw: ofScale[1] ?? null, scale: Math.round(scale) }
      }
    }
    const bubbles = /(\d+(?:\.\d+)?)\s*bubbles?/i.exec(label)
    if (bubbles) return { raw: bubbles[1] ?? null, scale: 5 }
  }
  const dataRating = /data-rating\s*=\s*["']([^"']+)["']/i.exec(block)
  if (dataRating) {
    const value = dataRating[1] ?? ''
    const slash = /\/\s*(\d+)/.exec(value)
    const scaleAttr = /data-rating-scale\s*=\s*["'](\d+)["']/i.exec(block)
    return {
      raw: value,
      scale: slash ? Number(slash[1]) : scaleAttr ? Number(scaleAttr[1]) : 5,
    }
  }
  const itemprop = textByItemprop(block, 'ratingValue')
  if (itemprop) {
    const best = textByItemprop(block, 'bestRating')
    return { raw: itemprop, scale: best ? Number(best) : 5 }
  }
  return { raw: null, scale: 5 }
}

function extractCardDate(block: string): string | null {
  const dateText =
    textByAnyClass(block, ['ratingDate', 'review-date', 'date']) ||
    textByDataTestTarget(block, 'review-date')
  if (dateText) return dateText
  const itemprop = textByItemprop(block, 'datePublished')
  if (itemprop) return itemprop
  const datetime = /<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/i.exec(block)
  if (datetime) return datetime[1] ?? null
  const titled = /<[a-z0-9]+\b[^>]*class\s*=\s*["'][^"']*ratingDate[^"']*["'][^>]*title\s*=\s*["']([^"']+)["']/i.exec(
    block,
  )
  return titled ? titled[1] ?? null : null
}

function extractReviewUrl(block: string, pageUrl: string): string {
  const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["']/gi
  let match: RegExpExecArray | null
  while ((match = re.exec(block))) {
    const href = match[1] ?? ''
    if (!/review|showuserreview/i.test(href)) continue
    try {
      return new URL(href, pageUrl).toString()
    } catch {
      // Keep looking.
    }
  }
  return pageUrl
}

function parseCard(id: string | null, block: string, pageUrl: string): ReturnType<typeof buildReview> {
  const attrs = firstTagAttrs(block)
  const author =
    textByAnyClass(block, ['username', 'memberOverlayLink', 'member_info', 'info_text', 'reviewer-name']) ||
    textByDataTestTarget(block, 'reviewer-name') ||
    textByItemprop(block, 'author') ||
    textByItemprop(block, 'name')
  const body =
    textByAnyClass(block, ['partial_entry', 'fullText', 'review-text', 'review-body', 'entry']) ||
    textByDataTestTarget(block, 'review-body') ||
    textByItemprop(block, 'reviewBody')
  const title =
    textByAnyClass(block, ['noQuotes', 'review-title', 'title']) ||
    textByDataTestTarget(block, 'review-title') ||
    textByItemprop(block, 'headline')
  const rating = extractCardRating(block)
  const date = extractCardDate(block)
  return buildReview({
    source: 'TRIPADVISOR',
    externalId: id,
    authorLabel: author || null,
    rating: rating.raw,
    ratingScale: rating.scale,
    date,
    body,
    title,
    sourceUrl: attrValue(attrs, 'data-review-url') ?? extractReviewUrl(block, pageUrl),
    pageUrl,
    raw: {
      source: 'TRIPADVISOR',
      externalId: id ?? '',
      author,
      rating: rating.raw ?? '',
      scale: String(rating.scale),
      date: date ?? '',
      title,
    },
  })
}

function parseMicrodata(block: string, pageUrl: string): ReturnType<typeof buildReview> {
  const attrs = firstTagAttrs(block)
  const id = attrValue(attrs, 'data-reviewid') ?? attrValue(attrs, 'data-review-id') ?? attrValue(attrs, 'id')
  const ratingRaw = textByItemprop(block, 'ratingValue')
  const best = textByItemprop(block, 'bestRating')
  let scale = best ? Number(best) : 5
  if (!best && ratingRaw) {
    const n = Number(ratingRaw)
    if (Number.isFinite(n) && n > 5 && n <= 10) scale = 10
  }
  return buildReview({
    source: 'TRIPADVISOR',
    externalId: cleanFeedbackLine(id, 200) || null,
    authorLabel: textByItemprop(block, 'author') || textByItemprop(block, 'name'),
    rating: ratingRaw || null,
    ratingScale: scale,
    date: textByItemprop(block, 'datePublished'),
    body: textByItemprop(block, 'reviewBody') || textByItemprop(block, 'description'),
    title: textByItemprop(block, 'headline'),
    sourceUrl: textByItemprop(block, 'url') || pageUrl,
    pageUrl,
    raw: {
      source: 'TRIPADVISOR',
      externalId: id ?? '',
      rating: ratingRaw,
    },
  })
}

function prepareJsonReview(raw: Record<string, unknown>): Record<string, unknown> {
  // TripAdvisor JSON-LD sometimes carries a 10-point value without bestRating.
  // Explicit bestRating/scale always wins; otherwise only an impossible 5-point
  // value (>5 and <=10) is treated as 10-point.
  const hasScale =
    raw.bestRating != null ||
    raw.maxRating != null ||
    raw.ratingScale != null ||
    raw.scale != null ||
    (raw.reviewRating && typeof raw.reviewRating === 'object' && !Array.isArray(raw.reviewRating) &&
      ((raw.reviewRating as Record<string, unknown>).bestRating != null ||
        (raw.reviewRating as Record<string, unknown>).maxRating != null))
  if (hasScale) return raw
  const reviewRating =
    raw.reviewRating && typeof raw.reviewRating === 'object' && !Array.isArray(raw.reviewRating)
      ? (raw.reviewRating as Record<string, unknown>).ratingValue
      : undefined
  const valueRaw =
    reviewRating ?? raw.rating ?? raw.ratingValue ?? raw.score ?? raw.overall ?? raw.overallRating
  if (valueRaw == null) return raw
  const valueMatch = /-?\d+(?:[.,]\d+)?/.exec(String(valueRaw).replace(',', '.'))
  const value = valueMatch ? Number(valueMatch[0]) : NaN
  if (Number.isFinite(value) && value > 5 && value <= 10) {
    return { ...raw, ratingScale: 10 }
  }
  return raw
}

export function parseTripAdvisorPage(input: FeedbackParseInput): FeedbackParseResult {
  const text = (input.text ?? '').trim()
  if (!text) return layoutParseResult('EMPTY RESPONSE')

  let sawEmptyContainer = false
  for (const payload of extractJsonScripts(text)) {
    const collected = collectJsonReviews(payload, { max: 200 })
    if (collected.reviews.length > 0) {
      const built = collectReviews(
        collected.reviews.map((raw) =>
          reviewFromJsonObject('TRIPADVISOR', prepareJsonReview(raw), {
            pageUrl: input.pageUrl,
            defaultScale: 5,
          }),
        ),
      )
      return { status: 'OK', ...built }
    }
    if (collected.sawContainer) sawEmptyContainer = true
  }

  const cards = reviewCardBlocks(text)
  if (cards.length > 0) {
    const built = collectReviews(cards.map((card) => parseCard(card.id, card.block, input.pageUrl)))
    return { status: 'OK', ...built }
  }

  const microdata = microdataReviewBlocks(text)
  if (microdata.length > 0) {
    const built = collectReviews(microdata.map((block) => parseMicrodata(block, input.pageUrl)))
    return { status: 'OK', ...built }
  }

  if (sawEmptyContainer) return { status: 'OK', reviews: [], warnings: [] }
  if (looksLikeChallengePage(text)) return blockedParseResult()
  return layoutParseResult('TRIPADVISOR PAGE DID NOT INCLUDE RECOGNISED REVIEWS - USE CSV IMPORT')
}

export const tripadvisorAdapter: FeedbackAdapter = {
  source: 'TRIPADVISOR',
  label: 'TRIPADVISOR',
  parse: parseTripAdvisorPage,
}
