import { describe, expect, it } from 'vitest'
import {
  GOOGLE_BUSINESS_API_BASE,
  GOOGLE_BUSINESS_API_VERSION,
  GOOGLE_BUSINESS_SCOPE,
  GOOGLE_REVIEWS_MAX_PAGES,
  GOOGLE_REVIEWS_ORDER_BY,
  GOOGLE_REVIEWS_PAGE_SIZE,
  classifyGoogleApiHttpStatus,
  effectiveGoogleBudget,
  entryIsBeforeGoogleSyncFromDate,
  entryKeysForStop,
  evaluateGoogleBudget,
  formatGoogleBudgetError,
  googleAccountsApiUrl,
  googleBudgetWindows,
  googleConnectionStatus,
  googleConnectorView,
  googleLocationsApiUrl,
  googleOAuthAuthorizeUrl,
  googleOAuthConfig,
  googleOAuthRedirectUri,
  googleReviewsApiUrl,
  googleReviewsDailyLimit,
  googleReviewsMonthlyLimit,
  googleScopeIncludesBusinessManage,
  googleStarRating,
  isGoogleApiSyncCandidate,
  mapGoogleApiReview,
  nextGoogleUtcDayStart,
  nextGoogleUtcMonthStart,
  parseGoogleAccounts,
  parseGoogleLocations,
  parseGoogleNextPageToken,
  parseGoogleResourceId,
  parseGoogleReviewsPage,
  shouldStopGooglePaging,
  type GoogleApiReviewEntry,
} from './feedback-google-api'

describe('Google Business Profile endpoints (isolated version)', () => {
  it('pins v4.9 base URL and builds reviews/accounts/locations URLs', () => {
    expect(GOOGLE_BUSINESS_API_VERSION).toBe('v4.9')
    expect(GOOGLE_BUSINESS_API_BASE).toBe('https://mybusiness.googleapis.com/v4')
    const reviews = googleReviewsApiUrl({
      accountId: '123',
      locationId: '456',
      pageToken: 'tok en',
    })
    expect(reviews).toContain('https://mybusiness.googleapis.com/v4/accounts/123/locations/456/reviews?')
    const parsed = new URL(reviews)
    expect(parsed.searchParams.get('pageSize')).toBe(String(GOOGLE_REVIEWS_PAGE_SIZE))
    expect(parsed.searchParams.get('orderBy')).toBe(GOOGLE_REVIEWS_ORDER_BY)
    expect(parsed.searchParams.get('pageToken')).toBe('tok en')
    expect(GOOGLE_REVIEWS_MAX_PAGES).toBe(10)
    expect(googleAccountsApiUrl()).toContain('/v4/accounts?pageSize=100')
    expect(googleAccountsApiUrl('next')).toContain('pageToken=next')
    expect(googleLocationsApiUrl('123')).toContain('/v4/accounts/123/locations?pageSize=100')
    expect(googleLocationsApiUrl('123', 'next')).toContain('pageToken=next')
  })

  it('builds OAuth URLs + redirect URI from env', () => {
    expect(GOOGLE_BUSINESS_SCOPE).toBe('https://www.googleapis.com/auth/business.manage')
    const url = new URL(
      googleOAuthAuthorizeUrl({
        clientId: 'cid',
        redirectUri: 'https://hospo.example/cb',
        state: 'signed',
      }),
    )
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('client_id')).toBe('cid')
    expect(url.searchParams.get('redirect_uri')).toBe('https://hospo.example/cb')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('scope')).toBe(GOOGLE_BUSINESS_SCOPE)
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    expect(url.searchParams.get('state')).toBe('signed')

    expect(
      googleOAuthRedirectUri({
        APP_URL: 'https://hospo.example/',
        GOOGLE_OAUTH_REDIRECT_URI: '',
      }),
    ).toBe('https://hospo.example/api/admin/feedback/google/callback')
    expect(
      googleOAuthRedirectUri({
        NEXTAUTH_URL: 'https://app.example',
      }),
    ).toBe('https://app.example/api/admin/feedback/google/callback')
    expect(
      googleOAuthRedirectUri({
        APP_URL: 'https://hospo.example',
        GOOGLE_OAUTH_REDIRECT_URI: 'https://custom.example/cb/',
      }),
    ).toBe('https://custom.example/cb')
    expect(googleOAuthConfig({ APP_URL: 'https://x' })).toBeNull()
    expect(
      googleOAuthConfig({
        APP_URL: 'https://x',
        GOOGLE_OAUTH_CLIENT_ID: 'id',
        GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
      }),
    ).toMatchObject({ clientId: 'id', clientSecret: 'secret' })
    expect(
      googleScopeIncludesBusinessManage(`openid ${GOOGLE_BUSINESS_SCOPE}`),
    ).toBe(true)
    expect(googleScopeIncludesBusinessManage('openid profile')).toBe(false)
    expect(googleScopeIncludesBusinessManage(null)).toBe(false)
  })
})

