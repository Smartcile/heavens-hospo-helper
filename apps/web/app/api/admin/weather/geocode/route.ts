import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { guardAccess, staffHasPermission } from '@/lib/permissions'
import { resolveScopedVenueId } from '@/lib/venue-scope'
import { geocodeLocation, WeatherError } from '@/lib/weather.server'

// GET /api/admin/weather/geocode?q= — Open-Meteo geocoding for the LOCATION
// panel. No API key, no coordinates stored here; the client confirms a result
// and saves lat/lon through the existing venue PUT.

export async function GET(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const denied = await guardAccess(session, req, 'dashboard.overview.view')
  if (denied) return denied

  const query = (req.nextUrl.searchParams.get('q') ?? '').trim()
  if (!query) return NextResponse.json({ results: [] })

  // Query alone is enough; still resolve the venue so a manager only searches
  // from a page they can actually open.
  const scoped = resolveScopedVenueId(session, req)
  if ('error' in scoped) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  if (!(await staffHasPermission(session.user.id, scoped.venueId, 'dashboard.overview.view'))) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  try {
    const results = await geocodeLocation(query)
    return NextResponse.json({ results })
  } catch (error) {
    const message = error instanceof WeatherError ? error.message : 'GEOCODING FAILED'
    return NextResponse.json({ error: message }, { status: 502 })
  }
}
