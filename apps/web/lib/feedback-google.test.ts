import { describe, expect, it } from 'vitest'
import { parseGooglePage } from './feedback-google'
import {
  GOOGLE_CONSENT_FIXTURE,
  GOOGLE_HTML_FIXTURE,
  GOOGLE_HTML_RATING_ONLY_FIXTURE,
  GOOGLE_JSONLD_FIXTURE,
  GOOGLE_JS_SHELL_FIXTURE,
  GOOGLE_PAGE_URL,
} from './__fixtures__/feedback-connectors'

function parse(text: string) {
  return parseGooglePage({ text, contentType: null, pageUrl: GOOGLE_PAGE_URL })
}

describe('Google adapter', () => {
  it('parses review cards, handles 5-point aria ratings and skips relative dates', () => {
    const result = parse(GOOGLE_HTML_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(2)
    expect(result.reviews[0]).toMatchObject({
      externalId: 'ChdD123',
      authorLabel: 'Mere Tane',
      rating: 5,
      ratingScale: 5,
      receivedDay: '2026-12-01',
      body: 'Beautiful evening, amazing kai.',
      idempotencyKey: 'GOOGLE:ext:ChdD123',
    })
    expect(result.reviews[1]).toMatchObject({
      externalId: 'ChdD456',
      authorLabel: 'Sam Lee',
      rating: 4,
      ratingScale: 5,
      receivedDay: '2026-12-02',
      body: 'Slow service but good food.',
    })
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('2 weeks ago')
    expect(result.warnings[0]).toContain('NOT RECOGNISED')
  })

  it('imports a rating-only review card with an empty body and skips one with neither', () => {
    const result = parse(GOOGLE_HTML_RATING_ONLY_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0]).toMatchObject({
      externalId: 'ChdR100',
      authorLabel: 'Star Only',
      rating: 4,
      ratingScale: 5,
      receivedDay: '2026-12-10',
      body: '',
      idempotencyKey: 'GOOGLE:ext:ChdR100',
    })
    expect(result.warnings).toEqual(['NO REVIEW TEXT OR RATING - SKIPPED'])
  })

  it('parses JSON-LD reviews including fractional and slash-scale ratings', () => {
    const result = parse(GOOGLE_JSONLD_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(2)
    expect(result.reviews[0]).toMatchObject({
      authorLabel: 'Lee',
      rating: 4.5,
      ratingScale: 5,
      receivedDay: '2026-12-03',
      body: 'Fantastic night',
    })
    expect(result.reviews[1]).toMatchObject({
      authorLabel: 'Jo',
      rating: 8,
      ratingScale: 10,
      receivedDay: '2026-12-04',
      body: 'Ten point score',
    })
    expect(result.reviews[0].idempotencyKey).toMatch(/^GOOGLE:h:[0-9a-f]{16}$/)
  })

  it('treats an explicit empty JSON-LD review list as OK with zero reviews', () => {
    const html = `<html><head><script type="application/ld+json">{"@type":"Restaurant","name":"A","review":[]}</script></head></html>`
    expect(parse(html)).toMatchObject({ status: 'OK', reviews: [] })
  })

  it('parses microdata reviews without an id into a fallback-hash key', () => {
    const html = `<div itemprop="review" itemscope>
      <span itemprop="author">Anonymous</span>
      <meta itemprop="ratingValue" content="4" />
      <meta itemprop="datePublished" content="2026-12-09" />
      <div itemprop="reviewBody">Microdata review</div>
    </div>`
    const result = parse(html)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0].externalId).toBeNull()
    expect(result.reviews[0].idempotencyKey).toMatch(/^GOOGLE:h:[0-9a-f]{16}$/)
  })

  it('classifies a Google consent page as BLOCKED', () => {
    const result = parse(GOOGLE_CONSENT_FIXTURE)
    expect(result.status).toBe('BLOCKED')
    expect(result.reviews).toHaveLength(0)
  })

  it('prefers BLOCKED over an empty reviews container on a consent page', () => {
    const html = `<!doctype html><html><head><title>Before you continue to Google</title>
      <script type="application/ld+json">{"@type":"Restaurant","name":"A","review":[]}</script>
      </head><body>We use cookies and data.</body></html>`
    expect(parse(html).status).toBe('BLOCKED')
  })

  it('classifies a JavaScript-only Maps shell as LAYOUT', () => {
    const result = parse(GOOGLE_JS_SHELL_FIXTURE)
    expect(result.status).toBe('LAYOUT')
    expect(result.reviews).toHaveLength(0)
  })
})