describe('v4.9 review mapping', () => {
  it('maps enum star ratings, reviewer, date, body and the GOOGLE:ext key', () => {
    expect(googleStarRating('ONE')).toBe(1)
    expect(googleStarRating('THREE')).toBe(3)
    expect(googleStarRating('FIVE')).toBe(5)
    expect(googleStarRating(4)).toBe(4)
    expect(googleStarRating('SIX')).toBeNull()
    expect(googleStarRating(null)).toBeNull()

    const entry = mapGoogleApiReview({
      reviewId: 'rev-1',
      reviewer: { displayName: 'Mere Tane', profilePhotoUrl: 'https://lh3.example/p' },
      starRating: 'FIVE',
      comment: 'Beautiful evening, amazing kai.',
      createTime: '2026-12-01T10:00:00Z',
      updateTime: '2026-12-02T11:00:00Z',
      reviewReply: { comment: 'Thanks!', updateTime: '2026-12-03T00:00:00Z' },
    })
    expect(entry.review).toMatchObject({
      externalId: 'rev-1',
      authorLabel: 'Mere Tane',
      rating: 5,
      ratingScale: 5,
      receivedDay: '2026-12-01',
      body: 'Beautiful evening, amazing kai.',
      sourceUrl: null,
      idempotencyKey: 'GOOGLE:ext:rev-1',
    })
    expect(entry.review?.raw).toMatchObject({
      source: 'GOOGLE_BUSINESS_PROFILE_API',
      externalId: 'rev-1',
      starRating: 'FIVE',
      createTime: '2026-12-01T10:00:00Z',
      updateTime: '2026-12-02T11:00:00Z',
    })
    const rawText = JSON.stringify(entry.review?.raw)
    expect(rawText).not.toContain('reviewReply')
    expect(rawText).not.toContain('Thanks!')
    expect(entry.candidateKey).toBe('GOOGLE:ext:rev-1')
    expect(entry.warnings).toEqual([])
  })

  it('imports rating-only reviews with an empty body and the same idempotency key', () => {
    for (const comment of ['', '   ', undefined]) {
      const entry = mapGoogleApiReview({
        reviewId: 'rev-star',
        reviewer: { displayName: 'Star Only' },
        starRating: 'FOUR',
        ...(comment === undefined ? {} : { comment }),
        createTime: '2026-12-10T01:00:00Z',
      })
      expect(entry.review).toMatchObject({
        externalId: 'rev-star',
        authorLabel: 'Star Only',
        rating: 4,
        ratingScale: 5,
        body: '',
        receivedDay: '2026-12-10',
        idempotencyKey: 'GOOGLE:ext:rev-star',
      })
      expect(entry.warnings).toEqual([])
    }
  })

  it('skips only when both rating and comment are absent', () => {
    const empty = mapGoogleApiReview({
      reviewId: 'rev-empty',
      starRating: 'STAR_RATING_UNSPECIFIED',
      comment: '',
      createTime: '2026-12-10T01:00:00Z',
    })
    expect(empty.review).toBeNull()
    expect(empty.warnings.join(' ')).toContain('NO REVIEW TEXT OR RATING')
    expect(empty.candidateKey).toBe('GOOGLE:ext:rev-empty')

    const commentOnly = mapGoogleApiReview({
      reviewId: 'rev-text',
      comment: 'Great food but no stars sent',
      createTime: '2026-12-10T01:00:00Z',
    })
    expect(commentOnly.review).toMatchObject({
      rating: null,
      body: 'Great food but no stars sent',
      idempotencyKey: 'GOOGLE:ext:rev-text',
    })
  })

  it('tolerates anonymous reviewers and skips a missing/invalid date with a warning', () => {
    const anonymous = mapGoogleApiReview({
      reviewId: 'rev-anon',
      starRating: 'TWO',
      comment: 'Okay',
      createTime: '2026-12-04T00:00:00Z',
    })
    expect(anonymous.review?.authorLabel).toBeNull()
    expect(anonymous.review?.rating).toBe(2)

    const noDate = mapGoogleApiReview({
      reviewId: 'rev-nodate',
      starRating: 'FIVE',
      comment: 'Lovely',
    })
    expect(noDate.review).toBeNull()
    expect(noDate.warnings.join(' ')).toContain('REVIEW DATE IS MISSING')

    const invalidRating = mapGoogleApiReview({
      reviewId: 'rev-badstar',
      starRating: 'SIX',
      comment: 'Text still there',
      createTime: '2026-12-04T00:00:00Z',
    })
    expect(invalidRating.review?.rating).toBeNull()
    expect(invalidRating.warnings.join(' ')).toContain('NOT NUMERIC')
  })

  it('parses a page, collects warnings/nextPageToken and rejects malformed shapes', () => {
    const page = parseGoogleReviewsPage({
      reviews: [
        { reviewId: 'a', starRating: 'FIVE', comment: '', createTime: '2026-12-01T00:00:00Z' },
        { reviewId: 'b', createTime: '2026-12-01T00:00:00Z' },
      ],
      nextPageToken: ' next-page ',
      averageRating: 4.5,
    })
    expect(page.ok).toBe(true)
    if (page.ok) {
      expect(page.page.reviews).toHaveLength(1)
      expect(page.page.reviews[0].idempotencyKey).toBe('GOOGLE:ext:a')
      expect(page.page.warnings).toHaveLength(1)
      expect(page.page.nextPageToken).toBe('next-page')
      expect(page.page.rawCount).toBe(2)
    }
    expect(parseGoogleReviewsPage(null).ok).toBe(false)
    expect(parseGoogleReviewsPage({ reviews: 'nope' }).ok).toBe(false)
    expect(parseGoogleReviewsPage({}).ok).toBe(true)
  })
})

