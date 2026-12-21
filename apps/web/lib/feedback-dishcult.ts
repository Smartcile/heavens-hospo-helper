// DishCult feedback adapter (#539). DishCult has no public reviews API contract;
// the configured URL may return its public review JSON or an HTML profile page
// (JSON-LD / embedded JSON / schema.org microdata). The parser is deliberately
// conservative: anything it cannot recognise is LAYOUT or BLOCKED, never a
// silent zero-review success.

import {
  attrValue,
  blockedParseResult,
  buildReview,
  collectJsonReviews,
  collectReviews,
  extractJsonScripts,
  findJsonReviewList,
  firstTagAttrs,
  layoutParseResult,
  looksLikeChallengePage,
  microdataReviewBlocks,
  reviewFromJsonObject,
  textByItemprop,
  type FeedbackAdapter,
  type FeedbackParseInput,
  type FeedbackParseResult,
  type NormalisedReview,
} from '@/lib/feedback-adapter'
import { cleanFeedbackLine, parseFeedbackSubscores } from '@/lib/feedback'

function parseJsonPayload(payload: unknown, pageUrl: string, rawText: string): FeedbackParseResult | null {
  const collected = collectJsonReviews(payload, { max: 200 })
  if (collected.reviews.length > 0) {
    const built = collectReviews(
      collected.reviews.map((raw) => reviewFromJsonObject('DISHCULT', raw, { pageUrl, defaultScale: 5 })),
    )
    return { status: 'OK', ...built }
  }
  // A challenge/consent page can still carry an empty reviews container — it
  // must be reported as BLOCKED, never as a healthy 0-review success.
  if (looksLikeChallengePage(rawText)) return blockedParseResult()
  if (collected.sawContainer) return { status: 'OK', reviews: [], warnings: [] }

  const list = findJsonReviewList(payload, { max: 200 })
  if (!list.found) return null
  const built = collectReviews(
    list.items.map((raw) => reviewFromJsonObject('DISHCULT', raw, { pageUrl, defaultScale: 5 })),
  )
  return { status: 'OK', ...built }
}

function parseMicrodataItem(block: string, pageUrl: string): ReturnType<typeof buildReview> {
  const attrs = firstTagAttrs(block)
  const externalId =
    attrValue(attrs, 'data-review-id') ?? attrValue(attrs, 'data-id') ?? attrValue(attrs, 'id') ?? null
  const ratingRaw = textByItemprop(block, 'ratingValue')
  const scaleRaw = textByItemprop(block, 'bestRating')
  const body = textByItemprop(block, 'reviewBody') || textByItemprop(block, 'description')
  const author = textByItemprop(block, 'author') || textByItemprop(block, 'name')
  const date = textByItemprop(block, 'datePublished')
  const url = textByItemprop(block, 'url')
  const subscores = (() => {
    const raw = textByItemprop(block, 'subscores')
    if (!raw) return null
    try {
      return parseFeedbackSubscores(JSON.parse(raw))
    } catch {
      return null
    }
  })()
  return buildReview({
    source: 'DISHCULT',
    externalId: cleanFeedbackLine(externalId, 200) || null,
    authorLabel: author || null,
    rating: ratingRaw || null,
    ratingScale: scaleRaw ? Number(scaleRaw) : 5,
    subscores,
    date,
    body,
    sourceUrl: url || pageUrl,
    pageUrl,
    raw: {
      source: 'DISHCULT',
      externalId: externalId ?? '',
      author,
      rating: ratingRaw,
      date,
      title: textByItemprop(block, 'headline'),
    },
  })
}

function parseHtml(text: string, pageUrl: string): FeedbackParseResult {
  let sawEmptyContainer = false
  for (const payload of extractJsonScripts(text)) {
    const collected = collectJsonReviews(payload, { max: 200 })
    if (collected.reviews.length > 0) {
      const built = collectReviews(
        collected.reviews.map((raw) => reviewFromJsonObject('DISHCULT', raw, { pageUrl, defaultScale: 5 })),
      )
      return { status: 'OK', ...built }
    }
    if (collected.sawContainer) sawEmptyContainer = true
  }

  const blocks = microdataReviewBlocks(text)
  if (blocks.length > 0) {
    const built = collectReviews(blocks.map((block) => parseMicrodataItem(block, pageUrl)))
    return { status: 'OK', ...built }
  }

  if (looksLikeChallengePage(text)) return blockedParseResult()
  if (sawEmptyContainer) return { status: 'OK', reviews: [], warnings: [] }
  return layoutParseResult('DISHCULT')
}

export function parseDishCultPage(input: FeedbackParseInput): FeedbackParseResult {
  const text = (input.text ?? '').replace(/\u0000/g, '').trim()
  if (!text) return layoutParseResult('EMPTY RESPONSE')

  const trimmed = text.replace(/^\uFEFF/, '')
  if (/^[\[{]/.test(trimmed)) {
    try {
      const payload = JSON.parse(trimmed)
      const parsed = parseJsonPayload(payload, input.pageUrl, text)
      if (parsed) return parsed
      if (looksLikeChallengePage(text)) return blockedParseResult()
      return layoutParseResult('DISHCULT JSON SHAPE NOT RECOGNISED')
    } catch {
      // Not valid JSON; fall through to HTML handling.
    }
  }
  return parseHtml(text, input.pageUrl)
}

export const dishcultAdapter: FeedbackAdapter = {
  source: 'DISHCULT',
  label: 'DISHCULT',
  parse: parseDishCultPage,
}

// Re-exported for parser tests / callers that only need the normalised type.
export type { NormalisedReview }
