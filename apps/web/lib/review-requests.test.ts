import { describe, expect, it } from 'vitest'
import {
  DEFAULT_REVIEW_REQUEST_BODY,
  DEFAULT_REVIEW_REQUEST_SUBJECT,
  REVIEW_KIT_EMAIL_BODY,
  REVIEW_KIT_EMAIL_SUBJECT,
  REVIEW_REQUEST_COOLDOWN_DEFAULT_DAYS,
  allowedReviewRequestTransitions,
  buildReviewKitEmailCopy,
  canTransitionReviewRequest,
  checkReviewRequestSuppression,
  defaultReviewRequestCopy,
  extractReviewRequestMergeFields,
  isRecentReviewVisit,
  normaliseGoogleReviewUrl,
  normaliseReviewRecipientKey,
  parseReviewRequestCooldownDaysInput,
  parseReviewRequestHistory,
  renderReviewRequestCopy,
  reviewRecipientKeys,
  reviewRequestBlocksUntil,
  reviewRequestCooldownUntil,
  selectReviewRequestCandidates,
  validateReviewRequestMergeFields,
  clampReviewRequestCooldownDays,
} from '@/lib/review-requests'
import { checkReviewRequestCopy } from '@/lib/review-request-compliance'

describe('review request merge fields', () => {
  it('renders allowlisted merge fields and leaves unknown tokens untouched', () => {
    const rendered = renderReviewRequestCopy(
      {
        subject: 'Thank you from {{venue_name}}',
        body: 'Hi {{ customer_name }}, visit {{visit_date}} - {{review_url}} {{mystery}}',
      },
      {
        customerName: 'Jane',
        venueName: 'Harbour',
        visitDate: '2026-12-01',
        reviewUrl: 'https://g.page/r/abc',
      },
    )
    expect(rendered.subject).toBe('Thank you from Harbour')
    expect(rendered.body).toBe(
      'Hi Jane, visit 2026-12-01 - https://g.page/r/abc {{mystery}}',
    )
  })

  it('extracts unique fields in order and flags unknown fields', () => {
    expect(
      extractReviewRequestMergeFields('Hi {{customer_name}} {{venue_name}} {{customer_name}}'),
    ).toEqual(['customer_name', 'venue_name'])
    expect(validateReviewRequestMergeFields({ subject: '{{venue_name}}', body: 'OK' })).toEqual({
      ok: true,
      unknownFields: [],
    })
    expect(
      validateReviewRequestMergeFields({ subject: '{{venue_name}}', body: '{{rating_score}}' }),
    ).toEqual({ ok: false, unknownFields: ['rating_score'] })
  })

  it('ships a neutral default template constant that passes compliance with {{review_url}}', () => {
    const copy = defaultReviewRequestCopy()
    expect(copy.subject).toBe(DEFAULT_REVIEW_REQUEST_SUBJECT)
    expect(copy.body).toBe(DEFAULT_REVIEW_REQUEST_BODY)
    expect(copy.body).toContain('{{review_url}}')
    expect(copy.subject).toContain('{{venue_name}}')
    expect(checkReviewRequestCopy(copy).ok).toBe(true)
    expect(validateReviewRequestMergeFields(copy)).toEqual({ ok: true, unknownFields: [] })
  })

  it('builds the neutral review kit email copy with venue name and review URL', () => {
    const copy = buildReviewKitEmailCopy({
      venueName: 'Harbour',
      reviewUrl: 'https://g.page/r/harbour',
    })
    expect(REVIEW_KIT_EMAIL_SUBJECT).toBe('Thank you for visiting {{venue_name}}')
    expect(REVIEW_KIT_EMAIL_BODY).toContain('{{venue_name}}')
    expect(REVIEW_KIT_EMAIL_BODY).toContain('{{review_url}}')
    expect(copy.subject).toBe('Thank you for visiting Harbour')
    expect(copy.body).toContain('Harbour')
    expect(copy.body).toContain('https://g.page/r/harbour')
    expect(copy.body).not.toMatch(/\{\{/)
    expect(copy.subject).not.toMatch(/\{\{/)
    expect(checkReviewRequestCopy(copy).ok).toBe(true)
    expect(validateReviewRequestMergeFields(copy)).toEqual({ ok: true, unknownFields: [] })
  })
})

describe('review request merge compliance', () => {
  it('blocks rating gating and incentive-conditional wording', () => {
    expect(checkReviewRequestCopy('Please leave us a 5-star review').ok).toBe(false)
    expect(checkReviewRequestCopy('Leave a five star rating if you loved it').ok).toBe(false)
    expect(checkReviewRequestCopy('Give us a 5/5 rating').ok).toBe(false)
    expect(checkReviewRequestCopy('Please rate us 10/10').ok).toBe(false)
    expect(checkReviewRequestCopy('A 10 out of 10 rating would be great').ok).toBe(false)
    expect(checkReviewRequestCopy('Leave a 5* review').ok).toBe(false)
    expect(checkReviewRequestCopy('Leave a positive review').ok).toBe(false)
    expect(checkReviewRequestCopy('Leave a review only if you enjoyed your meal').ok).toBe(false)
    expect(checkReviewRequestCopy('Get a free voucher for a review').ok).toBe(false)
    expect(checkReviewRequestCopy('Leave a review and get a discount').ok).toBe(false)
    expect(
      checkReviewRequestCopy('If you had a good experience, leave us a review').ok,
    ).toBe(false)
  })

  it('allows neutral copy including the default template and a plain review link', () => {
    expect(checkReviewRequestCopy(defaultReviewRequestCopy()).ok).toBe(true)
    expect(
      checkReviewRequestCopy({
        subject: 'How was your visit?',
        body: 'We would appreciate hearing about your experience: {{review_url}}',
      }).ok,
    ).toBe(true)
  })
})

describe('review request statuses', () => {
  it('allows the documented transitions and terminal states', () => {
    expect(canTransitionReviewRequest('REQUESTED', 'SENT')).toBe(true)
    expect(canTransitionReviewRequest('REQUESTED', 'DECLINED')).toBe(true)
    expect(canTransitionReviewRequest('SENT', 'OPENED')).toBe(true)
    expect(canTransitionReviewRequest('OPENED', 'REVIEWED')).toBe(true)
    expect(canTransitionReviewRequest('REVIEWED', 'DECLINED')).toBe(false)
    expect(canTransitionReviewRequest('DECLINED', 'SENT')).toBe(false)
    expect(canTransitionReviewRequest('SENT', 'SENT')).toBe(true)
    expect(allowedReviewRequestTransitions('REQUESTED')).toEqual([
      'REQUESTED',
      'SENT',
      'OPENED',
      'REVIEWED',
      'DECLINED',
    ])
  })
})

describe('review request recipients + suppression', () => {
  it('normalises email and phone keys (email preferred as primary)', () => {
    expect(normaliseReviewRecipientKey({ email: 'Jane@Example.com', phone: '021 555 1234' })).toBe(
      'email:jane@example.com',
    )
    expect(normaliseReviewRecipientKey({ email: 'not-an-email', phone: '+64 21 555 1234' })).toBe(
      'phone:0215551234',
    )
    expect(normaliseReviewRecipientKey({ email: '', phone: '' })).toBeNull()
    expect(reviewRecipientKeys({ email: 'Jane@Example.com', phone: '021 555 1234' })).toEqual([
      'email:jane@example.com',
      'phone:0215551234',
    ])
  })

  it('defaults the cooldown to 30 days, clamps 1-365 and rejects non-numeric input', () => {
    expect(REVIEW_REQUEST_COOLDOWN_DEFAULT_DAYS).toBe(30)
    expect(clampReviewRequestCooldownDays(null)).toBe(30)
    expect(clampReviewRequestCooldownDays('nonsense')).toBe(30)
    expect(clampReviewRequestCooldownDays(0)).toBe(1)
    expect(clampReviewRequestCooldownDays(999)).toBe(365)
    expect(parseReviewRequestCooldownDaysInput(45)).toEqual({ ok: true, value: 45 })
    expect(parseReviewRequestCooldownDaysInput(0)).toEqual({ ok: true, value: 1 })
    expect(parseReviewRequestCooldownDaysInput(1000)).toEqual({ ok: true, value: 365 })
    // Blank / null resets to the 30-day default rather than clamping to 1.
    expect(parseReviewRequestCooldownDaysInput('')).toEqual({ ok: true, value: 30 })
    expect(parseReviewRequestCooldownDaysInput('   ')).toEqual({ ok: true, value: 30 })
    expect(parseReviewRequestCooldownDaysInput(null)).toEqual({ ok: true, value: 30 })
    expect(parseReviewRequestCooldownDaysInput('abc').ok).toBe(false)
    expect(parseReviewRequestCooldownDaysInput(true).ok).toBe(false)
  })

  it('computes cooldown windows per venue setting', () => {
    const start = new Date('2026-12-01T10:00:00.000Z')
    expect(reviewRequestCooldownUntil(start, 30).toISOString()).toBe('2026-12-31T10:00:00.000Z')
    expect(reviewRequestCooldownUntil(start, 7).toISOString()).toBe('2026-12-08T10:00:00.000Z')
  })

  it('blocks during cooldown and allows after it (any live status counts)', () => {
    const now = new Date('2026-12-15T00:00:00.000Z')
    const recent = {
      status: 'DECLINED',
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      cooldownUntil: new Date('2026-12-31T00:00:00.000Z'),
    }
    // DECLINED normally also creates an opt-out; even without one it blocks.
    expect(checkReviewRequestSuppression({ now, existingRequests: [recent] })).toMatchObject({
      allowed: false,
      reason: 'COOLDOWN',
      cooldownUntil: '2026-12-31T00:00:00.000Z',
    })
    const after = new Date('2027-01-01T00:00:00.000Z')
    expect(checkReviewRequestSuppression({ now: after, existingRequests: [recent] })).toEqual({
      allowed: true,
      reason: null,
      cooldownUntil: null,
    })
  })

  it('falls back to createdAt + cooldown when cooldownUntil is absent, and ignores deleted rows', () => {
    const now = new Date('2026-12-20T00:00:00.000Z')
    const created = new Date('2026-12-10T00:00:00.000Z')
    expect(
      checkReviewRequestSuppression({ now, cooldownDays: 30, existingRequests: [{ status: 'SENT', createdAt: created }] }),
    ).toMatchObject({ allowed: false, reason: 'COOLDOWN' })
    expect(
      reviewRequestBlocksUntil(
        { createdAt: created, cooldownUntil: new Date('2027-01-01T00:00:00.000Z'), deletedAt: new Date() },
        30,
      ),
    ).toBeNull()
  })

  it('honours an opt-out regardless of the cooldown window', () => {
    const result = checkReviewRequestSuppression({
      now: new Date('2027-06-01T00:00:00.000Z'),
      optedOut: true,
      existingRequests: [],
    })
    expect(result).toEqual({ allowed: false, reason: 'OPT_OUT', cooldownUntil: null })
  })
})

describe('review request eligibility (no review gating)', () => {
  const now = new Date('2026-12-20T00:00:00.000Z')

  it('qualifies only completed/recent records with a contact key', () => {
    const candidates = selectReviewRequestCandidates({
      now,
      bookings: [
        {
          id: 'b1',
          customerId: 'c1',
          contactName: 'Jane',
          contactEmail: 'jane@example.com',
          contactPhone: '021 555 1234',
          date: new Date('2026-12-05T00:00:00.000Z'),
          status: 'COMPLETED',
        },
        {
          id: 'b2',
          contactName: 'Cancelled',
          contactEmail: 'cancel@example.com',
          date: new Date('2026-12-06T00:00:00.000Z'),
          status: 'CANCELLED',
        },
        {
          id: 'b3',
          contactName: 'Old',
          contactEmail: 'old@example.com',
          date: new Date('2026-10-01T00:00:00.000Z'),
          status: 'COMPLETED',
        },
        {
          id: 'b4',
          contactName: 'No contact',
          date: new Date('2026-12-18T00:00:00.000Z'),
          status: 'COMPLETED',
        },
      ],
      events: [
        {
          id: 'e1',
          contactName: 'Event Guest',
          contactEmail: 'event@example.com',
          eventDate: new Date('2026-12-10T00:00:00.000Z'),
          status: 'COMPLETED',
        },
        {
          id: 'e2',
          contactName: 'Draft Guest',
          contactEmail: 'draft@example.com',
          eventDate: new Date('2026-12-10T00:00:00.000Z'),
          status: 'DRAFT',
        },
      ],
      orders: [
        {
          id: 'o1',
          customerName: 'Order Guest',
          customerPhone: '+64 21 999 8888',
          createdAt: new Date('2026-12-11T00:00:00.000Z'),
          serviceDate: new Date('2026-12-11T00:00:00.000Z'),
          status: 'COMPLETED',
          opStatus: 'FINALISED',
        },
        {
          id: 'o2',
          customerName: 'Pending Order',
          customerEmail: 'pending@example.com',
          createdAt: new Date('2026-12-11T00:00:00.000Z'),
          status: 'PENDING',
          opStatus: 'NEW',
        },
      ],
    })
    expect(candidates.map((c) => `${c.sourceKind}:${c.sourceId}`)).toEqual([
      'WOO_ORDER:o1',
      'EVENT:e1',
      'BOOKING:b1',
    ])
    expect(candidates[2]).toMatchObject({
      customerId: 'c1',
      name: 'Jane',
      email: 'jane@example.com',
      recipientKey: 'email:jane@example.com',
      visitDay: '2026-12-05',
    })
  })

  it('never filters on rating or sentiment (a 1-star feedback still yields an eligible recipient)', () => {
    // Extra rating/sentiment fields are deliberately ignored: eligibility is
    // recency + completed transaction only.
    const booking = {
      id: 'b1',
      customerId: 'c1',
      contactName: 'Unhappy Guest',
      contactEmail: 'unhappy@example.com',
      date: new Date('2026-12-18T00:00:00.000Z'),
      status: 'COMPLETED',
      rating: 1,
      sentiment: 'NEGATIVE',
      feedbackRating: 1,
    }
    const candidates = selectReviewRequestCandidates({ now, bookings: [booking] })
    expect(candidates).toHaveLength(1)
    expect(candidates[0]).toMatchObject({
      sourceKind: 'BOOKING',
      sourceId: 'b1',
      recipientKey: 'email:unhappy@example.com',
    })
  })

  it('dedupes per recipient keeping the most recent visit and respects a custom window', () => {
    const candidates = selectReviewRequestCandidates({
      now,
      windowDays: 7,
      bookings: [
        {
          id: 'b-old',
          contactEmail: 'same@example.com',
          contactName: 'Same',
          date: new Date('2026-11-01T00:00:00.000Z'),
          status: 'COMPLETED',
        },
        {
          id: 'b-new',
          contactEmail: 'SAME@example.com',
          contactName: 'Same',
          date: new Date('2026-12-18T00:00:00.000Z'),
          status: 'COMPLETED',
        },
      ],
    })
    expect(candidates).toHaveLength(1)
    expect(candidates[0].sourceId).toBe('b-new')
  })

  it('checks recency with the default 30-day window', () => {
    expect(isRecentReviewVisit('2026-12-01', now)).toBe(true)
    expect(isRecentReviewVisit('2026-11-01', now)).toBe(false)
    expect(isRecentReviewVisit(null, now)).toBe(false)
  })
})

describe('review request helpers', () => {
  it('validates Google review URLs (http/https only, blank clears)', () => {
    expect(normaliseGoogleReviewUrl('')).toEqual({ ok: true, value: null })
    expect(normaliseGoogleReviewUrl('https://g.page/r/abc')).toEqual({
      ok: true,
      value: 'https://g.page/r/abc',
    })
    expect(normaliseGoogleReviewUrl('javascript:alert(1)').ok).toBe(false)
    expect(normaliseGoogleReviewUrl('not a url').ok).toBe(false)
    expect(normaliseGoogleReviewUrl(123).ok).toBe(false)
  })

  it('parses history entries and drops malformed ones', () => {
    const parsed = parseReviewRequestHistory([
      { at: '2026-12-01T00:00:00.000Z', type: 'created', by: 'u1', note: 'HI' },
      { type: 'BOGUS' },
      'nope',
    ])
    expect(parsed).toEqual([
      { at: '2026-12-01T00:00:00.000Z', type: 'CREATED', by: 'u1', note: 'HI' },
    ])
  })
})
