import { NextResponse } from 'next/server'
import { getWorkerSession } from '@/lib/worker-session'
import { getVenueWeather, WeatherError } from '@/lib/weather.server'

// GET /api/worker/weather — the read-only strip on /w/calendar. Worker session
// only, own venue only. Never returns coordinates or rule configuration.

export async function GET() {
  const session = await getWorkerSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  try {
    const result = await getVenueWeather(session.venueId, { days: 7 })
    return NextResponse.json({
      configured: result.configured,
      venue: {
        name: result.venue.name,
        locationLabel: result.venue.locationLabel,
        timezone: result.venue.timezone,
      },
      fetchedAt: result.fetchedAt,
      stale: result.stale,
      error: result.error,
      current: result.current,
      days: result.days.map((summary) => ({
        day: summary.day,
        verdict: summary.verdict,
      })),
    })
  } catch (error) {
    if (error instanceof WeatherError) {
      return NextResponse.json({ error: error.message }, { status: 502 })
    }
    return NextResponse.json({ error: 'WEATHER UNAVAILABLE' }, { status: 502 })
  }
}
