import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess } from '@/lib/permissions'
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

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  const body = await req.json().catch(() => ({}))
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
