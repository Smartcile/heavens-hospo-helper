import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { prisma } from '@hospo-ops/db'
import {
  ACTIVE_VENUE_COOKIE,
  ALL_VENUES,
  resolveActiveVenueScope,
  type ActiveVenueScope,
} from '@/lib/active-venue'
import { getAccessibleVenueIds } from '@/lib/venue-scope'

// Secure cookies are only stored/sent over HTTPS. Derive the flag from the
// app's public URL scheme (same rule as the worker session cookie), so a
// plain-HTTP LAN deploy keeps working and an HTTPS tunnel flips it on.
const cookieSecure = (process.env.APP_URL ?? process.env.NEXTAUTH_URL ?? '').startsWith('https://')

const COOKIE_MAX_AGE = 30 * 24 * 60 * 60 // 30 days

async function withVenueName(scope: ActiveVenueScope) {
  if (scope.mode === 'ALL') return { mode: 'ALL' as const, venueId: null, venueName: null }
  const venue = await prisma.venue.findUnique({
    where: { id: scope.venueId },
    select: { id: true, name: true },
  })
  return { mode: 'VENUE' as const, venueId: scope.venueId, venueName: venue?.name ?? null }
}

/** The effective scope the server will use for this session. */
export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const cookieValue = req.cookies.get(ACTIVE_VENUE_COOKIE)?.value
  return NextResponse.json(await withVenueName(resolveActiveVenueScope(session, cookieValue)))
}

/**
 * Persist the left-panel selection. The scope is stored as `all` (ADMIN only)
 * or a venue UUID validated against the session's available venues.
 */
export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const body = await req.json().catch(() => ({}))
  const requestedMode =
    body?.mode === 'ALL' || body?.mode === 'VENUE'
      ? body.mode
      : body?.venueId === ALL_VENUES || body?.venueId === ''
        ? 'ALL'
        : 'VENUE'
  const requestedVenueId = typeof body?.venueId === 'string' ? body.venueId.trim() : ''

  const accessible = getAccessibleVenueIds(session)

  if (session.user.role !== 'ADMIN') {
    // MANAGER: ALL VENUES is ADMIN-only and the venue must be one they hold.
    if (requestedMode === 'ALL') {
      return NextResponse.json({ error: 'ALL VENUES IS ADMIN ONLY' }, { status: 403 })
    }
    if (!requestedVenueId || !accessible.includes(requestedVenueId)) {
      return NextResponse.json({ error: 'VENUE NOT AVAILABLE' }, { status: 403 })
    }
    const response = NextResponse.json(
      await withVenueName({ mode: 'VENUE', venueId: requestedVenueId }),
    )
    response.cookies.set(ACTIVE_VENUE_COOKIE, requestedVenueId, {
      httpOnly: false,
      secure: cookieSecure,
      sameSite: 'lax',
      maxAge: COOKIE_MAX_AGE,
      path: '/',
    })
    return response
  }

  if (requestedMode !== 'ALL') {
    if (!requestedVenueId || !accessible.includes(requestedVenueId)) {
      return NextResponse.json({ error: 'VENUE NOT AVAILABLE' }, { status: 403 })
    }
    const venue = await prisma.venue.findFirst({
      where: { id: requestedVenueId, deletedAt: null },
      select: { id: true },
    })
    if (!venue) return NextResponse.json({ error: 'VENUE NOT AVAILABLE' }, { status: 403 })
  }

  const scope: ActiveVenueScope =
    requestedMode === 'ALL' ? { mode: 'ALL', venueId: null } : { mode: 'VENUE', venueId: requestedVenueId }
  const response = NextResponse.json(await withVenueName(scope))
  response.cookies.set(ACTIVE_VENUE_COOKIE, scope.mode === 'ALL' ? ALL_VENUES : scope.venueId, {
    httpOnly: false,
    secure: cookieSecure,
    sameSite: 'lax',
    maxAge: COOKIE_MAX_AGE,
    path: '/',
  })
  return response
}
