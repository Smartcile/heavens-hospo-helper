import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import { canAccessAtVenue, guardAccess, staffHasPermission } from '@/lib/permissions'
import { sessionCanAccessVenue } from '@/lib/venue-scope'
import { encryptSecret } from '@/lib/secret-encryption.server'
import { googleOAuthConfig } from '@/lib/feedback-google-api'
import {
  GOOGLE_OAUTH_NONCE_COOKIE,
  createGooglePacingState,
  exchangeGoogleAuthCode,
  recordGoogleConnectorFailure,
  verifyGoogleOAuthState,
} from '@/lib/feedback-google-api.server'

// Google Business Profile OAuth callback (#617). Verifies the signed state,
// nonce cookie, session user + venue grant; exchanges the code through the
// budgeted Google client; stores tokens ONLY encrypted. Redirects back to
// /admin/feedback?tab=sources with status/reason codes — never tokens.

function safeReason(value: unknown): string {
  const text = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
  return text || 'oauth_error'
}

function clearNonce(res: NextResponse): void {
  res.cookies.set(GOOGLE_OAUTH_NONCE_COOKIE, '', {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/api/admin/feedback/google',
    maxAge: 0,
  })
}

function redirectFeedback(
  req: NextRequest,
  result: 'connected' | 'error',
  reason?: string,
  venueId?: string | null,
): NextResponse {
  const url = new URL('/admin/feedback', req.nextUrl.origin)
  url.searchParams.set('tab', 'sources')
  url.searchParams.set('google', result)
  if (reason) url.searchParams.set('reason', safeReason(reason))
  if (venueId) url.searchParams.set('venueId', venueId)
  const res = NextResponse.redirect(url)
  clearNonce(res)
  return res
}

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const denied = await guardAccess(session, req, 'feedback.inbox.import')
  if (denied) return denied

  const params = req.nextUrl.searchParams
  const oauthError = params.get('error')
  if (oauthError) {
    const maybeState = verifyGoogleOAuthState(params.get('state'), new Date())
    return redirectFeedback(
      req,
      'error',
      safeReason(oauthError),
      maybeState.ok ? maybeState.payload.venueId : null,
    )
  }

  const stateRaw = params.get('state')
  const verified = verifyGoogleOAuthState(stateRaw, new Date())
  if (!verified.ok) {
    return redirectFeedback(req, 'error', `invalid_state_${verified.reason}`)
  }
  const state = verified.payload

  const nonceCookie = req.cookies.get(GOOGLE_OAUTH_NONCE_COOKIE)?.value ?? null
  if (!nonceCookie || nonceCookie !== state.nonce) {
    return redirectFeedback(req, 'error', 'invalid_nonce', state.venueId)
  }
  if (state.userId !== session.user.id) {
    return redirectFeedback(req, 'error', 'session_mismatch', state.venueId)
  }
  if (!sessionCanAccessVenue(session, state.venueId)) {
    return redirectFeedback(req, 'error', 'venue_forbidden', state.venueId)
  }
  if (!(await staffHasPermission(session.user.id, state.venueId, 'feedback.inbox.import'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }
  const allowedAtVenue = await canAccessAtVenue(
    session,
    state.venueId,
    'feedback.inbox.import',
  )
  if (!allowedAtVenue) {
    return redirectFeedback(req, 'error', 'venue_forbidden', state.venueId)
  }

  const code = params.get('code')?.trim()
  if (!code) return redirectFeedback(req, 'error', 'missing_code', state.venueId)

  const config = googleOAuthConfig(process.env, req.nextUrl.origin)
  if (!config) return redirectFeedback(req, 'error', 'oauth_not_configured', state.venueId)

  const now = new Date()
  let connector: { id: string; consecutiveFailures?: number | null } | null = null
  try {
    connector = await prisma.feedbackConnector.upsert({
      where: { venueId_source: { venueId: state.venueId, source: 'GOOGLE' } },
      create: { venueId: state.venueId, source: 'GOOGLE' },
      // Explicitly revive a soft-deleted GOOGLE row rather than storing fresh
      // tokens onto an invisible deleted connector.
      update: { deletedAt: null },
    })
  } catch {
    return redirectFeedback(req, 'error', 'connector_unavailable', state.venueId)
  }
  if (!connector) {
    return redirectFeedback(req, 'error', 'connector_unavailable', state.venueId)
  }

  const exchange = await exchangeGoogleAuthCode({
    connectorId: connector.id,
    code,
    config,
    now,
    pacing: createGooglePacingState(),
  })
  if (!exchange.ok) {
    await recordGoogleConnectorFailure({
      connector: {
        id: connector.id,
        venueId: state.venueId,
        consecutiveFailures: connector.consecutiveFailures ?? 0,
      },
      now,
      failure: exchange.failure,
    })
    if (exchange.failure.budget) {
      return redirectFeedback(req, 'error', 'request_limit_reached', state.venueId)
    }
    if (exchange.failure.code === 'CONFIG') {
      return redirectFeedback(req, 'error', 'oauth_not_configured', state.venueId)
    }
    return redirectFeedback(req, 'error', 'token_exchange_failed', state.venueId)
  }

  const tokens = exchange.tokens
  await prisma.feedbackConnector.update({
    where: { id: connector.id },
    data: {
      googleAccessToken: encryptSecret(tokens.accessToken),
      ...(tokens.refreshToken
        ? { googleRefreshToken: encryptSecret(tokens.refreshToken) }
        : {}),
      googleTokenExpiresAt: new Date(now.getTime() + tokens.expiresInSeconds * 1000),
      googleConnectedAt: now,
      deletedAt: null,
      lastStatus: null,
      lastError: null,
      consecutiveFailures: 0,
      nextAttemptAt: null,
    },
  })

  return redirectFeedback(req, 'connected', undefined, state.venueId)
}