function entry(id: string, day = '2026-12-10'): GoogleApiReviewEntry {
  const mapped = mapGoogleApiReview({
    reviewId: id,
    starRating: 'FIVE',
    comment: `Review ${id}`,
    createTime: `${day}T00:00:00Z`,
  })
  return {
    ...mapped,
    candidateKey: `GOOGLE:ext:${id}`,
  }
}

describe('incremental stop predicate', () => {
  const none = new Set<string>()
  it('stops on an empty page, known stored key, seen-earlier key or syncFromDate cutoff', () => {
    expect(
      shouldStopGooglePaging({ entries: [], existingKeys: none, seenKeys: none }),
    ).toBe(true)
    expect(
      shouldStopGooglePaging({
        entries: [entry('new'), entry('known')],
        existingKeys: new Set(['GOOGLE:EXT:KNOWN']),
        seenKeys: none,
      }),
    ).toBe(true)
    expect(
      shouldStopGooglePaging({
        entries: [entry('seen')],
        existingKeys: none,
        seenKeys: new Set(['GOOGLE:EXT:SEEN']),
      }),
    ).toBe(true)
    expect(
      shouldStopGooglePaging({
        entries: [entry('old', '2026-12-01')],
        existingKeys: none,
        seenKeys: none,
        syncFromDateKey: '2026-12-05',
      }),
    ).toBe(true)
    expect(
      shouldStopGooglePaging({
        entries: [entry('fresh', '2026-12-10')],
        existingKeys: none,
        seenKeys: none,
        syncFromDateKey: '2026-12-05',
      }),
    ).toBe(false)
    expect(entryIsBeforeGoogleSyncFromDate(entry('x', '2026-12-04'), '2026-12-05')).toBe(true)
    expect(entryIsBeforeGoogleSyncFromDate(entry('x', '2026-12-05'), '2026-12-05')).toBe(false)
    expect(entryIsBeforeGoogleSyncFromDate(entry('x', '2026-12-04'), null)).toBe(false)
    expect(entryKeysForStop(entry('x'))).toEqual(['GOOGLE:EXT:X'])
  })
})

