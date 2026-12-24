import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  prisma: {
    feedbackConnector: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    syncLog: { create: vi.fn() },
  },
  logSync: vi.fn(),
}))

vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/sync-log', () => ({ logSync: mocks.logSync }))

import { encryptSecret, decryptSecret } from '@/lib/secret-encryption.server'
import {
  GOOGLE_API_REQUEST_SPACING_MS,
  GOOGLE_BUSINESS_SCOPE,
  GOOGLE_OAUTH_TOKEN_URL,
  GOOGLE_REVIEWS_DEFAULT_DAILY_LIMIT,
} from '@/lib/feedback-google-api'
import {
  createGoogleOAuthNonce,
  createGooglePacingState,
  ensureGoogleAccessToken,
  exchangeGoogleAuthCode,
  googleApiFetch,
  googleBackfillCursorActive,
  googleBackfillCursorData,
  listGoogleAccountsAndLocations,
  recordGoogleConnectorFailure,
  reserveGoogleRequest,
  revokeGoogleToken,
  signGoogleOAuthState,
  verifyGoogleOAuthState,
} from './feedback-google-api.server'

const NOW = new Date('2026-12-21T20:00:00Z')
const ENV_KEYS = [
  'NEXTAUTH_SECRET',
  'PARKING_SECRET_KEY',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GOOGLE_OAUTH_REDIRECT_URI',
  'APP_URL',
  'GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT',
  'GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT',
] as const
const savedEnv: Record<string, string | undefined> = {}

function okJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXTAUTH_SECRET = 'test-google-state-secret'
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id'
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret'
  process.env.APP_URL = 'https://hospo.example'
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI
  delete process.env.GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT
  delete process.env.GOOGLE_REVIEWS_MONTHLY_REQUEST_LIMIT
  mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
    id: 'c1',
    googleRequestDayKey: null,
    googleRequestDayCount: 0,
    googleRequestMonthKey: null,
    googleRequestMonthCount: 0,
  })
  mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
  mocks.prisma.feedbackConnector.update.mockResolvedValue({})
  mocks.logSync.mockResolvedValue(undefined)
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('reserveGoogleRequest (atomic per-venue UTC budget)', () => {
  it('increments and rolls over day/month counters', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-20',
      googleRequestDayCount: 7,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 50,
    })
    const result = await reserveGoogleRequest({ connectorId: 'c1', now: NOW })
    expect(result).toMatchObject({
      ok: true,
      budget: {
        dayKey: '2026-12-21',
        monthKey: '2026-12',
        dayCount: 1,
        monthCount: 51,
        dailyRequestLimit: 100,
        monthlyRequestLimit: 1000,
      },
    })
    expect(mocks.prisma.feedbackConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: 'c1',
          googleRequestDayKey: '2026-12-20',
          googleRequestDayCount: 7,
          googleRequestMonthKey: '2026-12',
          googleRequestMonthCount: 50,
        }),
        data: expect.objectContaining({
          googleRequestDayKey: '2026-12-21',
          googleRequestDayCount: 1,
          googleRequestMonthKey: '2026-12',
          googleRequestMonthCount: 51,
        }),
      }),
    )
  })

  it('rolls the month counter over to 1 on the first request of a new UTC month', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2027-01-01',
      googleRequestDayCount: 0,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 999,
    })
    const result = await reserveGoogleRequest({
      connectorId: 'c1',
      now: new Date('2027-01-01T00:05:00Z'),
    })
    expect(result).toMatchObject({
      ok: true,
      budget: { dayCount: 1, monthCount: 1, monthKey: '2027-01' },
    })
  })

  it('blocks at the daily cap without updating counters', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: GOOGLE_REVIEWS_DEFAULT_DAILY_LIMIT,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 20,
    })
    const result = await reserveGoogleRequest({ connectorId: 'c1', now: NOW })
    expect(result).toMatchObject({
      ok: false,
      block: {
        scope: 'DAILY',
        windowKey: '2026-12-21',
        used: 100,
        limit: 100,
        error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
      },
    })
    if (!result.ok) {
      expect(result.block.nextWindowStart.toISOString()).toBe('2026-12-22T00:00:00.000Z')
    }
    expect(mocks.prisma.feedbackConnector.updateMany).not.toHaveBeenCalled()
  })

  it('blocks at the monthly cap with the next UTC month rollover', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: 1,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 1000,
    })
    const result = await reserveGoogleRequest({ connectorId: 'c1', now: NOW })
    expect(result).toMatchObject({
      ok: false,
      block: {
        scope: 'MONTHLY',
        windowKey: '2026-12',
        used: 1000,
        limit: 1000,
        error: 'REQUEST LIMIT REACHED - MONTHLY GOOGLE API BUDGET (1000/1000)',
      },
    })
    if (!result.ok) {
      expect(result.block.nextWindowStart.toISOString()).toBe('2027-01-01T00:00:00.000Z')
    }
    expect(mocks.prisma.feedbackConnector.updateMany).not.toHaveBeenCalled()
  })

  it('honours env-configured caps and retries an atomic compare-and-set race', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: 1,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 5,
    })
    mocks.prisma.feedbackConnector.updateMany
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 })
    const result = await reserveGoogleRequest({
      connectorId: 'c1',
      now: NOW,
      env: { GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: '2' },
    })
    expect(result).toMatchObject({ ok: true, budget: { dayCount: 2, dailyRequestLimit: 2 } })
    expect(mocks.prisma.feedbackConnector.updateMany).toHaveBeenCalledTimes(2)

    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: 2,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 6,
    })
    const blocked = await reserveGoogleRequest({
      connectorId: 'c1',
      now: NOW,
      env: { GOOGLE_REVIEWS_DAILY_REQUEST_LIMIT: '2' },
    })
    expect(blocked).toMatchObject({ ok: false, block: { limit: 2, error: expect.stringContaining('(2/2)') } })
  })

  it('returns a structured budget failure instead of throwing after CAS retries exhaust', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: 1,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 5,
    })
    mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 0 })
    const result = await reserveGoogleRequest({ connectorId: 'c1', now: NOW })
    expect(result).toMatchObject({
      ok: false,
      block: {
        scope: 'DAILY',
        windowKey: '2026-12-21',
        used: 1,
        limit: 100,
        error: expect.stringContaining('REQUEST LIMIT REACHED'),
      },
    })
    if (!result.ok) {
      expect(result.block.nextWindowStart.toISOString()).toBe('2026-12-21T20:01:00.000Z')
    }
    expect(mocks.prisma.feedbackConnector.updateMany).toHaveBeenCalledTimes(5)
  })
})

