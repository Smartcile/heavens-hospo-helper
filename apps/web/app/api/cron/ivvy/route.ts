import { NextRequest, NextResponse } from 'next/server'
import { runIvvySyncAll } from '@/lib/ivvy.server'

// External scheduler fallback for the daily iVvy sync. The internal scheduler
// runs the same job once per venue-local day. iVvy bills per API call, so this
// must never be scheduled more often than daily.
// Auth: Authorization: Bearer <CRON_SECRET>
// `?force=1` retries venues already synced today (use sparingly).

async function authenticate(req: NextRequest): Promise<boolean> {
  const secret = process.env.CRON_SECRET
  if (!secret) return false
  const auth = req.headers.get('authorization') ?? ''
  return auth === `Bearer ${secret}`
}

export async function GET(req: NextRequest) {
  if (!(await authenticate(req))) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const force = req.nextUrl.searchParams.get('force') === '1'
  const results = await runIvvySyncAll({ force })
  const synced = results.filter((r) => !r.skipped)
  return NextResponse.json({
    venues: results.length,
    synced: synced.length,
    skipped: results.filter((r) => r.skipped).length,
    failed: synced.filter((r) => r.error || (r.result && !r.result.ok)).length,
    results,
  })
}
