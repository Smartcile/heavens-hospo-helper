import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { getVenueWeather, WeatherError } from '@/lib/weather.server'

// POST /api/admin/weather/rules/test — evaluate the SAVED rules against the
// current forecast (respecting the 30-minute cache). Test writes nothing: it
// returns the same per-day verdicts the calendar/roster would show.

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const denied = await guardAccess(session, req, 'dashboard.overview.view')
  if (denied) return denied

  const body = await req.json().catch(() => ({}))
  const requestedVenue = typeof (body as { venueId?: unknown }).venueId === 'string'
    ? ((body as { venueId: string }).venueId)
    : undefined
  const scoped = resolveScopedVenueId(session, req, requestedVenue)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'dashboard.overview.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const days = Number((body as { days?: unknown }).days)

  try {
    const result = await getVenueWeather(scoped.venueId, {
      days: Number.isFinite(days) ? days : undefined,
    })
    return NextResponse.json({
      configured: result.configured,
      stale: result.stale,
      error: result.error,
      fetchedAt: result.fetchedAt,
      current: result.current,
      days: result.days,
    })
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