describe('googleApiFetch (budget before every request + pacing)', () => {
  it('reserves budget before fetch, paces sequential requests and counts failures', async () => {
    const sleep = vi.fn(async () => {})
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }))
    const pacing = createGooglePacingState()

    const first = await googleApiFetch({
      connectorId: 'c1',
      url: 'https://mybusiness.googleapis.com/v4/accounts',
      now: NOW,
      pacing,
      runtime: { fetchImpl, sleep },
    })
    expect(first.ok).toBe(true)
    expect(sleep).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackConnector.updateMany.mock.invocationCallOrder[0]).toBeLessThan(
      fetchImpl.mock.invocationCallOrder[0],
    )

    const failingFetch = vi.fn(async () => new Response('[]', { status: 403 }))
    const failed = await googleApiFetch({
      connectorId: 'c1',
      url: 'https://mybusiness.googleapis.com/v4/accounts/1/locations',
      now: NOW,
      pacing,
      runtime: { fetchImpl: failingFetch, sleep },
    })
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(sleep).toHaveBeenCalledWith(GOOGLE_API_REQUEST_SPACING_MS)
    expect(failed).toMatchObject({
      ok: false,
      code: 'API',
      error: 'API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL',
    })
    expect(mocks.prisma.feedbackConnector.updateMany).toHaveBeenCalledTimes(2)
    expect(mocks.prisma.feedbackConnector.updateMany.mock.calls[1][0].data).toMatchObject({
      googleRequestDayCount: 1,
      googleRequestMonthCount: 1,
    })
  })

  it('makes zero HTTP calls and no pacing sleep when the daily cap is exhausted', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: 100,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 10,
    })
    const fetchImpl = vi.fn()
    const sleep = vi.fn(async () => {})
    const pacing = createGooglePacingState()
    pacing.requests = 2
    const result = await googleApiFetch({
      connectorId: 'c1',
      url: 'https://mybusiness.googleapis.com/v4/accounts',
      now: NOW,
      pacing,
      runtime: { fetchImpl, sleep },
    })
    expect(result).toMatchObject({
      ok: false,
      code: 'BUDGET',
      error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
      budget: { scope: 'DAILY', used: 100, limit: 100 },
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(sleep).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackConnector.updateMany).not.toHaveBeenCalled()
  })

  it('maps 401/404/429 and redirects without dumping bodies', async () => {
    const tokenSecretBody = 'super-secret-body-value'
    const cases: Array<{ status: number; headers?: Record<string, string>; expected: Record<string, unknown> }> = [
      { status: 401, expected: { code: 'AUTH', error: 'NOT AUTHORISED - RECONNECT GOOGLE', needsReconnect: true } },
      { status: 404, expected: { code: 'API', error: 'LOCATION NOT FOUND - REMAP' } },
      { status: 429, headers: { 'retry-after': '120' }, expected: { code: 'HTTP' } },
      { status: 302, expected: { code: 'REDIRECT' } },
      { status: 500, expected: { code: 'HTTP', error: 'HTTP 500 - SOURCE ERROR' } },
    ]
    for (const testCase of cases) {
      vi.clearAllMocks()
      mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({ id: 'c1' })
      mocks.prisma.feedbackConnector.updateMany.mockResolvedValue({ count: 1 })
      const fetchImpl = vi.fn(async () =>
        new Response(JSON.stringify({ error: 'invalid_grant', detail: tokenSecretBody }), {
          status: testCase.status,
          headers: testCase.headers,
        }),
      )
      const result = await googleApiFetch({
        connectorId: 'c1',
        url: 'https://mybusiness.googleapis.com/v4/accounts',
        now: NOW,
        pacing: createGooglePacingState(),
        runtime: { fetchImpl, sleep: vi.fn(async () => {}) },
      })
      expect(result).toMatchObject({ ok: false, ...testCase.expected })
      if (!result.ok) {
        expect(result.error).not.toContain(tokenSecretBody)
        if (testCase.status === 429) expect(result.retryAfterMs).toBe(120_000)
      }
      expect(fetchImpl).toHaveBeenCalledTimes(1)
    }
  })

  it('rejects oversized response bodies', async () => {
    const fetchImpl = vi.fn(async () => new Response('x'.repeat(200), { status: 200 }))
    const result = await googleApiFetch({
      connectorId: 'c1',
      url: 'https://mybusiness.googleapis.com/v4/accounts',
      now: NOW,
      pacing: createGooglePacingState(),
      runtime: { fetchImpl, maxBytes: 50, sleep: vi.fn(async () => {}) },
    })
    expect(result).toMatchObject({ ok: false, code: 'TOO_LARGE' })
  })

  it('classifies an abort during body reading as TIMEOUT (not TOO_LARGE)', async () => {
    const abortingResponse = {
      status: 200,
      ok: true,
      headers: new Headers(),
      body: {
        getReader: () => ({
          read: async () => {
            throw Object.assign(new Error('aborted while reading'), { name: 'AbortError' })
          },
          cancel: async () => {},
        }),
      },
    } as unknown as Response
    const result = await googleApiFetch({
      connectorId: 'c1',
      url: 'https://mybusiness.googleapis.com/v4/accounts',
      now: NOW,
      pacing: createGooglePacingState(),
      runtime: {
        fetchImpl: vi.fn(async () => abortingResponse),
        sleep: vi.fn(async () => {}),
      },
    })
    expect(result).toMatchObject({ ok: false, code: 'TIMEOUT' })
    expect(result).toMatchObject({ error: expect.stringContaining('TIMEOUT') })
  })
})