describe('resource ids, accounts and locations', () => {
  it('strips resource prefixes and validates numeric ids', () => {
    expect(parseGoogleResourceId('accounts/123', 'accounts')).toBe('123')
    expect(parseGoogleResourceId('123', 'accounts')).toBe('123')
    expect(parseGoogleResourceId('accounts/abc', 'accounts')).toBeNull()
    expect(parseGoogleResourceId('locations/456', 'locations')).toBe('456')
    expect(parseGoogleResourceId('accounts/123/locations/456', 'locations')).toBe('456')
    expect(parseGoogleResourceId('456', 'locations')).toBe('456')
    expect(parseGoogleResourceId('accounts/123/locations/x', 'locations')).toBeNull()
    expect(parseGoogleResourceId('', 'locations')).toBeNull()
  })

  it('parses accounts and locations with addresses and nextPageToken', () => {
    const accounts = parseGoogleAccounts({
      accounts: [
        { name: 'accounts/101', accountName: 'Akarana Group', type: 'PERSONAL' },
        { name: 'accounts/102' },
        { name: 'accounts/bad', accountName: 'Bad' },
      ],
    })
    expect(accounts).toEqual([
      { accountId: '101', accountName: 'Akarana Group' },
      { accountId: '102', accountName: 'ACCOUNT 102' },
    ])
    expect(parseGoogleNextPageToken({ nextPageToken: ' n1 ' })).toBe('n1')
    expect(parseGoogleNextPageToken({})).toBeNull()

    const locations = parseGoogleLocations(
      {
        locations: [
          {
            name: 'accounts/101/locations/456',
            locationName: 'Akarana Eatery',
            storefrontAddress: {
              addressLines: ['1 Queen St'],
              locality: 'Auckland',
              administrativeArea: 'Auckland',
              postalCode: '1010',
            },
          },
          { name: 'locations/457' },
          { name: 'accounts/101/locations/nope' },
        ],
      },
      '101',
      'Akarana Group',
    )
    expect(locations).toEqual([
      {
        accountId: '101',
        accountName: 'Akarana Group',
        locationId: '456',
        locationName: 'Akarana Eatery',
        address: '1 Queen St, Auckland, Auckland, 1010',
      },
      {
        accountId: '101',
        accountName: 'Akarana Group',
        locationId: '457',
        locationName: 'LOCATION 457',
        address: '',
      },
    ])
  })
})

describe('HTTP error classification', () => {
  it('maps 401/403/404/429/5xx/redirect/other statuses to clear codes', () => {
    expect(classifyGoogleApiHttpStatus(200)).toEqual({ ok: true })
    expect(classifyGoogleApiHttpStatus(401)).toMatchObject({
      ok: false,
      code: 'AUTH',
      error: 'NOT AUTHORISED - RECONNECT GOOGLE',
      needsReconnect: true,
    })
    expect(classifyGoogleApiHttpStatus(403)).toMatchObject({
      ok: false,
      code: 'API',
      error: 'API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL',
    })
    expect(classifyGoogleApiHttpStatus(404)).toMatchObject({
      ok: false,
      code: 'API',
      error: 'LOCATION NOT FOUND - REMAP',
    })
    expect(classifyGoogleApiHttpStatus(429)).toMatchObject({ ok: false, code: 'HTTP' })
    expect(classifyGoogleApiHttpStatus(500)).toMatchObject({
      ok: false,
      code: 'HTTP',
      error: 'HTTP 500 - SOURCE ERROR',
    })
    expect(classifyGoogleApiHttpStatus(302)).toMatchObject({ ok: false, code: 'REDIRECT' })
    expect(classifyGoogleApiHttpStatus(400)).toMatchObject({ ok: false, code: 'HTTP' })
  })
})

