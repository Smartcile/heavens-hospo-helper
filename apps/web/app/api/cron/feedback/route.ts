import { NextRequest, NextResponse } from 'next/server'
import { runFeedbackSyncAll } from '@/lib/feedback-sync.server'

// External scheduler fallback for the daily feedback source connector sync
// (#539). The internal scheduler runs the same job once per day at 09:00
// (DEFAULT_TIMEZONE); each connector also has a persisted nextAttemptAt, so a
// second call in the same venue-local day skips normally. `?force=1` bypasses
// the schedule/cooldown only (never disabled connectors).
// Auth: Authorization: Bearer <CRON_SECRET>

async function authenticate(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const auth = req.headers.get('authorization') ?? ''
  return auth === `Bearer ${secret}`
}

async function run(req: NextRequest) {
  if (!(await authenticate(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const force = req.nextUrl.searchParams.get('force') === '1'
  const results = await runFeedbackSyncAll({ force })
  return NextResponse.json({
    venues: new Set(results.map((row) => row.venueId)).size,
    synced: results.filter((row) => row.status === 'SUCCESS').length,
    skipped: results.filter((row) => row.status === 'SKIPPED').length,
    failed: results.filter((row) => row.status === 'ERROR').length,
    results,
  })
}

/** Scheduler fallback. GET is the documented form; POST is accepted for schedulers that prefer it. */
export async function GET(req: NextRequest) {
  return run(req)
}

export async function POST(req: NextRequest) {
  return run(req)
}