describe('Google tokens — refresh, exchange, revoke', () => {
  it('returns an unexpired cached access token without any HTTP call', async () => {
    const fetchImpl = vi.fn()
    const result = await ensureGoogleAccessToken({
      row: {
        id: 'c1',
        googleAccessToken: encryptSecret('cached-access'),
        googleTokenExpiresAt: new Date('2026-12-21T22:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl },
    })
    expect(result).toEqual({ ok: true, accessToken: 'cached-access', refreshed: false })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('refreshes an expired access token through the budgeted token endpoint and stores the encrypted result', async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      okJson({
        access_token: 'new-access',
        refresh_token: 'new-refresh',
        expires_in: 3600,
        scope: GOOGLE_BUSINESS_SCOPE,
        token_type: 'Bearer',
      }),
    )
    const result = await ensureGoogleAccessToken({
      row: {
        id: 'c1',
        googleAccessToken: encryptSecret('old-access'),
        googleRefreshToken: encryptSecret('refresh-1'),
        googleTokenExpiresAt: new Date('2026-12-21T19:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl, sleep: vi.fn(async () => {}) },
    })
    expect(result).toEqual({ ok: true, accessToken: 'new-access', refreshed: true })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]
    expect(url).toBe(GOOGLE_OAUTH_TOKEN_URL)
    expect((init as RequestInit).method).toBe('POST')
    const body = String((init as RequestInit).body)
    expect(body).toContain('grant_type=refresh_token')
    expect(body).toContain('refresh_token=refresh-1')
    expect(body).toContain('client_id=client-id')

    expect(mocks.prisma.feedbackConnector.update).toHaveBeenCalled()
    const data = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(data.googleAccessToken).toMatch(/^v1:/)
    expect(data.googleAccessToken).not.toContain('new-access')
    expect(decryptSecret(data.googleAccessToken)).toBe('new-access')
    expect(data.googleRefreshToken).toMatch(/^v1:/)
    expect(decryptSecret(data.googleRefreshToken)).toBe('new-refresh')
    expect(data.googleTokenExpiresAt.toISOString()).toBe('2026-12-21T21:00:00.000Z')
  })

  it('maps a refresh invalid_grant/401 to NEEDS RECONNECT without logging the token', async () => {
    const fetchImpl = vi.fn(async () =>
      okJson({ error: 'invalid_grant', error_description: 'Bad refresh token refresh-secret-123' }, 400),
    )
    const result = await ensureGoogleAccessToken({
      row: {
        id: 'c1',
        googleAccessToken: encryptSecret('old-access'),
        googleRefreshToken: encryptSecret('refresh-secret-123'),
        googleTokenExpiresAt: new Date('2026-12-21T19:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl, sleep: vi.fn(async () => {}) },
    })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.failure).toMatchObject({
        code: 'AUTH',
        needsReconnect: true,
      })
      expect(result.failure.error).toContain('NOT AUTHORISED - RECONNECT GOOGLE')
      expect(result.failure.error).toContain('invalid_grant')
      expect(result.failure.error).not.toContain('refresh-secret-123')
      expect(JSON.stringify(result)).not.toContain('refresh-secret-123')
    }
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()
  })

  it('treats a token decrypt failure as NEEDS RECONNECT and makes no HTTP call', async () => {
    const fetchImpl = vi.fn()
    const result = await ensureGoogleAccessToken({
      row: {
        id: 'c1',
        googleAccessToken: 'garbage-access',
        googleRefreshToken: 'garbage-refresh',
        googleTokenExpiresAt: new Date('2026-12-21T19:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl },
    })
    expect(result).toMatchObject({
      ok: false,
      failure: { code: 'AUTH', error: 'NOT AUTHORISED - RECONNECT GOOGLE', needsReconnect: true },
    })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('keeps 429/5xx token endpoint failures retryable instead of AUTH reconnect', async () => {
    const rateLimitedFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ error: 'rate_limit_exceeded' }), {
          status: 429,
          headers: { 'retry-after': '120', 'content-type': 'application/json' },
        }),
    )
    const limited = await ensureGoogleAccessToken({
      row: {
        id: 'c1',
        googleRefreshToken: encryptSecret('refresh-1'),
        googleTokenExpiresAt: new Date('2026-12-21T19:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl: rateLimitedFetch, sleep: vi.fn(async () => {}) },
    })
    expect(limited).toMatchObject({
      ok: false,
      failure: { code: 'HTTP', retryAfterMs: 120_000 },
    })
    if (!limited.ok) {
      expect(limited.failure.needsReconnect).toBeUndefined()
      expect(limited.failure.error).not.toContain('RECONNECT')
    }

    const serverErrorFetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ error: 'backend_error' }), {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }),
    )
    const serverError = await ensureGoogleAccessToken({
      row: {
        id: 'c1',
        googleRefreshToken: encryptSecret('refresh-1'),
        googleTokenExpiresAt: new Date('2026-12-21T19:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl: serverErrorFetch, sleep: vi.fn(async () => {}) },
    })
    expect(serverError).toMatchObject({
      ok: false,
      failure: { code: 'HTTP', error: 'HTTP 503 - SOURCE ERROR' },
    })
  })

  it('blocks a token refresh at the request budget with zero HTTP calls', async () => {
    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: 100,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 20,
    })
    const fetchImpl = vi.fn()
    const result = await ensureGoogleAccessToken({
      row: {
        id: 'c1',
        googleRefreshToken: encryptSecret('refresh-1'),
        googleTokenExpiresAt: new Date('2026-12-21T19:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl },
    })
    expect(result).toMatchObject({
      ok: false,
      failure: { code: 'BUDGET', budget: { scope: 'DAILY', used: 100, limit: 100 } },
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()
  })

  it('exchanges an OAuth code and requires the business.manage scope', async () => {
    const config = {
      clientId: 'client-id',
      clientSecret: 'client-secret',
      redirectUri: 'https://hospo.example/api/admin/feedback/google/callback',
    }
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      okJson({
        access_token: 'exchanged-access',
        refresh_token: 'exchanged-refresh',
        expires_in: 3599,
        scope: `openid ${GOOGLE_BUSINESS_SCOPE}`,
      }),
    )
    const ok = await exchangeGoogleAuthCode({
      connectorId: 'c1',
      code: 'auth-code-1',
      config,
      now: NOW,
      runtime: { fetchImpl },
      pacing: createGooglePacingState(),
    })
    expect(ok).toMatchObject({
      ok: true,
      tokens: { accessToken: 'exchanged-access', refreshToken: 'exchanged-refresh', expiresInSeconds: 3599 },
    })
    const body = String((fetchImpl.mock.calls[0][1] as RequestInit).body)
    expect(body).toContain('grant_type=authorization_code')
    expect(body).toContain('code=auth-code-1')
    expect(body).toContain('redirect_uri=https%3A%2F%2Fhospo.example%2Fapi%2Fadmin%2Ffeedback%2Fgoogle%2Fcallback')

    fetchImpl.mockResolvedValueOnce(
      okJson({ access_token: 'no-scope', expires_in: 3600, scope: 'openid email' }),
    )
    const missingScope = await exchangeGoogleAuthCode({
      connectorId: 'c1',
      code: 'auth-code-2',
      config,
      now: NOW,
      runtime: { fetchImpl },
      pacing: createGooglePacingState(),
    })
    expect(missingScope).toMatchObject({
      ok: false,
      failure: { code: 'AUTH', error: expect.stringContaining('business.manage') },
    })
  })

  it('maps a revoked/invalid exchange code to AUTH and never echoes the body', async () => {
    const fetchImpl = vi.fn(async () =>
      okJson({ error: 'invalid_grant', error_description: 'code expired secret-body' }, 400),
    )
    const result = await exchangeGoogleAuthCode({
      connectorId: 'c1',
      code: 'bad-code',
      config: {
        clientId: 'client-id',
        clientSecret: 'client-secret',
        redirectUri: 'https://hospo.example/cb',
      },
      now: NOW,
      runtime: { fetchImpl },
      pacing: createGooglePacingState(),
    })
    expect(result).toMatchObject({
      ok: false,
      failure: { code: 'AUTH', error: 'NOT AUTHORISED - RECONNECT GOOGLE (invalid_grant)' },
    })
    expect(JSON.stringify(result)).not.toContain('secret-body')
  })

  it('revokes through the budgeted POST and blocks with zero HTTP calls at the cap', async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('', { status: 200 }),
    )
    const ok = await revokeGoogleToken({
      connectorId: 'c1',
      token: 'revoke-token',
      now: NOW,
      runtime: { fetchImpl },
      pacing: createGooglePacingState(),
    })
    expect(ok).toEqual({ ok: true })
    const [url, init] = fetchImpl.mock.calls[0]
    expect(String(url)).toBe('https://oauth2.googleapis.com/revoke')
    expect(String((init as RequestInit).body)).toBe('token=revoke-token')

    mocks.prisma.feedbackConnector.findUnique.mockResolvedValue({
      id: 'c1',
      googleRequestDayKey: '2026-12-21',
      googleRequestDayCount: 100,
      googleRequestMonthKey: '2026-12',
      googleRequestMonthCount: 20,
    })
    const blockedFetch = vi.fn()
    const blocked = await revokeGoogleToken({
      connectorId: 'c1',
      token: 'revoke-token',
      now: NOW,
      runtime: { fetchImpl: blockedFetch },
      pacing: createGooglePacingState(),
    })
    expect(blocked).toMatchObject({ ok: false, failure: { code: 'BUDGET' } })
    expect(blockedFetch).not.toHaveBeenCalled()
  })
})

describe('OAuth signed state', () => {
  it('signs, verifies, and rejects tampered or expired state', () => {
    const nonce = createGoogleOAuthNonce()
    const state = signGoogleOAuthState({
      venueId: 'v1',
      userId: 'u1',
      nonce,
      now: NOW,
    })
    const verified = verifyGoogleOAuthState(state, new Date('2026-12-21T20:05:00Z'))
    expect(verified).toEqual({
      ok: true,
      payload: { v: 1, venueId: 'v1', userId: 'u1', nonce, exp: NOW.getTime() + 10 * 60 * 1000 },
    })
    expect(verifyGoogleOAuthState(state, new Date('2026-12-21T20:11:00Z'))).toEqual({
      ok: false,
      reason: 'expired',
    })
    const [payload, signature] = state.split('.')
    expect(
      verifyGoogleOAuthState(`${payload}.${signature.slice(0, -2)}xx`, NOW),
    ).toEqual({ ok: false, reason: 'bad_signature' })
    const tamperedPayload = Buffer.from(
      JSON.stringify({ v: 1, venueId: 'v2', userId: 'u1', nonce, exp: NOW.getTime() + 600_000 }),
    ).toString('base64url')
    expect(verifyGoogleOAuthState(`${tamperedPayload}.${signature}`, NOW)).toEqual({
      ok: false,
      reason: 'bad_signature',
    })
    expect(verifyGoogleOAuthState('', NOW)).toEqual({ ok: false, reason: 'missing' })
    expect(verifyGoogleOAuthState('nope', NOW)).toEqual({ ok: false, reason: 'malformed' })
  })

  it('fails closed when NEXTAUTH_SECRET is missing', () => {
    expect(() =>
      signGoogleOAuthState({
        venueId: 'v1',
        userId: 'u1',
        nonce: 'nonce',
        now: NOW,
        env: {},
      }),
    ).toThrow(/NEXTAUTH_SECRET/)
    expect(() => verifyGoogleOAuthState('state.sig', NOW, {})).toThrow(/NEXTAUTH_SECRET/)
  })
})

describe('Google backlog cursor helpers', () => {
  it('detects active cursors and serialises cleared cursor fields', () => {
    expect(googleBackfillCursorActive(null)).toBe(false)
    expect(googleBackfillCursorActive({ pageToken: null, skip: 0, stopAfterPage: false })).toBe(false)
    expect(googleBackfillCursorActive({ pageToken: null, skip: 5, stopAfterPage: false })).toBe(true)
    expect(googleBackfillCursorActive({ pageToken: 'tok', skip: 0, stopAfterPage: false })).toBe(true)
    expect(googleBackfillCursorActive({ pageToken: null, skip: 0, stopAfterPage: true })).toBe(true)
    expect(googleBackfillCursorData(null)).toEqual({
      googleBackfillPageToken: null,
      googleBackfillSkip: 0,
      googleBackfillStopAfterPage: false,
    })
    expect(
      googleBackfillCursorData({ pageToken: 'tok', skip: 10, stopAfterPage: true }),
    ).toEqual({
      googleBackfillPageToken: 'tok',
      googleBackfillSkip: 10,
      googleBackfillStopAfterPage: true,
    })
  })
})

describe('listGoogleAccountsAndLocations', () => {
  it('lists accounts + locations with bearer auth, pacing and parsed addresses', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(
        okJson({ accounts: [{ name: 'accounts/101', accountName: 'Akarana Group' }] }),
      )
      .mockResolvedValueOnce(
        okJson({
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
          ],
        }),
      )
    const sleep = vi.fn(async () => {})
    const result = await listGoogleAccountsAndLocations({
      row: {
        id: 'c1',
        googleAccessToken: encryptSecret('valid-access'),
        googleTokenExpiresAt: new Date('2026-12-21T22:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl, sleep },
      pacing: createGooglePacingState(),
    })
    expect(result).toEqual({
      ok: true,
      accounts: [{ accountId: '101', accountName: 'Akarana Group' }],
      locations: [
        {
          accountId: '101',
          accountName: 'Akarana Group',
          locationId: '456',
          locationName: 'Akarana Eatery',
          address: '1 Queen St, Auckland, Auckland, 1010',
        },
      ],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(String(fetchImpl.mock.calls[0][0])).toContain('https://mybusiness.googleapis.com/v4/accounts?')
    expect(String(fetchImpl.mock.calls[1][0])).toContain(
      'https://mybusiness.googleapis.com/v4/accounts/101/locations?',
    )
    const headers = (fetchImpl.mock.calls[0][1] as RequestInit).headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer valid-access')
    expect(sleep).toHaveBeenCalledTimes(1)
    expect(mocks.prisma.feedbackConnector.updateMany).toHaveBeenCalledTimes(2)
  })

  it('refreshes once after a 401 and retries the accounts request', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const auth = (init?.headers as Record<string, string> | undefined)?.Authorization
      if (url === GOOGLE_OAUTH_TOKEN_URL) {
        return okJson({
          access_token: 'refreshed-access',
          expires_in: 3600,
          scope: GOOGLE_BUSINESS_SCOPE,
        })
      }
      if (url.includes('/accounts?')) {
        if (auth === 'Bearer stale-access') return new Response('nope', { status: 401 })
        return okJson({ accounts: [{ name: 'accounts/101', accountName: 'Akarana Group' }] })
      }
      return okJson({ locations: [] })
    })
    const result = await listGoogleAccountsAndLocations({
      row: {
        id: 'c1',
        googleAccessToken: encryptSecret('stale-access'),
        googleRefreshToken: encryptSecret('refresh-1'),
        googleTokenExpiresAt: new Date('2026-12-21T22:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl, sleep: vi.fn(async () => {}) },
      pacing: createGooglePacingState(),
    })
    expect(result).toMatchObject({
      ok: true,
      accounts: [{ accountId: '101', accountName: 'Akarana Group' }],
      locations: [],
    })
    expect(fetchImpl).toHaveBeenCalledTimes(4)
    expect(String(fetchImpl.mock.calls[1][0])).toBe(GOOGLE_OAUTH_TOKEN_URL)
    const retryHeaders = (fetchImpl.mock.calls[2][1] as RequestInit).headers as Record<string, string>
    expect(retryHeaders.Authorization).toBe('Bearer refreshed-access')
    expect(mocks.prisma.feedbackConnector.update).toHaveBeenCalledTimes(1)
  })

  it('returns the API error for a 403 Basic API Access denial and makes no retry', async () => {
    const fetchImpl = vi.fn(async () => new Response('forbidden', { status: 403 }))
    const result = await listGoogleAccountsAndLocations({
      row: {
        id: 'c1',
        googleAccessToken: encryptSecret('valid-access'),
        googleTokenExpiresAt: new Date('2026-12-21T22:00:00Z'),
      },
      now: NOW,
      runtime: { fetchImpl, sleep: vi.fn(async () => {}) },
      pacing: createGooglePacingState(),
    })
    expect(result).toMatchObject({
      ok: false,
      failure: { code: 'API', error: 'API ACCESS DENIED - CHECK BASIC API ACCESS APPROVAL' },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })
})

describe('recordGoogleConnectorFailure', () => {
  it('records budget exhaustion with next-window retry and counts-only SyncLog detail', async () => {
    const block = {
      scope: 'DAILY' as const,
      windowKey: '2026-12-21',
      used: 100,
      limit: 100,
      nextWindowStart: new Date('2026-12-22T00:00:00Z'),
      error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
    }
    await recordGoogleConnectorFailure({
      connector: { id: 'c1', venueId: 'v1', consecutiveFailures: 2 },
      now: NOW,
      failure: { ok: false, code: 'BUDGET', error: block.error, budget: block },
    })
    const update = mocks.prisma.feedbackConnector.update.mock.calls[0][0]
    expect(update).toMatchObject({
      where: { id: 'c1' },
      data: {
        lastAttemptAt: NOW,
        lastStatus: 'ERROR',
        lastError: block.error,
        lastResult: { fetched: 0, created: 0, skipped: 0, warnings: 0 },
        consecutiveFailures: 3,
        nextAttemptAt: block.nextWindowStart,
      },
    })
    expect(mocks.logSync).toHaveBeenCalledWith(
      expect.objectContaining({
        venueId: 'v1',
        direction: 'PULL',
        entity: 'FEEDBACK',
        status: 'ERROR',
        externalId: 'GOOGLE',
        detail: expect.objectContaining({
          errorCode: 'BUDGET',
          scope: 'DAILY',
          window: '2026-12-21',
          used: 100,
          limit: 100,
          fetched: 0,
          created: 0,
          skipped: 0,
          warnings: 0,
        }),
      }),
    )
  })

  it('records an auth failure with exponential backoff', async () => {
    await recordGoogleConnectorFailure({
      connector: { id: 'c1', venueId: 'v1', consecutiveFailures: 0 },
      now: NOW,
      failure: {
        ok: false,
        code: 'AUTH',
        error: 'NOT AUTHORISED - RECONNECT GOOGLE',
        needsReconnect: true,
      },
    })
    const data = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data
    expect(data.nextAttemptAt.toISOString()).toBe('2026-12-21T21:00:00.000Z')
    expect(data.lastError).toBe('NOT AUTHORISED - RECONNECT GOOGLE')
  })
})
