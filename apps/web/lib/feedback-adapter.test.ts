import { describe, expect, it } from 'vitest'
import { buildReview } from '@/lib/feedback-adapter'

describe('buildReview rating-only reviews', () => {
  it('builds a review with an empty body when a valid rating is present', () => {
    const result = buildReview({
      source: 'GOOGLE',
      externalId: 'g-star',
      authorLabel: 'Star Only',
      rating: 4,
      ratingScale: 5,
      date: '2026-12-02',
      body: '   ',
      sourceUrl: 'https://maps.example/r/2',
    })

    expect(result.warnings).toEqual([])
    expect(result.review).toMatchObject({
      externalId: 'g-star',
      authorLabel: 'Star Only',
      rating: 4,
      ratingScale: 5,
      receivedDay: '2026-12-02',
      body: '',
      idempotencyKey: 'GOOGLE:ext:g-star',
    })
  })

  it('skips only when there is neither text nor a valid rating', () => {
    const result = buildReview({
      source: 'GOOGLE',
      authorLabel: 'Nothing',
      date: '2026-12-02',
      body: '',
    })

    expect(result.review).toBeNull()
    expect(result.warnings).toEqual(['NO REVIEW TEXT OR RATING - SKIPPED'])
  })

  it('still requires a recognised date for rating-only reviews', () => {
    const result = buildReview({
      source: 'GOOGLE',
      externalId: 'g-star',
      authorLabel: 'Star Only',
      rating: 4,
      body: '',
    })

    expect(result.review).toBeNull()
    expect(result.warnings[0]).toContain('REVIEW DATE IS MISSING')
  })

  it('reports an invalid rating when an empty body is skipped', () => {
    const result = buildReview({
      source: 'GOOGLE',
      authorLabel: 'Bad Rating',
      rating: 'nine',
      date: '2026-12-02',
      body: '',
    })

    expect(result.review).toBeNull()
    expect(result.warnings).toHaveLength(2)
    expect(result.warnings[0]).toContain('IS NOT NUMERIC')
    expect(result.warnings[1]).toBe('NO REVIEW TEXT OR RATING - SKIPPED')
  })
})
