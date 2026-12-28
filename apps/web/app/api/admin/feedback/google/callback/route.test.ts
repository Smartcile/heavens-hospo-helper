import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const mocks = vi.hoisted(() => ({
  prisma: {
    feedbackConnector: { upsert: vi.fn(), update: vi.fn() },
  },
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  canAccessAtVenue: vi.fn(),
  exchangeGoogleAuthCode: vi.fn(),
  recordGoogleConnectorFailure: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession: mocks.getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@hospo-ops/db', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }),
  guardAccess: mocks.guardAccess,
  canAccessAtVenue: mocks.canAccessAtVenue,
}))
vi.mock('@/lib/feedback-google-api.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/feedback-google-api.server')>()
  return {
    ...actual,
    exchangeGoogleAuthCode: mocks.exchangeGoogleAuthCode,
    recordGoogleConnectorFailure: mocks.recordGoogleConnectorFailure,
  }
})

import { decryptSecret } from '@/lib/secret-encryption.server'
import { GOOGLE_BUSINESS_SCOPE } from '@/lib/feedback-google-api'
import { GOOGLE_OAUTH_NONCE_COOKIE, signGoogleOAuthState } from '@/lib/feedback-google-api.server'
import { GET } from './route'

const ENV_KEYS = [
  'NEXTAUTH_SECRET',
  'APP_URL',
  'NEXTAUTH_URL',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GOOGLE_OAUTH_REDIRECT_URI',
] as const
const savedEnv: Record<string, string | undefined> = {}
const NONCE = 'nonce-abc'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1'] },
}

function stateFor(overrides: { venueId?: string; userId?: string; nonce?: string; now?: Date } = {}) {
  return signGoogleOAuthState({
    venueId: overrides.venueId ?? 'v1',
    userId: overrides.userId ?? 'u1',
    nonce: overrides.nonce ?? NONCE,
    now: overrides.now ?? new Date(),
  })
}

function callbackReq(params: Record<string, string>, nonce: string | null = NONCE) {
  const url = new URL('http://localhost/api/admin/feedback/google/callback')
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return new NextRequest(url, {
    headers: nonce ? { cookie: `${GOOGLE_OAUTH_NONCE_COOKIE}=${nonce}` } : {},
  })
}

function redirectParams(res: Response) {
  const url = new URL(res.headers.get('location') ?? '')
  return {
    path: url.pathname,
    google: url.searchParams.get('google'),
    reason: url.searchParams.get('reason'),
    tab: url.searchParams.get('tab'),
    venueId: url.searchParams.get('venueId'),
    rawLocation: String(res.headers.get('location') ?? ''),
  }
}