describe('UTC request budget helpers', () => {
  const NOW = new Date('2026-12-21T20:15:00Z')

  it('computes UTC day/month windows and rollover starts', () => {
    expect(googleBudgetWindows(NOW)).toEqual({ dayKey: '2026-12-21', monthKey: '2026-12' })
    expect(nextGoogleUtcDayStart(NOW).toISOString()).toBe('2026-12-22T00:00:00.000Z')
    expect(nextGoogleUtcMonthStart(NOW).toISOString()).toBe('2027-01-01T00:00:00.000Z')
  })

  it('rolls counters over when the stored window key differs', () => {
    expect(
      effectiveGoogleBudget(
        {
          googleRequestDayKey: '2026-12-21',
          googleRequestDayCount: 5,
          googleRequestMonthKey: '2026-12',
          googleRequestMonthCount: 40,
        },
        NOW,
      ),
    ).toMatchObject({ dayCount: 5, monthCount: 40 })
    expect(
      effectiveGoogleBudget(
        {
          googleRequestDayKey: '2026-12-20',
          googleRequestDayCount: 5,
          googleRequestMonthKey: '2026-11',
          googleRequestMonthCount: 40,
        },
        NOW,
      ),
    ).toMatchObject({ dayCount: 0, monthCount: 0 })
    expect(effectiveGoogleBudget({}, NOW)).toMatchObject({ dayCount: 0, monthCount: 0 })
  })

  it('reads env caps with defaults for blank/invalid values', () => {
    expect(googleReviewsDailyLimit({})).toBe(100)
    expect(googleReviewsMonthlyLimit({})).toBe(1000)
    expect(googleReviewsDailyLimit({ GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: '25' })).toBe(25)
    expect(googleReviewsDailyLimit({ GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: 'abc' })).toBe(100)
    expect(googleReviewsDailyLimit({ GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: '0' })).toBe(100)
    expect(googleReviewsDailyLimit({ GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: '-5' })).toBe(100)
    expect(googleReviewsDailyLimit({ GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: ' ' })).toBe(100)
    expect(googleReviewsMonthlyLimit({ GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT: '500' })).toBe(500)
    expect(googleReviewsMonthlyLimit({ GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT: '1.5' })).toBe(1000)
  })

  it('allows under cap and blocks at the daily/monthly cap with the next window start', () => {
    expect(
      evaluateGoogleBudget({ fields: {}, now: NOW, dailyLimit: 100, monthlyLimit: 1000 }),
    ).toMatchObject({ allowed: true, block: null, dayCount: 0, monthCount: 0 })

    const daily = evaluateGoogleBudget({
      fields: {
        googleRequestDayKey: '2026-12-21',
        googleRequestDayCount: 100,
        googleRequestMonthKey: '2026-12',
        googleRequestMonthCount: 50,
      },
      now: NOW,
      dailyLimit: 100,
      monthlyLimit: 1000,
    })
    expect(daily.allowed).toBe(false)
    expect(daily.block).toMatchObject({
      scope: 'DAILY',
      windowKey: '2026-12-21',
      used: 100,
      limit: 100,
      error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
    })
    expect(daily.block?.nextWindowStart.toISOString()).toBe('2026-12-22T00:00:00.000Z')

    const monthly = evaluateGoogleBudget({
      fields: {
        googleRequestDayKey: '2026-12-21',
        googleRequestDayCount: 10,
        googleRequestMonthKey: '2026-12',
        googleRequestMonthCount: 1000,
      },
      now: NOW,
      dailyLimit: 100,
      monthlyLimit: 1000,
    })
    expect(monthly.block).toMatchObject({
      scope: 'MONTHLY',
      windowKey: '2026-12',
      used: 1000,
      limit: 1000,
      error: 'REQUEST LIMIT REACHED - MONTHLY GOOGLE API BUDGET (1000/1000)',
    })
    expect(monthly.block?.nextWindowStart.toISOString()).toBe('2027-01-01T00:00:00.000Z')
    expect(formatGoogleBudgetError('DAILY', 3, 7)).toBe(
      'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (3/7)',
    )
  })
})

