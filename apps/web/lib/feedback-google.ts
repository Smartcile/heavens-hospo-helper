// Google Maps / Business Profile feedback adapter (#539). Plain HTTP only:
// Google often returns a consent/bot page or a JavaScript shell without review
// text. Both surface as BLOCKED/LAYOUT so CSV import stays the fallback.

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

const REVIEW_CARD_START_RE = /<[a-z0-9]+\b[^>]*data-review-id\s*=\s*["'][^"']+["'][^>]*>/gi

function reviewCardBlocks(html: string): { id: string; block: string }[] {
  const starts: { index: number; id: string }[] = []
  let match: RegExpExecArray | null
  while ((match = REVIEW_CARD_START_RE.exec(html))) {
    const attrs = match[0] ?? ''
    const id = attrValue(attrs, 'data-review-id') ?? ''
    if (id) starts.push({ index: match.index, id })
    if (starts.length >= 200) break
  }
  return starts.map((start, index) => ({
    id: start.id,
    block: html.slice(start.index, starts[index + 1]?.index ?? html.length),
  }))
}

function extractCardRating(block: string): { raw: string | null; scale: number } {
  const aria = /aria-label\s*=\s*["']([^"']*)["']/gi
  let match: RegExpExecArray | null
  while ((match = aria.exec(block))) {
    const label = match[1] ?? ''
    const outOf = /(\d+(?:\.\d+)?)\s*(?:out of|of|\/)\s*(\d+(?:\.\d+)?)/i.exec(label)
    if (outOf) return { raw: outOf[1], scale: Number(outOf[2]) || 5 }
    const stars = /(\d+(?:\.\d+)?)\s*stars?/i.exec(label)
    if (stars) return { raw: stars[1], scale: 5 }
  }
  const dataRating = /data-rating\s*=\s*["']([^"']+)["']/i.exec(block)
  if (dataRating) {
    const value = dataRating[1] ?? ''
    const slash = /\/\s*(\d+)/.exec(value)
    return { raw: value, scale: slash ? Number(slash[1]) : 5 }
  }
  const itemRating = textByItemprop(block, 'ratingValue')
  if (itemRating) {
    const best = textByItemprop(block, 'bestRating')
    return { raw: itemRating, scale: best ? Number(best) : 5 }
  }
  return { raw: null, scale: 5 }
}

function extractCardDate(block: string): string | null {
  const text = textByAnyClass(block, ['rsqaWe', 'dehysf', 'review-date', 'date'])
  if (text) return text
  const itemprop = textByItemprop(block, 'datePublished')
  if (itemprop) return itemprop
  const datetime = /<time\b[^>]*datetime\s*=\s*["']([^"']+)["']/i.exec(block)
  if (datetime) return datetime[1] ?? null
  const aria = /aria-label\s*=\s*["']([^"']*(?:reviewed|posted)[^"']*)["']/i.exec(block)
  return aria ? aria[1] ?? null : null
}

function parseCard(id: string, block: string, pageUrl: string): ReturnType<typeof buildReview> {
  const attrs = firstTagAttrs(block)
  const author =
    textByAnyClass(block, ['d4r55', 'Vpc5Fe', 'reviewer-name', 'author-name', 'review-author']) ||
    textByItemprop(block, 'author') ||
    textByItemprop(block, 'name')
  const body =
    textByAnyClass(block, ['wiI7pd', 'MyEned', 'review-text', 'Jtu6Td', 'review-body']) ||
    textByItemprop(block, 'reviewBody')
  const rating = extractCardRating(block)
  const date = extractCardDate(block)
  return buildReview({
    source: 'GOOGLE',
    externalId: id,
    authorLabel: author || null,
    rating: rating.raw,
    ratingScale: rating.scale,
    date,
    body,
    sourceUrl: attrValue(attrs, 'data-review-url') ?? pageUrl,
    pageUrl,
    raw: {
      source: 'GOOGLE',
      externalId: id,
      author,
      rating: rating.raw ?? '',
      scale: String(rating.scale),
      date: date ?? '',
    },
  })
}

function parseMicrodata(block: string, pageUrl: string): ReturnType<typeof buildReview> {
  const attrs = firstTagAttrs(block)
  const id = attrValue(attrs, 'data-review-id') ?? attrValue(attrs, 'id')
  const ratingRaw = textByItemprop(block, 'ratingValue')
  const best = textByItemprop(block, 'bestRating')
  return buildReview({
    source: 'GOOGLE',
    externalId: id,
    authorLabel: textByItemprop(block, 'author') || textByItemprop(block, 'name'),
    rating: ratingRaw || null,
    ratingScale: best ? Number(best) : 5,
    date: textByItemprop(block, 'datePublished'),
    body: textByItemprop(block, 'reviewBody') || textByItemprop(block, 'description'),
    sourceUrl: textByItemprop(block, 'url') || pageUrl,
    pageUrl,
    raw: {
      source: 'GOOGLE',
      externalId: id ?? '',
      rating: ratingRaw,
    },
  })
}

export function parseGooglePage(input: FeedbackParseInput): FeedbackParseResult {
  const text = (input.text ?? '').trim()
  if (!text) return layoutParseResult('EMPTY RESPONSE')

  let sawEmptyContainer = false
  for (const payload of extractJsonScripts(text)) {
    const collected = collectJsonReviews(payload, { max: 200 })
    if (collected.reviews.length > 0) {
      const built = collectReviews(
        collected.reviews.map((raw) =>
          reviewFromJsonObject('GOOGLE', raw, { pageUrl: input.pageUrl, defaultScale: 5 }),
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

  if (looksLikeChallengePage(text)) return blockedParseResult()
  if (sawEmptyContainer) return { status: 'OK', reviews: [], warnings: [] }
  return layoutParseResult('GOOGLE MAPS PAGE DID NOT INCLUDE REVIEWS IN PLAIN HTML - USE CSV IMPORT')
}

export const googleAdapter: FeedbackAdapter = {
  source: 'GOOGLE',
  label: 'GOOGLE',
  parse: parseGooglePage,
}
