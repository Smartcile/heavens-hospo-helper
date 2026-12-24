import { describe, expect, it } from 'vitest'
import {
  FEEDBACK_SOURCES,
  FEEDBACK_STATUSES,
  allowedTransitions,
  appendFeedbackHistory,
  buildFeedbackIdempotencyKey,
  buildFeedbackImportIdempotencyKey,
  canTransition,
  dayKeyToDate,
  detectFeedbackRisk,
  feedbackDayKey,
  formatRating,
  hasLoggedResponse,
  isFeedbackSource,
  isFeedbackStatus,
  isValidDayKey,
  normaliseFeedbackSourceUrl,
  openFollowUps,
  parseFeedbackDay,
  parseFeedbackHistory,
  parseFeedbackRating,
  parseFeedbackRatingsCell,
  parseFeedbackSubscores,
  ratingRatio,
  starRating,
  summariseFeedbackCounts,
  summariseFollowUps,
} from '@/lib/feedback'

describe('feedback status machine', () => {
  it('recognises every source and status value', () => {
    expect(FEEDBACK_SOURCES).toEqual([
      'MANUAL',
      'CSV',
      'EMAIL',
      'DISHCULT',
      'GOOGLE',
      'TRIPADVISOR',
      'RESDIARY',
      'OTHER',
    ])
    expect(FEEDBACK_STATUSES).toEqual([
      'NEW',
      'TRIAGED',
      'NEEDS_RESPONSE',
      'RESPONDED',
      'RESOLVED',
      'ARCHIVED',
    ])
    expect(isFeedbackSource('GOOGLE')).toBe(true)
    expect(isFeedbackSource('google')).toBe(false)
    expect(isFeedbackSource('nope')).toBe(false)
    expect(isFeedbackStatus('NEEDS_RESPONSE')).toBe(true)
    expect(isFeedbackStatus('OPEN')).toBe(false)
  })

  it('allows the documented transitions and refuses backwards jumps', () => {
    expect(canTransition('NEW', 'TRIAGED')).toBe(true)
    expect(canTransition('NEW', 'NEEDS_RESPONSE')).toBe(true)
    expect(canTransition('TRIAGED', 'RESPONDED')).toBe(true)
    expect(canTransition('NEEDS_RESPONSE', 'RESPONDED')).toBe(true)
    expect(canTransition('RESPONDED', 'RESOLVED')).toBe(true)
    expect(canTransition('RESOLVED', 'NEEDS_RESPONSE')).toBe(true)
    expect(canTransition('ARCHIVED', 'TRIAGED')).toBe(true)
    expect(canTransition('NEW', 'NEW')).toBe(true)
    expect(canTransition('TRIAGED', 'NEW')).toBe(false)
    expect(canTransition('RESPONDED', 'TRIAGED')).toBe(false)
    expect(canTransition('ARCHIVED', 'NEW')).toBe(false)
  })

  it('lists the current status first in allowedTransitions', () => {
    const list = allowedTransitions('NEW')
    expect(list[0]).toBe('NEW')
    expect(list).toContain('TRIAGED')
    expect(list).toContain('ARCHIVED')
    expect(allowedTransitions('RESOLVED')).toEqual(['RESOLVED', 'NEEDS_RESPONSE', 'ARCHIVED'])
  })
})

