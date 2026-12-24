import { describe, expect, it } from 'vitest'
import { parseTripAdvisorPage } from './feedback-tripadvisor'
import {
  TRIPADVISOR_BLOCKED_FIXTURE,
  TRIPADVISOR_HTML_FIXTURE,
  TRIPADVISOR_HTML_RATING_ONLY_FIXTURE,
  TRIPADVISOR_JSONLD_10_POINT_FIXTURE,
  TRIPADVISOR_JSONLD_5_POINT_FIXTURE,
  TRIPADVISOR_LAYOUT_FIXTURE,
  TRIPADVISOR_PAGE_URL,
} from './__fixtures__/feedback-connectors'

function parse(text: string) {
  return parseTripAdvisorPage({ text, contentType: null, pageUrl: TRIPADVISOR_PAGE_URL })
}

describe('TripAdvisor adapter', () => {
  it('parses review cards with fractional bubble ratings and external-id keys', () => {
    const result = parse(TRIPADVISOR_HTML_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(2)
    expect(result.reviews[0]).toMatchObject({
      externalId: 'ta-1',
      authorLabel: 'Aroha',
      rating: 4.5,
      ratingScale: 5,
      receivedDay: '2026-12-05',
      body: 'Lovely dinner and great service.',
      idempotencyKey: 'TRIPADVISOR:ext:ta-1',
    })
    expect(result.reviews[1]).toMatchObject({
      externalId: 'ta-2',
      authorLabel: 'Ben',
      rating: 4,
      ratingScale: 5,
      receivedDay: '2026-12-06',
      body: 'Okay but noisy.',
      idempotencyKey: 'TRIPADVISOR:ext:ta-2',
    })
    expect(result.warnings).toHaveLength(1)
    expect(result.warnings[0]).toContain('DATE IS MISSING')
  })

  it('imports a rating-only review card with an empty body', () => {
    const result = parse(TRIPADVISOR_HTML_RATING_ONLY_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0]).toMatchObject({
      externalId: 'ta-star',
      authorLabel: 'Star Reviewer',
      rating: 4.5,
      ratingScale: 5,
      receivedDay: '2026-12-10',
      body: '',
      idempotencyKey: 'TRIPADVISOR:ext:ta-star',
    })
    expect(result.warnings).toEqual([])
  })

  it('keeps a 10-point JSON-LD rating on scale 10 (never blends with 5-point)', () => {
    const result = parse(TRIPADVISOR_JSONLD_10_POINT_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0]).toMatchObject({
      authorLabel: 'Cara',
      rating: 8.5,
      ratingScale: 10,
      receivedDay: '2026-12-07',
      body: 'Great visit',
    })
    expect(result.reviews[0].idempotencyKey).toMatch(/^TRIPADVISOR:h:[0-9a-f]{16}$/)
  })

  it('respects an explicit 5-point bestRating in JSON-LD', () => {
    const result = parse(TRIPADVISOR_JSONLD_5_POINT_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0]).toMatchObject({
      authorLabel: 'Dan',
      rating: 4,
      ratingScale: 5,
      receivedDay: '2026-12-08',
    })
  })

  it('classifies a challenge/access-denied page as BLOCKED', () => {
    const result = parse(TRIPADVISOR_BLOCKED_FIXTURE)
    expect(result.status).toBe('BLOCKED')
    expect(result.reviews).toHaveLength(0)
  })

  it('prefers BLOCKED over an empty reviews container on a challenge page', () => {
    const html = `<!doctype html><html><head><title>Access Denied</title>
      <script type="application/ld+json">{"@type":"Restaurant","name":"A","review":[]}</script>
      </head><body>Verify you are human.</body></html>`
    expect(parse(html).status).toBe('BLOCKED')
  })

  it('classifies a property shell without review cards as LAYOUT', () => {
    const result = parse(TRIPADVISOR_LAYOUT_FIXTURE)
    expect(result.status).toBe('LAYOUT')
    expect(result.reviews).toHaveLength(0)
  })
})