describe('connection view / status helpers', () => {
  const NOW = new Date('2026-12-21T20:15:00Z')
  it('derives statuses from connection + last error', () => {
    expect(googleConnectionStatus(null)).toBe('NOT CONNECTED')
    expect(googleConnectionStatus({})).toBe('NOT CONNECTED')
    expect(
      googleConnectionStatus({ googleAccessToken: 'v1:x', googleApiEnabled: false }),
    ).toBe('DISABLED')
    expect(googleConnectionStatus({ googleAccessToken: 'v1:x', googleApiEnabled: true })).toBe(
      'CONNECTED',
    )
    expect(
      googleConnectionStatus({
        googleAccessToken: 'v1:x',
        googleApiEnabled: true,
        lastError: 'NOT AUTHORISED - RECONNECT GOOGLE',
      }),
    ).toBe('NEEDS RECONNECT')
    expect(
      googleConnectionStatus({
        googleAccessToken: 'v1:x',
        googleApiEnabled: true,
        lastError: 'API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL',
      }),
    ).toBe('API NOT APPROVED / DENIED')
    expect(
      googleConnectionStatus({
        googleAccessToken: 'v1:x',
        googleApiEnabled: true,
        lastError: 'LOCATION NOT FOUND - REMAP',
      }),
    ).toBe('LOCATION NOT FOUND')
  })

  it('exposes non-secret connection + budget fields and never tokens', () => {
    const view = googleConnectorView({
      row: {
        googleApiEnabled: true,
        googleConnectedAt: new Date('2026-12-01T00:00:00Z'),
        googleAccessToken: 'v1:secret-access',
        googleRefreshToken: 'v1:secret-refresh',
        googleAccountId: '123',
        googleLocationId: '456',
        googleLocationName: 'Akarana Eatery',
        googleSyncFromDate: new Date('2026-12-05T00:00:00Z'),
        googleRequestDayKey: '2026-12-21',
        googleRequestDayCount: 4,
        googleRequestMonthKey: '2026-12',
        googleRequestMonthCount: 30,
      },
      now: NOW,
      env: {
        GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: '80',
        GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT: '900',
      },
    })
    expect(view).toMatchObject({
      apiEnabled: true,
      connected: true,
      accountId: '123',
      locationId: '456',
      locationName: 'Akarana Eatery',
      syncFromDate: '2026-12-05',
      connectedAt: '2026-12-01T00:00:00.000Z',
      status: 'CONNECTED',
      requestDayKey: '2026-12-21',
      requestDayCount: 4,
      requestMonthKey: '2026-12',
      requestMonthCount: 30,
      dailyRequestLimit: 80,
      monthlyRequestLimit: 900,
    })
    const text = JSON.stringify(view)
    expect(text).not.toContain('secret-access')
    expect(text).not.toContain('secret-refresh')

    const stale = googleConnectorView({ row: null, now: NOW, env: {} })
    expect(stale).toMatchObject({
      connected: false,
      status: 'NOT CONNECTED',
      requestDayCount: 0,
      requestMonthCount: 0,
      dailyRequestLimit: 100,
      monthlyRequestLimit: 1000,
    })
  })

  it('selects the API sync path only when enabled, mapped and token-backed', () => {
    const base = {
      source: 'GOOGLE',
      googleApiEnabled: true,
      googleAccountId: '123',
      googleLocationId: '456',
      googleAccessToken: 'v1:x',
    }
    expect(isGoogleApiSyncCandidate(base)).toBe(true)
    expect(isGoogleApiSyncCandidate({ ...base, source: 'DISHCULT' })).toBe(false)
    expect(isGoogleApiSyncCandidate({ ...base, googleApiEnabled: false })).toBe(false)
    expect(isGoogleApiSyncCandidate({ ...base, googleAccountId: null })).toBe(false)
    expect(isGoogleApiSyncCandidate({ ...base, googleLocationId: 'abc' })).toBe(false)
    expect(
      isGoogleApiSyncCandidate({ ...base, googleAccessToken: null, googleRefreshToken: null }),
    ).toBe(false)
    expect(
      isGoogleApiSyncCandidate({ ...base, googleAccessToken: null, googleRefreshToken: 'v1:r' }),
    ).toBe(true)
  })
})
