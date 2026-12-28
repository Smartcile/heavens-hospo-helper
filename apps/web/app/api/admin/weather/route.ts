import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { getVenueWeather, WeatherError } from '@/lib/weather.server'

// GET /api/admin/weather?venueId=&days= — the cached forecast + per-day deck
// verdicts. MANAGER is always scoped to their effective venue; ADMIN may name
// another accessible venue. A provider failure returns the stale cache, never
// an empty panel.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const denied = await guardAccess(session, req, 'dashboard.overview.view')
  if (denied) return denied

  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'dashboard.overview.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const daysParam = Number(req.nextUrl.searchParams.get('days') ?? '')
  try {
    const result = await getVenueWeather(scoped.venueId, {
      days: Number.isFinite(daysParam) ? daysParam : undefined,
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
