import { NextRequest, NextResponse } from 'next/server'
import { runWeatherSync } from '@/lib/weather.server'

// External scheduler fallback for installations with INTERNAL_CRON=false.
// Auth: Authorization: Bearer <CRON_SECRET>
// `?force=1` is accepted but the weather job always refreshes (hourly).

async function authenticate(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  return (req.headers.get('authorization') ?? '') === `Bearer ${secret}`
}

export async function GET(req: NextRequest) {
  if (!(await authenticate(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const results = await runWeatherSync({ force: true })
  return NextResponse.json({
    checked: results.length,
    failed: results.filter((r) => r.error && r.configured).length,
    alertsCreated: results.reduce((sum, r) => sum + r.alertsCreated, 0),
    noticesCreated: results.reduce((sum, r) => sum + r.noticesCreated, 0),
    results,
  })
}
