import { describe, expect, it } from 'vitest'
import { parseDishCultPage } from './feedback-dishcult'
import {
  DISHCULT_CHALLENGE_FIXTURE,
  DISHCULT_JSON_EMPTY_FIXTURE,
  DISHCULT_JSON_FALLBACK_KEY_FIXTURE,
  DISHCULT_JSON_FIXTURE,
  DISHCULT_JSON_MISSING_FIELDS_FIXTURE,
  DISHCULT_LAYOUT_FIXTURE,
  DISHCULT_MICRODATA_FIXTURE,
  DISHCULT_PAGE_URL,
} from './__fixtures__/feedback-connectors'

function parse(text: string) {
  return parseDishCultPage({ text, contentType: null, pageUrl: DISHCULT_PAGE_URL })
}

describe('DishCult adapter', () => {
  it('parses a JSON review list with fractional ratings, subscores and external-id keys', () => {
    const result = parse(DISHCULT_JSON_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(2)
    const [first, second] = result.reviews
    expect(first).toMatchObject({
      externalId: 'dc-101',
      authorLabel: 'Jane Doe',
      rating: 4.5,
      ratingScale: 5,
      receivedDay: '2026-12-01',
      body: 'Lovely view and fresh fish.',
      sourceUrl: 'https://dishcult.com/restaurant/akarana/reviews/101',
      idempotencyKey: 'DISHCULT:ext:dc-101',
    })
    expect(first.subscores).toEqual({ food: 4.5, service: 5, ambience: 4 })
    expect(first.raw).toMatchObject({ id: 'dc-101', rating: '4.5', body: 'Lovely view and fresh fish.' })
    expect(JSON.stringify(first.raw).length).toBeLessThanOrEqual(4000)
    expect(second).toMatchObject({
      externalId: 'dc-102',
      authorLabel: 'Bob Smith',
      rating: 8,
      ratingScale: 10,
      receivedDay: '2026-11-30',
      body: 'Great service',
      idempotencyKey: 'DISHCULT:ext:dc-102',
    })
  })

  it('skips reviews with a missing date or no text/rating and imports rating-only reviews', () => {
    const result = parse(DISHCULT_JSON_MISSING_FIELDS_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(2)
    expect(result.reviews[0]).toMatchObject({
      externalId: 'dc-empty',
      authorLabel: 'Empty',
      rating: 5,
      ratingScale: 5,
      receivedDay: '2026-12-01',
      body: '',
      idempotencyKey: 'DISHCULT:ext:dc-empty',
    })
    expect(result.reviews[1].externalId).toBe('dc-ok')
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings.some((w) => w.includes('DATE IS MISSING'))).toBe(true)
    expect(result.warnings.some((w) => w.includes('NO REVIEW TEXT OR RATING - SKIPPED'))).toBe(true)
  })

  it('falls back to a deterministic hash key when the source has no review id', () => {
    const result = parse(DISHCULT_JSON_FALLBACK_KEY_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0].externalId).toBeNull()
    expect(result.reviews[0].idempotencyKey).toMatch(/^DISHCULT:h:[0-9a-f]{16}$/)
    expect(parse(DISHCULT_JSON_FALLBACK_KEY_FIXTURE).reviews[0].idempotencyKey).toBe(
      result.reviews[0].idempotencyKey,
    )
  })

  it('accepts an explicit empty reviews array as OK with zero reviews', () => {
    const result = parse(DISHCULT_JSON_EMPTY_FIXTURE)
    expect(result).toMatchObject({ status: 'OK', reviews: [], warnings: [] })
  })

  it('parses schema.org microdata review blocks', () => {
    const result = parse(DISHCULT_MICRODATA_FIXTURE)
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0]).toMatchObject({
      externalId: 'dc-html-1',
      authorLabel: 'Alice',
      rating: 5,
      ratingScale: 5,
      receivedDay: '2026-12-02',
      body: 'Awesome dinner',
    })
  })

  it('does not treat generic JSON arrays / API error bodies as an empty review list', () => {
    const nonReviews: unknown[] = [
      { restaurant: { name: 'Akarana', tags: [] } },
      { data: { items: [] } },
      { errors: [{ code: 'RATE_LIMITED' }] },
      { restaurant: { photos: [{ url: 'x' }] } },
      { success: false, error: 'Rate limit exceeded' },
      { data: { items: [{ id: 'x', name: 'y' }] } },
      { reviews: [{ url: 'https://dishcult.com/photo.jpg' }] },
      { comments: ['great'] },
      [],
    ]
    for (const shape of nonReviews) {
      const result = parse(JSON.stringify(shape))
      expect(result.status, JSON.stringify(shape)).toBe('LAYOUT')
      expect(result.reviews).toHaveLength(0)
    }
  })

  it('still accepts a valid review under a review-like container key', () => {
    const result = parse(
      JSON.stringify({
        data: {
          reviews: [
            {
              id: 'dc-ok-1',
              author: 'Jane',
              rating: 5,
              date: '2026-12-01',
              text: 'Very good',
            },
          ],
        },
      }),
    )
    expect(result.status).toBe('OK')
    expect(result.reviews).toHaveLength(1)
    expect(result.reviews[0].externalId).toBe('dc-ok-1')
  })

  it('classifies a bot/consent page as BLOCKED, never zero reviews', () => {
    const result = parse(DISHCULT_CHALLENGE_FIXTURE)
    expect(result.status).toBe('BLOCKED')
    expect(result.reviews).toHaveLength(0)
    expect(result.error).toBeTruthy()
  })

  it('prefers BLOCKED over an empty reviews container on a challenge page', () => {
    const html = `<!doctype html><html><head><title>Just a moment...</title>
      <script type="application/ld+json">{"@type":"Restaurant","name":"Akarana","review":[]}</script>
      </head><body>Checking your browser... CAPTCHA required.</body></html>`
    expect(parse(html).status).toBe('BLOCKED')
    const json = JSON.stringify({ reviews: [], error: 'CAPTCHA required' })
    expect(parse(json).status).toBe('BLOCKED')
  })

  it('classifies an unrecognised page as LAYOUT, never zero reviews', () => {
    expect(parse(DISHCULT_LAYOUT_FIXTURE).status).toBe('LAYOUT')
    expect(parse('').status).toBe('LAYOUT')
  })
})
