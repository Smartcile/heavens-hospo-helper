import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const { getServerSession, guardAccess, requireScopedVenueId } = vi.hoisted(() => ({
  getServerSession: vi.fn(),
  guardAccess: vi.fn(),
  requireScopedVenueId: vi.fn(),
}))

vi.mock('next-auth', () => ({ getServerSession }))
vi.mock('@/lib/auth', () => ({ authOptions: {} }))
vi.mock('@/lib/permissions', () => ({
  sessionHasPermissionAnywhere: vi.fn(async (s: { user?: { role?: string } } | null, _key: string) => s?.user?.role === 'ADMIN' || (s?.user?.role === 'MANAGER' && !_key.startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override')),
  staffHasPermission: vi.fn(async () => true),
  guardGlobalAccess: vi.fn(async (s: { user?: { role?: string } } | null, _key?: string) => { if (!s) return { status: 401, json: async () => ({ error: 'Unauthorized' }) }; const role = s.user?.role; const allowed = role === 'ADMIN' || (role === 'MANAGER' && !String(_key ?? '').startsWith('settings.') && _key !== 'team.staff.purge' && _key !== 'bookings.bookings.override'); return allowed ? null : { status: 403, json: async () => ({ error: 'Forbidden' }) }; }), guardAccess }))
vi.mock('@/lib/venue-scope', () => ({
  isVenueLocked: (s: { user?: { role?: string; venueId?: string; availableVenueIds?: string[] | null } } | null) => { if (s?.user?.role) return s.user.role !== 'ADMIN'; const ids = [...new Set([...(s?.user?.availableVenueIds ?? (s?.user?.venueId ? [s.user.venueId] : []))])]; return ids.length <= 1; },
  requireScopedVenueId,
  resolveScopedVenueId: vi.fn(),
  sessionCanAccessVenue: vi.fn(),
}))

import {
  GOOGLE_BUSINESS_SCOPE,
  googleOAuthRedirectUri,
} from '@/lib/feedback-google-api'
import { GOOGLE_OAUTH_NONCE_COOKIE, verifyGoogleOAuthState } from '@/lib/feedback-google-api.server'
import { GET } from './route'

const ADMIN = {
  user: { id: 'u1', name: 'Admin User', role: 'ADMIN', venueId: 'v1', availableVenueIds: ['v1', 'v2'] },
}

const ENV_KEYS = [
  'NEXTAUTH_SECRET',
  'APP_URL',
  'NEXTAUTH_URL',
  'GOOGLE_OAUTH_CLIENT_ID',
  'GOOGLE_OAUTH_CLIENT_SECRET',
  'GOOGLE_OAUTH_REDIRECT_URI',
] as const
const savedEnv: Record<string, string | undefined> = {}

function connectReq(query = '?venueId=v1') {
  return new NextRequest(`http://localhost/api/admin/feedback/google/connect${query}`)
}

beforeEach(() => {
  vi.clearAllMocks()
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key]
  process.env.NEXTAUTH_SECRET = 'test-connect-secret'
  process.env.APP_URL = 'https://hospo.example'
  process.env.GOOGLE_OAUTH_CLIENT_ID = 'client-id'
  process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'client-secret'
  delete process.env.GOOGLE_OAUTH_REDIRECT_URI
  delete process.env.NEXTAUTH_URL
  getServerSession.mockResolvedValue(ADMIN)
  guardAccess.mockResolvedValue(null)
  requireScopedVenueId.mockReturnValue({ venueId: 'v1' })
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key]
    else process.env[key] = savedEnv[key]
  }
})

describe('GET /api/admin/feedback/google/connect', () => {
  it('requires a session, import grant and venue scope', async () => {
    getServerSession.mockResolvedValue(null)
    expect((await GET(connectReq())).status).toBe(401)

    getServerSession.mockResolvedValue(ADMIN)
    guardAccess.mockResolvedValue(NextResponse.json({ error: 'Forbidden' }, { status: 403 }))
    expect((await GET(connectReq())).status).toBe(403)
    expect(guardAccess).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'feedback.inbox.import')

    guardAccess.mockResolvedValue(null)
    requireScopedVenueId.mockReturnValue({ error: 'FORBIDDEN' })
    expect((await GET(connectReq('?venueId=v2'))).status).toBe(403)
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v2')
    requireScopedVenueId.mockReturnValue({ error: 'VENUE_REQUIRED' })
    const missing = await GET(connectReq(''))
    expect(missing.status).toBe(400)
    expect((await missing.json()).code).toBe('VENUE_REQUIRED')
  })

  it('redirects to Google with business.manage params, a signed state and a nonce cookie', async () => {
    requireScopedVenueId.mockReturnValue({ venueId: 'v2' })
    const res = await GET(connectReq('?venueId=v2'))
    expect(requireScopedVenueId).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'v2')
    expect(res.status).toBe(307)
    const location = res.headers.get('location') ?? ''
    const url = new URL(location)
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.searchParams.get('client_id')).toBe('client-id')
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://hospo.example/api/admin/feedback/google/callback',
    )
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('scope')).toBe(GOOGLE_BUSINESS_SCOPE)
    expect(url.searchParams.get('access_type')).toBe('offline')
    expect(url.searchParams.get('prompt')).toBe('consent')
    const state = url.searchParams.get('state') ?? ''
    expect(state).not.toBe('')

    const verified = verifyGoogleOAuthState(state, new Date(), process.env)
    expect(verified.ok).toBe(true)
    if (verified.ok) {
      expect(verified.payload).toMatchObject({ venueId: 'v2', userId: 'u1' })
      expect(verified.payload.exp).toBeGreaterThan(Date.now())
      const setCookie = res.headers.get('set-cookie') ?? ''
      expect(setCookie).toContain(`${GOOGLE_OAUTH_NONCE_COOKIE}=${verified.payload.nonce}`)
      expect(setCookie).toContain('HttpOnly')
      expect(setCookie).toContain('SameSite=lax')
      expect(setCookie).toContain('Path=/api/admin/feedback/google')
      expect(setCookie).toMatch(/Max-Age=600/i)
    }
    expect(location).not.toContain('client-secret')
  })

  it('uses GOOGLE_OAUTH_REDIRECT_URI when configured', async () => {
    process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://custom.example/callback'
    expect(googleOAuthRedirectUri(process.env)).toBe('https://custom.example/callback')
    const res = await GET(connectReq())
    const url = new URL(res.headers.get('location') ?? '')
    expect(url.searchParams.get('redirect_uri')).toBe('https://custom.example/callback')
  })

  it('redirects back with an error reason when the OAuth client env is missing', async () => {
    delete process.env.GOOGLE_OAUTH_CLIENT_SECRET
    const res = await GET(connectReq())
    expect(res.status).toBe(307)
    const url = new URL(res.headers.get('location') ?? '')
    expect(url.pathname).toBe('/admin/feedback')
    expect(url.searchParams.get('tab')).toBe('sources')
    expect(url.searchParams.get('google')).toBe('error')
    expect(url.searchParams.get('reason')).toBe('oauth_not_configured')
    expect(res.headers.get('set-cookie')).toBeNull()
  })
})
