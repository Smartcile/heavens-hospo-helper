import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { requireScopedVenueId } from '@/lib/venue-scope'
import { venueScopeErrorResponse } from '@/lib/venue-guard.server'
import { googleOAuthAuthorizeUrl, googleOAuthConfig } from '@/lib/feedback-google-api'
import {
  GOOGLE_OAUTH_NONCE_COOKIE,
  GOOGLE_OAUTH_STATE_TTL_MS,
  createGoogleOAuthNonce,
  signGoogleOAuthState,
} from '@/lib/feedback-google-api.server'

// Google Business Profile OAuth connect (#617). Venue-scoped via the same
// `feedback.inbox.import` grant as the other connector routes. Mints a signed,
// short-lived state (venue + user + nonce + expiry) and a nonce cookie, then
// redirects to Google's OAuth consent screen with `business.manage` scope.

function feedbackErrorRedirect(req: NextRequest, reason: string): NextResponse {
  const url = new URL('/admin/feedback', req.nextUrl.origin)
  url.searchParams.set('tab', 'sources')
  url.searchParams.set('google', 'error')
  url.searchParams.set('reason', reason)
  return NextResponse.redirect(url)
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const scoped = requireScopedVenueId(session, req, req.nextUrl.searchParams.get('venueId'))
  if ('error' in scoped) return venueScopeErrorResponse(scoped.error)
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const config = googleOAuthConfig(process.env, req.nextUrl.origin)
  if (!config) return feedbackErrorRedirect(req, 'oauth_not_configured')

  const now = new Date()
  const nonce = createGoogleOAuthNonce()
  const state = signGoogleOAuthState({
    venueId: scoped.venueId,
    userId: session.user.id,
    nonce,
    now,
  })
  const authorizeUrl = googleOAuthAuthorizeUrl({
    clientId: config.clientId,
    redirectUri: config.redirectUri,
    state,
  })
  const res = NextResponse.redirect(authorizeUrl)
  res.cookies.set(GOOGLE_OAUTH_NONCE_COOKIE, nonce, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/admin/feedback/google',
    maxAge: Math.floor(GOOGLE_OAUTH_STATE_TTL_MS / 1000),
  })
  return res
}