describe('feedback risk wording', () => {
  it('does not flag ordinary praise', () => {
    expect(detectFeedbackRisk('Great view and friendly staff. The grill was hot.')).toEqual({
      riskFlag: false,
      riskReason: null,
      matches: [],
    })
    expect(detectFeedbackRisk('').riskFlag).toBe(false)
    expect(detectFeedbackRisk(null).riskFlag).toBe(false)
  })

  it('flags health/safety wording as a customer allegation, never confirmed', () => {
    const result = detectFeedbackRisk('I got food poisoning after dinner here.')
    expect(result.riskFlag).toBe(true)
    expect(result.matches).toContain('food poisoning')
    expect(result.riskReason).toContain('CUSTOMER ALLEGATION')
    expect(result.riskReason).toContain('NOT CONFIRMED')
    expect(result.riskReason).not.toMatch(/CONFIRMED INCIDENT/)
  })

  it('flags legal wording and extra fields', () => {
    const legal = detectFeedbackRisk('I have spoken to a lawyer about this.')
    expect(legal.riskFlag).toBe(true)
    expect(legal.matches).toContain('lawyer')
    const extra = detectFeedbackRisk('Lovely evening', 'Customer mentioned vomiting later')
    expect(extra.riskFlag).toBe(true)
    expect(extra.matches).toContain('vomiting')
  })

  it('uses word boundaries so partial words do not trigger', () => {
    // "grill" contains "ill", "issue" contains "sue", "review" contains "view".
    const result = detectFeedbackRisk('The grill was great, no issue at all.')
    expect(result.riskFlag).toBe(false)
  })

  it('caps the displayed reason matches', () => {
    const result = detectFeedbackRisk(
      'food poisoning, vomit, hospital, ambulance, lawyer, police, council, tribunal',
    )
    expect(result.riskFlag).toBe(true)
    expect(result.matches.length).toBeGreaterThan(4)
    // Reason shows the first four matches only.
    expect((result.riskReason ?? '').match(/"/g)?.length).toBe(8)
  })
})

describe('feedback history + follow-ups', () => {
  const at = (n: number) => `2026-12-0${n}T00:00:00.000Z`

  it('parses only known history entries and appends without mutating the source', () => {
    const raw = [
      { at: at(1), type: 'CREATED', byName: 'Ana', note: 'CAPTURED MANUALLY' },
      { at: at(2), type: 'NOT_A_TYPE', note: 'ignored' },
      'nonsense',
      { at: at(3), type: 'status', from: 'NEW', to: 'TRIAGED' },
    ]
    const parsed = parseFeedbackHistory(raw)
    expect(parsed).toHaveLength(2)
    expect(parsed[1]).toMatchObject({ type: 'STATUS', from: 'NEW', to: 'TRIAGED' })

    const appended = appendFeedbackHistory(parsed, { at: at(4), type: 'NOTE', note: 'Called back' })
    expect(appended).toHaveLength(3)
    expect(parsed).toHaveLength(2)
    expect(parseFeedbackHistory({ not: 'an array' })).toEqual([])
  })

  it('tracks open and closed follow-ups and closure rate', () => {
    const history = [
      { at: at(1), type: 'FOLLOW_UP', followUpId: 'f1', note: 'Call the guest', dueAt: '2026-12-05' },
      { at: at(2), type: 'FOLLOW_UP', followUpId: 'f2', note: 'Check kitchen' },
      { at: at(3), type: 'FOLLOW_UP_CLOSED', followUpId: 'f1', note: 'Resolved by phone' },
    ]
    const open = openFollowUps(history)
    expect(open).toHaveLength(1)
    expect(open[0]).toMatchObject({ id: 'f2', note: 'Check kitchen', dueAt: null })
    expect(summariseFollowUps(history)).toEqual({ total: 2, closed: 1, open: 1, closureRate: 0.5 })
    expect(summariseFollowUps([])).toEqual({ total: 0, closed: 0, open: 0, closureRate: null })
  })

  it('counts a logged response only from a RESPONSE history entry, not a bare RESPONDED status', () => {
    expect(hasLoggedResponse({ status: 'RESPONDED', history: [] })).toBe(false)
    expect(hasLoggedResponse({ status: 'NEW', history: [{ at: at(1), type: 'RESPONSE', note: 'Replied' }] })).toBe(true)
    expect(
      hasLoggedResponse({
        status: 'RESPONDED',
        history: [{ at: at(1), type: 'RESPONSE', note: 'Replied' }],
      }),
    ).toBe(true)
    expect(
      hasLoggedResponse({
        status: 'RESOLVED',
        history: [{ at: at(1), type: 'RESPONSE', note: 'Replied' }],
      }),
    ).toBe(true)
    expect(hasLoggedResponse({ status: 'RESOLVED', history: [] })).toBe(false)
    expect(hasLoggedResponse({ status: 'NEW', history: [] })).toBe(false)
  })
})

describe('feedback dates and day keys', () => {
  it('validates calendar days', () => {
    expect(isValidDayKey('2026-12-21')).toBe(true)
    expect(isValidDayKey('2026-02-30')).toBe(false)
    expect(isValidDayKey('21/12/2026')).toBe(false)
  })

  it('parses tolerant venue-local date formats without inventing impossible dates', () => {
    expect(parseFeedbackDay('2026-12-21')).toBe('2026-12-21')
    expect(parseFeedbackDay('2026/12/21')).toBe('2026-12-21')
    expect(parseFeedbackDay('2026-12-21T10:30:00+13:00')).toBe('2026-12-21')
    expect(parseFeedbackDay('21/12/2026')).toBe('2026-12-21')
    expect(parseFeedbackDay('21-12-2026')).toBe('2026-12-21')
    expect(parseFeedbackDay('12/21/2026')).toBe('2026-12-21')
    expect(parseFeedbackDay('21 December 2026')).toBe('2026-12-21')
    expect(parseFeedbackDay('Mon, 21 Dec 2026 10:00:00 +1300')).toBe('2026-12-21')
    expect(parseFeedbackDay('December 21, 2026')).toBe('2026-12-21')
    expect(parseFeedbackDay('31/02/2026')).toBeNull()
    expect(parseFeedbackDay('12/12/26')).toBeNull()
    expect(parseFeedbackDay('sometime last week')).toBeNull()
    expect(parseFeedbackDay('')).toBeNull()
    expect(parseFeedbackDay(null)).toBeNull()
    expect(parseFeedbackDay(new Date('2026-12-21T00:00:00.000Z'))).toBe('2026-12-21')
  })

  it('converts between day keys and stored dates', () => {
    expect(dayKeyToDate('2026-12-21').toISOString()).toBe('2026-12-21T00:00:00.000Z')
    expect(feedbackDayKey('2026-12-21T10:00:00.000Z')).toBe('2026-12-21')
    expect(feedbackDayKey(new Date('2026-12-21T00:00:00.000Z'))).toBe('2026-12-21')
    expect(feedbackDayKey(null)).toBe('')
    expect(feedbackDayKey('not a date')).toBe('')
  })
})

describe('feedback ratings', () => {
  it('parses known ratings against a scale', () => {
    expect(parseFeedbackRating('4', 5)).toEqual({ rating: 4, scale: 5, warning: null })
    expect(parseFeedbackRating('4.5', 5)).toEqual({ rating: 4.5, scale: 5, warning: null })
    expect(parseFeedbackRating('8/10', 5)).toEqual({ rating: 8, scale: 10, warning: null })
    expect(parseFeedbackRating('4 out of 5', 5)).toEqual({ rating: 4, scale: 5, warning: null })
    expect(parseFeedbackRating('', 5)).toEqual({ rating: null, scale: 5, warning: null })
    expect(parseFeedbackRating(null, 5)).toEqual({ rating: null, scale: 5, warning: null })
  })

  it('surfaces a warning instead of inventing an unknown or out-of-range rating', () => {
    const nope = parseFeedbackRating('five stars', 5)
    expect(nope.rating).toBeNull()
    expect(nope.warning).toContain('IS NOT NUMERIC')

    const outside = parseFeedbackRating('6', 5)
    expect(outside.rating).toBeNull()
    expect(outside.warning).toContain('OUTSIDE 1-5')

    const zero = parseFeedbackRating('0', 5)
    expect(zero.rating).toBeNull()
    expect(zero.warning).toContain('OUTSIDE')

    const noScale = parseFeedbackRating('4', null)
    expect(noScale.rating).toBeNull()
    expect(noScale.warning).toContain('HAS NO RATING SCALE')
  })

  it('caps the raw rating text quoted in warnings', () => {
    const longRaw = 'x'.repeat(80)
    const result = parseFeedbackRating(longRaw, 5)
    expect(result.rating).toBeNull()
    expect(result.warning).toBe(`RATING "${'x'.repeat(40)}" IS NOT NUMERIC - LEFT BLANK`)
    expect(result.warning).not.toContain('x'.repeat(41))
  })

  it('parses a ResDiary composite ratings cell into an averaged overall + subscores', () => {
    const full = parseFeedbackRatingsCell(
      'Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 4',
      5,
    )
    expect(full).toEqual({
      rating: 4.8,
      scale: 5,
      subscores: { 'Food And Drink': 5, Atmosphere: 5, Service: 5, 'Value For Money': 4 },
      warnings: [],
    })

    const mixed = parseFeedbackRatingsCell(
      'Likely To Recommend Rating: 3, Food And Drink Rating: 3, Atmosphere Rating: 5, Service: 3, Value For Money Rating: 3',
      5,
    )
    expect(mixed.rating).toBe(3.4)

    // Labels are matched case-insensitively and a trailing " Rating" stripped.
    // Extra labelled dimensions are kept as subscores; fractional values round
    // the same way parseFeedbackRating does (1 dp on the average).
    const extra = parseFeedbackRatingsCell(
      'likely to recommend rating: 5, food and drink rating: 4.5, atmosphere rating: 4.6, service rating: 4.6, value for money rating: 4.6, Ambience Rating: 4',
      5,
    )
    expect(extra.rating).toBe(4.7)
    expect(extra.subscores).toEqual({
      'Food And Drink': 4.5,
      Atmosphere: 4.6,
      Service: 4.6,
      'Value For Money': 4.6,
      Ambience: 4,
    })
    expect(extra.warnings).toEqual([])
  })

  it('falls back to a plain rating and warns instead of guessing missing or invalid dimensions', () => {
    expect(parseFeedbackRatingsCell('', 5)).toEqual({ rating: null, scale: 5, subscores: null, warnings: [] })
    expect(parseFeedbackRatingsCell(null, 5)).toEqual({ rating: null, scale: 5, subscores: null, warnings: [] })
    expect(parseFeedbackRatingsCell('4', 5)).toEqual({ rating: 4, scale: 5, subscores: null, warnings: [] })
    expect(parseFeedbackRatingsCell('9', 5).rating).toBeNull()
    expect(parseFeedbackRatingsCell('9', 5).warnings[0]).toContain('OUTSIDE 1-5')

    // Missing canonical dimension: overall null + warning, valid subscores kept.
    const missing = parseFeedbackRatingsCell(
      'Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5',
      5,
    )
    expect(missing.rating).toBeNull()
    expect(missing.warnings).toEqual([
      'RATING DIMENSIONS MISSING (Value For Money) - OVERALL RATING LEFT BLANK',
    ])
    expect(missing.subscores).toEqual({ 'Food And Drink': 5, Atmosphere: 5, Service: 5 })

    // Invalid dimension value is omitted with a warning and blanks the overall.
    const malformed = parseFeedbackRatingsCell(
      'Likely To Recommend Rating: 5, Food And Drink Rating: nope, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5',
      5,
    )
    expect(malformed.rating).toBeNull()
    expect(malformed.warnings.some((warning) => warning.includes('Food And Drink') && warning.includes('OMITTED'))).toBe(
      true,
    )
    expect(malformed.subscores).toEqual({ Atmosphere: 5, Service: 5, 'Value For Money': 5 })

    const outOfRange = parseFeedbackRatingsCell(
      'Likely To Recommend Rating: 5, Food And Drink Rating: 9, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5',
      5,
    )
    expect(outOfRange.rating).toBeNull()
    expect(outOfRange.warnings.some((warning) => warning.includes('OUTSIDE 1-5') && warning.includes('OMITTED'))).toBe(
      true,
    )
    expect(outOfRange.subscores?.['Food And Drink']).toBeUndefined()

    // A segment without a colon is ignored with a warning; a duplicate label
    // keeps the first value.
    const noisy = parseFeedbackRatingsCell(
      'Likely To Recommend Rating: 5, Food And Drink Rating: 5, Atmosphere Rating: 5, Service: 5, Value For Money Rating: 5, garbage, Atmosphere Rating: 1',
      5,
    )
    expect(noisy.rating).toBe(5)
    expect(noisy.subscores?.Atmosphere).toBe(5)
    expect(noisy.warnings).toEqual([
      'RATING SEGMENT "garbage" IS NOT "LABEL: VALUE" - IGNORED',
      'RATING DIMENSION "Atmosphere" APPEARS MORE THAN ONCE - FIRST VALUE USED',
    ])
  })

  it('formats ratings and ratios safely', () => {
    expect(formatRating(4, 5)).toBe('4/5')
    expect(formatRating(4.5, 5)).toBe('4.5/5')
    expect(formatRating(null, 5)).toBe('NO RATING')
    expect(formatRating(3, null)).toBe('3')
    expect(ratingRatio(4, 5)).toBe(0.8)
    expect(ratingRatio(null, 5)).toBeNull()
    expect(ratingRatio(4, 0)).toBeNull()
  })

  it('maps 5- and 10-point ratings to a 5-star track without overstating', () => {
    expect(starRating(5, 5)).toEqual({
      slots: ['full', 'full', 'full', 'full', 'full'],
      label: '5 out of 5 stars',
    })
    expect(starRating(4, 5)).toEqual({
      slots: ['full', 'full', 'full', 'full', 'empty'],
      label: '4 out of 5 stars',
    })
    expect(starRating(4.5, 5)?.slots).toEqual(['full', 'full', 'full', 'full', 'half'])
    expect(starRating(4.8, 5)).toEqual({
      slots: ['full', 'full', 'full', 'full', 'half'],
      label: '4.8 out of 5 stars',
    })
    expect(starRating(0, 5)?.slots).toEqual(['empty', 'empty', 'empty', 'empty', 'empty'])
    expect(starRating(-1, 5)?.slots).toEqual(['empty', 'empty', 'empty', 'empty', 'empty'])
    expect(starRating(6, 5)?.slots).toEqual(['full', 'full', 'full', 'full', 'full'])

    expect(starRating(10, 10)).toEqual({
      slots: ['full', 'full', 'full', 'full', 'full'],
      label: '10 out of 10 stars',
    })
    expect(starRating(8, 10)?.slots).toEqual(['full', 'full', 'full', 'full', 'empty'])
    expect(starRating(8.5, 10)?.slots).toEqual(['full', 'full', 'full', 'full', 'empty'])
    expect(starRating(9, 10)?.slots).toEqual(['full', 'full', 'full', 'full', 'half'])
    expect(starRating(1, 10)).toEqual({
      slots: ['half', 'empty', 'empty', 'empty', 'empty'],
      label: '1 out of 10 stars',
    })
  })

  it('returns no star track for missing or unsupported rating scales', () => {
    expect(starRating(null, 5)).toBeNull()
    expect(starRating(undefined, 5)).toBeNull()
    expect(starRating(4, null)).toBeNull()
    expect(starRating(4, undefined)).toBeNull()
    expect(starRating(3, 3)).toBeNull()
    expect(starRating(80, 100)).toBeNull()
    expect(starRating(Number.NaN, 5)).toBeNull()
  })
})

describe('feedback source urls + subscores', () => {
  it('stores only http(s) urls and flags invalid ones', () => {
    expect(normaliseFeedbackSourceUrl('https://maps.example/review/1')).toBe('https://maps.example/review/1')
    expect(normaliseFeedbackSourceUrl('')).toBeNull()
    expect(normaliseFeedbackSourceUrl(null)).toBeNull()
    expect(normaliseFeedbackSourceUrl('javascript:alert(1)')).toBeUndefined()
    expect(normaliseFeedbackSourceUrl('not a url')).toBeUndefined()
  })

  it('sanitises optional subscores', () => {
    expect(
      parseFeedbackSubscores({ ' Food ': 4.123, Service: '5', Bad: 'nope', Negative: -1, Array: [1] }),
    ).toEqual({ Food: 4.12, Service: 5 })
    expect(parseFeedbackSubscores([])).toBeNull()
    expect(parseFeedbackSubscores(null)).toBeNull()
    expect(parseFeedbackSubscores({})).toBeNull()
  })
})

describe('feedback idempotency key', () => {
  const base = {
    source: 'GOOGLE',
    externalId: null,
    authorLabel: 'Jane Doe',
    authorEmail: 'Jane@Example.com',
    rating: 5,
    ratingScale: 5,
    receivedAt: '2026-12-01',
    body: 'Lovely meal, great view',
    sourceUrl: 'https://maps.example/r/1',
  }

  it('is deterministic and stable across casing/whitespace noise', () => {
    const a = buildFeedbackIdempotencyKey(base)
    const b = buildFeedbackIdempotencyKey({
      ...base,
      authorLabel: '  jane   doe ',
      authorEmail: 'jane@example.com ',
      body: ' lovely meal,   great view ',
    })
    expect(a).toBe(b)
    expect(a).toMatch(/^GOOGLE:h:[0-9a-f]{16}$/)
  })

  it('uses the external id when the source supplies one', () => {
    expect(buildFeedbackIdempotencyKey({ ...base, externalId: '  rev-42 ' })).toBe('GOOGLE:ext:rev-42')
    expect(buildFeedbackIdempotencyKey({ ...base, source: 'google', externalId: 'abc' })).toBe('GOOGLE:ext:abc')
  })

  it('changes when stable fields change', () => {
    const a = buildFeedbackIdempotencyKey(base)
    expect(buildFeedbackIdempotencyKey({ ...base, rating: 4 })).not.toBe(a)
    expect(buildFeedbackIdempotencyKey({ ...base, body: 'Different text' })).not.toBe(a)
    expect(buildFeedbackIdempotencyKey({ ...base, receivedAt: '2026-12-02' })).not.toBe(a)
    expect(buildFeedbackIdempotencyKey({ ...base, source: 'TRIPADVISOR' })).not.toBe(a)
    expect(buildFeedbackIdempotencyKey({ ...base, externalId: 'x' })).not.toBe(a)
  })

  it('normalises noisy import fields the same way the commit route does', () => {
    expect(
      buildFeedbackImportIdempotencyKey({
        source: 'google',
        externalId: '  g-1 ',
        authorLabel: '  Jane\tDoe ',
        authorEmail: ' JANE@EXAMPLE.COM ',
        rating: 5,
        ratingScale: 5,
        receivedAt: '2026-12-01',
        body: ' Lovely   meal ',
        sourceUrl: 'https://Example.com/r/1',
      }),
    ).toBe('GOOGLE:ext:g-1')

    const noisy = buildFeedbackImportIdempotencyKey({
      source: 'GOOGLE',
      externalId: null,
      authorLabel: '  Jane\tDoe ',
      authorEmail: ' JANE@EXAMPLE.COM ',
      rating: 5,
      ratingScale: 5,
      receivedAt: '2026-12-01',
      body: ' Lovely   meal ',
      sourceUrl: 'https://Example.com/r/1',
    })
    const clean = buildFeedbackIdempotencyKey({
      source: 'GOOGLE',
      externalId: null,
      authorLabel: 'Jane Doe',
      authorEmail: 'jane@example.com',
      rating: 5,
      ratingScale: 5,
      receivedAt: '2026-12-01',
      body: 'Lovely meal',
      sourceUrl: 'https://example.com/r/1',
    })
    expect(noisy).toBe(clean)

    const invalid = buildFeedbackImportIdempotencyKey({
      source: 'GOOGLE',
      externalId: null,
      authorLabel: 'Jane Doe',
      authorEmail: 'not-an-email',
      rating: 5,
      ratingScale: 5,
      receivedAt: '2026-12-01',
      body: 'Lovely meal',
      sourceUrl: 'javascript:alert(1)',
    })
    const blanked = buildFeedbackIdempotencyKey({
      source: 'GOOGLE',
      externalId: null,
      authorLabel: 'Jane Doe',
      authorEmail: null,
      rating: 5,
      ratingScale: 5,
      receivedAt: '2026-12-01',
      body: 'Lovely meal',
      sourceUrl: null,
    })
    expect(invalid).toBe(blanked)
  })
})

describe('feedback counts summary', () => {
  it('ignores deleted items and summarises open/risk statuses', () => {
    const counts = summariseFeedbackCounts([
      { status: 'NEW', riskFlag: false },
      { status: 'TRIAGED', riskFlag: true },
      { status: 'NEEDS_RESPONSE' },
      { status: 'RESPONDED' },
      { status: 'RESOLVED' },
      { status: 'ARCHIVED' },
      { status: 'NEW', deletedAt: new Date() },
    ])
    expect(counts).toEqual({
      total: 6,
      new: 1,
      needsResponse: 1,
      open: 4,
      risk: 1,
      responded: 1,
      resolved: 1,
      archived: 1,
    })
  })
})