const TOKENS = {
  accessToken: 'access-token-1',
  refreshToken: 'refresh-token-1',
  expiresInSeconds: 3600,
  scope: GOOGLE_BUSINESS_SCOPE,
  tokenType: 'Bearer',
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXTAUTH_SECRET = 'test-callback-secret'
  process.env.APP_URL = 'https://hospo.example'
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id'
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret'
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI
  delete process.env.NEXTAUTH_URL
  mocks.getServerSession.mockResolvedValue(ADMIN)
  mocks.guardAccess.mockResolvedValue(null)
  mocks.canAccessAtVenue.mockResolvedValue(true)
  mocks.prisma.feedbackConnector.upsert.mockResolvedValue({
    id: 'c1',
    venueId: 'v1',
    consecutiveFailures: 0,
  })
  mocks.prisma.feedbackConnector.update.mockImplementation(
    async ({ data }: { data: Record<string, unknown> }) => ({ id: 'c1', venueId: 'v1', ...data }),
  )
  mocks.exchangeGoogleAuthCode.mockResolvedValue({ ok: true, tokens: TOKENS })
  mocks.recordGoogleConnectorFailure.mockResolvedValue(undefined)
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('GET /api/admin/feedback/google/callback', () => {
  it('requires a session and the import grant', async () => {
    mocks.getServerSession.mockResolvedValue(null)
    expect((await GET(callbackReq({ code: 'c', state: stateFor() }))).status).toBe(401)

    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(callbackReq({ code: 'c', state: stateFor() }))).status).toBe(403)
    expect(mocks.guardAccess).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'feedback.inbox.import',
    )
    expect(mocks.exchangeGoogleAuthCode).not.toHaveBeenCalled()
  })

  it('handles access_denied and clears the nonce cookie', async () => {
    const res = await GET(callbackReq({ error: 'access_denied' }))
    expect(redirectParams(res)).toMatchObject({
      path: '/admin/feedback',
      tab: 'sources',
      google: 'error',
      reason: 'access_denied',
      venueId: null,
    })
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain(`${GOOGLE_OAUTH_NONCE_COOKIE}=;`)
    expect(setCookie).toMatch(/Max-Age=0/i)
    expect(mocks.exchangeGoogleAuthCode).not.toHaveBeenCalled()

    const withState = await GET(
      callbackReq({ error: 'access_denied', state: stateFor({ venueId: 'v2' }) }),
    )
    expect(redirectParams(withState)).toMatchObject({
      google: 'error',
      reason: 'access_denied',
      venueId: 'v2',
    })
  })

  it('rejects missing/expired/tampered state, nonce mismatch, session mismatch and venue access', async () => {
    const cases: Array<{ name: string; req: NextRequest; reason: string }> = [
      {
        name: 'missing state',
        req: callbackReq({ code: 'code-1' }),
        reason: 'invalid_state_missing',
      },
      {
        name: 'expired state',
        req: callbackReq(
          { code: 'code-1', state: stateFor({ now: new Date(Date.now() - 20 * 60 * 1000) }) },
          NONCE,
        ),
        reason: 'invalid_state_expired',
      },
      {
        name: 'tampered state',
        req: callbackReq({ code: 'code-1', state: `${stateFor().slice(0, -2)}xx` }),
        reason: 'invalid_state_bad_signature',
      },
      {
        name: 'nonce mismatch',
        req: callbackReq({ code: 'code-1', state: stateFor() }, 'different-nonce'),
        reason: 'invalid_nonce',
      },
      {
        name: 'session mismatch',
        req: callbackReq({ code: 'code-1', state: stateFor({ userId: 'u2' }) }),
        reason: 'session_mismatch',
      },
    ]
    for (const testCase of cases) {
      const res = await GET(testCase.req)
      expect(redirectParams(res).google, testCase.name).toBe('error')
      expect(redirectParams(res).reason, testCase.name).toBe(testCase.reason)
    }

    mocks.getServerSession.mockResolvedValue({
      ...ADMIN,
      user: { ...ADMIN.user, availableVenueIds: ['v2'] },
    })
    const venueForbidden = await GET(callbackReq({ code: 'code-1', state: stateFor() }))
    expect(redirectParams(venueForbidden).reason).toBe('venue_forbidden')

    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.canAccessAtVenue.mockResolvedValueOnce(false)
    const grantDenied = await GET(callbackReq({ code: 'code-1', state: stateFor() }))
    expect(redirectParams(grantDenied).reason).toBe('venue_forbidden')
    expect(mocks.canAccessAtVenue).toHaveBeenCalledWith(expect.anything(), 'v1', 'feedback.inbox.import')

    expect(mocks.exchangeGoogleAuthCode).not.toHaveBeenCalled()
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()
  })

  it('redirects missing_code when Google returns no code', async () => {
    const res = await GET(callbackReq({ state: stateFor() }))
    expect(redirectParams(res).reason).toBe('missing_code')
    expect(mocks.exchangeGoogleAuthCode).not.toHaveBeenCalled()
  })

  it('exchanges the code, stores encrypted tokens, resets reconnect errors and redirects connected', async () => {
    const res = await GET(callbackReq({ code: 'code-1', state: stateFor() }))
    expect(redirectParams(res)).toMatchObject({
      path: '/admin/feedback',
      tab: 'sources',
      google: 'connected',
      reason: null,
      venueId: 'v1',
    })
    expect(redirectParams(res).rawLocation).not.toContain('access-token-1')
    expect(redirectParams(res).rawLocation).not.toContain('refresh-token-1')
    expect(mocks.prisma.feedbackConnector.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { venueId_source: { venueId: 'v1', source: 'GOOGLE' } },
        create: { venueId: 'v1', source: 'GOOGLE' },
        update: { deletedAt: null },
      }),
    )
    expect(mocks.exchangeGoogleAuthCode).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: 'c1',
        code: 'code-1',
        config: expect.objectContaining({
          clientId: 'client-id',
          clientSecret: 'client-secret',
          redirectUri: 'https://hospo.example/api/admin/feedback/google/callback',
        }),
      }),
    )
    expect(mocks.prisma.feedbackConnector.update).toHaveBeenCalledTimes(1)
    const data = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.googleAccessToken).toMatch(/^v1:/)
    expect(data.googleAccessToken).not.toContain('access-token-1')
    expect(decryptSecret(String(data.googleAccessToken))).toBe('access-token-1')
    expect(data.googleRefreshToken).toMatch(/^v1:/)
    expect(decryptSecret(String(data.googleRefreshToken))).toBe('refresh-token-1')
    expect(data.googleTokenExpiresAt).toBeInstanceOf(Date)
    expect(data.googleConnectedAt).toBeInstanceOf(Date)
    expect(data).toMatchObject({
      lastStatus: null,
      lastError: null,
      consecutiveFailures: 0,
      nextAttemptAt: null,
      deletedAt: null,
    })
  })

  it('preserves an existing refresh token when Google omits a new one', async () => {
    mocks.exchangeGoogleAuthCode.mockResolvedValue({
      ok: true,
      tokens: { ...TOKENS, refreshToken: null },
    })
    const res = await GET(callbackReq({ code: 'code-1', state: stateFor() }))
    expect(redirectParams(res).google).toBe('connected')
    const data = mocks.prisma.feedbackConnector.update.mock.calls[0][0].data as Record<string, unknown>
    expect(data.googleRefreshToken).toBeUndefined()
    expect(data.googleAccessToken).toMatch(/^v1:/)
  })

  it('maps token exchange failures to safe redirect reasons and records the connector failure', async () => {
    mocks.exchangeGoogleAuthCode.mockResolvedValueOnce({
      ok: false,
      failure: { ok: false, code: 'AUTH', error: 'NOT AUTHORISED - RECONNECT GOOGLE (invalid_grant)' },
    })
    const auth = await GET(callbackReq({ code: 'code-1', state: stateFor() }))
    expect(redirectParams(auth)).toMatchObject({
      reason: 'token_exchange_failed',
      venueId: 'v1',
    })
    expect(redirectParams(auth).rawLocation).not.toContain('NOT AUTHORISED')
    expect(mocks.recordGoogleConnectorFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        connector: { id: 'c1', venueId: 'v1', consecutiveFailures: 0 },
        failure: expect.objectContaining({ code: 'AUTH' }),
      }),
    )
    expect(mocks.prisma.feedbackConnector.update).not.toHaveBeenCalled()

    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(null)
    mocks.canAccessAtVenue.mockResolvedValue(true)
    mocks.prisma.feedbackConnector.upsert.mockResolvedValue({ id: 'c1', venueId: 'v1', consecutiveFailures: 0 })
    const block = {
      scope: 'DAILY' as const,
      windowKey: '2026-12-21',
      used: 100,
      limit: 100,
      nextWindowStart: new Date('2026-12-22T00:00:00.000Z'),
      error: 'REQUEST LIMIT REACHED - DAILY GOOGLE API BUDGET (100/100)',
    }
    mocks.exchangeGoogleAuthCode.mockResolvedValueOnce({
      ok: false,
      failure: { ok: false, code: 'BUDGET', error: block.error, budget: block },
    })
    const budget = await GET(callbackReq({ code: 'code-1', state: stateFor() }))
    expect(redirectParams(budget).reason).toBe('request_limit_reached')
    expect(mocks.recordGoogleConnectorFailure).toHaveBeenCalledWith(
      expect.objectContaining({ failure: expect.objectContaining({ code: 'BUDGET', budget: block }) }),
    )

    vi.clearAllMocks()
    mocks.getServerSession.mockResolvedValue(ADMIN)
    mocks.guardAccess.mockResolvedValue(null)
    mocks.canAccessAtVenue.mockResolvedValue(true)
    mocks.prisma.feedbackConnector.upsert.mockResolvedValue({ id: 'c1', venueId: 'v1', consecutiveFailures: 0 })
    mocks.exchangeGoogleAuthCode.mockResolvedValueOnce({
      ok: false,
      failure: { ok: false, code: 'CONFIG', error: 'GOOGLE OAUTH CLIENT CREDENTIALS REJECTED' },
    })
    const config = await GET(callbackReq({ code: 'code-1', state: stateFor() }))
    expect(redirectParams(config).reason).toBe('oauth_not_configured')
  })
})
