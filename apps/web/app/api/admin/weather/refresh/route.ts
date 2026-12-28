import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { getVenueWeather, WeatherError } from '@/lib/weather.server'

// POST /api/admin/weather/refresh — force a provider fetch (ignores the 30-min
// cache). Alerts are the cron's job; a manual refresh only updates the cache
// and the verdicts the calendar/roster render.

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const denied = await guardAccess(session, req, 'dashboard.overview.edit')
  if (denied) return denied

  const body = await req.json().catch(() => ({}))
  const requestedVenue = typeof (body as { venueId?: unknown }).venueId === 'string'
    ? ((body as { venueId: string }).venueId)
    : undefined
  // ADMIN must act on the venue the UI is editing, not the login-time home
  // venue. MANAGER is always cookie-scoped by the helper.
  const scoped = resolveScopedVenueId(session, req, requestedVenue)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'dashboard.overview.edit'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const days = Number((body as { days?: unknown }).days)

  try {
    const result = await getVenueWeather(scoped.venueId, {
      force: true,
      days: Number.isFinite(days) ? days : undefined,
    })
    return NextResponse.json(result)
  } catch (error) {
    if (error instanceof WeatherError) {
      return NextResponse.json(
        { error: error.message },
        { status: error.code === 'VENUE_NOT_FOUND' ? 404 : 502 },
      )
    }
    return NextResponse.json({ error: 'WEATHER UNAVAILABLE' }, { status: 502 })
  }
}
